// Approved Covers checklist: environments with nested projects, and thread groups.
// Never guesses where any ticked or unticked item goes: shows Broam's previewed cover routes
// (`routes`: `{ from, to, used }[]`) and effective ownership from the same preview division,
// falling back to overview ownership only when no preview is present.
import { createIcon } from "./dom.mjs";
import { andList, pct, poolNameById, round1, sameSource, sourceKey } from "./format.mjs";

function formatUsedList(used, division) {
  if (!used?.length || !division) return null;
  const parts = used
    .filter((entry) => entry.used > 0)
    .map((entry) => `${pct(entry.used)} of ${poolNameById(division, entry.pool)}`);
  return parts.length > 0 ? andList(parts) : null;
}

function formatRouteBudget(budget, used, division) {
  const usedText = formatUsedList(used, division);
  return usedText ? `${budget.name} · ${usedText}` : budget.name;
}

function summarizeMovedUse(effectCovers, division) {
  if (!effectCovers?.length || !division) return null;
  const totals = new Map();
  for (const entry of effectCovers) {
    for (const route of entry.routes ?? []) {
      for (const item of route.used ?? []) {
        if (item.used > 0) totals.set(item.pool, (totals.get(item.pool) ?? 0) + item.used);
      }
    }
  }
  if (totals.size === 0) return null;
  const orderedPools = (division.pools ?? []).map((p) => p.id);
  const poolIds = [...new Set([...orderedPools.filter((id) => totals.has(id)), ...totals.keys()])];
  const parts = poolIds
    .map((poolId) => ({ poolId, total: round1(totals.get(poolId)) }))
    .filter(({ total }) => total > 0)
    .map(({ poolId, total }) => `${pct(total)} of ${poolNameById(division, poolId)}`);
  return parts.length > 0 ? `Moves ${andList(parts)} this week.` : null;
}

export function renderCovers({
  doc,
  h,
  overview,
  value,
  effectCovers = null,
  effectDivision = null,
  onChange,
  selfId = null,
  epic = false,
  wrong = false,
  query = "",
  onQueryChange,
  idPrefix = "cov",
}) {
  const division = effectDivision ?? overview?.division;
  const budgets = division?.budgets ?? [];
  const budgetName = (id) => budgets.find((b) => b.id === id)?.name ?? id;
  const previewDirectOwner = effectDivision
    ? new Map(
        (effectDivision.budgets ?? []).flatMap((b) =>
          (b.covers ?? []).map((src) => [sourceKey(src), b.id]),
        ),
      )
    : null;
  const otherOwner = (source, fallbackId) => {
    const ownerId = previewDirectOwner ? (previewDirectOwner.get(sourceKey(source)) ?? null) : (fallbackId ?? null);
    return ownerId && ownerId !== selfId ? budgetName(ownerId) : null;
  };

  const needle = query.trim().toLowerCase();
  const match = (text) => !needle || String(text).toLowerCase().includes(needle);
  const has = (source) => value.some((item) => sameSource(item, source));
  const flip = (source) => {
    const next = has(source) ? value.filter((item) => !sameSource(item, source)) : [...value, source];
    onChange(next, source);
  };

  const changesByKey = Array.isArray(effectCovers)
    ? new Map(effectCovers.map((entry) => [sourceKey(entry.source), entry]))
    : null;

  const describeRow = ({ source, ticked, inherited = false, staticOther = null, wsTicked = false, sub = false, isWorkspace = false }) => {
    const change = changesByKey?.get(sourceKey(source)) ?? null;
    const routes = change?.routes ?? [];
    if (routes.length > 0) {
      if (ticked || inherited) {
        if (routes.length > 1) {
          return {
            moves: true,
            note: `Moves from ${routes.map((r) => formatRouteBudget(r.from, r.used, division)).join(", ")}`,
          };
        }
        const only = routes[0];
        const usedText = formatUsedList(only.used, division);
        if (only.from.id !== "unassigned") {
          return {
            moves: true,
            note: usedText ? `Moves from ${only.from.name} · ${usedText}` : `Moves from ${only.from.name}`,
          };
        }
        if (isWorkspace && ticked) {
          return { moves: false, note: usedText ? `Incl. new projects · ${usedText}` : "Incl. new projects" };
        }
        return { moves: false, note: usedText ? `Moves ${usedText}` : null };
      }
      return {
        moves: true,
        note: `Moves to ${routes.map((r) => formatRouteBudget(r.to, r.used, division)).join(", ")}`,
      };
    }

    if (staticOther) {
      if (!ticked) return { moves: false, note: sub && wsTicked ? `Stays in ${staticOther}` : `In ${staticOther}` };
      return { moves: false, note: `In ${staticOther}` };
    }
    if (isWorkspace && ticked) return { moves: false, note: "Incl. new projects" };
    return { moves: false, note: null };
  };

  const makeRow = ({ source, text, iconName, note, sub = false, inherited = false, moves = false }) => {
    const key = sourceKey(source);
    const input = h("input", {
      type: "checkbox",
      checked: has(source) || inherited,
      disabled: inherited,
      "data-focus": `${idPrefix}-chk-${key}`,
      onchange: () => flip(source),
    });
    return h(
      "li",
      { class: sub ? "v-sub" : null },
      h(
        "label",
        null,
        input,
        iconName ? createIcon(doc, iconName, "b-dim") : null,
        h("span", { class: "v-name" }, text),
        note ? h("span", { class: `v-note${moves ? " b-warning" : ""}` }, note) : null,
      ),
    );
  };

  const envs = (overview?.workspaces ?? [])
    .map((ws) => ({
      ws,
      shown: (ws.projects ?? []).filter((proj) => match(proj.name) || match(ws.name)),
    }))
    .filter(({ ws, shown }) => shown.length > 0 || match(ws.name));

  const groups = (overview?.["thread-groups"] ?? []).filter((tg) => match(tg.name));

  const items = [];
  for (const { ws, shown } of envs) {
    const wsSource = { kind: "workspace", workspace: ws.id };
    const wsTicked = has(wsSource);
    const wsOther = otherOwner(wsSource, ws["covered-by"]);
    const wsDesc = describeRow({ source: wsSource, ticked: wsTicked, staticOther: wsOther, isWorkspace: true });
    items.push(makeRow({ source: wsSource, text: ws.name, iconName: "server", note: wsDesc.note, moves: wsDesc.moves }));

    for (const proj of shown) {
      const projSource = { kind: "project", workspace: ws.id, project: proj.id };
      const projTicked = has(projSource);
      const projOther = otherOwner(projSource, proj["covered-by"]);
      const inherited = wsTicked && !projTicked && !projOther;
      const projDesc = describeRow({ source: projSource, ticked: projTicked, inherited, staticOther: projOther, wsTicked, sub: true });
      items.push(makeRow({ source: projSource, text: proj.name, sub: true, inherited, note: projDesc.note, moves: projDesc.moves }));
    }
  }

  if (groups.length > 0) {
    items.push(h("li", { class: "v-head" }, "Thread groups"));
    for (const tg of groups) {
      const tgSource = { kind: "thread-group", "thread-group": tg.id };
      const tgTicked = has(tgSource);
      const tgOther = otherOwner(tgSource, tg["covered-by"]);
      const tgDesc = describeRow({ source: tgSource, ticked: tgTicked, staticOther: tgOther });
      items.push(makeRow({ source: tgSource, text: tg.name, iconName: "layers", note: tgDesc.note, moves: tgDesc.moves }));
    }
  }

  if (items.length === 0) {
    items.push(h("li", { class: "v-none" }, "No match"));
  }

  const searchInput = h("input", {
    type: "search",
    "aria-label": "Search environments, projects and thread groups",
    placeholder: "Search",
    value: query,
    "data-focus": `${idPrefix}-search`,
    oninput: (event) => onQueryChange(event.currentTarget.value),
    onkeydown: (event) => {
      if (event.key === "Enter") event.preventDefault();
      if (event.key === "Escape" && query) {
        event.stopPropagation();
        onQueryChange("");
      }
    },
  });

  const moveConsequence = summarizeMovedUse(effectCovers, division);

  return h(
    "fieldset",
    { class: "b-f v-wrap" },
    h("legend", null, "Covers", epic ? h("span", { class: "b-dim" }, " (optional)") : null),
    h(
      "div",
      { class: `v-box${wrong ? " v-wrong" : ""}` },
      h("div", { class: "v-find" }, createIcon(doc, "search", "b-dim"), searchInput),
      h("ul", { class: "v-list", tabindex: "-1" }, items),
    ),
    moveConsequence ? h("span", { class: "b-hint", role: "status", "aria-live": "polite" }, moveConsequence) : null,
    wrong ? h("span", { class: "b-error b-line", role: "alert" }, createIcon(doc, "circle-alert"), "Nothing covered") : null,
  );
}

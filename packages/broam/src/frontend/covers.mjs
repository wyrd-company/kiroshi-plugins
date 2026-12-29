// Approved Covers checklist: environments with nested projects, and thread groups.
// Never shows explanatory copy before anything is ticked; reports consequences only when
// a tick or untick would move coverage (and how much use moves when Broam's preview says so).
import { createIcon } from "./dom.mjs";
import { sameSource, sourceKey } from "./format.mjs";

export function renderCovers({
  doc,
  h,
  overview,
  value,
  initialCovers = [],
  movedUseText = null,
  onChange,
  selfId = null,
  parentName = null,
  epic = false,
  wrong = false,
  query = "",
  onQueryChange,
  idPrefix = "cov",
}) {
  const budgets = overview?.division?.budgets ?? [];
  const budgetName = (id) => budgets.find((b) => b.id === id)?.name ?? id;
  const needle = query.trim().toLowerCase();
  const match = (text) => !needle || String(text).toLowerCase().includes(needle);
  const has = (source) => value.some((item) => sameSource(item, source));
  const was = (source) => initialCovers.some((item) => sameSource(item, source));
  const flip = (source) => {
    const next = has(source) ? value.filter((item) => !sameSource(item, source)) : [...value, source];
    onChange(next);
  };

  let movesAny = false;
  const untickDest = parentName ?? "Unassigned";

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
    const wsWas = was(wsSource);
    const wsOther = ws["covered-by"] && ws["covered-by"] !== selfId ? budgetName(ws["covered-by"]) : null;
    const wsMovesOut = Boolean(selfId && wsWas && !wsTicked);
    const wsMovesIn = Boolean(wsOther && wsTicked);
    if (wsMovesIn || wsMovesOut) movesAny = true;
    const wsNote = wsOther
      ? wsTicked
        ? `Moves from ${wsOther}`
        : `In ${wsOther}`
      : wsMovesOut
        ? `Moves to ${untickDest}`
        : wsTicked
          ? "Incl. new projects"
          : null;
    items.push(makeRow({ source: wsSource, text: ws.name, iconName: "server", note: wsNote, moves: wsMovesIn || wsMovesOut }));

    for (const proj of shown) {
      const projSource = { kind: "project", workspace: ws.id, project: proj.id };
      const projTicked = has(projSource);
      const projWas = was(projSource);
      const projOther = proj["covered-by"] && proj["covered-by"] !== selfId ? budgetName(proj["covered-by"]) : null;
      const inherited = wsTicked && !projTicked && !projOther;
      const projMovesOut = Boolean(selfId && projWas && !projTicked && !inherited);
      const projMovesIn = Boolean(projOther && projTicked);
      if (projMovesIn || projMovesOut) movesAny = true;
      const projNote = projOther
        ? projTicked
          ? `Moves from ${projOther}`
          : wsTicked
            ? `Stays in ${projOther}`
            : `In ${projOther}`
        : projMovesOut
          ? `Moves to ${untickDest}`
          : null;
      items.push(makeRow({ source: projSource, text: proj.name, sub: true, inherited, note: projNote, moves: projMovesIn || projMovesOut }));
    }
  }

  if (groups.length > 0) {
    items.push(h("li", { class: "v-head" }, "Thread groups"));
    for (const tg of groups) {
      const tgSource = { kind: "thread-group", "thread-group": tg.id };
      const tgTicked = has(tgSource);
      const tgWas = was(tgSource);
      const tgOther = tg["covered-by"] && tg["covered-by"] !== selfId ? budgetName(tg["covered-by"]) : null;
      const tgMovesOut = Boolean(selfId && tgWas && !tgTicked);
      const tgMovesIn = Boolean(tgOther && tgTicked);
      if (tgMovesIn || tgMovesOut) movesAny = true;
      const tgNote = tgOther ? (tgTicked ? `Moves from ${tgOther}` : `In ${tgOther}`) : tgMovesOut ? `Moves to ${untickDest}` : null;
      items.push(makeRow({ source: tgSource, text: tg.name, iconName: "layers", note: tgNote, moves: tgMovesIn || tgMovesOut }));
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

  // Only show a consequence line once a tick or untick actually moves coverage/use.
  const moveConsequence = movedUseText
    ? `Moves ${movedUseText} this week.`
    : movesAny
      ? "This week’s use moves with it."
      : null;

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

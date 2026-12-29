// Providers' week headers (progress, forecast, reserve, short windows, promotions) and first-run view.
import { submitChange } from "./api.mjs";
import { isFeatureHidden } from "./constants.mjs";
import { createButton, createIcon, createProviderMark, renderCopyCommand, renderSection } from "./dom.mjs";
import { formatClockTime, formatDate, formatDurationUntil, formatLongTime, formatShortTime, newChangeId, pct, round1 } from "./format.mjs";

function defaultPromotionUntilIso() {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function poolOutlook(pool) {
  if (pool["began-at"] === null) return { tone: "muted", icon: "circle-dashed", text: "Week not begun" };
  if (pool.estimated) {
    const readText = pool["read-at"] ? `, last read ${formatClockTime(pool["read-at"])}` : "";
    return { tone: "muted", icon: "clock", text: `Estimated${readText}` };
  }
  if (pool.forecast === null) return { tone: "muted", icon: "clock", text: "Not enough data" };
  if (pool["reaches-reserve-at"]) {
    return { tone: "warning", icon: "triangle-alert", text: `Reaches reserve ${formatShortTime(pool["reaches-reserve-at"])}` };
  }
  if (pool["above-reserve"] !== null && pool["above-reserve"] > 0) {
    return { tone: "info", icon: "hourglass", text: `${pct(Math.round(pool["above-reserve"]))} would go unused` };
  }
  if (pool.forecast >= 100) return { tone: "warning", icon: "triangle-alert", text: "Forecast to run out" };
  return { tone: "success", icon: "circle-check", text: `Lands at ${pct(Math.round(pool.forecast))}` };
}

export function renderWeekBar(ctx, pool, division) {
  const { h, state } = ctx;
  const reservePool = division.reserve.pools.find((rp) => rp.pool === pool.id);
  const reserveShare = reservePool?.share ?? division.reserve.share;
  const reserveLeft = reservePool?.left ?? null;
  const notBegun = pool["began-at"] === null;
  const usedVal = pool.used;
  const evenPace = pool["even-pace"];
  const forecast = pool.forecast;

  const summary = notBegun
    ? "week not begun"
    : usedVal === null
      ? "no reading"
      : `${pool.estimated ? "about " : ""}${pct(usedVal)} used${evenPace !== null ? `, even pace ${pct(evenPace)}` : ""}${
          forecast === null ? "" : forecast >= 100 ? ", forecast to run out" : `, forecast ${pct(Math.round(forecast))}`
        }`;

  const tipItems = [
    h("strong", null, usedVal === null ? "No reading" : `${pool.estimated ? "About " : ""}${pct(usedVal)} used`),
    !notBegun && evenPace !== null ? h("span", null, `Even pace ${pct(evenPace)}`) : null,
    forecast !== null ? h("span", null, `Forecast ${forecast >= 100 ? "100%" : pct(Math.round(forecast))}`) : null,
    h("span", null, reserveShare ? `Reserve ${reserveLeft !== null ? `${pct(reserveLeft)} of ` : ""}${pct(reserveShare)}` : "No reserve"),
    pool["not-divided"] > 0 ? h("span", null, `${pct(pool["not-divided"])} not divided yet`) : null,
    !notBegun && pool["resets-at"] ? h("span", null, `Resets in ${formatDurationUntil(pool["resets-at"], Date.parse(state.overview.at))}`) : null,
  ];

  return h(
    "div",
    { class: "b-week", role: "img", tabindex: "0", "aria-label": `${pool.name}: ${summary}` },
    h("i", { class: "b-track" }),
    reserveShare > 0 ? h("i", { class: "b-reserve", style: `inline-size:${Math.min(100, reserveShare)}%` }) : null,
    forecast !== null ? h("i", { class: "b-forecast", style: `inline-size:${Math.min(100, forecast)}%` }) : null,
    usedVal !== null
      ? h("i", {
          class: `b-used${pool.estimated ? " b-guess" : ""}`,
          style: `inline-size:max(${Math.min(100, usedVal)}%, ${notBegun || usedVal === 0 ? 0 : 3}px)`,
        })
      : null,
    !notBegun && evenPace !== null
      ? h("b", { style: `inset-inline-start:clamp(1px, ${Math.min(100, evenPace)}%, calc(100% - 1px))` })
      : null,
    h("span", { class: "b-tip", role: "tooltip" }, tipItems),
  );
}

export function renderPromotion(ctx, pool) {
  const { doc, h, win, host, signal, state, features, mutationsDisabled, setPendingFocus, render, loadOverview, showToast, runAction } = ctx;
  if (isFeatureHidden("promotions", features)) return null;
  const btn = (opts) => createButton(doc, h, opts);
  const promo = state.promoForm?.poolId === pool.id ? state.promoForm : null;
  if (!promo) {
    return h(
      "button",
      {
        type: "button",
        class: "b-link",
        disabled: mutationsDisabled(),
        "data-focus": `promo-btn-${pool.id}`,
        onclick: () => {
          state.promoForm = {
            poolId: pool.id,
            factor: String(pool.promotion?.factor ?? 2),
            untilDate: pool.promotion?.until ? pool.promotion.until.slice(0, 10) : defaultPromotionUntilIso(),
            savingStage: null,
            pendingChangeId: null,
            error: null,
          };
          setPendingFocus(`promo-factor-${pool.id}`);
          render();
        },
      },
      pool.promotion ? `${pool.promotion.factor}× until ${formatDate(pool.promotion.until)}` : "Add promotion",
    );
  }

  const savePromo = async (event) => {
    event.preventDefault();
    if (promo.savingStage) return;
    const factor = Number(promo.factor);
    const untilIso = promo.untilDate ? `${promo.untilDate}T00:00:00Z` : "";
    if (!Number.isFinite(factor) || factor <= 1 || Number.isNaN(Date.parse(untilIso))) {
      promo.error = "Enter a multiplier above 1 and an end date.";
      render();
      return;
    }
    const changeId = promo.pendingChangeId ?? newChangeId(win);
    promo.pendingChangeId = changeId;
    promo.savingStage = "saving";
    promo.error = null;
    render();
    const answer = await submitChange(
      host,
      "promotion.save",
      { pool: pool.id, promotion: { factor, until: untilIso } },
      {
        changeId,
        signal,
        win,
        onStage: (stage) => {
          if (state.promoForm === promo) {
            promo.savingStage = stage;
            render();
          }
        },
      },
    );
    if (signal?.aborted) return;
    if (answer.ok) {
      state.promoForm = null;
      setPendingFocus(`promo-btn-${pool.id}`);
      await loadOverview({ silent: true });
      showToast({ text: `${pool.name}: ${factor}× until ${formatDate(untilIso)}`, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
    } else {
      promo.savingStage = null;
      if (answer.kind === "refused") {
        promo.error = answer.refused.message;
        promo.pendingChangeId = null;
      } else if (answer.kind !== "cancelled") {
        promo.error = answer.message;
      }
      render();
    }
  };

  return h(
    "form",
    {
      class: "b-promo",
      onsubmit: (e) => void savePromo(e),
      onkeydown: (e) => {
        if (e.key === "Escape") {
          state.promoForm = null;
          setPendingFocus(`promo-btn-${pool.id}`);
          render();
        }
      },
    },
    h(
      "div",
      { class: "b-inline" },
      h(
        "select",
        {
          class: "b-input",
          "data-focus": `promo-factor-${pool.id}`,
          "aria-label": `${pool.name}’s limit multiplier`,
          value: promo.factor,
          onchange: (e) => {
            promo.factor = e.currentTarget.value;
            render();
          },
        },
        h("option", { value: "1.5" }, "1.5× limit"),
        h("option", { value: "2" }, "2× limit"),
        h("option", { value: "3" }, "3× limit"),
      ),
      h("span", null, "until"),
      h("input", {
        type: "date",
        class: "b-input",
        "data-focus": `promo-until-${pool.id}`,
        "aria-label": "Until date",
        value: promo.untilDate,
        oninput: (e) => {
          promo.untilDate = e.currentTarget.value;
        },
      }),
    ),
    promo.error ? h("span", { class: "b-error", role: "alert" }, promo.error) : null,
    h(
      "div",
      { class: "b-acts" },
      h(
        "button",
        { type: "submit", class: "b-btn b-primary", disabled: Boolean(promo.savingStage) },
        promo.savingStage ? createIcon(doc, "loader-circle", "spin") : null,
        promo.savingStage === "checking" ? "Checking…" : promo.pendingChangeId && promo.error ? "Try again" : "Save",
      ),
      btn({
        kind: "b-ghost",
        text: "Cancel",
        onclick: () => {
          state.promoForm = null;
          setPendingFocus(`promo-btn-${pool.id}`);
          render();
        },
      }),
      pool.promotion
        ? btn({
            kind: "b-ghost b-danger",
            text: "Remove",
            disabled: Boolean(promo.savingStage),
            onclick: () => {
              state.promoForm = null;
              void runAction({
                key: `promo-rm-${pool.id}`,
                action: "promotion.remove",
                payload: { pool: pool.id },
                summary: `${pool.name}: promotion removed`,
              });
            },
          })
        : null,
    ),
  );
}

export function renderPoolHead(ctx, pool, division, firstRun) {
  const { doc, h } = ctx;
  const topRight =
    pool.used === null
      ? h("span", { class: "b-num b-dim" }, "No reading")
      : h("span", { class: "b-num" }, `${pool.estimated ? "about " : ""}${pct(pool.used)} used`);
  const outlook = poolOutlook(pool);
  const shortLines = (pool.short ?? []).map((w) => `${w.name} ${w.used === null ? "–" : `${pct(w.used)} used`}`);

  return h(
    "div",
    { class: "b-pool" },
    h("div", { class: "b-pool-top" }, createProviderMark(doc, pool.provider, 16), h("b", null, pool.name), topRight),
    renderWeekBar(ctx, pool, division),
    h("span", { class: `b-note b-${outlook.tone}` }, createIcon(doc, outlook.icon), outlook.text),
    pool["began-at"] !== null || shortLines.length > 0
      ? h(
          "span",
          { class: "b-sub" },
          pool["began-at"] !== null && pool["resets-at"] ? `Resets ${formatLongTime(pool["resets-at"])}` : null,
          shortLines.map((line, i) => [pool["began-at"] !== null || i > 0 ? h("br") : null, line]),
        )
      : null,
    pool["has-models"] === false ? h("span", { class: "b-sub b-warning" }, `No models match ${pool.window}`) : null,
    pool["is-new"] ? h("span", { class: "b-sub b-info" }, "New") : firstRun ? null : renderPromotion(ctx, pool),
  );
}

export function renderOtherWindows(h, division) {
  const windows = division["other-windows"] ?? [];
  if (windows.length === 0) return null;
  return renderSection(h, {
    id: "other-windows",
    title: "Other limits",
    children: h(
      "ul",
      { class: "b-list" },
      windows.map((w) =>
        h(
          "li",
          null,
          h("span", { class: "b-grow" }, h("b", null, w.name), w["resets-at"] ? h("span", { class: "b-dim" }, `Resets ${formatLongTime(w["resets-at"])}`) : null),
          h("span", { class: "b-num" }, w.used === null ? "No reading" : `${pct(w.used)} used`),
        ),
      ),
    ),
  });
}

export function renderFirstRun(ctx, { renderDivided, renderAddBudget, renderProjectRow, renderEnvironments }) {
  const { doc, h, state, mutationsDisabled, openAddForm, copyCommand } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const overview = state.overview;
  const division = overview.division;
  const pools = division.pools ?? [];
  const workspaces = overview.workspaces ?? [];
  const joined = workspaces.length > 0;
  const hasBefore = pools.some((p) => p["before-measuring"] > 0);
  const hasOutside =
    pools.some((p) => (p.outside ?? 0) > 0) ||
    (overview.unjoined?.length ?? 0) > 0 ||
    workspaces.some((ws) => (ws["without-thread"]?.length ?? 0) > 0);
  const hasNotDivided = pools.some((p) => p["not-divided"] > 0);

  const projectRows = [];
  for (const ws of workspaces) {
    for (const proj of ws.projects ?? []) {
      projectRows.push(renderProjectRow(ctx, ws, proj, true));
    }
  }

  const extraLine = (label, valueOf, tooltip = null) =>
    h(
      "li",
      null,
      h("span", { class: "b-grow" }, h("b", { title: tooltip }, label)),
      h(
        "span",
        { class: "b-uses" },
        pools.map((pool) => {
          const val = valueOf(pool);
          return h("span", null, createProviderMark(doc, pool.provider, 14), val !== null && val > 0 ? pct(val) : "–");
        }),
      ),
      h("span", { class: "b-gap" }),
    );

  return h(
    "div",
    { class: "b-first" },
    h("p", { class: "b-lead" }, "No budgets"),
    joined && state.addForm?.effect
      ? renderDivided(ctx, { baseDivision: division, displayDivision: state.addForm.effect.division, freshBudgetId: state.addForm.effect.budget, disableEditing: true })
      : null,
    state.addForm && !state.addForm.key.startsWith("project:") ? renderAddBudget(ctx) : null,
    pools.length > 0
      ? h("div", { class: "b-pools", style: `--cols:${Math.max(1, pools.length)}` }, pools.map((p) => renderPoolHead(ctx, p, division, true)))
      : null,
    renderOtherWindows(h, division),
    joined
      ? [
          renderSection(h, {
            id: "sofar",
            title: "This week so far",
            action: btn({
              kind: "b-primary",
              iconName: "plus",
              text: "Add budget",
              focusId: "add-budget-btn",
              disabled: mutationsDisabled() || state.addForm?.key === "new",
              onclick: () => openAddForm({ key: "new", first: true }),
            }),
            children: h(
              "ul",
              { class: "b-list b-projects" },
              projectRows,
              hasBefore ? extraLine("Before measuring", (p) => p["before-measuring"]) : null,
              hasOutside
                ? extraLine(
                    "Used elsewhere",
                    (p) => {
                      const unjoinedSum = (overview.unjoined ?? []).reduce((n, u) => n + (u.used.find((x) => x.pool === p.id)?.used ?? 0), 0);
                      const terminalSum = workspaces.reduce((n, ws) => n + (ws["without-thread"]?.find((x) => x.pool === p.id)?.used ?? 0), 0);
                      return round1((p.outside ?? 0) + unjoinedSum + terminalSum);
                    },
                    "Outside your environments",
                  )
                : null,
              hasNotDivided ? extraLine("Not divided yet", (p) => p["not-divided"]) : null,
            ),
          }),
          renderEnvironments(ctx, true),
        ]
      : renderSection(h, {
          id: "join",
          title: "No environment has joined",
          children: h(
            "div",
            { class: "b-join" },
            h("p", null, "Run in each environment:"),
            renderCopyCommand(doc, h, {
              text: overview["join-command"],
              copyId: "join-cmd",
              copied: state.copiedKey === "join-cmd",
              onCopy: copyCommand,
            }),
          ),
        }),
  );
}

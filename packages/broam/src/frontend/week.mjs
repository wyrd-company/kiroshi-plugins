// Providers' week headers (progress, forecast, reserve, short windows, promotions) and first-run view.
import { isFeatureHidden } from "./constants.mjs";
import { controlIdentityKey, createIcon, createProviderMark, patchChildren, patchWhenChanged, renderCopyCommand, renderSection, reuseButton, syncInputValue, syncSelectOptions } from "./dom.mjs";
import { formatClockTime, formatDate, formatDurationUntil, formatLongTime, formatShortTime, pct, round1 } from "./format.mjs";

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
  const { h, reuseNode, state } = ctx;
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

  const sig = `${summary}\0${reserveShare}\0${reserveLeft}\0${pool["not-divided"]}\0${pool["resets-at"]}\0${state.overview.at}`;
  return reuseNode(
    `pool-week:${pool.id}`,
    () => h("div", { class: "b-week", role: "img", tabindex: "0" }),
    (el) => {
      const aria = `${pool.name}: ${summary}`;
      if (el.getAttribute("aria-label") !== aria) el.setAttribute("aria-label", aria);
      if (el._sig !== sig) {
        el._sig = sig;
        patchChildren(el, [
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
        ]);
      }
    },
  );
}

export function renderPromotion(ctx, pool) {
  const { doc, h, root, reuseNode, state, features, canSendChange, getPress, hasOpenPress, startPress, mutationsDisabled, setPendingFocus, render, runAction } = ctx;
  if (isFeatureHidden("promotions", features)) return null;
  const promo = state.promoForm?.poolId === pool.id ? state.promoForm : null;
  const promoScope = `promo:${pool.id}`;
  const promoPress = getPress(promoScope);
  const promoBusy = promoPress?.stage === "saving" || promoPress?.stage === "checking";
  if (!promo) {
    return reuseButton(doc, h, reuseNode, `promo-btn-${pool.id}`, {
      className: "b-link",
      disabled: mutationsDisabled(),
      text: pool.promotion ? `${pool.promotion.factor}× until ${formatDate(pool.promotion.until)}` : "Add promotion",
      onclick: () => {
        state.promoForm = {
          poolId: pool.id,
          factor: String(pool.promotion?.factor ?? 2),
          untilDate: pool.promotion?.until ? pool.promotion.until.slice(0, 10) : defaultPromotionUntilIso(),
          error: null,
        };
        setPendingFocus(`promo-factor-${pool.id}`);
        render();
      },
    });
  }

  const factorNum = Number(promo.factor);
  const untilIso = promo.untilDate ? `${promo.untilDate}T00:00:00Z` : "";
  const promoValid = Number.isFinite(factorNum) && factorNum > 1 && !Number.isNaN(Date.parse(untilIso));
  const savePayload =
    promoValid && canSendChange() && !promoPress
      ? { pool: pool.id, promotion: { factor: factorNum, until: untilIso } }
      : { disabled: true, pool: pool.id, factor: promo.factor, until: promo.untilDate };
  const saveKey = controlIdentityKey("promo-save", savePayload);

  const savePromo = async (event) => {
    event.preventDefault();
    if (!canSendChange() || hasOpenPress(promoScope)) return;
    const submitPayload = event.submitter?._payload ?? (promoValid ? { pool: pool.id, promotion: { factor: factorNum, until: untilIso } } : null);
    if (!submitPayload) {
      promo.error = "Enter a multiplier above 1 and an end date.";
      render();
      return;
    }
    promo.error = null;
    const label = `${pool.name}: ${submitPayload.promotion.factor}× until ${formatDate(submitPayload.promotion.until)}`;
    await startPress({
      scopeKey: promoScope,
      action: "promotion.save",
      payload: submitPayload,
      label,
      summary: label,
      okFocus: () => [`promo-btn-${pool.id}`],
      onRefused: (refused) => {
        if (state.promoForm === promo) promo.error = refused.message;
      },
      onLocalError: (message) => {
        if (state.promoForm === promo) promo.error = message;
      },
    });
  };

  const factorSelect = reuseNode(
    `promo-factor-${pool.id}`,
    () => {
      const el = h("select", { class: "b-input", "data-focus": `promo-factor-${pool.id}`, "aria-label": `${pool.name}’s limit multiplier` });
      el.addEventListener("change", (e) => el._onChange?.(e));
      return el;
    },
    (el) => {
      syncSelectOptions(
        h,
        el,
        [
          ["1.5", "1.5× limit"],
          ["2", "2× limit"],
          ["3", "3× limit"],
        ],
        promo.factor,
      );
      el._onChange = (e) => {
        promo.factor = e.currentTarget.value;
        render();
      };
    },
  );

  const untilInput = reuseNode(
    `promo-until-${pool.id}`,
    () => {
      const el = h("input", { type: "date", class: "b-input", "data-focus": `promo-until-${pool.id}`, "aria-label": "Until date" });
      el.addEventListener("input", (e) => el._onInput?.(e));
      return el;
    },
    (el) => {
      syncInputValue(root, el, promo.untilDate);
      el._onInput = (e) => {
        promo.untilDate = e.currentTarget.value;
        render();
      };
    },
  );

  const inlineRow = reuseNode(`promo-inline:${pool.id}`, () => h("div", { class: "b-inline" }, factorSelect, h("span", null, "until"), untilInput));
  patchChildren(inlineRow, [factorSelect, inlineRow.children[1], untilInput]);

  const saveBtn = reuseButton(doc, h, reuseNode, saveKey, {
    type: "submit",
    className: "b-btn b-primary",
    attrs: { "data-action": "promo-save" },
    disabled: !canSendChange() || Boolean(promoPress),
    payload: promoValid ? { pool: pool.id, promotion: { factor: factorNum, until: untilIso } } : null,
    iconName: promoBusy ? "loader-circle" : null,
    iconCls: promoBusy ? "spin" : "",
    text: promoPress?.stage === "checking" ? "Checking…" : promoPress?.stage === "saving" ? "Saving…" : "Save",
  });

  const cancelBtn = reuseButton(doc, h, reuseNode, `promo-cancel:${pool.id}`, {
    className: "b-btn b-ghost",
    focusId: null,
    disabled: promoBusy,
    text: "Cancel",
    onclick: () => {
      state.promoForm = null;
      setPendingFocus(`promo-btn-${pool.id}`);
      render();
    },
  });

  let removeBtn = null;
  if (pool.promotion) {
    const rmPayload = { pool: pool.id };
    removeBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("promo-remove", rmPayload), {
      className: "b-btn b-ghost b-danger",
      attrs: { "data-action": "promo-remove" },
      disabled: !canSendChange() || Boolean(promoPress),
      text: "Remove",
      onclick: () => {
        if (!canSendChange()) return;
        state.promoForm = null;
        void runAction({
          key: `promo-rm-${pool.id}`,
          action: "promotion.remove",
          payload: rmPayload,
          summary: `${pool.name}: promotion removed`,
        });
      },
    });
  }

  const acts = reuseNode(`promo-acts:${pool.id}`, () => h("div", { class: "b-acts" }));
  patchChildren(acts, [saveBtn, cancelBtn, removeBtn]);

  const form = reuseNode(
    `promo-form:${pool.id}`,
    () => {
      const el = h("form", { class: "b-promo" });
      el.addEventListener("submit", (e) => el._onSubmit?.(e));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Escape") el._onEscape?.();
      });
      return el;
    },
    (el) => {
      el._onSubmit = (e) => void savePromo(e);
      el._onEscape = () => {
        state.promoForm = null;
        setPendingFocus(`promo-btn-${pool.id}`);
        render();
      };
    },
  );
  const errEl = promo.error
    ? reuseNode(`promo-err:${pool.id}`, () => h("span", { class: "b-error", role: "alert" }), (el) => {
        if (el.textContent !== promo.error) el.textContent = promo.error;
      })
    : null;
  patchChildren(form, [inlineRow, errEl, acts]);
  return form;
}

export function renderPoolHead(ctx, pool, division, firstRun) {
  const { doc, h, reuseNode } = ctx;
  const topRightText = pool.used === null ? "No reading" : `${pool.estimated ? "about " : ""}${pct(pool.used)} used`;
  const outlook = poolOutlook(pool);
  const shortLines = (pool.short ?? []).map((w) => `${w.name} ${w.used === null ? "–" : `${pct(w.used)} used`}`);

  const poolTop = reuseNode(
    `pool-top:${pool.id}`,
    () => {
      const mark = createProviderMark(doc, pool.provider, 16);
      const nameEl = h("b");
      const rightEl = h("span");
      const el = h("div", { class: "b-pool-top" }, mark, nameEl, rightEl);
      el._els = { mark, nameEl, rightEl };
      return el;
    },
    (el) => {
      const { nameEl, rightEl } = el._els;
      if (nameEl.textContent !== pool.name) nameEl.textContent = pool.name;
      const rightCls = pool.used === null ? "b-num b-dim" : "b-num";
      if (rightEl.className !== rightCls) rightEl.className = rightCls;
      if (rightEl.textContent !== topRightText) rightEl.textContent = topRightText;
    },
  );

  const noteEl = reuseNode(
    `pool-note:${pool.id}`,
    () => h("span"),
    (el) => {
      const sig = `${outlook.tone}\0${outlook.icon}\0${outlook.text}`;
      if (el._sig !== sig) {
        el._sig = sig;
        el.className = `b-note b-${outlook.tone}`;
        patchChildren(el, [createIcon(doc, outlook.icon), doc.createTextNode(outlook.text)]);
      }
    },
  );

  let subEl = null;
  if (pool["began-at"] !== null || shortLines.length > 0) {
    const subSig = `${pool["began-at"]}\0${pool["resets-at"]}\0${shortLines.join("\n")}`;
    subEl = reuseNode(
      `pool-sub:${pool.id}`,
      () => h("span", { class: "b-sub" }),
      (el) => {
        if (el._sig !== subSig) {
          el._sig = subSig;
          patchChildren(el, [
            pool["began-at"] !== null && pool["resets-at"] ? doc.createTextNode(`Resets ${formatLongTime(pool["resets-at"])}`) : null,
            ...shortLines.flatMap((line, i) => [pool["began-at"] !== null || i > 0 ? h("br") : null, doc.createTextNode(line)]),
          ]);
        }
      },
    );
  }

  const noModelsEl =
    pool["has-models"] === false
      ? reuseNode(`pool-nomodels:${pool.id}`, () => h("span", { class: "b-sub b-warning" }), (el) => {
          const text = `No models match ${pool.window}`;
          if (el.textContent !== text) el.textContent = text;
        })
      : null;

  const tailEl = pool["is-new"]
    ? reuseNode(`pool-new:${pool.id}`, () => h("span", { class: "b-sub b-info" }, "New"))
    : firstRun
      ? null
      : renderPromotion(ctx, pool);

  const head = reuseNode(`pool-head:${pool.id}`, () => h("div", { class: "b-pool" }));
  patchChildren(head, [poolTop, renderWeekBar(ctx, pool, division), noteEl, subEl, noModelsEl, tailEl]);
  return head;
}

export function renderOtherWindows(h, division, reuseNode) {
  const windows = division["other-windows"] ?? [];
  if (windows.length === 0) return null;
  const list = patchWhenChanged(
    reuseNode("other-windows-list", () => h("ul", { class: "b-list" })),
    JSON.stringify(windows),
    () =>
      windows.map((w) =>
        h(
          "li",
          null,
          h("span", { class: "b-grow" }, h("b", null, w.name), w["resets-at"] ? h("span", { class: "b-dim" }, `Resets ${formatLongTime(w["resets-at"])}`) : null),
          h("span", { class: "b-num" }, w.used === null ? "No reading" : `${pct(w.used)} used`),
        ),
      ),
  );
  return renderSection(h, {
    id: "other-windows",
    title: "Other limits",
    reuseNode,
    children: list,
  });
}

export function renderFirstRun(ctx, { renderDivided, renderAddBudget, renderProjectRow, renderEnvironments }) {
  const { doc, h, reuseNode, state, mutationsDisabled, openAddForm, copyCommand } = ctx;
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

  const extraLine = (key, label, valueOf, tooltip = null) =>
    reuseNode(`first-extra:${key}`, () => h("li"), (el) => {
      const vals = pools.map((pool) => {
        const val = valueOf(pool);
        return [pool.id, pool.provider, val !== null && val > 0 ? pct(val) : "–"];
      });
      const sig = `${label}\0${tooltip ?? ""}\0${JSON.stringify(vals)}`;
      if (el._sig !== sig) {
        el._sig = sig;
        patchChildren(el, [
          h("span", { class: "b-grow" }, h("b", { title: tooltip }, label)),
          h(
            "span",
            { class: "b-uses" },
            vals.map(([, provider, text]) => h("span", null, createProviderMark(doc, provider, 14), text)),
          ),
          h("span", { class: "b-gap" }),
        ]);
      }
    });

  const lead = reuseNode("first-run-lead", () => h("p", { class: "b-lead" }, "No budgets"));
  const poolsWrap =
    pools.length > 0
      ? reuseNode(
          "first-run-pools",
          () => h("div", { class: "b-pools" }),
          (el) => {
            el.setAttribute("style", `--cols:${Math.max(1, pools.length)}`);
            patchChildren(el, pools.map((p) => renderPoolHead(ctx, p, division, true)));
          },
        )
      : null;

  let bodyNodes;
  if (joined) {
    const projectsUl = reuseNode("first-run-projects", () => h("ul", { class: "b-list b-projects" }));
    patchChildren(projectsUl, [
      ...projectRows,
      hasBefore ? extraLine("before", "Before measuring", (p) => p["before-measuring"]) : null,
      hasOutside
        ? extraLine(
            "outside",
            "Used elsewhere",
            (p) => {
              const unjoinedSum = (overview.unjoined ?? []).reduce((n, u) => n + (u.used.find((x) => x.pool === p.id)?.used ?? 0), 0);
              const terminalSum = workspaces.reduce((n, ws) => n + (ws["without-thread"]?.find((x) => x.pool === p.id)?.used ?? 0), 0);
              return round1((p.outside ?? 0) + unjoinedSum + terminalSum);
            },
            "Outside your environments",
          )
        : null,
      hasNotDivided ? extraLine("not-divided", "Not divided yet", (p) => p["not-divided"]) : null,
    ]);
    const addBtn = reuseButton(doc, h, reuseNode, "add-budget-btn", {
      className: "b-btn b-primary",
      iconName: "plus",
      text: "Add budget",
      disabled: mutationsDisabled() || state.addForm?.key === "new",
      onclick: () => openAddForm({ key: "new", first: true }),
    });
    bodyNodes = [
      renderSection(h, {
        id: "sofar",
        title: "This week so far",
        reuseNode,
        action: addBtn,
        children: projectsUl,
      }),
      renderEnvironments(ctx, true),
    ];
  } else {
    const joinBox = reuseNode("first-run-join", () => h("div", { class: "b-join" }, h("p", null, "Run in each environment:")));
    patchChildren(joinBox, [
      joinBox.firstChild,
      renderCopyCommand(doc, h, {
        text: overview["join-command"],
        copyId: "join-cmd",
        copied: state.copiedKey === "join-cmd",
        onCopy: copyCommand,
        reuseNode,
      }),
    ]);
    bodyNodes = [
      renderSection(h, {
        id: "join",
        title: "No environment has joined",
        reuseNode,
        children: joinBox,
      }),
    ];
  }

  const wrap = reuseNode("first-run", () => h("div", { class: "b-first" }));
  patchChildren(wrap, [
    lead,
    joined && state.addForm?.effect
      ? renderDivided(ctx, { baseDivision: division, displayDivision: state.addForm.effect.division, freshBudgetId: state.addForm.effect.budget, disableEditing: true })
      : null,
    state.addForm && !state.addForm.key.startsWith("project:") ? renderAddBudget(ctx) : null,
    poolsWrap,
    renderOtherWindows(h, division, reuseNode),
    ...bodyNodes,
  ]);
  return wrap;
}

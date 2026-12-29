// Table and phone cards of budgets, provider cells, mini bars, expanded budget details
// (epic course, lending switch, loan breakdown, held list for budget), reserve, and used elsewhere.
import { renderShareControl } from "./bar.mjs";
import { controlIdentityKey, createIcon, createProviderMark, patchChildren, patchWhenChanged, reuseButton } from "./dom.mjs";
import { andList, describeCovers, formatReopens, formatShortDay, formatShortTime, pct, poolNameById, round1, targetKey, workTypeLabel } from "./format.mjs";
import { renderAddBudget, renderEditBudget, renderSays } from "./forms.mjs";
import { renderHeldList } from "./lists.mjs";
import { describeState } from "./status.mjs";

export function renderMini(h, { used, share, forecast, line, borrowed }) {
  const widthPct = (value) => (share > 0 ? Math.min(100, (100 * value) / share) : value > 0 ? 100 : 0);
  return h(
    "span",
    { class: "b-mini" },
    forecast !== null && forecast !== undefined ? h("i", { class: "b-mini-f", style: `inline-size:${widthPct(forecast)}%` }) : null,
    h("i", { style: `inline-size:${widthPct(used)}%` }),
    line !== null && line !== undefined && share > 0
      ? h("b", { style: `inset-inline-start:clamp(1px, ${Math.min(100, (100 * line) / share)}%, calc(100% - 1px))` })
      : null,
    borrowed > 0 && share > 0 ? h("u", { style: `inline-size:max(5px, ${(100 * borrowed) / share}%)` }) : null,
  );
}

export function renderSliceStatus(ctx, slice) {
  const { doc, h, getEnforcementMode } = ctx;
  if (!slice) return null;
  const { badge } = describeState("budget", slice, getEnforcementMode());
  if (!badge) return null;
  return h("span", { class: `b-state b-${badge.tone}` }, createIcon(doc, badge.icon, badge.iconCls ?? ""), badge.text);
}

export function spokenSlice(slice, mode = "confirmed") {
  return describeState("budget", slice, mode).spoken;
}

function renderCourse(ctx, budget, division) {
  const { doc, h, reuseNode, getEnforcementMode, mutationsDisabled, startTypingShare } = ctx;
  const mode = getEnforcementMode();
  const pools = division.pools ?? [];
  const estimate = budget.estimate;
  const entries = pools.map((pool) => {
    const bp = budget.pools.find((x) => x.pool === pool.id);
    const estPool = estimate?.pools.find((ep) => ep.pool === pool.id) ?? null;
    return { pool, bp, slice: bp?.own, estPool };
  });

  const maxScale =
    Math.max(
      1,
      ...entries.map(({ slice, estPool }) => {
        if (!slice) return 1;
        const heading = estPool ? Math.max(slice.used + estPool["still-needs"], estPool.estimated) : slice.forecast ?? slice.used;
        return Math.max(slice.share, slice.used, Math.min(heading, Math.max(slice.share * 1.5, slice.used)));
      }),
    ) * 1.02;
  const widthOf = (n) => `${Math.min(100, (100 * Math.max(0, n)) / maxScale)}%`;
  const budgetNameById = (id) => division.budgets.find((b) => b.id === id)?.name ?? id;

  const nodes = [];
  if (estimate) {
    const tasksText = estimate.tasks !== null ? `${estimate["finished-tasks"]} of ${estimate.tasks} tasks done` : null;
    const offer = estimate["offers-share"];
    if (tasksText || offer !== null) {
      const offerP = reuseNode(`course-offer:${budget.id}`, () => h("p", { class: "b-inline" }));
      const tasksSpan = tasksText
        ? reuseNode(`course-tasks:${budget.id}`, () => h("span"), (el) => {
            if (el.textContent !== tasksText) el.textContent = tasksText;
          })
        : null;
      const raiseBtn =
        offer !== null
          ? reuseButton(doc, h, reuseNode, `course-raise:${budget.id}`, {
              className: "b-link b-strong",
              focusId: null,
              disabled: mutationsDisabled(),
              text: `Raise to ${pct(offer)}`,
              onclick: () => startTypingShare({ kind: "budget", budget: budget.id }, "row", null, String(offer)),
            })
          : null;
      patchChildren(offerP, [tasksSpan, raiseBtn]);
      nodes.push(offerP);
    }
  }

  for (const { pool, slice, estPool } of entries) {
    if (!slice) continue;
    const nowSummary = (() => {
      if (estPool) {
        const base = slice.used > 0 ? `Needs ${pct(estPool.needs)}` : `Estimate ${pct(estPool.estimated)}`;
        return slice.used > 0 && estPool.estimated !== estPool.needs ? `${base}, estimate ${pct(estPool.estimated)}` : base;
      }
      if (slice.forecast === null) return null;
      if (slice["runs-out-at"]) return `Runs out ${formatShortTime(slice["runs-out-at"])}`;
      if (slice.state === "closed") return null;
      if (slice.leaves !== null && slice.leaves > 0) return `Leaves ${pct(Math.round(slice.leaves))}`;
      return null;
    })();

    const loanParts = [];
    if (slice.loan) {
      if (slice.loan.borrowed > 0) {
        if (slice.loan.from?.length > 0) {
          const fromText = andList(slice.loan.from.map((f) => `${budgetNameById(f.budget)} ${pct(f.lent)}`));
          loanParts.push(`Borrowed ${pct(slice.loan.borrowed)}: ${fromText}`);
        } else {
          loanParts.push(`Borrowed ${pct(slice.loan.borrowed)}`);
        }
      }
      if (slice.loan["open-now"] > 0 || slice.loan["by-the-reset"] > 0) {
        const resetDay = pool["resets-at"] ? formatShortDay(pool["resets-at"]) : "reset";
        loanParts.push(`${pct(slice.loan["open-now"])} open now, about ${pct(slice.loan["by-the-reset"])} by ${resetDay}`);
      }
    }
    if (slice.lent > 0) loanParts.push(`Lent ${pct(slice.lent)}`);
    if (slice["back-from-reserve"] > 0 && slice["runs-out-at"]) {
      loanParts.push(`Reserve covers ${pct(slice["back-from-reserve"])}`);
    }

    const workParts = estPool?.used?.length ? estPool.used : null;
    const forecastExtra = estPool ? estPool["still-needs"] : slice.forecast !== null && slice.forecast > slice.used ? Math.min(slice.forecast, maxScale) - slice.used : 0;

    const estSig = JSON.stringify([pool.provider, pool.name, slice, estPool, maxScale, mode, nowSummary, loanParts]);
    nodes.push(
      patchWhenChanged(reuseNode(`course-est:${budget.id}:${pool.id}`, () => h("div", { class: "b-est" })), estSig, () => [
        h(
          "div",
          { class: "b-est-top" },
          createProviderMark(doc, pool.provider, 16),
          h("b", null, pool.name),
          h("span", { class: "b-num" }, `${round1(slice.used)} of ${pct(slice.share)}`),
          nowSummary ? h("span", { class: "b-dim" }, nowSummary) : null,
          slice.state === "closed" || slice.state === "narrowed" ? renderSliceStatus(ctx, slice) : null,
        ),
        h(
          "div",
          {
            class: "b-est-bar",
            role: "img",
            "aria-label": `${pool.name}: ${spokenSlice(slice, mode)}`,
            title: slice.line !== null ? `Even pace ${pct(slice.line)}` : null,
          },
          h("i", { class: "b-est-track", style: `inline-size:${widthOf(slice.share)}` }),
          workParts
            ? workParts.map((part, idx) =>
                h("i", { class: `b-p${Math.min(idx + 1, 3)}`, style: `inline-size:${widthOf(part.used)}`, title: `${workTypeLabel(part["work-type"])} ${pct(part.used)}` }),
              )
            : h("i", { class: "b-p1", style: `inline-size:${widthOf(slice.used)}` }),
          forecastExtra > 0 ? h("i", { class: "b-p4", style: `inline-size:${widthOf(forecastExtra)}` }) : null,
          slice.line !== null ? h("b", { style: `inset-inline-start:max(1px, ${widthOf(slice.line)})` }) : null,
          h("s", { style: `inset-inline-start:${widthOf(slice.share)}` }),
        ),
        workParts
          ? h(
              "ul",
              { class: "b-key" },
              workParts.map((part, idx) => h("li", null, h("i", { class: `b-p${Math.min(idx + 1, 3)}` }), `${workTypeLabel(part["work-type"])} `, h("b", null, pct(part.used)))),
              estPool["still-needs"] > 0 ? h("li", null, h("i", { class: "b-p4" }), "Still needed ", h("b", null, pct(estPool["still-needs"]))) : null,
            )
          : null,
        loanParts.length > 0 ? h("p", { class: "b-loan" }, loanParts.map((text) => h("span", null, text))) : null,
      ]),
    );
  }
  const courseEl = reuseNode(`course:${budget.id}`, () => h("div", { class: "b-course" }));
  patchChildren(courseEl, nodes);
  return courseEl;
}

function renderLendsSwitch(ctx, budget) {
  const { doc, h, reuseNode, state, hasOpenPress, mutationsDisabled, startPress, revisionForPress } = ctx;
  const busy = hasOpenPress(`lends-${budget.id}`);
  const next = !budget.lends;
  const payload = { revision: revisionForPress({ scope: "division" }), budget: budget.id, lends: next };
  return reuseButton(doc, h, reuseNode, controlIdentityKey("lends", payload), {
    className: "b-switch",
    role: "switch",
    attrs: { "data-action": "lends", "data-budget-id": budget.id },
    ariaChecked: String(Boolean(budget.lends)),
    disabled: mutationsDisabled() || busy,
    createChildren: () => h("i"),
    text: "Lends unused share",
    onclick: () => {
      state.detailError = null;
      void startPress({
        scopeKey: `lends-${budget.id}`,
        action: "lending.save",
        payload,
        label: `${budget.name}: ${next ? "lends unused share" : "keeps its share"}`,
        summary: `${budget.name}: ${next ? "lends unused share" : "keeps its share"}`,
        onRefused: (refused) => {
          state.detailError = { budgetId: budget.id, message: refused.message };
        },
        onLocalError: (message) => {
          state.detailError = { budgetId: budget.id, message };
        },
      });
    },
  });
}

function renderDetail(ctx, budget, division) {
  const { doc, h, reuseNode, state, getEnforcementMode, mutationsDisabled, openEditForm } = ctx;
  const overview = state.overview;
  if (state.editForm?.budgetId === budget.id) {
    return renderEditBudget(ctx, budget, division);
  }

  const mode = getEnforcementMode();
  const parent = budget.product ? division.budgets.find((b) => b.id === budget.product) : null;
  const coversWords = describeCovers(budget.covers, overview);
  const narrowedPools =
    mode === "confirmed"
      ? division.pools.filter((p) => budget.pools.find((bp) => bp.pool === p.id)?.own?.state === "narrowed")
      : [];
  const hasEpics = division.budgets.some((b) => b.product === budget.id);
  const held = mode === "not-applied" ? [] : (overview["held-threads"] ?? []).filter((t) => t.budget === budget.id);

  const editBtn = reuseButton(doc, h, reuseNode, `edit-btn-${budget.id}`, {
    disabled: mutationsDisabled(),
    iconName: "pencil",
    text: "Edit budget",
    onclick: () => openEditForm(budget),
  });

  const acts = reuseNode(`detail-acts:${budget.id}`, () => h("div", { class: "b-acts" }));
  patchChildren(acts, [renderLendsSwitch(ctx, budget), editBtn]);

  const top = reuseNode(`detail-top:${budget.id}`, () => h("div", { class: "b-detail-top" }, h("p", { class: "b-dim" })));
  const dimP = top.firstChild;
  const descText = `${parent ? `In ${parent.name}. ` : ""}${coversWords ? `Covers ${coversWords}` : ""}`;
  if (dimP.textContent !== descText) dimP.textContent = descText;
  patchChildren(top, [dimP, acts]);

  const heldWrap = held.length > 0 ? reuseNode(`detail-held:${budget.id}`, () => h("div", null, h("h3", null, "Held"))) : null;
  if (heldWrap) patchChildren(heldWrap, [heldWrap.firstChild, renderHeldList(ctx, held, `budget:${budget.id}`)]);

  const narrowedEl =
    narrowedPools.length > 0
      ? reuseNode(`detail-narrowed:${budget.id}`, () => h("p", { class: "b-line b-warning" }, createIcon(doc, "gauge"), h("span")), (el) => {
          const text = `${andList(narrowedPools.map((p) => p.name))}: furthest ahead of its line, automation one at a time`;
          if (el.children[1].textContent !== text) el.children[1].textContent = text;
        })
      : null;
  const errEl =
    state.detailError?.budgetId === budget.id
      ? reuseNode(`detail-err:${budget.id}`, () => h("p", { class: "b-error", role: "alert" }), (el) => {
          if (el.textContent !== state.detailError.message) el.textContent = state.detailError.message;
        })
      : null;
  const detail = reuseNode(`detail:${budget.id}`, () => h("div", { class: "b-detail" }));
  patchChildren(detail, [top, narrowedEl, errEl, !hasEpics ? renderCourse(ctx, budget, division) : null, heldWrap]);
  return detail;
}

export function renderProjectRow(ctx, ws, project, firstRun) {
  const { doc, h, reuseNode, state, mutationsDisabled, openAddForm } = ctx;
  const key = `project:${ws.id}/${project.id}`;
  const li = reuseNode(`proj-row:${ws.id}/${project.id}`, () => h("li"));
  if (state.addForm?.key === key) {
    li.className = "b-adding";
    patchChildren(li, [renderAddBudget(ctx)]);
    return li;
  }
  li.className = "";
  const pools = state.overview.division.pools;
  const usedOn = (poolId) => project.used.find((u) => u.pool === poolId)?.used ?? 0;
  const growEl = reuseNode(`proj-grow:${ws.id}/${project.id}`, () => h("span", { class: "b-grow" }, h("b"), h("span", { class: "b-dim" })), (el) => {
    if (el.children[0].textContent !== project.name) el.children[0].textContent = project.name;
    const onText = `on ${ws.name}`;
    if (el.children[1].textContent !== onText) el.children[1].textContent = onText;
  });
  const usesSig = JSON.stringify(pools.map((p) => [p.id, p.provider, usedOn(p.id)]));
  const usesEl = reuseNode(`proj-uses:${ws.id}/${project.id}`, () => h("span", { class: "b-uses" }), (el) => {
    if (el._sig !== usesSig) {
      el._sig = usesSig;
      patchChildren(
        el,
        pools.map((pool) => h("span", null, createProviderMark(doc, pool.provider, 14), usedOn(pool.id) > 0 ? pct(usedOn(pool.id)) : "–")),
      );
    }
  });
  const addBtn = reuseButton(doc, h, reuseNode, `add-proj-${ws.id}-${project.id}`, {
    text: "Add budget",
    disabled: mutationsDisabled(),
    ariaLabel: `Add a budget for ${project.name}`,
    onclick: () =>
      openAddForm({
        key,
        name: project.name,
        covers: [{ kind: "project", workspace: ws.id, project: project.id }],
        first: firstRun,
      }),
  });
  patchChildren(li, [growEl, usesEl, addBtn]);
  return li;
}

function renderLoose(ctx, unassignedBudget) {
  const { h, reuseNode, state } = ctx;
  const workspaces = state.overview?.workspaces ?? [];
  const looseProjects = [];
  for (const ws of workspaces) {
    if (ws["covered-by"]) continue;
    for (const proj of ws.projects ?? []) {
      if (!proj["covered-by"]) looseProjects.push({ ws, proj });
    }
  }
  const top = reuseNode("detail-top:unassigned", () => h("div", { class: "b-detail-top" }, h("span")));
  patchChildren(top, [top.firstChild, renderLendsSwitch(ctx, unassignedBudget)]);
  const errEl =
    state.detailError?.budgetId === unassignedBudget.id
      ? reuseNode("detail-err:unassigned", () => h("p", { class: "b-error", role: "alert" }), (el) => {
          if (el.textContent !== state.detailError.message) el.textContent = state.detailError.message;
        })
      : null;
  const box = reuseNode("detail:unassigned", () => h("div", { class: "b-detail b-loose" }));
  patchChildren(box, [top, errEl]);
  let listNode;
  if (looseProjects.length > 0) {
    listNode = reuseNode("loose-projects", () => h("ul", { class: "b-list b-projects b-nest" }));
    patchChildren(listNode, looseProjects.map(({ ws, proj }) => renderProjectRow(ctx, ws, proj, false)));
  } else {
    listNode = reuseNode("loose-projects-empty", () => h("p", { class: "b-empty b-nest" }, "No uncovered projects"));
  }
  return [box, listNode];
}

function renderBudgetCell(ctx, { budget, pool, bp, slice, editable, wholeRow = false }) {
  const { doc, h, root, reuseNode, state, getEnforcementMode, mutationsDisabled, startTypingShare, setDraftEntry, saveDraft, clearDraft } = ctx;
  const mode = getEnforcementMode();
  const target = { kind: "budget", budget: budget.id };
  const key = targetKey(target);
  const isTyping = state.draft?.typing?.at === "row" && state.draft.typing.key === key && state.draft.typing.poolId === pool.id;
  const rowShare = budget.share;
  const cellShare = wholeRow ? bp.share : slice.share;
  const cellUsed = wholeRow ? bp.used : slice.used;
  const differs = editable && bp.differs;
  const showOf = cellShare !== rowShare || isTyping;

  const cellSig = JSON.stringify([cellUsed, cellShare, showOf, isTyping, wholeRow ? bp.forecast : slice.forecast, wholeRow ? null : slice.line, wholeRow ? 0 : slice.loan?.borrowed ?? 0, wholeRow ? null : slice.state, wholeRow ? null : slice["reopens-at"], mode, differs]);
  const buildVisuals = () => [
    renderMini(h, {
      used: cellUsed,
      share: cellShare,
      forecast: wholeRow ? bp.forecast : slice.forecast,
      line: wholeRow ? null : slice.line,
      borrowed: wholeRow ? 0 : slice.loan?.borrowed ?? 0,
    }),
    wholeRow ? null : renderSliceStatus(ctx, slice),
    differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null,
  ];
  const buildNumberLine = () =>
    h("span", { class: "b-num" }, pct(cellUsed), showOf ? h("span", { class: "b-dim" }, ` of ${isTyping ? "" : pct(cellShare)}`) : null);

  if (isTyping) {
    const numEl = patchWhenChanged(reuseNode(`cell-typing-num:${key}:${pool.id}`, () => h("span", { class: "b-num" })), `${cellUsed}\0${showOf}`, () => [
      doc.createTextNode(pct(cellUsed)),
      showOf ? h("span", { class: "b-dim" }, " of ") : null,
    ]);
    const inlineWrap = reuseNode(`cell-inline:${key}:${pool.id}`, () => h("span", { class: "b-inline" }));
    patchChildren(inlineWrap, [
      numEl,
      renderShareControl({
        doc,
        h,
        root,
        reuseNode,
        focusId: `cell-share-${key}-${pool.id}`,
        name: budget.name,
        label: `${budget.name}’s share of ${pool.name}, in percent`,
        value: cellShare,
        text: state.draft.typing?.key === key && state.draft.typing.text !== undefined ? state.draft.typing.text : state.draft.entries.get(key)?.text,
        typing: true,
        bad: state.draft.parseErrors.has(key) || (state.draft.refusal?.limit?.target && targetKey(state.draft.refusal.limit.target) === key),
        onText: (t) => setDraftEntry(target, t, pool.id),
        onSave: () => void saveDraft(),
        onCancel: clearDraft,
      }),
    ]);
    const cellEl = reuseNode(`cell-typing:${key}:${pool.id}`, () => h("div", { class: "b-cell b-still b-typing" }));
    if (cellEl._metaSig !== cellSig) {
      cellEl._metaSig = cellSig;
      cellEl._metaNodes = buildVisuals();
    }
    patchChildren(cellEl, [inlineWrap, ...cellEl._metaNodes]);
    return cellEl;
  }

  if (!editable) {
    return patchWhenChanged(reuseNode(`cell-still:${budget.id}:${pool.id}`, () => h("div", { class: "b-cell b-still" })), cellSig, () => [buildNumberLine(), ...buildVisuals()]);
  }

  const cellKey = `cell-${key}-${pool.id}`;
  return reuseButton(doc, h, reuseNode, cellKey, {
    className: "b-cell",
    disabled: mutationsDisabled(),
    ariaLabel: `${budget.name} on ${pool.name}: ${spokenSlice(slice, mode)}. Change for ${pool.name} only`,
    onclick: () => startTypingShare(target, "row", pool.id),
    update: (btn) => patchWhenChanged(btn, cellSig, () => [buildNumberLine(), ...buildVisuals(), createIcon(doc, "pencil", "b-pen")]),
  });
}

export function renderRows(ctx, { baseDivision, displayDivision }) {
  const { doc, h, root, reuseNode, state, getEnforcementMode, mutationsDisabled, startTypingShare, setDraftEntry, saveDraft, clearDraft, closeEditForm, render } = ctx;
  const pools = displayDivision.pools ?? [];
  const cols = pools.length + 2;
  const mode = getEnforcementMode();
  const countCls = mode === "unknown" ? "b-count b-muted" : "b-count";
  const heldCount = (id) => (state.loading || mode === "not-applied" ? 0 : (state.overview["held-threads"] ?? []).filter((t) => t.budget === id).length);
  const out = [];

  const emitRow = ({ id, name, target = null, sub = false, dim = false, shareValue = null, twist = false, keeps = false, count = 0, title = null, renderCell, detailNode = null }) => {
    const key = target ? targetKey(target) : null;
    const typing = key && state.draft?.typing?.at === "row" && state.draft.typing.key === key ? state.draft.typing : null;
    const open = state.openedBudgetId === id;

    const labelNode = twist
      ? reuseButton(doc, h, reuseNode, `twist-${id}`, {
          className: "b-name b-twist",
          ariaExpanded: String(open),
          iconName: open ? "chevron-down" : "chevron-right",
          text: name,
          onclick: () => {
            state.openedBudgetId = open ? null : id;
            state.detailError = null;
            if (state.editForm) closeEditForm();
            else render();
          },
        })
      : reuseNode(`row-plain:${id}`, () => h("span", { class: "b-plain" }), (el) => {
          if (el.textContent !== name) el.textContent = name;
          if (title) {
            if (el.getAttribute("title") !== title) el.setAttribute("title", title);
          } else if (el.hasAttribute("title")) {
            el.removeAttribute("title");
          }
        });

    const shareNode =
      shareValue === null
        ? null
        : state.loading
          ? h("i", { class: "b-skel", style: "inline-size:36px" })
          : target
            ? renderShareControl({
                doc,
                h,
                root,
                reuseNode,
                focusId: `row-share-${key}`,
                name,
                value: shareValue,
                text: state.draft?.typing?.key === key && state.draft.typing.text !== undefined ? state.draft.typing.text : state.draft?.entries.get(key)?.text,
                typing: Boolean(typing && typing.poolId === null),
                disabled: mutationsDisabled(),
                bad: Boolean(state.draft?.parseErrors.has(key) || (state.draft?.refusal?.limit?.target && targetKey(state.draft.refusal.limit.target) === key)),
                onType: () => startTypingShare(target, "row", null),
                onText: (t) => setDraftEntry(target, t, null),
                onSave: () => void saveDraft(),
                onCancel: clearDraft,
              })
            : reuseNode(`row-share-still:${id}`, () => h("span", { class: "d-num d-still" }), (el) => {
                const t = pct(shareValue);
                if (el.textContent !== t) el.textContent = t;
              });

    const keepsTag = keeps ? reuseNode(`row-keeps:${id}`, () => h("span", { class: "b-tag" }, "Keeps")) : null;
    const countTag =
      count > 0
        ? reuseNode(`row-count:${id}`, () => h("span"), (el) => {
            if (el.className !== countCls) el.className = countCls;
            const text = `${count} held`;
            if (el.textContent !== text) el.textContent = text;
          })
        : null;

    const saysNode = typing
      ? renderSays(ctx, {
          baseDivision,
          target,
          hint: typing.poolId
            ? `${poolNameById(baseDivision, typing.poolId)} only. Elsewhere ${
                target.kind === "reserve"
                  ? pct(baseDivision.reserve.share)
                  : pct(baseDivision.budgets.find((b) => b.id === target.budget)?.share ?? 0)
              }`
            : null,
        })
      : null;

    const cls = `${sub ? "b-sub-row" : ""}${dim ? " b-dim" : ""}`.trim();

    if (state.narrow) {
      const topEl = reuseNode(`c-top:${id}`, () => h("div", { class: "c-top" }));
      const endEl = reuseNode(`c-end:${id}`, () => h("span", { class: "b-end" }));
      patchChildren(endEl, [shareNode]);
      patchChildren(topEl, [labelNode, keepsTag, countTag, endEl]);

      const usesEl = reuseNode(`c-uses:${id}`, () => h("div", { class: "c-uses" }));
      const useChildren = [];
      for (const pool of pools) {
        const useRow = reuseNode(`c-use:${id}:${pool.id}`, () => h("div", { class: "c-use" }, createProviderMark(doc, pool.provider, 14)));
        patchChildren(useRow, [useRow.firstChild, renderCell(pool)]);
        useChildren.push(useRow);
        if (typing?.poolId === pool.id && saysNode) useChildren.push(saysNode);
      }
      patchChildren(usesEl, useChildren);

      const li = reuseNode(
        `narrow-row:${id}`,
        () => h("li", { id: `row-${id}` }),
        (el) => {
          el.className = `c-row ${cls}`.trim();
        },
      );
      patchChildren(li, [topEl, typing && !typing.poolId ? saysNode : null, usesEl, detailNode]);
      out.push(li);
    } else {
      const thEl = reuseNode(
        `row-th:${id}`,
        () => h("th", { scope: "row" }),
        (el) => {
          if (cls) el.className = cls;
          else el.removeAttribute("class");
        },
      );
      patchChildren(thEl, [labelNode, keepsTag, countTag]);

      const shareTd = reuseNode(`row-share-td:${id}`, () => h("td", { class: "b-share-cell" }));
      patchChildren(shareTd, [shareNode]);

      const poolTds = pools.map((pool) => {
        const td = reuseNode(`row-pool-td:${id}:${pool.id}`, () => h("td"));
        patchChildren(td, [renderCell(pool)]);
        return td;
      });

      const tr = reuseNode(
        `row:${id}`,
        () => h("tr", { id: `row-${id}` }),
        (el) => {
          if (open || typing) el.className = "b-opened";
          else el.removeAttribute("class");
        },
      );
      patchChildren(tr, [thEl, shareTd, ...poolTds]);
      out.push(tr);

      if (saysNode) {
        const saysTd = reuseNode(
          `row-under-says-td:${id}`,
          () => h("td"),
          (el) => el.setAttribute("colspan", String(cols)),
        );
        patchChildren(saysTd, [saysNode]);
        const saysTr = reuseNode(`row-under-says:${id}`, () => h("tr", { class: "b-under" }));
        patchChildren(saysTr, [saysTd]);
        out.push(saysTr);
      }
      if (detailNode) {
        const detTd = reuseNode(
          `row-under-detail-td:${id}`,
          () => h("td"),
          (el) => el.setAttribute("colspan", String(cols)),
        );
        patchChildren(detTd, [detailNode]);
        const detTr = reuseNode(`row-under-detail:${id}`, () => h("tr", { class: "b-under" }));
        patchChildren(detTr, [detTd]);
        out.push(detTr);
      }
    }
  };

  const budgets = displayDivision.budgets;
  for (const b of budgets) {
    if (b.id === "unassigned" || b.product !== null) continue;
    const epics = budgets.filter((e) => e.product === b.id);
    const hasEpics = epics.length > 0;
    emitRow({
      id: b.id,
      name: b.name,
      target: { kind: "budget", budget: b.id },
      shareValue: b.share,
      twist: true,
      keeps: !b.lends,
      count: hasEpics ? 0 : heldCount(b.id),
      renderCell: (pool) => {
        const bp = b.pools.find((x) => x.pool === pool.id);
        return bp ? renderBudgetCell(ctx, { budget: b, pool, bp, slice: bp.own, editable: true, wholeRow: hasEpics }) : null;
      },
      detailNode: state.openedBudgetId === b.id ? renderDetail(ctx, b, displayDivision) : null,
    });

    for (const epic of epics) {
      emitRow({
        id: epic.id,
        name: epic.name,
        target: { kind: "budget", budget: epic.id },
        sub: true,
        shareValue: epic.share,
        twist: true,
        keeps: !epic.lends,
        count: heldCount(epic.id),
        renderCell: (pool) => {
          const bp = epic.pools.find((x) => x.pool === pool.id);
          return bp ? renderBudgetCell(ctx, { budget: epic, pool, bp, slice: bp.own, editable: true }) : null;
        },
        detailNode: state.openedBudgetId === epic.id ? renderDetail(ctx, epic, displayDivision) : null,
      });
    }

    if (hasEpics) {
      emitRow({
        id: `${b.id}-rest`,
        name: "Everything else",
        sub: true,
        dim: true,
        shareValue: b["share-beside-epics"],
        count: heldCount(b.id),
        renderCell: (pool) => {
          const bp = b.pools.find((x) => x.pool === pool.id);
          return bp
            ? renderBudgetCell(ctx, {
                budget: { ...b, share: b["share-beside-epics"] },
                pool,
                bp: { ...bp, share: bp.own.share, differs: false },
                slice: bp.own,
                editable: false,
              })
            : null;
        },
      });
    }
  }

  const unassigned = budgets.find((b) => b.id === "unassigned");
  if (unassigned) {
    emitRow({
      id: "unassigned",
      name: unassigned.name,
      shareValue: unassigned.share,
      twist: true,
      keeps: !unassigned.lends,
      count: heldCount("unassigned"),
      renderCell: (pool) => {
        const bp = unassigned.pools.find((x) => x.pool === pool.id);
        return bp ? renderBudgetCell(ctx, { budget: unassigned, pool, bp, slice: bp.own, editable: false }) : null;
      },
      detailNode: state.openedBudgetId === "unassigned" ? renderLoose(ctx, unassigned) : null,
    });
  }

  // Reserve row
  const reserve = displayDivision.reserve;
  emitRow({
    id: "reserve",
    name: "Reserve",
    target: { kind: "reserve" },
    shareValue: reserve.share,
    renderCell: (pool) => {
      const rp = reserve.pools.find((x) => x.pool === pool.id);
      if (!rp) return null;
      const isTyping = state.draft?.typing?.at === "row" && state.draft.typing.key === "reserve" && state.draft.typing.poolId === pool.id;
      if (isTyping) {
        const cellEl = reuseNode(`cell-typing:reserve:${pool.id}`, () => h("div", { class: "b-cell b-still b-typing" }));
        patchChildren(cellEl, [
          renderShareControl({
            doc,
            h,
            root,
            reuseNode,
            focusId: `cell-share-reserve-${pool.id}`,
            name: "Reserve",
            label: `Reserve on ${pool.name}, in percent`,
            value: rp.share,
            text: state.draft.typing?.key === "reserve" && state.draft.typing.text !== undefined ? state.draft.typing.text : state.draft.entries.get("reserve")?.text,
            typing: true,
            bad: state.draft.parseErrors.has("reserve") || state.draft.refusal?.limit?.target?.kind === "reserve",
            onText: (t) => setDraftEntry({ kind: "reserve" }, t, pool.id),
            onSave: () => void saveDraft(),
            onCancel: clearDraft,
          }),
        ]);
        return cellEl;
      }
      const cellKey = `cell-reserve-${pool.id}`;
      const resSig = JSON.stringify([rp.left, rp.share, rp.differs]);
      return reuseButton(doc, h, reuseNode, cellKey, {
        className: "b-cell",
        disabled: mutationsDisabled(),
        ariaLabel: `Reserve on ${pool.name}: ${rp.left !== null ? `${pct(rp.left)} left of ${pct(rp.share)}` : pct(rp.share)}. Change for ${pool.name} only`,
        onclick: () => startTypingShare({ kind: "reserve" }, "row", pool.id),
        update: (btn) =>
          patchWhenChanged(btn, resSig, () => [
            h("span", { class: "b-num" }, rp.left !== null ? [pct(rp.left), " ", h("span", { class: "b-dim" }, "left")] : pct(rp.share)),
            rp.differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null,
            createIcon(doc, "pencil", "b-pen"),
          ]),
      });
    },
  });

  // Used elsewhere / before measuring / not divided (emitRow already adds the provider mark on phone)
  const hasOutsideRow =
    !state.narrow ||
    pools.some((p) => (p.outside ?? 0) > 0 || (p["before-measuring"] ?? 0) > 0 || (p["not-divided"] ?? 0) > 0);
  if (hasOutsideRow) {
    emitRow({
      id: "outside",
      name: "Used elsewhere",
      dim: true,
      title: "Outside your environments",
      renderCell: (pool) =>
        patchWhenChanged(
          reuseNode(`cell-outside:${pool.id}`, () => h("div", { class: "b-cell b-still" })),
          JSON.stringify([pool.outside, pool["before-measuring"], pool["not-divided"]]),
          () => [
            h("span", { class: "b-num b-dim" }, pool.outside === null ? "Not known yet" : pct(pool.outside)),
            pool["before-measuring"] > 0 ? h("span", { class: "b-sub" }, `Before measuring ${pct(pool["before-measuring"])}`) : null,
            pool["not-divided"] > 0 ? h("span", { class: "b-sub" }, `Not divided yet ${pct(pool["not-divided"])}`) : null,
          ],
        ),
    });
  }

  return out;
}

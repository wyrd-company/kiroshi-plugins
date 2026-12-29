// Budget page controller (`sidebar-page` contribution for `wyrd.broam`).
// Holds top-level overview, share-draft, action, and undo state, and composes the focused section modules:
// banners.mjs, week.mjs, forms.mjs, budgets.mjs, limits.mjs, lists.mjs, and environments.mjs.
import { broamStore, callBroam, submitChange } from "./api.mjs";
import { renderBanners, renderLoadingSkeleton, renderToast } from "./banners.mjs";
import { renderProjectRow, renderRows } from "./budgets.mjs";
import { captureFocus, createButton, createElements, createRoot, focusByKey, renderSection, restoreFocus } from "./dom.mjs";
import { renderEnvironments } from "./environments.mjs";
import { andList, formatLongTime, newChangeId, parsePercentInput, pct, poolNameById, targetKey, targetName } from "./format.mjs";
import { createFormsController, renderAddBudget, renderDivided } from "./forms.mjs";
import { createLimitsController, renderLimits } from "./limits.mjs";
import { renderHeldNow, renderModels, renderOverrides, renderPeople, renderReady, renderResets } from "./lists.mjs";
import { STYLES } from "./styles.mjs";
import { renderFirstRun, renderOtherWindows, renderPoolHead } from "./week.mjs";

const NARROW_BREAKPOINT = 720;
const REFRESH_INTERVAL_MS = 30_000;
const TOAST_MS = 8_000;

export function mountBudgetPage({ element, host, signal, features = null }) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const root = createRoot(element, STYLES);
  const h = createElements(doc);
  const shell = h("div", { class: "broam" });
  root.append(shell);

  broamStore.syncSession(host);

  const measureWidth = () =>
    shell.getBoundingClientRect?.().width ||
    element.getBoundingClientRect?.().width ||
    element.parentElement?.getBoundingClientRect?.().width ||
    win?.innerWidth ||
    1280;

  const state = {
    overview: broamStore.overview,
    loading: broamStore.overview === null,
    transport: null,
    narrow: measureWidth() <= NARROW_BREAKPOINT,
    selectedPoolId: null,
    drag: null,
    draft: null,
    openedBudgetId: null,
    editForm: null,
    addForm: null,
    capEdit: null,
    promoForm: null,
    readyForm: null,
    pendingAction: null,
    toast: null,
    copiedKey: null,
  };

  let overviewController = null;
  let previewController = null;
  let previewTimer = null;
  let toastTimer = null;
  let copyTimer = null;
  let refreshInterval = null;
  let pendingFocusKey = null;

  const isUnreachable = () => state.transport?.kind === "unreachable";
  const budgetsNotApplied = () => isUnreachable() || Boolean(state.overview?.["xolotl-silent-since"]);
  const mutationsDisabled = () =>
    state.loading || Boolean(state.transport) || state.pendingAction?.stage === "saving" || state.pendingAction?.stage === "checking";

  const clearTimer = (id) => {
    if (id !== null) clearTimeout(id);
    return null;
  };

  function clearToast() {
    toastTimer = clearTimer(toastTimer);
    state.toast = null;
  }

  function showToast({ text, undoChangeId = null, undoUntil = null, isError = false }) {
    toastTimer = clearTimer(toastTimer);
    state.toast = { text, undoChangeId, undoUntil, isError, busy: false, pendingUndoId: null };
    if (!isError) {
      const remaining = undoUntil ? Math.max(TOAST_MS, Math.min(60_000, Date.parse(undoUntil) - Date.now())) : TOAST_MS;
      toastTimer = setTimeout(() => {
        if (state.toast && !state.toast.busy) {
          state.toast = null;
          render();
        }
      }, remaining);
    }
    render();
  }

  function isUndoStillValid(toast) {
    if (!toast?.undoChangeId || !toast.undoUntil) return false;
    const until = Date.parse(toast.undoUntil);
    return Number.isFinite(until) && until > Date.now();
  }

  function copyCommand(text, copyId) {
    win?.navigator?.clipboard?.writeText?.(text).catch(() => {});
    state.copiedKey = copyId;
    copyTimer = clearTimer(copyTimer);
    copyTimer = setTimeout(() => {
      state.copiedKey = null;
      render();
    }, 1500);
    render();
  }

  async function loadOverview({ silent = false } = {}) {
    broamStore.syncSession(host);
    overviewController?.abort();
    const controller = new AbortController();
    overviewController = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    if (!silent && !state.overview) {
      state.loading = true;
      render();
    }
    const answer = await callBroam(host, "overview", {}, { signal: combined });
    if (signal?.aborted || controller.signal.aborted) return;

    state.loading = false;
    if (answer.ok) {
      state.overview = answer.result;
      state.transport = null;
      broamStore.setOverview(answer.result);
      if (state.selectedPoolId && !answer.result.division.pools.some((p) => p.id === state.selectedPoolId)) {
        state.selectedPoolId = null;
      }
      if (state.openedBudgetId && !answer.result.division.budgets.some((b) => b.id === state.openedBudgetId)) {
        state.openedBudgetId = null;
        state.editForm = null;
      }
    } else if (answer.kind === "refused") {
      state.transport = { kind: "refused", code: answer.refused.code, message: answer.refused.message };
    } else if (answer.kind !== "cancelled") {
      state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  function ensureDraft(poolId) {
    if (!state.draft || state.draft.poolId !== poolId) {
      previewController?.abort();
      previewTimer = clearTimer(previewTimer);
      state.draft = {
        poolId,
        entries: new Map(),
        typing: null,
        previewing: false,
        effect: null,
        refusal: null,
        parseErrors: new Map(),
        savingStage: null,
        pendingChangeId: null,
        saveError: null,
      };
    }
    return state.draft;
  }

  function clearDraft() {
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    state.draft = null;
    state.drag = null;
    render();
  }

  function buildShareChanges(draft) {
    const changes = [];
    const parseErrors = new Map();
    for (const [key, entry] of draft.entries.entries()) {
      if (entry.clear) {
        changes.push({ target: entry.target, pool: draft.poolId, share: null });
        continue;
      }
      const parsed = parsePercentInput(entry.text);
      if (!parsed.ok) parseErrors.set(key, parsed.message);
      else changes.push({ target: entry.target, pool: draft.poolId, share: parsed.value });
    }
    return { changes, parseErrors };
  }

  function scheduleDraftPreview(immediate = false) {
    const draft = state.draft;
    if (!draft) return;
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    draft.saveError = null;
    draft.pendingChangeId = null;
    // Clear stale preview immediately so bar and table always show all of a preview or none of it.
    draft.effect = null;

    const { changes, parseErrors } = buildShareChanges(draft);
    draft.parseErrors = parseErrors;
    if (changes.length === 0 || parseErrors.size > 0) {
      draft.previewing = false;
      draft.refusal = null;
      render();
      return;
    }

    const run = async () => {
      const controller = new AbortController();
      previewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      draft.previewing = true;
      draft.refusal = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes }, { signal: combined });
      if (signal?.aborted || controller.signal.aborted || state.draft !== draft) return;
      draft.previewing = false;
      if (answer.ok) {
        draft.effect = answer.result;
        draft.refusal = null;
        state.transport = null;
      } else if (answer.kind === "refused") {
        draft.effect = null;
        draft.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        draft.effect = null;
        draft.saveError = answer.message;
        if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
      }
      render();
    };

    if (immediate) void run();
    else {
      draft.previewing = true;
      render();
      previewTimer = setTimeout(() => void run(), 120);
    }
  }

  function setDraftEntry(target, text, poolId, { immediate = false, clear = false } = {}) {
    const draft = ensureDraft(poolId);
    draft.entries.set(targetKey(target), { target, text, clear });
    scheduleDraftPreview(immediate);
  }

  function startTypingShare(target, at, poolId, initialText) {
    const draft = ensureDraft(poolId);
    const key = targetKey(target);
    draft.typing = { key, target, at, poolId };
    if (initialText !== undefined) {
      draft.entries.set(key, { target, text: String(initialText), clear: false });
      scheduleDraftPreview(true);
    } else {
      render();
    }
    const focusPrefix = at === "bar" ? `bar-share-${key}` : poolId ? `cell-share-${key}-${poolId}` : `row-share-${key}`;
    pendingFocusKey = `${focusPrefix}-input`;
    render();
  }

  async function saveDraft(explicitChanges = null, summaryText = null) {
    const draft = state.draft;
    if (!draft && !explicitChanges) return;
    if (draft?.savingStage) return;

    const changes = explicitChanges ?? buildShareChanges(draft).changes;
    if (!explicitChanges && (changes.length === 0 || draft.parseErrors.size > 0 || draft.refusal || draft.previewing)) return;

    const activeDraft = draft ?? ensureDraft(state.selectedPoolId);
    const division = activeDraft.effect?.division ?? state.overview?.division;
    const poolId = activeDraft.poolId;
    const changeId = activeDraft.pendingChangeId ?? newChangeId(win);
    activeDraft.pendingChangeId = changeId;
    activeDraft.saveError = null;
    activeDraft.savingStage = "saving";
    clearToast();
    render();

    const answer = await submitChange(host, "shares.save", { changes }, {
      changeId,
      signal,
      win,
      onStage: (stage) => {
        if (state.draft === activeDraft) {
          activeDraft.savingStage = stage;
          render();
        }
      },
    });
    if (signal?.aborted) return;

    if (answer.ok) {
      const label =
        summaryText ??
        `${andList(changes.map((c) => `${targetName(division, c.target)} ${c.share === null ? "reset" : pct(c.share)}`))}${poolId ? ` on ${poolNameById(division, poolId)}` : ""}`;
      state.draft = null;
      state.transport = null;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: label, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      return;
    }

    activeDraft.savingStage = null;
    if (answer.kind === "refused") {
      activeDraft.refusal = answer.refused;
      activeDraft.pendingChangeId = null;
      await loadOverview({ silent: true });
    } else if (answer.kind !== "cancelled") {
      activeDraft.saveError = answer.message;
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  async function runAction({ key, action, payload, summary, afterSuccess, existingChangeId = null }) {
    if (state.pendingAction?.stage === "saving" || state.pendingAction?.stage === "checking") return;
    const changeId = existingChangeId ?? newChangeId(win);
    state.pendingAction = { key, stage: "saving", changeId, action, payload, summary, error: null };
    clearToast();
    render();

    const answer = await submitChange(host, action, payload, {
      changeId,
      signal,
      win,
      onStage: (stage) => {
        if (state.pendingAction?.key === key) {
          state.pendingAction.stage = stage;
          render();
        }
      },
    });
    if (signal?.aborted) return;

    if (answer.ok) {
      state.pendingAction = null;
      state.transport = null;
      const toastText = typeof summary === "function" ? summary(answer.result) : summary;
      afterSuccess?.(answer.result);
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: toastText, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] ?? null });
      return;
    }

    if (answer.kind === "refused") {
      state.pendingAction = null;
      await loadOverview({ silent: true });
      showToast({ text: answer.refused.message, isError: true });
    } else if (answer.kind !== "cancelled") {
      state.pendingAction = { key, stage: "failed", changeId, action, payload, summary, error: answer.message };
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
      render();
    }
  }

  async function runUndo() {
    const toast = state.toast;
    if (!toast || toast.busy || !isUndoStillValid(toast)) return;
    const changeId = toast.pendingUndoId ?? newChangeId(win);
    toast.pendingUndoId = changeId;
    toast.busy = true;
    render();

    const answer = await submitChange(host, "change.undo", { undo: toast.undoChangeId }, { changeId, signal, win });
    if (signal?.aborted) return;

    if (answer.ok) {
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: "Undone." });
      return;
    }
    toast.busy = false;
    if (answer.kind === "refused") showToast({ text: answer.refused.message, isError: true });
    else if (answer.kind !== "cancelled") showToast({ text: answer.message, isError: true });
  }

  const setPendingFocus = (key) => {
    pendingFocusKey = key;
  };

  const forms = createFormsController({ host, signal, win, state, clearDraft, clearToast, setPendingFocus, loadOverview, showToast, render });
  const limits = createLimitsController({ host, signal, win, state, clearToast, setPendingFocus, loadOverview, showToast, render });

  const ctx = {
    doc,
    win,
    root,
    h,
    host,
    signal,
    state,
    features,
    isUnreachable,
    budgetsNotApplied,
    mutationsDisabled,
    isUndoStillValid,
    setPendingFocus,
    render,
    loadOverview,
    showToast,
    dismissToast: () => {
      state.toast = null;
      render();
    },
    clearPendingAction: () => {
      state.pendingAction = null;
      render();
    },
    copyCommand,
    setDraftEntry,
    startTypingShare,
    saveDraft,
    clearDraft,
    ...forms,
    ...limits,
    runAction,
    runUndo,
  };

  function render() {
    const savedFocus = pendingFocusKey ? { key: pendingFocusKey, byId: false, start: null, end: null } : captureFocus(root);
    pendingFocusKey = null;

    const overview = state.overview;
    const children = [...renderBanners(ctx)];

    if (state.loading && !overview) {
      children.push(...renderLoadingSkeleton(h));
    } else if (overview) {
      const baseDivision = overview.division;
      const displayDivision = state.addForm?.effect?.division ?? state.draft?.effect?.division ?? baseDivision;
      const pools = displayDivision.pools ?? [];
      const firstRun = !overview["limits-set"] && baseDivision.budgets.every((b) => b.id === "unassigned");

      if (firstRun) {
        children.push(renderFirstRun(ctx, { renderDivided, renderAddBudget, renderProjectRow, renderEnvironments }));
      } else {
        const addBtn = createButton(doc, h, {
          kind: "b-primary b-end",
          iconName: "plus",
          text: "Add budget",
          focusId: "add-budget-btn",
          disabled: mutationsDisabled() || state.addForm?.key === "new",
          onclick: () => forms.openAddForm({ key: "new", first: false }),
        });

        children.push(
          renderDivided(ctx, {
            baseDivision,
            displayDivision,
            freshBudgetId: state.addForm?.effect?.budget ?? null,
            action: addBtn,
          }),
        );
        if (state.addForm && !state.addForm.key.startsWith("project:")) {
          children.push(renderAddBudget(ctx));
        }

        const timeLabel = formatLongTime(overview.at);

        if (state.narrow) {
          children.push(
            pools.length > 0
              ? h("div", { class: "b-pools", style: `--cols:${Math.max(1, pools.length)}` }, pools.map((p) => renderPoolHead(ctx, p, displayDivision, false)))
              : null,
            renderSection(h, {
              id: "budgets-list",
              title: "Budgets",
              action: h("span", { class: "b-dim" }, timeLabel),
              children: h("ul", { class: "c-rows" }, renderRows(ctx, { baseDivision, displayDivision })),
            }),
            renderLimits(ctx, displayDivision),
          );
        } else {
          children.push(
            h(
              "table",
              { class: "b-table" },
              h("colgroup", null, h("col", { style: "inline-size:21%" }), h("col", { style: "inline-size:88px" }), pools.map(() => h("col"))),
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("td", { class: "b-corner" }, h("span", null, timeLabel)),
                  h("th", { scope: "col", class: "b-share-head" }, "Share"),
                  pools.map((p) => h("th", { scope: "col" }, renderPoolHead(ctx, p, displayDivision, false))),
                ),
              ),
              h("tbody", null, renderRows(ctx, { baseDivision, displayDivision })),
              renderLimits(ctx, displayDivision),
            ),
          );
        }

        children.push(renderOtherWindows(h, displayDivision));
        const leftCol = [renderHeldNow(ctx), renderReady(ctx)].filter(Boolean);
        const rightCol = [renderResets(ctx), renderOverrides(ctx), renderPeople(ctx), renderEnvironments(ctx, false), renderModels(ctx)].filter(Boolean);
        children.push(
          h(
            "div",
            { class: "b-more" },
            leftCol.length > 0 ? h("div", null, leftCol) : null,
            rightCol.length > 0 ? h("div", null, rightCol) : null,
          ),
        );
      }
    }

    const toastNode = renderToast(ctx);
    if (toastNode) children.push(toastNode);

    shell.replaceChildren(...children.flat().filter(Boolean));
    restoreFocus(root, savedFocus);
  }

  let resizeObserver = null;
  if (win && typeof win.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (!width) return;
      const nextNarrow = width <= NARROW_BREAKPOINT;
      if (nextNarrow !== state.narrow) {
        state.narrow = nextNarrow;
        render();
      }
    });
    resizeObserver.observe(shell);
  }

  refreshInterval = setInterval(() => {
    if (signal?.aborted) return;
    if (state.draft || state.addForm || state.editForm || state.capEdit || state.promoForm || state.pendingAction) return;
    void loadOverview({ silent: true });
  }, REFRESH_INTERVAL_MS);

  const dispose = () => {
    overviewController?.abort();
    previewController?.abort();
    forms.dispose();
    limits.dispose();
    previewTimer = clearTimer(previewTimer);
    toastTimer = clearTimer(toastTimer);
    copyTimer = clearTimer(copyTimer);
    if (refreshInterval !== null) {
      clearInterval(refreshInterval);
      refreshInterval = null;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
  };
  signal?.addEventListener("abort", dispose, { once: true });

  render();
  void loadOverview();

  return {
    update: () => {
      if (state.transport) void loadOverview();
    },
    focus: () => {
      if (!focusByKey(root, "add-budget-btn", "open-settings-btn", "retry-overview-btn")) {
        shell.querySelector("button, input, select, [tabindex='0']")?.focus();
      }
    },
    dispose,
  };
}

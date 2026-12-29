// Budget page controller (`sidebar-page` contribution for `wyrd.broam`).
// Holds top-level overview, share-draft, action, and undo state, and composes the focused section modules:
// banners.mjs, week.mjs, forms.mjs, budgets.mjs, limits.mjs, lists.mjs, and environments.mjs.
import { broamStore, callBroam } from "./api.mjs";
import { renderBanners, renderLoadingSkeleton, renderToast } from "./banners.mjs";
import { renderProjectRow, renderRows } from "./budgets.mjs";
import { captureFocus, createButton, createElements, createRoot, focusByKey, renderSection, restoreFocus } from "./dom.mjs";
import { renderEnvironments } from "./environments.mjs";
import { andList, formatLongTime, parsePercentInput, payloadSignature, pct, poolNameById, targetKey, targetName } from "./format.mjs";
import { createFormsController, renderAddBudget, renderDivided } from "./forms.mjs";
import { createLimitsController, renderLimits } from "./limits.mjs";
import { renderHeldNow, renderModels, renderOverrides, renderPeople, renderReady, renderResets } from "./lists.mjs";
import { enforcementMode } from "./status.mjs";
import { STYLES } from "./styles.mjs";
import { renderFirstRun, renderOtherWindows, renderPoolHead } from "./week.mjs";

const NARROW_BREAKPOINT = 720;
const REFRESH_INTERVAL_MS = 30_000;
const TOAST_MS = 8_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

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
    toast: null,
    copiedKey: null,
  };

  let overviewController = null;
  let previewController = null;
  let previewTimer = null;
  let toastTimer = null;
  let copyTimer = null;
  let refreshInterval = null;
  let pendingFocusKeys = [];
  let cancelActiveDragFn = null;
  let lastShareReturnFocus = null;
  let lastActionReturnFocus = null;

  const registerActiveDrag = (cancelFn) => {
    if (cancelFn && cancelActiveDragFn && cancelActiveDragFn !== cancelFn) {
      const prev = cancelActiveDragFn;
      cancelActiveDragFn = null;
      prev();
    }
    cancelActiveDragFn = cancelFn;
  };

  const cancelActiveDrag = () => {
    if (cancelActiveDragFn) {
      const fn = cancelActiveDragFn;
      cancelActiveDragFn = null;
      fn();
    }
  };

  const getPresses = () => broamStore.getPresses(host);
  const getPress = (scopeKey) => broamStore.getPress(scopeKey, host);
  const hasOpenPress = (scopeKey) => broamStore.hasOpenPress(scopeKey, host);
  const getEnforcementMode = () => enforcementMode(state);
  const isUnreachable = () => state.transport?.kind === "unreachable";
  const isPageVisible = () => doc.visibilityState !== "hidden";
  const mutationsDisabled = () =>
    state.loading ||
    Boolean(state.transport) ||
    getPresses().some((p) => p.stage === "saving" || p.stage === "checking");

  const clearTimer = (id) => {
    if (id !== null) clearTimeout(id);
    return null;
  };

  function scheduleUntil(deadlineMs, fn) {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      fn();
      return null;
    }
    if (remaining > MAX_TIMEOUT_MS) {
      return setTimeout(() => {
        toastTimer = scheduleUntil(deadlineMs, fn);
      }, MAX_TIMEOUT_MS);
    }
    return setTimeout(fn, remaining);
  }

  function clearToast() {
    toastTimer = clearTimer(toastTimer);
    state.toast = null;
  }

  function isUndoStillValid(toast) {
    if (!toast?.undoChangeId || !toast.undoUntil) return false;
    const until = Date.parse(toast.undoUntil);
    return Number.isFinite(until) && until > Date.now();
  }

  function showToast({ text, undoChangeId = null, undoUntil = null, isError = false }) {
    toastTimer = clearTimer(toastTimer);
    const untilMs = undoUntil ? Date.parse(undoUntil) : NaN;
    const validUndo = !isError && Boolean(undoChangeId) && Number.isFinite(untilMs) && untilMs > Date.now();
    state.toast = {
      text,
      undoChangeId: validUndo ? undoChangeId : null,
      undoUntil: validUndo ? undoUntil : null,
      isError,
    };
    if (!isError) {
      if (validUndo) {
        toastTimer = scheduleUntil(untilMs, () => {
          const activeUndo = state.toast?.undoChangeId ? getPress(`undo:${state.toast.undoChangeId}`) : null;
          if (!activeUndo) {
            state.toast = null;
            render();
          }
        });
      } else {
        toastTimer = setTimeout(() => {
          state.toast = null;
          render();
        }, TOAST_MS);
      }
    }
    render();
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
      if (state.openedBudgetId && !state.editForm && !answer.result.division.budgets.some((b) => b.id === state.openedBudgetId)) {
        state.openedBudgetId = null;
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
        previewedKey: null,
        previewError: null,
        refusal: null,
        parseErrors: new Map(),
        saveError: null,
      };
    }
    return state.draft;
  }

  function shareControlFocusKey(target, at, poolId) {
    const key = targetKey(target);
    if (at === "bar") return `bar-share-${key}`;
    if (poolId) return target.kind === "reserve" ? `cell-reserve-${poolId}` : `cell-${key}-${poolId}`;
    return `row-share-${key}`;
  }

  function clearDraft({ restoreReturnFocus = true } = {}) {
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    cancelActiveDrag();
    const returnKey = lastShareReturnFocus;
    lastShareReturnFocus = null;
    state.draft = null;
    state.drag = null;
    if (restoreReturnFocus && returnKey) setPendingFocus(returnKey, "add-budget-btn");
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
    draft.previewError = null;
    draft.previewedKey = null;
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

    const sig = payloadSignature({ changes });
    const run = async () => {
      const controller = new AbortController();
      previewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      draft.previewing = true;
      draft.refusal = null;
      draft.previewError = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes }, { signal: combined });
      if (signal?.aborted || controller.signal.aborted || state.draft !== draft) return;
      draft.previewing = false;
      if (answer.ok) {
        draft.effect = answer.result;
        draft.previewedKey = sig;
        draft.previewError = null;
        draft.refusal = null;
        state.transport = null;
      } else if (answer.kind === "refused") {
        draft.effect = null;
        draft.previewedKey = null;
        draft.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        draft.effect = null;
        draft.previewedKey = null;
        draft.previewError = answer.message;
        if (answer.kind === "unreachable") {
          state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
        }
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

  function canSaveDraft(draft = state.draft) {
    if (!draft || hasOpenPress("shares") || draft.previewing || draft.refusal || draft.parseErrors.size > 0 || !draft.effect) return false;
    const { changes, parseErrors } = buildShareChanges(draft);
    if (changes.length === 0 || parseErrors.size > 0) return false;
    return draft.previewedKey === payloadSignature({ changes });
  }

  function previewShareResets(targets, poolId) {
    const draft = ensureDraft(poolId);
    for (const target of targets) {
      draft.entries.set(targetKey(target), { target, text: "", clear: true });
    }
    scheduleDraftPreview(true);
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
    lastShareReturnFocus = shareControlFocusKey(target, at, poolId);
    if (initialText !== undefined) {
      draft.entries.set(key, { target, text: String(initialText), clear: false });
      scheduleDraftPreview(true);
    } else {
      render();
    }
    const focusPrefix = at === "bar" ? `bar-share-${key}` : poolId ? `cell-share-${key}-${poolId}` : `row-share-${key}`;
    setPendingFocus(`${focusPrefix}-input`);
    render();
  }

  function applyPressCleanup(press) {
    if (press.scopeKey === "shares") {
      state.draft = null;
      return;
    }
    if (press.scopeKey === "budget.add") {
      state.addForm = null;
      return;
    }
    if (press.scopeKey.startsWith("budget.edit:")) {
      const budgetId = press.scopeKey.slice("budget.edit:".length);
      if (
        state.editForm?.budgetId === budgetId &&
        state.editForm.name.trim() === press.payload.name &&
        JSON.stringify(state.editForm.covers) === JSON.stringify(press.payload.covers)
      ) {
        state.editForm = null;
      }
      return;
    }
    if (press.scopeKey.startsWith("cap:") && state.capEdit) {
      const wt = press.scopeKey.slice("cap:".length);
      if (limits.resolvedCapWorkType(state.capEdit) === wt) state.capEdit = null;
      return;
    }
    if (press.scopeKey.startsWith("promo:")) {
      const poolId = press.scopeKey.slice("promo:".length);
      if (state.promoForm?.poolId === poolId) state.promoForm = null;
    }
  }

  async function settlePressOutcome(answer, { onOk, onRefused, onLocalError } = {}) {
    if (signal?.aborted || answer.kind === "session_changed" || answer.kind === "blocked" || answer.kind === "missing") return answer;
    const press = answer.press;

    if (answer.ok) {
      state.transport = null;
      applyPressCleanup(press);
      onOk?.(answer.result, press);
      const toastText = typeof press.summary === "function" ? press.summary(answer.result) : press.summary;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      const undoUntil = press.isUndo ? null : (answer.result?.["undo-until"] ?? null);
      const hasUndo = Boolean(!press.isUndo && undoUntil && Number.isFinite(Date.parse(undoUntil)) && Date.parse(undoUntil) > Date.now());
      if (hasUndo) {
        setPendingFocus("toast-undo", ...pendingFocusKeys, lastActionReturnFocus, "add-budget-btn");
      } else if (pendingFocusKeys.length === 0) {
        setPendingFocus(lastActionReturnFocus, "add-budget-btn");
      }
      showToast({
        text: toastText,
        undoChangeId: press.isUndo ? null : answer.changeId,
        undoUntil,
      });
      return answer;
    }

    if (answer.kind === "refused") {
      await loadOverview({ silent: true });
      if (onRefused) {
        onRefused(answer.refused, press);
        render();
      } else {
        showToast({ text: answer.refused.message, isError: true });
      }
      return answer;
    }

    if (answer.kind === "payload_too_large") {
      if (onLocalError) {
        onLocalError(answer.message, press);
        render();
      } else {
        showToast({ text: answer.message, isError: true });
      }
      return answer;
    }

    if (answer.kind === "unreachable") {
      state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
    return answer;
  }

  async function startPress({ scopeKey, action, payload, label, summary, isUndo = false, undoTargetId = null, onOk, onRefused, onLocalError }) {
    if (hasOpenPress(scopeKey)) return { ok: false, kind: "blocked" };
    clearToast();
    const answer = await broamStore.startPress({
      host,
      scopeKey,
      action,
      payload,
      label,
      summary,
      win,
      signal,
      isUndo,
      undoTargetId,
    });
    return settlePressOutcome(answer, { onOk, onRefused, onLocalError });
  }

  async function retryPress(scopeKey) {
    clearToast();
    const answer = await broamStore.retryPress(scopeKey, host, { signal });
    return settlePressOutcome(answer, {
      onRefused: (refused, press) => {
        if (press.scopeKey === "shares" && state.draft) state.draft.refusal = refused;
        else if (press.scopeKey === "budget.add" && state.addForm) state.addForm.refusal = refused;
        else if (press.scopeKey.startsWith("budget.edit:") && state.editForm) state.editForm.error = refused.message;
        else if (press.scopeKey.startsWith("cap:") && state.capEdit) state.capEdit.refusal = refused;
        else showToast({ text: refused.message, isError: true });
      },
    });
  }

  async function saveDraft() {
    const draft = state.draft;
    if (!canSaveDraft(draft)) return;

    const { changes } = buildShareChanges(draft);
    const division = draft.effect.division ?? state.overview?.division;
    const poolId = draft.poolId;
    const returnKey = lastShareReturnFocus ?? (changes[0] ? shareControlFocusKey(changes[0].target, "bar", poolId) : "add-budget-btn");
    lastActionReturnFocus = returnKey;
    const label = `${andList(changes.map((c) => `${targetName(division, c.target)} ${c.share === null ? "same as everywhere" : pct(c.share)}`))}${poolId ? ` on ${poolNameById(division, poolId)}` : ""}`;
    draft.saveError = null;

    await startPress({
      scopeKey: "shares",
      action: "shares.save",
      payload: { changes },
      label,
      summary: label,
      onOk: () => {
        lastShareReturnFocus = null;
        setPendingFocus("toast-undo", returnKey, "add-budget-btn");
      },
      onRefused: (refused) => {
        if (state.draft === draft) {
          draft.refusal = refused;
          draft.effect = null;
          draft.previewedKey = null;
          setPendingFocus(refused.limit ? "use-limit-btn" : returnKey, "cancel-shares-btn");
        }
      },
      onLocalError: (message) => {
        if (state.draft === draft) draft.saveError = message;
      },
    });
  }

  async function runAction({ key, action, payload, summary, afterSuccess }) {
    const label = typeof summary === "string" ? summary : action;
    await startPress({
      scopeKey: key,
      action,
      payload,
      label,
      summary,
      onOk: (result) => afterSuccess?.(result),
    });
  }

  async function runUndo() {
    const toast = state.toast;
    if (!toast || !isUndoStillValid(toast)) return;
    const targetId = toast.undoChangeId;
    const scopeKey = `undo:${targetId}`;
    if (hasOpenPress(scopeKey)) return;
    await startPress({
      scopeKey,
      action: "change.undo",
      payload: { undo: targetId },
      label: `Undo ${toast.text}`,
      summary: "Undone.",
      isUndo: true,
      undoTargetId: targetId,
    });
  }

  const setPendingFocus = (...keys) => {
    pendingFocusKeys = keys.flat().filter(Boolean);
  };

  const forms = createFormsController({ host, signal, win, state, clearDraft, getPress, hasOpenPress, startPress, setPendingFocus, render });
  const limits = createLimitsController({ host, signal, win, state, getPress, hasOpenPress, startPress, setPendingFocus, render });

  const ctx = {
    doc,
    win,
    root,
    shell,
    h,
    host,
    signal,
    state,
    features,
    registerActiveDrag,
    getPresses,
    getPress,
    hasOpenPress,
    getEnforcementMode,
    isUnreachable,
    mutationsDisabled,
    isUndoStillValid,
    setPendingFocus,
    render,
    loadOverview,
    showToast,
    dismissToast: () => {
      clearToast();
      render();
    },
    copyCommand,
    setDraftEntry,
    startTypingShare,
    canSaveDraft,
    retryDraftPreview: () => scheduleDraftPreview(true),
    previewShareResets,
    saveDraft,
    clearDraft,
    ...forms,
    ...limits,
    startPress,
    retryPress,
    runAction,
    runUndo,
  };

  function render() {
    if (state.drag && (mutationsDisabled() || Boolean(state.addForm))) {
      cancelActiveDrag();
      state.drag = null;
    }
    const savedFocus = captureFocus(root);
    const explicitFocus = pendingFocusKeys;
    pendingFocusKeys = [];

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
    restoreFocus(root, savedFocus, explicitFocus);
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

  const unsubStore = broamStore.subscribe(signal, (reason) => {
    if (reason === "press" && !signal?.aborted) render();
  });

  const onVisibilityChange = () => {
    if (!signal?.aborted && isPageVisible()) void loadOverview({ silent: true });
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);

  refreshInterval = setInterval(() => {
    if (signal?.aborted || !isPageVisible()) return;
    void loadOverview({ silent: true });
  }, REFRESH_INTERVAL_MS);

  const dispose = () => {
    cancelActiveDrag();
    unsubStore();
    doc.removeEventListener("visibilitychange", onVisibilityChange);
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
  if (isPageVisible()) void loadOverview();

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

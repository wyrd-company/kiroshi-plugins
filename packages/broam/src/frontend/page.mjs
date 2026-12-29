// Budget page controller (`sidebar-page` contribution for `wyrd.broam`).
// Holds top-level overview, share-draft, action, and undo state, and composes the focused section modules:
// banners.mjs, week.mjs, forms.mjs, budgets.mjs, limits.mjs, lists.mjs, and environments.mjs.
import { broamStore, callBroam } from "./api.mjs";
import { renderBanners, renderLoadingSkeleton, renderToasts } from "./banners.mjs";
import { checkActiveDrag } from "./bar.mjs";
import { renderProjectRow, renderRows } from "./budgets.mjs";
import { captureFocus, controlIdentityKey, createElements, createNodeCache, createRoot, focusByKey, patchChildren, renderSection, restoreFocus, reuseButton } from "./dom.mjs";
import { renderEnvironments } from "./environments.mjs";
import { andList, DIVISION_CHANGED_MESSAGE, formatLongTime, isUnchangedShare, parsePercentInput, payloadSignature, pct, poolNameById, rebaseField, sameShareState, shareFieldState, startingShareOf, targetKey, targetName } from "./format.mjs";
import { createFormsController, MAX_REVISION_SYNC, renderAddBudget, renderDivided } from "./forms.mjs";
import { createLimitsController, renderLimits } from "./limits.mjs";
import { renderHeldNow, renderModels, renderOverrides, renderPeople, renderReady, renderResets } from "./lists.mjs";
import { enforcementMode } from "./status.mjs";
import { STYLES } from "./styles.mjs";
import { renderFirstRun, renderOtherWindows, renderPoolHead } from "./week.mjs";

const NARROW_BREAKPOINT = 720;
const REFRESH_INTERVAL_MS = 30_000;
const NOTICE_MS = 8_000;

export function mountBudgetPage({ element, host, signal, features = null }) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const root = createRoot(element, STYLES);
  const h = createElements(doc);
  const shell = h("div", { class: "broam" });
  root.append(shell);
  const nodeCache = createNodeCache(shell);

  const unsubSettings = broamStore.subscribeHost(host, signal);

  const measureWidth = () =>
    shell.getBoundingClientRect?.().width ||
    element.getBoundingClientRect?.().width ||
    element.parentElement?.getBoundingClientRect?.().width ||
    win?.innerWidth ||
    1280;

  const state = {
    overview: null,
    drawnOverviewRevision: null,
    drawnDivisionRevision: null,
    loading: true,
    callerVerified: false,
    transport: null,
    narrow: measureWidth() <= NARROW_BREAKPOINT,
    selectedPoolId: null,
    drag: null,
    keyDrag: null,
    barConflictMessage: null,
    draft: null,
    openedBudgetId: null,
    detailError: null,
    envError: null,
    editForm: null,
    addForm: null,
    capEdit: null,
    promoForm: null,
    readyForm: null,
    notice: null,
    undoExpanded: false,
    copiedKey: null,
  };

  let overviewController = null;
  let previewController = null;
  let previewTimer = null;
  let noticeTimer = null;
  let copyTimer = null;
  let refreshInterval = null;
  let pendingFocusKeys = [];
  let pendingAllowFocusEntry = false;
  let activeDrag = null;
  let lastShareReturnFocus = null;
  let lastActionReturnFocus = null;
  const activePressFocus = new Map();

  const registerActiveDrag = (record, expected = null) => {
    if (record === null) {
      if (expected === null || activeDrag === expected) activeDrag = null;
      return;
    }
    if (activeDrag && activeDrag !== record) {
      const prev = activeDrag;
      activeDrag = null;
      prev.cancel?.();
    }
    activeDrag = record;
  };

  const cancelActiveDrag = () => {
    if (activeDrag) {
      const prev = activeDrag;
      activeDrag = null;
      prev.cancel?.();
    }
  };

  // Tracks the currently held slider key: { targetKey, key, code, canceled }.
  // A repeat belongs only to the gesture its first press began; once ended, repeats do nothing until keyup + a new press.
  let heldSliderKey = null;
  const cancelHeldSliderKey = () => {
    if (heldSliderKey) heldSliderKey.canceled = true;
  };
  const onWindowKeyUp = (e) => {
    if (!heldSliderKey) return;
    if (e.key === heldSliderKey.key || (e.code && e.code === heldSliderKey.code)) {
      heldSliderKey = null;
    }
  };
  const onWindowBlur = () => {
    heldSliderKey = null;
  };
  win?.addEventListener("keyup", onWindowKeyUp, true);
  win?.addEventListener("blur", onWindowBlur);

  const endGestureAndRebaseDraft = (endedDrag, res) => {
    const shareChanged = res.reason === "share-changed";
    if (!state.draft) {
      if (shareChanged) state.barConflictMessage = DIVISION_CHANGED_MESSAGE;
      return;
    }
    const hadEntry = state.draft.entries.delete(endedDrag.key);
    if (state.draft.typing?.key === endedDrag.key) state.draft.typing = null;
    if (shareChanged && (hadEntry || state.draft.entries.size > 0 || state.draft.typing)) {
      state.draft.conflictMessage = DIVISION_CHANGED_MESSAGE;
    }
    if (rebaseShareDraft(state.draft, state.overview)) {
      scheduleDraftPreview(true, { keepConflict: true, resetSync: false });
    } else {
      const hadConflict = shareChanged || Boolean(state.draft.conflictMessage);
      previewController?.abort();
      previewTimer = clearTimer(previewTimer);
      state.draft = null;
      if (hadConflict) state.barConflictMessage = DIVISION_CHANGED_MESSAGE;
    }
  };

  const validateActiveGestures = () => {
    const checkCtx = { sessionId: broamStore.sessionId, overview: state.overview };
    if (activeDrag) {
      const ended = activeDrag;
      const res = checkActiveDrag(ended, checkCtx);
      if (!res.holds) {
        cancelActiveDrag();
        state.drag = null;
        endGestureAndRebaseDraft(ended, res);
      }
    }
    if (state.keyDrag) {
      const ended = state.keyDrag;
      const res = checkActiveDrag(ended, checkCtx);
      if (!res.holds) {
        state.keyDrag = null;
        cancelHeldSliderKey();
        endGestureAndRebaseDraft(ended, res);
      }
    }
  };

  const getPresses = () => (state.callerVerified ? broamStore.getPresses(host, signal).filter((p) => !p.scopeKey.startsWith("thread:")) : []);
  const getPress = (scopeKey) => (state.callerVerified ? broamStore.getPress(scopeKey, host, signal) : null);
  const hasOpenPress = (scopeKey) => (state.callerVerified ? broamStore.hasOpenPress(scopeKey, host, signal) : false);
  const getUndos = () => (state.callerVerified ? broamStore.getUndos(host, signal) : []);
  const getEnforcementMode = () => enforcementMode(state);
  const isUnreachable = () => state.transport?.kind === "unreachable";
  const isPageVisible = () => doc.visibilityState !== "hidden";

  /** Single source of the division revision for every press on the page. */
  function revisionForPress(source = null) {
    if (source && "rowsRevision" in source) {
      return source.rowsRevision;
    }
    if (source?.scope === "division") {
      return state.drawnDivisionRevision;
    }
    return state.drawnOverviewRevision;
  }

  /** Single mutation guard: decides whether a new change may be sent now from what the last overview established. */
  const canSendChange = () =>
    state.callerVerified &&
    !state.loading &&
    Boolean(state.overview) &&
    !state.transport &&
    !getPresses().some((p) => p.stage === "saving" || p.stage === "checking");
  const mutationsDisabled = () => !canSendChange();

  const clearTimer = (id) => {
    if (id !== null) clearTimeout(id);
    return null;
  };

  function clearNotice() {
    noticeTimer = clearTimer(noticeTimer);
    state.notice = null;
  }

  function showNotice({ text, isError = false, renderNow = true }) {
    noticeTimer = clearTimer(noticeTimer);
    state.notice = { text, isError };
    if (!isError) {
      noticeTimer = setTimeout(() => {
        state.notice = null;
        render();
      }, NOTICE_MS);
    }
    if (renderNow) render();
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
    if (signal?.aborted) return;
    broamStore.syncSession(host, signal);
    overviewController?.abort();
    const controller = new AbortController();
    overviewController = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    if (!silent && !state.overview) {
      state.loading = true;
      render();
    }
    const answer = await callBroam(host, "overview", {}, { signal: combined, viewSignal: signal });
    if (signal?.aborted || controller.signal.aborted || answer.kind === "session_changed") return;

    state.loading = false;
    if (answer.ok) {
      const callerSync = broamStore.syncCaller(answer.result.caller, answer.sessionId);
      if (callerSync.changed) return;
      if (!broamStore.setOverview(answer.result, callerSync.sessionId)) return;
      state.callerVerified = true;
      state.overview = answer.result;
      state.transport = null;
      validateActiveGestures();
      if (state.envError && !answer.result.workspaces.some((w) => w.id === state.envError.workspaceId)) {
        state.envError = null;
      }
      if (state.selectedPoolId && !answer.result.division.pools.some((p) => p.id === state.selectedPoolId)) {
        state.selectedPoolId = null;
      }
      if (state.openedBudgetId && !state.editForm && !answer.result.division.budgets.some((b) => b.id === state.openedBudgetId)) {
        state.openedBudgetId = null;
      }
      if (state.editForm && !answer.result.division.budgets.some((b) => b.id === state.editForm.budgetId)) {
        const msg = state.editForm.conflictMessage || "This budget was removed.";
        forms.closeEditForm();
        state.openedBudgetId = null;
        showNotice({ text: msg, isError: true, renderNow: false });
      }
      if (state.draft?.rebasePending) {
        state.draft.rebasePending = false;
        scheduleDraftPreview(true, { keepConflict: true, resetSync: false });
      }
      if (state.addForm?.rebasePending) {
        state.addForm.rebasePending = false;
        forms.scheduleAddPreview(true, { keepConflict: true, resetSync: false });
      } else if (state.addForm) {
        forms.reconcileAddSelectOnOverview(answer.result);
      }
      if (state.editForm?.rebasePending) {
        state.editForm.rebasePending = false;
        forms.scheduleEditPreview(true, { keepConflict: true, resetSync: false });
      }
      if (state.capEdit?.poolId && !answer.result.division.pools.some((p) => p.id === state.capEdit.poolId)) {
        state.capEdit = null;
      }
      if (state.capEdit?.rebasePending) {
        state.capEdit.rebasePending = false;
        limits.scheduleCapPreview(true, { keepConflict: true, resetSync: false });
      } else if (state.capEdit) {
        limits.reconcileCapSelectOnOverview(answer.result);
      }
    } else if (answer.kind === "refused") {
      state.transport = { kind: "refused", code: answer.refused.code, message: answer.refused.message };
      clearPendingRebases(answer.refused.message);
    } else if (answer.kind !== "cancelled") {
      state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
      clearPendingRebases(answer.message);
    }
    render();
  }

  function clearPendingRebases(message) {
    for (const item of [state.draft, state.addForm, state.editForm, state.capEdit]) {
      if (item?.rebasePending) {
        item.rebasePending = false;
        item.previewing = false;
        item.previewError = message;
      }
    }
  }

  function rebaseShareDraft(draft, nextOverview) {
    if (!draft) return false;
    if (draft.poolId !== null && !(nextOverview?.division?.pools ?? []).some((p) => p.id === draft.poolId)) {
      return false;
    }
    const prevOverview = draft.rowsOverview ?? nextOverview;
    const budgetIds = new Set((nextOverview?.division?.budgets ?? []).map((b) => b.id));
    let hadConflict = false;

    const touched = new Map();
    for (const [k, entry] of [...draft.entries.entries()]) {
      if (entry.target.kind === "budget" && !budgetIds.has(entry.target.budget)) {
        draft.entries.delete(k);
        continue;
      }
      touched.set(k, entry.target);
    }
    if (draft.typing) {
      if (draft.typing.target?.kind === "budget" && !budgetIds.has(draft.typing.target.budget)) {
        draft.typing = null;
      } else if (draft.typing.target) {
        touched.set(draft.typing.key, draft.typing.target);
      }
    }

    for (const [k, target] of touched.entries()) {
      const prevBase = startingShareOf(prevOverview?.division, target, draft.poolId);
      const nextBase = startingShareOf(nextOverview?.division, target, draft.poolId);
      const entry = draft.entries.get(k);
      const typingText = draft.typing?.key === k ? draft.typing.text : undefined;
      const rawDraft = entry
        ? { text: entry.text, clear: entry.clear }
        : typingText !== undefined
          ? { text: typingText, clear: false }
          : null;
      const current = rawDraft ? shareFieldState(prevBase, rawDraft, draft.poolId) : prevBase;
      const res = rebaseField({ prevBase, nextBase, current, same: sameShareState });
      if (!sameShareState(prevBase, nextBase)) {
        draft.entries.delete(k);
        if (draft.typing?.key === k) {
          draft.typing.text = nextBase.exists && nextBase.share !== null ? String(nextBase.share) : "";
        }
        if (res.conflict) hadConflict = true;
      } else if (!res.changed) {
        draft.entries.delete(k);
      }
    }

    if (hadConflict) draft.conflictMessage = DIVISION_CHANGED_MESSAGE;
    draft.rowsOverview = nextOverview;
    draft.rowsRevision = nextOverview?.division?.revision ?? null;
    return draft.entries.size > 0 || draft.typing !== null;
  }

  function ensureDraft(poolId) {
    if (!state.draft || state.draft.poolId !== poolId) {
      previewController?.abort();
      previewTimer = clearTimer(previewTimer);
      state.draft = {
        poolId,
        entries: new Map(),
        typing: null,
        rowsOverview: state.overview,
        rowsRevision: state.overview?.division?.revision ?? null,
        syncAttempts: 0,
        previewing: false,
        effect: null,
        previewedKey: null,
        previewError: null,
        refusal: null,
        conflictMessage: null,
        rebasePending: false,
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
    cancelHeldSliderKey();
    const returnKey = lastShareReturnFocus;
    lastShareReturnFocus = null;
    state.draft = null;
    state.drag = null;
    state.keyDrag = null;
    state.barConflictMessage = null;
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

  function scheduleDraftPreview(immediate = false, { keepConflict = false, resetSync = true } = {}) {
    const draft = state.draft;
    if (!draft) return;
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    if (resetSync) draft.syncAttempts = 0;
    if (!keepConflict) draft.conflictMessage = null;
    if (!rebaseShareDraft(draft, state.overview)) {
      const msg = draft.conflictMessage;
      state.draft = null;
      if (msg) showNotice({ text: msg, isError: true, renderNow: false });
      render();
      return;
    }
    draft.saveError = null;
    draft.previewError = null;
    draft.previewedKey = null;
    draft.rebasePending = false;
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
    const requestedRevision = draft.rowsRevision;
    const run = async () => {
      const controller = new AbortController();
      previewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      draft.previewing = true;
      draft.refusal = null;
      draft.previewError = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes }, { signal: combined, viewSignal: signal });
      if (signal?.aborted || controller.signal.aborted || state.draft !== draft || answer.kind === "session_changed") return;
      if (answer.ok) {
        if (requestedRevision !== null && answer.result.division.revision !== requestedRevision) {
          draft.effect = null;
          draft.previewedKey = null;
          if (draft.syncAttempts < MAX_REVISION_SYNC) {
            draft.syncAttempts += 1;
            draft.rebasePending = true;
            draft.previewing = true;
            render();
            void loadOverview({ silent: true });
            return;
          }
          draft.previewing = false;
          draft.previewError = "The division of the week changed since you saw it.";
          render();
          return;
        }
        draft.syncAttempts = 0;
        draft.previewing = false;
        draft.effect = answer.result;
        draft.previewedKey = sig;
        draft.previewError = null;
        draft.refusal = null;
      } else if (answer.kind === "refused") {
        draft.effect = null;
        draft.previewedKey = null;
        if (answer.refused.code === "not-found" && draft.syncAttempts < 1) {
          draft.syncAttempts += 1;
          draft.rebasePending = true;
          draft.previewing = true;
          render();
          void loadOverview({ silent: true });
          return;
        }
        draft.previewing = false;
        draft.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        draft.previewing = false;
        draft.effect = null;
        draft.previewedKey = null;
        draft.previewError = answer.message;
      } else {
        draft.previewing = false;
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

  function buildShareSavePayload(draft = state.draft) {
    if (!draft) return null;
    const { changes, parseErrors } = buildShareChanges(draft);
    if (changes.length === 0 || parseErrors.size > 0) return null;
    return { revision: revisionForPress(draft), changes };
  }

  function canSaveDraft(draft = state.draft) {
    if (!canSendChange() || !draft || hasOpenPress("shares") || draft.previewing || draft.refusal || draft.parseErrors.size > 0 || !draft.effect) return false;
    if (draft.rowsRevision === null || draft.effect.division.revision !== draft.rowsRevision) return false;
    const { changes, parseErrors } = buildShareChanges(draft);
    if (changes.length === 0 || parseErrors.size > 0) return false;
    return draft.previewedKey === payloadSignature({ changes });
  }

  function previewShareResets(targets, poolId) {
    const draft = ensureDraft(poolId);
    const baseDivision = (draft.rowsOverview ?? state.overview)?.division;
    for (const target of targets) {
      const starting = startingShareOf(baseDivision, target, poolId);
      if (!isUnchangedShare(starting, { clear: true }, poolId)) {
        draft.entries.set(targetKey(target), { target, text: "", clear: true });
      }
    }
    scheduleDraftPreview(true);
  }

  function setDraftEntry(target, text, poolId, { immediate = false, clear = false } = {}) {
    state.barConflictMessage = null;
    const draft = ensureDraft(poolId);
    const key = targetKey(target);
    if (draft.typing?.key === key) draft.typing.text = clear ? "" : text;
    const baseDivision = (draft.rowsOverview ?? state.overview)?.division;
    const starting = startingShareOf(baseDivision, target, poolId);
    if (clear) {
      if (isUnchangedShare(starting, { clear: true }, poolId)) draft.entries.delete(key);
      else draft.entries.set(key, { target, text, clear: true });
    } else {
      const parsed = parsePercentInput(text);
      if (parsed.ok && isUnchangedShare(starting, { share: parsed.value, clear: false }, poolId)) {
        draft.entries.delete(key);
      } else {
        draft.entries.set(key, { target, text, clear: false });
      }
    }
    scheduleDraftPreview(immediate);
  }

  function startTypingShare(target, at, poolId, initialText) {
    state.keyDrag = null;
    state.barConflictMessage = null;
    const draft = ensureDraft(poolId);
    const key = targetKey(target);
    const baseDivision = (draft.rowsOverview ?? state.overview)?.division;
    const starting = startingShareOf(baseDivision, target, poolId);
    const existingEntry = draft.entries.get(key);
    const seedText =
      initialText !== undefined
        ? String(initialText)
        : existingEntry && !existingEntry.clear
          ? existingEntry.text
          : starting.exists && starting.share !== null
            ? String(starting.share)
            : "";
    draft.typing = { key, target, at, poolId, text: seedText };
    lastShareReturnFocus = shareControlFocusKey(target, at, poolId);
    if (initialText !== undefined) {
      const parsed = parsePercentInput(String(initialText));
      if (!parsed.ok || !isUnchangedShare(starting, { share: parsed.value, clear: false }, poolId)) {
        draft.entries.set(key, { target, text: String(initialText), clear: false });
        scheduleDraftPreview(true);
      } else {
        draft.entries.delete(key);
        render();
      }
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
      state.keyDrag = null;
      state.barConflictMessage = null;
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

  function isFocusStillAtPress(scopeKey) {
    const origin = activePressFocus.get(scopeKey);
    activePressFocus.delete(scopeKey);
    if (!origin?.key) return false;
    const current = captureFocus(root);
    return Boolean(current?.key && current.key === origin.key);
  }

  let lastSettledBySelf = null;

  /**
   * Synchronously settles a press outcome on the mounted page the instant `broamStore` finishes it,
   * with no await in between. Overview refresh runs separately afterward in the background.
   */
  function settlePressOutcome(answer, { onOk, okFocus, onRefused, refusedFocus, onLocalError } = {}) {
    if (signal?.aborted || answer.kind === "session_changed" || answer.kind === "blocked" || answer.kind === "missing") {
      if (answer.press?.scopeKey) activePressFocus.delete(answer.press.scopeKey);
      return answer;
    }
    const press = answer.press;

    if (answer.ok) {
      const focusStillHere = isFocusStillAtPress(press.scopeKey);
      if (broamStore.overview) state.overview = broamStore.overview;
      applyPressCleanup(press);
      onOk?.(answer.result, press);

      if (press.isUndo) {
        if (getUndos().length <= 1) state.undoExpanded = false;
        showNotice({ text: answer.summaryText, isError: false, renderNow: false });
      } else if (!answer.addedUndo) {
        showNotice({ text: answer.summaryText, isError: false, renderNow: false });
      }

      if (focusStillHere) {
        const extraTargets = okFocus ? okFocus(answer.result, press) : [];
        if (answer.addedUndo) {
          const undoKey = controlIdentityKey("toast-undo", { undo: answer.changeId });
          setAsyncFocus(undoKey, ...extraTargets, lastActionReturnFocus, "add-budget-btn");
        } else {
          setAsyncFocus(...extraTargets, lastActionReturnFocus, "add-budget-btn");
        }
      }
      render();
      void loadOverview({ silent: true });
      return answer;
    }

    if (answer.kind === "refused") {
      const focusStillHere = isFocusStillAtPress(press.scopeKey);
      if (onRefused) {
        onRefused(answer.refused, press);
        if (focusStillHere && refusedFocus) {
          setAsyncFocus(...refusedFocus(answer.refused, press));
        }
        render();
      } else {
        showNotice({ text: answer.refused.message, isError: true });
      }
      void loadOverview({ silent: true });
      return answer;
    }

    if (answer.kind === "payload_too_large") {
      activePressFocus.delete(press.scopeKey);
      if (onLocalError) {
        onLocalError(answer.message, press);
        render();
      } else {
        showNotice({ text: answer.message, isError: true });
      }
      return answer;
    }

    activePressFocus.delete(press.scopeKey);
    if (answer.kind === "unauthenticated") {
      state.transport = { kind: "unauthenticated", code: answer.code, message: answer.message };
    }
    render();
    return answer;
  }

  async function startPress({ scopeKey, action, payload, label, summary, isUndo = false, undoTargetId = null, onOk, okFocus, onRefused, refusedFocus, onLocalError }) {
    if (!canSendChange() || hasOpenPress(scopeKey)) return { ok: false, kind: "blocked" };
    const origin = captureFocus(root);
    activePressFocus.set(scopeKey, origin ? { key: origin.key } : null);
    return broamStore.startPress({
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
      onSettled: (settled) => {
        lastSettledBySelf = settled.press;
        settlePressOutcome(settled, { onOk, okFocus, onRefused, refusedFocus, onLocalError });
      },
    });
  }

  async function retryPress(scopeKey) {
    // Retrying an already-open press record is the one exception to the reachability guard,
    // because retrying the immutable record is how its outcome is discovered.
    if (!state.callerVerified || getPresses().some((p) => p.stage === "saving" || p.stage === "checking")) return { ok: false, kind: "blocked" };
    const origin = captureFocus(root);
    activePressFocus.set(scopeKey, origin ? { key: origin.key } : null);
    return broamStore.retryPress(scopeKey, host, {
      signal,
      onSettled: (settled) => {
        lastSettledBySelf = settled.press;
        settlePressOutcome(settled, {
          onRefused: (refused, press) => {
            const isConflict = refused.code === "division-changed";
            if (press.scopeKey === "shares" && state.draft) {
              state.draft.effect = null;
              state.draft.previewedKey = null;
              if (isConflict) {
                state.draft.conflictMessage = refused.message;
                state.draft.refusal = null;
                state.draft.rebasePending = true;
              } else {
                state.draft.refusal = refused;
              }
            } else if (press.scopeKey === "budget.add" && state.addForm) {
              state.addForm.effect = null;
              state.addForm.previewedKey = null;
              if (isConflict) {
                state.addForm.conflictMessage = refused.message;
                state.addForm.refusal = null;
                state.addForm.rebasePending = true;
              } else {
                state.addForm.refusal = refused;
              }
            } else if (press.scopeKey.startsWith("budget.edit:") && state.editForm) {
              state.editForm.effect = null;
              state.editForm.previewedKey = null;
              if (isConflict) {
                state.editForm.conflictMessage = refused.message;
                state.editForm.refusal = null;
                state.editForm.error = null;
                state.editForm.rebasePending = true;
              } else {
                state.editForm.refusal = refused;
                state.editForm.error = null;
              }
            } else if (press.scopeKey.startsWith("cap:") && state.capEdit) {
              state.capEdit.effect = null;
              state.capEdit.previewedKey = null;
              if (isConflict) {
                state.capEdit.conflictMessage = refused.message;
                state.capEdit.refusal = null;
                state.capEdit.rebasePending = true;
              } else {
                state.capEdit.refusal = refused;
              }
            } else if (press.scopeKey.startsWith("lends-")) {
              state.detailError = { budgetId: press.scopeKey.slice("lends-".length), message: refused.message };
            } else if (press.scopeKey.startsWith("ws-hold-") || press.scopeKey.startsWith("ws-rm-")) {
              const workspaceId = press.scopeKey.startsWith("ws-hold-")
                ? press.scopeKey.slice("ws-hold-".length)
                : press.scopeKey.slice("ws-rm-".length);
              state.envError = { workspaceId, message: refused.message };
            } else {
              showNotice({ text: refused.message, isError: true, renderNow: false });
            }
          },
        });
      },
    });
  }

  function dismissPress(scopeKey) {
    if (!state.callerVerified || !broamStore.dismissPress(scopeKey, host, signal)) return;
    setPendingFocus("add-budget-btn", "retry-overview-btn");
    render();
    void loadOverview({ silent: true });
  }

  async function saveDraft(expectedPayload = null) {
    const draft = state.draft;
    if (!canSaveDraft(draft)) return;

    const { changes } = buildShareChanges(draft);
    const division = draft.effect.division ?? state.overview?.division;
    const poolId = draft.poolId;
    const returnKey = lastShareReturnFocus ?? (changes[0] ? shareControlFocusKey(changes[0].target, "bar", poolId) : "add-budget-btn");
    lastActionReturnFocus = returnKey;
    const label = `${andList(changes.map((c) => `${targetName(division, c.target)} ${c.share === null ? "same as everywhere" : pct(c.share)}`))}${poolId ? ` on ${poolNameById(division, poolId)}` : ""}`;
    draft.saveError = null;
    draft.conflictMessage = null;

    await startPress({
      scopeKey: "shares",
      action: "shares.save",
      payload: expectedPayload ?? { revision: revisionForPress(draft), changes },
      label,
      summary: label,
      onOk: () => {
        lastShareReturnFocus = null;
      },
      okFocus: () => [returnKey, "add-budget-btn"],
      onRefused: (refused) => {
        if (state.draft === draft) {
          draft.effect = null;
          draft.previewedKey = null;
          if (refused.code === "division-changed") {
            draft.conflictMessage = refused.message;
            draft.refusal = null;
            draft.rebasePending = true;
          } else {
            draft.conflictMessage = null;
            draft.refusal = refused;
          }
        }
      },
      refusedFocus: (refused) => [refused.limit ? "use-limit-btn" : returnKey, "cancel-shares-btn"],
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

  async function runUndo(changeId) {
    if (!canSendChange()) return;
    const target = getUndos().find((entry) => entry.changeId === changeId);
    if (!target) return;
    const scopeKey = `undo:${target.changeId}`;
    if (hasOpenPress(scopeKey)) return;
    await startPress({
      scopeKey,
      action: "change.undo",
      payload: { undo: target.changeId },
      label: `Undo ${target.text}`,
      summary: "Undone.",
      isUndo: true,
      undoTargetId: target.changeId,
    });
  }

  const setPendingFocus = (...keys) => {
    pendingFocusKeys = keys.flat().filter(Boolean);
    pendingAllowFocusEntry = pendingFocusKeys.length > 0;
  };

  const setAsyncFocus = (...keys) => {
    pendingFocusKeys = keys.flat().filter(Boolean);
    pendingAllowFocusEntry = false;
  };

  const forms = createFormsController({ host, signal, win, state, clearDraft, canSendChange, getPress, hasOpenPress, startPress, revisionForPress, setPendingFocus, loadOverview, render });
  const limits = createLimitsController({ host, signal, win, state, canSendChange, getPress, hasOpenPress, startPress, revisionForPress, setPendingFocus, loadOverview, render });

  const ctx = {
    doc,
    win,
    root,
    reuseNode: nodeCache.reuseNode,
    shell,
    h,
    host,
    signal,
    state,
    features,
    getSessionId: () => broamStore.sessionId,
    registerActiveDrag,
    onDragStart: () => {
      state.keyDrag = null;
      state.barConflictMessage = null;
    },
    onKeyStart: (event, key) => {
      const sameKey = Boolean(heldSliderKey && (event.key === heldSliderKey.key || (event.code && event.code === heldSliderKey.code)));
      if (event.repeat || (event.isTrusted && sameKey && heldSliderKey?.canceled)) {
        return Boolean(heldSliderKey && !heldSliderKey.canceled && heldSliderKey.targetKey === key);
      }
      heldSliderKey = { targetKey: key, key: event.key, code: event.code ?? "", canceled: false };
      return true;
    },
    onKeyMove: (target, value, poolId, startShare) => {
      const key = targetKey(target);
      state.barConflictMessage = null;
      if (
        !state.keyDrag ||
        state.keyDrag.sessionId !== broamStore.sessionId ||
        state.keyDrag.key !== key ||
        state.keyDrag.poolId !== poolId
      ) {
        state.keyDrag = { sessionId: broamStore.sessionId, key, target, poolId, startShare };
      }
      setDraftEntry(target, String(value), poolId, { immediate: true });
    },
    getPresses,
    getPress,
    hasOpenPress,
    getUndos,
    getEnforcementMode,
    isUnreachable,
    canSendChange,
    mutationsDisabled,
    setPendingFocus,
    render,
    loadOverview,
    dismissNotice: () => {
      clearNotice();
      render();
    },
    toggleUndoMore: (force) => {
      const next = typeof force === "boolean" ? force : !state.undoExpanded;
      state.undoExpanded = next;
      if (!next) {
        const newestUndo = getUndos()[0];
        setPendingFocus("toast-undo-more", newestUndo ? controlIdentityKey("toast-undo", { undo: newestUndo.changeId }) : null);
      }
      render();
    },
    copyCommand,
    setDraftEntry,
    startTypingShare,
    buildShareSavePayload,
    canSaveDraft,
    retryDraftPreview: () => scheduleDraftPreview(true),
    previewShareResets,
    saveDraft,
    clearDraft,
    ...forms,
    ...limits,
    startPress,
    revisionForPress,
    retryPress,
    dismissPress,
    runAction,
    runUndo,
  };

  function render() {
    if (activeDrag && (mutationsDisabled() || Boolean(state.addForm))) {
      cancelActiveDrag();
      state.drag = null;
    }
    if (state.undoExpanded && getUndos().length <= 1) {
      state.undoExpanded = false;
    }
    nodeCache.beginDraw();
    const savedFocus = captureFocus(root);
    const explicitFocus = pendingFocusKeys;
    const allowFocusEntry = pendingAllowFocusEntry;
    pendingFocusKeys = [];
    pendingAllowFocusEntry = false;

    const overview = state.overview;
    const children = [...renderBanners(ctx)];

    if (state.loading && !overview) {
      state.drawnOverviewRevision = null;
      state.drawnDivisionRevision = null;
      children.push(...renderLoadingSkeleton(h));
    } else if (overview) {
      const baseDivision = overview.division;
      const displayDivision = state.addForm?.effect?.division ?? state.editForm?.effect?.division ?? state.draft?.effect?.division ?? baseDivision;
      state.drawnOverviewRevision = baseDivision.revision;
      state.drawnDivisionRevision = displayDivision.revision;
      const pools = displayDivision.pools ?? [];
      const firstRun = !overview["limits-set"] && baseDivision.budgets.every((b) => b.id === "unassigned");

      if (firstRun) {
        children.push(renderFirstRun(ctx, { renderDivided, renderAddBudget, renderProjectRow, renderEnvironments }));
      } else {
        const addBtn = reuseButton(doc, h, nodeCache.reuseNode, "add-budget-btn", {
          className: "b-btn b-primary b-end",
          iconName: "plus",
          text: "Add budget",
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
          const narrowRows = nodeCache.reuseNode("page-narrow-rows", () => h("ul", { class: "c-rows" }));
          patchChildren(narrowRows, renderRows(ctx, { baseDivision, displayDivision }));
          const narrowPools =
            pools.length > 0
              ? nodeCache.reuseNode(
                  "page-narrow-pools",
                  () => h("div", { class: "b-pools" }),
                  (el) => {
                    el.setAttribute("style", `--cols:${Math.max(1, pools.length)}`);
                    patchChildren(el, pools.map((p) => renderPoolHead(ctx, p, displayDivision, false)));
                  },
                )
              : null;
          children.push(
            narrowPools,
            renderSection(h, {
              id: "budgets-list",
              title: "Budgets",
              reuseNode: nodeCache.reuseNode,
              action: nodeCache.reuseNode("page-narrow-time", () => h("span", { class: "b-dim" }), (el) => {
                if (el.textContent !== timeLabel) el.textContent = timeLabel;
              }),
              children: narrowRows,
            }),
            renderLimits(ctx, displayDivision),
          );
        } else {
          const colgroup = nodeCache.reuseNode("page-colgroup", () => h("colgroup"));
          const colSig = String(pools.length);
          if (colgroup._sig !== colSig) {
            colgroup._sig = colSig;
            patchChildren(colgroup, [h("col", { style: "inline-size:21%" }), h("col", { style: "inline-size:88px" }), ...pools.map(() => h("col"))]);
          }
          const cornerSpan = nodeCache.reuseNode(
            "section-head:budgets-desktop",
            () => h("span", { tabindex: "-1", "data-focus": "section-budgets-head" }),
            (el) => {
              if (el.textContent !== timeLabel) el.textContent = timeLabel;
            },
          );
          const cornerTd = nodeCache.reuseNode("page-corner-td", () => h("td", { class: "b-corner" }));
          patchChildren(cornerTd, [cornerSpan]);
          const shareHeadTh = nodeCache.reuseNode("page-share-head", () => h("th", { scope: "col", class: "b-share-head" }, "Share"));
          const poolHeadThs = pools.map((p) => {
            const th = nodeCache.reuseNode(`page-pool-head:${p.id}`, () => h("th", { scope: "col" }));
            patchChildren(th, [renderPoolHead(ctx, p, displayDivision, false)]);
            return th;
          });
          const headTr = nodeCache.reuseNode("page-head-tr", () => h("tr"));
          patchChildren(headTr, [cornerTd, shareHeadTh, ...poolHeadThs]);
          const thead = nodeCache.reuseNode("page-thead", () => h("thead"));
          patchChildren(thead, [headTr]);

          const tbody = nodeCache.reuseNode("page-tbody", () => h("tbody"));
          patchChildren(tbody, renderRows(ctx, { baseDivision, displayDivision }));

          const table = nodeCache.reuseNode("page-table", () => h("table", { class: "b-table" }));
          patchChildren(table, [colgroup, thead, tbody, renderLimits(ctx, displayDivision)]);
          children.push(table);
        }

        children.push(renderOtherWindows(h, displayDivision, nodeCache.reuseNode));
        const leftCol = [renderHeldNow(ctx), renderReady(ctx)].filter(Boolean);
        const rightCol = [renderResets(ctx), renderOverrides(ctx), renderPeople(ctx), renderEnvironments(ctx, false), renderModels(ctx)].filter(Boolean);
        const leftDiv = leftCol.length > 0 ? nodeCache.reuseNode("page-more-left", () => h("div")) : null;
        if (leftDiv) patchChildren(leftDiv, leftCol);
        const rightDiv = rightCol.length > 0 ? nodeCache.reuseNode("page-more-right", () => h("div")) : null;
        if (rightDiv) patchChildren(rightDiv, rightCol);
        const moreDiv = nodeCache.reuseNode("page-more", () => h("div", { class: "b-more" }));
        patchChildren(moreDiv, [leftDiv, rightDiv]);
        children.push(moreDiv);
      }
    }

    const toastsNode = renderToasts(ctx);
    if (toastsNode) children.push(toastsNode);

    patchChildren(shell, children);
    nodeCache.prune();
    const focusedKey = restoreFocus(root, savedFocus, explicitFocus, { allowFocusEntry });
    if (savedFocus?.key && focusedKey && focusedKey !== savedFocus.key) {
      // If an in-flight press's originating control disabled/vanished during the saving render,
      // track the resting control so completion knows whether the user stayed put or moved away.
      for (const entry of activePressFocus.values()) {
        if (entry?.key === savedFocus.key) entry.key = focusedKey;
      }
    }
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

  const unsubStore = broamStore.subscribe(signal, (reason, detail) => {
    if (signal?.aborted) return;
    if (reason === "press-settled" && detail?.press && detail.press === lastSettledBySelf) {
      lastSettledBySelf = null;
      return;
    }
    if (reason === "press" && detail && detail === lastSettledBySelf) {
      lastSettledBySelf = null;
      return;
    }
    if (reason === "press-settled" && detail?.press) {
      if (detail.press.scopeKey.startsWith("thread:")) {
        if (detail.ok && state.callerVerified) void loadOverview({ silent: true });
        return;
      }
      if (state.callerVerified || detail.kind === "unauthenticated") settlePressOutcome(detail);
      return;
    }
    if (reason === "session") {
      cancelActiveDrag();
      cancelHeldSliderKey();
      nodeCache.clear();
      overviewController?.abort();
      previewController?.abort();
      forms.dispose();
      limits.dispose();
      previewTimer = clearTimer(previewTimer);
      clearNotice();
      activePressFocus.clear();
      state.callerVerified = false;
      state.overview = null;
      state.drawnOverviewRevision = null;
      state.drawnDivisionRevision = null;
      state.drag = null;
      state.keyDrag = null;
      state.barConflictMessage = null;
      state.draft = null;
      state.detailError = null;
      state.envError = null;
      state.addForm = null;
      state.editForm = null;
      state.capEdit = null;
      state.promoForm = null;
      state.readyForm = null;
      state.undoExpanded = false;
      if (detail?.callerChanged) {
        state.loading = true;
        render();
        void loadOverview();
        return;
      }
    }
    if (reason === "press" || reason === "undo" || reason === "session") {
      if (state.callerVerified && broamStore.overview && state.overview !== broamStore.overview) state.overview = broamStore.overview;
      render();
    }
  });

  const onVisibilityChange = () => {
    if (!signal?.aborted) {
      if (isPageVisible()) void loadOverview({ silent: true });
      else heldSliderKey = null;
    }
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);

  refreshInterval = setInterval(() => {
    if (signal?.aborted || !isPageVisible()) return;
    void loadOverview({ silent: true });
  }, REFRESH_INTERVAL_MS);

  const dispose = () => {
    cancelActiveDrag();
    heldSliderKey = null;
    win?.removeEventListener("keyup", onWindowKeyUp, true);
    win?.removeEventListener("blur", onWindowBlur);
    unsubSettings();
    unsubStore();
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    overviewController?.abort();
    previewController?.abort();
    forms.dispose();
    limits.dispose();
    previewTimer = clearTimer(previewTimer);
    noticeTimer = clearTimer(noticeTimer);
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

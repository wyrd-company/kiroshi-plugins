// Thread details widget (`thread-details-widget` contribution for `wyrd.broam`).
// Shows a thread's budget usage, label (with in-place editing and conflict reconciliation),
// what blocks it, when it reopens, and the ways on: continue with another provider (naming the model),
// ask what it needs, grant an override, or withdraw an active override.
import { broamStore, callBroam } from "./api.mjs";
import { captureFocus, createButton, createElements, createIcon, createProviderMark, createRoot, focusByKey, restoreFocus } from "./dom.mjs";
import {
  andList,
  formatAge,
  formatClockTime,
  formatElapsedSeconds,
  formatLasts,
  formatOverrideAmount,
  formatReopens,
  formatShortDay,
  formatShortTime,
  parseOverrideAmount,
  pct,
  rebaseField,
  round1,
  workTypeLabel,
} from "./format.mjs";
import { STYLES } from "./styles.mjs";

const POLL_IDLE_MS = 4_000;
const POLL_ANSWERING_MS = 2_000;
const ELAPSED_TICK_MS = 1_000;

function canonicalIdentityValue(value) {
  if (Array.isArray(value)) return value.map(canonicalIdentityValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalIdentityValue(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Single control-identity builder: derives a control's key from everything its press does
 * (its exact Broam payload and the pools that press spends on) so nothing can be omitted for one control.
 */
function controlIdentityKey(prefix, payload, poolIds = []) {
  const pools = [...new Set((poolIds ?? []).filter(Boolean))].sort();
  return `${prefix}:${JSON.stringify(canonicalIdentityValue({ payload, pools }))}`;
}

function threadPoolIds(drawn) {
  const ids = new Set();
  for (const u of drawn?.used ?? []) {
    if (u?.pool?.id) ids.add(u.pool.id);
  }
  for (const r of drawn?.blocked?.reasons ?? []) {
    if (r?.pool) ids.add(r.pool);
  }
  return [...ids].sort();
}

function buildOverridePayload(drawn, amount) {
  const normalizedAmount = amount === "no-limit" || amount === "custom" ? amount : round1(amount);
  return {
    thread: drawn.thread,
    "provider-instance": drawn.model["provider-instance"],
    model: drawn.model.model,
    amount: normalizedAmount,
    ...((drawn.state === "held" || drawn.state === "answering") && drawn["held-run"] ? { "held-run": drawn["held-run"] } : {}),
  };
}

function buildMovePayload(drawn, ap) {
  return {
    thread: drawn.thread,
    "provider-instance": ap["provider-instance"],
    model: ap.model,
    ...(drawn["held-run"] ? { "held-run": drawn["held-run"] } : {}),
  };
}

function buildAskPayload(drawn) {
  return {
    thread: drawn.thread,
    "provider-instance": drawn.model["provider-instance"],
    model: drawn.model.model,
    ...(drawn["held-run"] ? { "held-run": drawn["held-run"] } : {}),
  };
}

function buildWithdrawPayload(ov) {
  return { override: ov.id };
}

const overrideContextOf = (drawn) => {
  const payload = buildOverridePayload(drawn, "custom");
  const pools = threadPoolIds(drawn);
  return {
    payload,
    pools,
    key: controlIdentityKey("details-another", payload, pools),
    btnKey: controlIdentityKey("details-another-btn", payload, pools),
    inputKey: controlIdentityKey("details-another-input", payload, pools),
    submitKey: controlIdentityKey("details-another-submit", payload, pools),
  };
};

const retryPressFocusKey = (press) => controlIdentityKey("details-retry-press", { scopeKey: press.scopeKey, changeId: press.changeId });
const dismissPressFocusKey = (press) => controlIdentityKey("details-dismiss-press", { scopeKey: press.scopeKey, changeId: press.changeId });

const NON_LOCKING_KEYS = new Set(["Escape", "Tab", "Shift", "Control", "Alt", "Meta"]);
const CONTROL_SELECTOR = 'button, input, select, textarea, [tabindex="0"]';

function patchChildren(parent, nextNodes) {
  const next = nextNodes.flat(Infinity).filter(Boolean);
  const nextSet = new Set(next);
  for (const child of [...parent.childNodes]) {
    if (!nextSet.has(child)) parent.removeChild(child);
  }
  let cursor = parent.firstChild;
  for (const node of next) {
    if (node === cursor) {
      cursor = cursor.nextSibling;
    } else {
      parent.insertBefore(node, cursor);
    }
  }
}

function labelConflictMessage({ owner, workType }) {
  if (owner && workType) return "The thread changed since you saw it.";
  if (owner) return "The thread's budget changed since you saw it.";
  if (workType) return "The thread's type of work changed since you saw it.";
  return null;
}

const threadKeyOf = (ref) => (ref ? `${ref.environmentId}\0${ref.threadId}` : "");
const pressPrefixOf = (ref) => `thread:${threadKeyOf(ref)}:`;

function ownerSelectValue(view) {
  return view?.budget?.id ?? "unassigned";
}

function sameOwnerState(a, b) {
  return a?.selectValue === b?.selectValue && a?.rawValue === b?.rawValue && a?.from === b?.from;
}

function sameWorkTypeState(a, b) {
  return a?.value === b?.value && a?.from === b?.from;
}

function hasThreadUsage(view) {
  return (view?.used ?? []).some((u) => typeof u.thread === "number" && u.thread > 0);
}

function oldestEstimatedReadAt(used) {
  const times = (used ?? []).filter((u) => u.estimated && u["read-at"]).map((u) => u["read-at"]);
  if (times.length === 0) return null;
  return times.reduce((oldest, cur) => (Date.parse(cur) < Date.parse(oldest) ? cur : oldest));
}

function isProviderLimitBlocked(blocked) {
  return Boolean(blocked?.reasons?.some((r) => r.kind === "provider-limit"));
}

function reserveLeavesText(reserveLeft, amount) {
  if (typeof reserveLeft !== "number" || !Number.isFinite(reserveLeft)) return "";
  const left = round1(reserveLeft - amount);
  return left >= 0 ? `reserve ${pct(left)}` : "reserve used up";
}

function summarizeOpenOverrides(openOverrides) {
  const byPool = new Map();
  for (const ov of openOverrides) {
    for (const p of ov.pools ?? []) {
      const id = p.pool.id;
      let entry = byPool.get(id);
      if (!entry) {
        entry = { pool: p.pool, used: 0, amount: 0, noLimit: false, until: p.until, people: [] };
        byPool.set(id, entry);
      }
      entry.used = round1(entry.used + (p.used ?? 0));
      if (ov.amount === "no-limit") {
        entry.noLimit = true;
      } else {
        entry.amount = round1(entry.amount + ov.amount);
      }
      if (Date.parse(p.until) < Date.parse(entry.until)) entry.until = p.until;
      if (ov.by && !entry.people.includes(ov.by)) entry.people.push(ov.by);
    }
  }
  return [...byPool.values()];
}

export function mountThreadDetails({ element, scope, host, signal, pollIdleMs = POLL_IDLE_MS, pollAnsweringMs = POLL_ANSWERING_MS }) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const root = createRoot(element, STYLES);
  const h = createElements(doc);
  const shell = h("div", { class: "broam w" });
  root.append(shell);

  const unsubSettings = broamStore.subscribeHost(host, signal);

  const state = {
    scope: scope ?? { thread: null, project: null, isServerThread: false },
    callerVerified: false,
    loading: true,
    threadView: null,
    drawnThread: null,
    fetchedAt: null,
    transport: null, // { kind: "denied"|"unauthenticated"|"refused"|"unreachable", code, message }
    placeError: null, // { place: "override"|"move"|"ask"|"withdraw"|"label"|"top", code, message }
    otherForm: null, // { contextKey: string, text: string, tried: boolean }
    labelForm: null, // { baseLabel, baseOwnerState, baseTypeState, owner, workType, wholePeriod, conflictMessage, refusal, choicesLoading }
    choices: null, // { budgets: BudgetRef[], workTypes: string[] }
    lastWithdrawn: false,
    pointerInOverrideList: false,
    focusInOverrideList: false,
    pinnedAmountOrder: null,
    pinnedOverrideContext: null,
    deferredRender: false,
    pendingThreadOutcome: null, // { kind: "ok", view, fetchedAt } | { kind: "transport", transport }
    pendingChoices: null, // { budgets, workTypes }
  };

  let threadController = null;
  let choicesController = null;
  let pollTimer = null;
  let elapsedInterval = null;
  let pendingFocusKeys = [];
  let pendingAllowFocusEntry = false;
  let pendingSelectInput = false;
  let lastSettledBySelf = null;
  const activePressFocus = new Map();
  const nodeCache = new Map();

  // Single interaction lock so nothing is drawn while a pointer is down in the details,
  // between keydown and keyup on a control, or while composing text in a field.
  const interaction = {
    pointerDown: false,
    heldKeys: new Set(),
    composing: false,
    pointerReleaseTimer: null,
    keyReleaseTimer: null,
  };

  const clearReleaseTimers = () => {
    if (interaction.pointerReleaseTimer !== null) {
      clearTimeout(interaction.pointerReleaseTimer);
      interaction.pointerReleaseTimer = null;
    }
    if (interaction.keyReleaseTimer !== null) {
      clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = null;
    }
  };

  const resetInteractionState = () => {
    clearReleaseTimers();
    interaction.pointerDown = false;
    interaction.heldKeys.clear();
    interaction.composing = false;
    state.deferredRender = false;
    state.pendingThreadOutcome = null;
    state.pendingChoices = null;
  };

  const isInteractionLocked = () => interaction.pointerDown || interaction.heldKeys.size > 0 || interaction.composing;

  function applyThreadView(view, fetchedAt) {
    state.callerVerified = true;
    state.threadView = view;
    state.fetchedAt = fetchedAt;
    state.transport = null;
    if (state.labelForm) {
      reconcileLabelForm(view);
    }
    if (view.state === "free") {
      state.otherForm = null;
    } else if (state.otherForm && state.otherForm.contextKey !== overrideContextOf(view).key) {
      state.otherForm = null;
    }
    if (view.overrides?.some((o) => o.state === "open")) {
      state.lastWithdrawn = false;
    }
  }

  function flushDeferredRender() {
    if (signal?.aborted || isInteractionLocked()) return;
    let shouldRender = state.deferredRender;
    if (state.pendingThreadOutcome) {
      const pending = state.pendingThreadOutcome;
      state.pendingThreadOutcome = null;
      if (pending.kind === "ok") {
        applyThreadView(pending.view, pending.fetchedAt);
      } else if (pending.kind === "transport") {
        state.transport = pending.transport;
      }
      shouldRender = true;
    }
    if (state.pendingChoices) {
      const pending = state.pendingChoices;
      state.pendingChoices = null;
      state.choices = pending;
      if (state.labelForm) state.labelForm.choicesLoading = false;
      shouldRender = true;
    }
    if (shouldRender) {
      state.deferredRender = false;
      render();
    }
  }

  const releasePointer = () => {
    if (interaction.pointerReleaseTimer !== null) {
      clearTimeout(interaction.pointerReleaseTimer);
      interaction.pointerReleaseTimer = null;
    }
    if (!interaction.pointerDown) return;
    interaction.pointerDown = false;
    flushDeferredRender();
  };

  const releaseKey = (keyId) => {
    if (keyId !== undefined) interaction.heldKeys.delete(keyId);
    else interaction.heldKeys.clear();
    if (interaction.heldKeys.size === 0 && interaction.keyReleaseTimer !== null) {
      clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = null;
    }
    flushDeferredRender();
  };

  const onShellPointerDown = (e) => {
    if (typeof e.button === "number" && e.button !== 0) return;
    if (interaction.pointerReleaseTimer !== null) {
      clearTimeout(interaction.pointerReleaseTimer);
      interaction.pointerReleaseTimer = null;
    }
    interaction.pointerDown = true;
  };
  const onShellPointerLeave = () => {
    if (interaction.pointerDown) releasePointer();
  };
  const onShellClick = () => {
    if (!interaction.pointerDown && interaction.heldKeys.size === 0) return;
    // Defer to a macrotask (not a microtask) so the browser's native default action
    // for `click` on `<button type="submit">` dispatches `submit` before deferred renders flush.
    if (interaction.pointerDown) {
      if (interaction.pointerReleaseTimer !== null) clearTimeout(interaction.pointerReleaseTimer);
      interaction.pointerReleaseTimer = setTimeout(releasePointer, 0);
      interaction.pointerReleaseTimer?.unref?.();
    }
    if (interaction.keyReleaseTimer !== null) {
      clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = setTimeout(() => releaseKey(), 0);
      interaction.keyReleaseTimer?.unref?.();
    }
  };
  const onGlobalPointerUp = () => {
    if (!interaction.pointerDown) return;
    if (interaction.pointerReleaseTimer !== null) clearTimeout(interaction.pointerReleaseTimer);
    interaction.pointerReleaseTimer = setTimeout(releasePointer, 0);
    interaction.pointerReleaseTimer?.unref?.();
  };
  const onGlobalPointerCancel = () => {
    if (interaction.pointerDown) releasePointer();
  };
  const onShellKeyDown = (e) => {
    if (e.key === "Escape") {
      interaction.heldKeys.clear();
      return;
    }
    if (NON_LOCKING_KEYS.has(e.key)) return;
    const target = e.target;
    if (!target || typeof target.closest !== "function" || !target.closest(CONTROL_SELECTOR)) return;
    const keyId = e.code || e.key;
    if (interaction.keyReleaseTimer !== null) {
      clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = null;
    }
    interaction.heldKeys.add(keyId);
  };
  const onGlobalKeyUp = (e) => {
    if (interaction.heldKeys.size === 0) return;
    const keyId = e.code || e.key;
    if (!interaction.heldKeys.has(keyId) && interaction.heldKeys.size > 0) {
      // Fall back to clearing if synthetic keyup omits code/key match.
      if (interaction.keyReleaseTimer !== null) clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = setTimeout(() => releaseKey(), 0);
      interaction.keyReleaseTimer?.unref?.();
      return;
    }
    if (interaction.keyReleaseTimer !== null) clearTimeout(interaction.keyReleaseTimer);
    interaction.keyReleaseTimer = setTimeout(() => releaseKey(keyId), 0);
    interaction.keyReleaseTimer?.unref?.();
  };
  const onShellCompositionStart = () => {
    interaction.composing = true;
  };
  const onShellCompositionEnd = () => {
    if (!interaction.composing) return;
    interaction.composing = false;
    queueMicrotask(flushDeferredRender);
  };
  const onShellFocusOut = (e) => {
    const next = e.relatedTarget;
    if (next && shell.contains(next)) return;
    const hadLock = interaction.heldKeys.size > 0 || interaction.composing;
    interaction.heldKeys.clear();
    interaction.composing = false;
    if (interaction.keyReleaseTimer !== null) {
      clearTimeout(interaction.keyReleaseTimer);
      interaction.keyReleaseTimer = null;
    }
    if (hadLock) flushDeferredRender();
  };
  const onWindowBlur = () => {
    const hadLock = isInteractionLocked();
    clearReleaseTimers();
    interaction.pointerDown = false;
    interaction.heldKeys.clear();
    interaction.composing = false;
    if (hadLock) flushDeferredRender();
  };

  shell.addEventListener("pointerdown", onShellPointerDown, true);
  shell.addEventListener("mousedown", onShellPointerDown, true);
  shell.addEventListener("pointerleave", onShellPointerLeave);
  shell.addEventListener("mouseleave", onShellPointerLeave);
  shell.addEventListener("click", onShellClick);
  shell.addEventListener("keydown", onShellKeyDown, true);
  shell.addEventListener("compositionstart", onShellCompositionStart, true);
  shell.addEventListener("compositionend", onShellCompositionEnd, true);
  shell.addEventListener("focusout", onShellFocusOut);
  win?.addEventListener("pointerup", onGlobalPointerUp, true);
  win?.addEventListener("mouseup", onGlobalPointerUp, true);
  win?.addEventListener("pointercancel", onGlobalPointerCancel, true);
  win?.addEventListener("keyup", onGlobalKeyUp, true);
  win?.addEventListener("blur", onWindowBlur);

  function reuseNode(key, createFn, updateFn) {
    let node = nodeCache.get(key);
    if (!node) {
      node = createFn();
      nodeCache.set(key, node);
    }
    updateFn?.(node);
    return node;
  }

  function pruneNodeCache() {
    for (const [key, node] of nodeCache) {
      if (!shell.contains(node)) nodeCache.delete(key);
    }
  }

  function maybeReorderAmounts() {
    if (state.pointerInOverrideList || state.focusInOverrideList) return;
    const latest = state.threadView?.blocked?.override?.amounts;
    if (!latest || !state.pinnedAmountOrder) return;
    const normalized = latest.map((a) => round1(a));
    const same =
      normalized.length === state.pinnedAmountOrder.length &&
      normalized.every((v, i) => v === state.pinnedAmountOrder[i]);
    if (!same) {
      state.pinnedAmountOrder = null;
      render();
    }
  }

  function resolveDisplayedAmounts(drawn, offerAmounts, contextKey) {
    const incoming = (offerAmounts ?? []).map((a) => round1(a));
    const overGroup = nodeCache.get("w-over");
    const active = root.activeElement;
    const focusInside = state.focusInOverrideList || Boolean(active && overGroup?.contains(active));
    if ((state.pointerInOverrideList || focusInside) && state.pinnedAmountOrder && state.pinnedOverrideContext === contextKey) {
      const incomingSet = new Set(incoming);
      const kept = state.pinnedAmountOrder.filter((a) => incomingSet.has(a));
      const keptSet = new Set(kept);
      for (const a of incoming) {
        if (!keptSet.has(a)) kept.push(a);
      }
      state.pinnedAmountOrder = kept;
      return kept;
    }
    state.pinnedAmountOrder = [...incoming];
    state.pinnedOverrideContext = contextKey;
    return incoming;
  }

  const isVisible = () => doc.visibilityState !== "hidden";
  const currentRef = () => state.scope?.thread ?? null;
  const currentPrefix = () => pressPrefixOf(currentRef());

  const getThreadPresses = () => {
    if (!state.callerVerified || !currentRef()) return [];
    const prefix = currentPrefix();
    return broamStore.getPresses(host, signal).filter((p) => p.scopeKey.startsWith(prefix));
  };

  const getThreadPress = (suffix) => {
    if (!state.callerVerified || !currentRef()) return null;
    return broamStore.getPress(`${currentPrefix()}${suffix}`, host, signal);
  };

  const anyBusyPress = () => getThreadPresses().some((p) => p.stage === "saving" || p.stage === "checking");
  const anyOpenPress = () => getThreadPresses().some((p) => p.stage === "open");

  /** Single mutation guard for this thread details card. */
  const canSendChange = () =>
    state.callerVerified &&
    !state.loading &&
    Boolean(state.drawnThread) &&
    !state.transport &&
    !anyBusyPress() &&
    !anyOpenPress();

  const clearTimer = (id) => {
    if (id !== null) clearTimeout(id);
    return null;
  };

  const clearElapsedTicker = () => {
    if (elapsedInterval !== null) {
      clearInterval(elapsedInterval);
      elapsedInterval = null;
    }
  };

  const syncElapsedTicker = () => {
    const view = state.drawnThread;
    const isAnswering = Boolean(state.callerVerified && view?.state === "answering" && view.blocked?.need?.state === "asking" && view.blocked.need.since);
    if (!isAnswering) {
      clearElapsedTicker();
      return;
    }
    if (elapsedInterval !== null) return;
    elapsedInterval = setInterval(() => {
      if (signal?.aborted) {
        clearElapsedTicker();
        return;
      }
      if (isInteractionLocked()) return;
      const node = shell.querySelector("[data-elapsed-since]");
      const since = node?.getAttribute("data-elapsed-since");
      if (node && since) {
        node.textContent = formatElapsedSeconds(since);
      }
    }, ELAPSED_TICK_MS);
    elapsedInterval?.unref?.();
  };

  const schedulePoll = () => {
    pollTimer = clearTimer(pollTimer);
    if (signal?.aborted || !state.scope?.isServerThread || !currentRef() || !isVisible()) return;
    const delay = state.threadView?.state === "answering" ? pollAnsweringMs : pollIdleMs;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!signal?.aborted && isVisible()) void loadThread({ silent: true });
    }, delay);
    pollTimer?.unref?.();
  };

  const setPendingFocus = (keys, { allowFocusEntry = true, select = false } = {}) => {
    pendingFocusKeys = Array.isArray(keys) ? keys.filter(Boolean) : keys ? [keys] : [];
    pendingAllowFocusEntry = allowFocusEntry;
    pendingSelectInput = select;
  };

  const isFocusStillAtPress = (scopeKey) => {
    const origin = activePressFocus.get(scopeKey);
    activePressFocus.delete(scopeKey);
    if (!origin) return false;
    const now = captureFocus(root);
    return Boolean(now && now.key === origin.key);
  };

  function resetSessionLocalState() {
    threadController?.abort();
    choicesController?.abort();
    pollTimer = clearTimer(pollTimer);
    clearElapsedTicker();
    resetInteractionState();
    activePressFocus.clear();
    nodeCache.clear();
    state.callerVerified = false;
    state.threadView = null;
    state.drawnThread = null;
    state.fetchedAt = null;
    state.placeError = null;
    state.otherForm = null;
    state.labelForm = null;
    state.choices = null;
    state.lastWithdrawn = false;
    state.pointerInOverrideList = false;
    state.focusInOverrideList = false;
    state.pinnedAmountOrder = null;
    state.pinnedOverrideContext = null;
  }

  function reconcileLabelForm(nextView) {
    const form = state.labelForm;
    if (!form || !nextView) return;
    const nextOwnerVal = ownerSelectValue(nextView, state.choices?.budgets);
    const nextOwnerState = {
      selectValue: nextOwnerVal,
      rawValue: nextView.label?.owner?.value ?? null,
      from: nextView.label?.owner?.from ?? null,
    };
    const currentOwnerState =
      form.owner === form.baseOwnerState.selectValue
        ? form.baseOwnerState
        : { selectValue: form.owner, rawValue: form.owner, from: "thread" };

    const ownerRebased = rebaseField({
      prevBase: form.baseOwnerState,
      nextBase: nextOwnerState,
      current: currentOwnerState,
      same: sameOwnerState,
    });

    const nextTypeVal = nextView.label?.["work-type"]?.value ?? "";
    const nextTypeState = {
      value: nextTypeVal,
      from: nextView.label?.["work-type"]?.from ?? null,
    };
    const currentTypeState =
      form.workType === form.baseTypeState.value
        ? form.baseTypeState
        : { value: form.workType, from: "thread" };

    const typeRebased = rebaseField({
      prevBase: form.baseTypeState,
      nextBase: nextTypeState,
      current: currentTypeState,
      same: sameWorkTypeState,
    });

    form.owner = ownerRebased.value.selectValue;
    form.workType = typeRebased.value.value;
    form.baseLabel = structuredClone(nextView.label);
    form.baseOwnerState = nextOwnerState;
    form.baseTypeState = nextTypeState;
    if (ownerRebased.conflict) form.conflictOwner = true;
    if (typeRebased.conflict) form.conflictType = true;
    if (ownerRebased.conflict || typeRebased.conflict) {
      form.conflictMessage = labelConflictMessage({ owner: form.conflictOwner, workType: form.conflictType });
    }
  }

  async function loadChoices() {
    if (signal?.aborted) return;
    const reqThreadKey = threadKeyOf(currentRef());
    choicesController?.abort();
    const controller = new AbortController();
    choicesController = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const answer = await callBroam(host, "threads", { threads: [] }, { signal: combined, viewSignal: signal });
    if (signal?.aborted || answer.kind === "session_changed" || (controller.signal.aborted && answer.kind !== "unauthenticated")) return;
    if (threadKeyOf(currentRef()) !== reqThreadKey) return;
    if (answer.ok) {
      if (answer.sessionId !== broamStore.sessionId) return;
      const callerSync = broamStore.syncCaller(answer.result.caller, answer.sessionId);
      if (callerSync.changed || callerSync.sessionId !== broamStore.sessionId) return;
      const nextChoices = {
        budgets: answer.result.budgets ?? [],
        workTypes: answer.result["work-types"] ?? [],
      };
      if (isInteractionLocked()) {
        state.pendingChoices = nextChoices;
        render();
        return;
      }
      state.choices = nextChoices;
      if (state.labelForm) {
        state.labelForm.choicesLoading = false;
      }
      render();
    } else if (state.labelForm) {
      state.labelForm.choicesLoading = false;
      render();
    }
  }

  async function loadThread({ silent = false } = {}) {
    if (signal?.aborted) return;
    const ref = currentRef();
    if (!ref || !state.scope?.isServerThread) {
      state.loading = false;
      render();
      return;
    }
    const reqThreadKey = threadKeyOf(ref);
    broamStore.syncSession(host, signal);
    threadController?.abort();
    const controller = new AbortController();
    threadController = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    if (!silent && !state.threadView) {
      state.loading = true;
      render();
    }

    const answer = await callBroam(
      host,
      "thread",
      { thread: { workspace: ref.environmentId, thread: ref.threadId } },
      { signal: combined, viewSignal: signal },
    );
    if (signal?.aborted || answer.kind === "session_changed" || (controller.signal.aborted && answer.kind !== "unauthenticated")) return;
    if (threadKeyOf(currentRef()) !== reqThreadKey) return;

    state.loading = false;
    if (answer.ok) {
      if (answer.sessionId !== broamStore.sessionId) return;
      const callerSync = broamStore.syncCaller(answer.result.caller, answer.sessionId);
      if (callerSync.changed || callerSync.sessionId !== broamStore.sessionId) return;
      const fetchedAt = new Date().toISOString();
      if (isInteractionLocked() && state.callerVerified) {
        state.pendingThreadOutcome = { kind: "ok", view: answer.result, fetchedAt };
        render();
        schedulePoll();
        return;
      }
      applyThreadView(answer.result, fetchedAt);
    } else if (answer.kind === "refused") {
      if (answer.sessionId !== broamStore.sessionId) return;
      const transport = { kind: "refused", code: answer.refused.code, message: answer.refused.message };
      if (isInteractionLocked() && state.callerVerified) {
        state.pendingThreadOutcome = { kind: "transport", transport };
        render();
        schedulePoll();
        return;
      }
      state.transport = transport;
      if (!state.callerVerified) {
        state.threadView = null;
        state.drawnThread = null;
      }
    } else if (answer.kind === "unauthenticated") {
      state.transport = { kind: "unauthenticated", code: answer.code, message: answer.message };
      state.callerVerified = false;
      state.threadView = null;
      state.drawnThread = null;
    } else if (answer.kind !== "cancelled") {
      if (answer.sessionId !== broamStore.sessionId) return;
      const transport = { kind: answer.kind, code: answer.code, message: answer.message };
      if (isInteractionLocked() && state.callerVerified) {
        state.pendingThreadOutcome = { kind: "transport", transport };
        render();
        schedulePoll();
        return;
      }
      state.transport = transport;
    }
    render();
    schedulePoll();
  }

  function settlePressOutcome(answer, { place, onOk, okFocus, onRefused } = {}) {
    const press = answer?.press;
    const sameThread = Boolean(press && currentPrefix() && press.scopeKey.startsWith(currentPrefix()));
    if (signal?.aborted || answer.kind === "session_changed" || answer.kind === "blocked" || answer.kind === "missing" || !sameThread) {
      if (press?.scopeKey) activePressFocus.delete(press.scopeKey);
      return answer;
    }

    if (answer.kind === "unauthenticated") {
      activePressFocus.delete(press.scopeKey);
      state.transport = { kind: "unauthenticated", code: answer.code, message: answer.message };
      render();
      return answer;
    }

    if (press.sessionId !== broamStore.sessionId) {
      activePressFocus.delete(press.scopeKey);
      return answer;
    }

    if (answer.ok) {
      const focusStillHere = isFocusStillAtPress(press.scopeKey);
      state.placeError = null;
      onOk?.(answer.result, press);
      if (focusStillHere && okFocus) {
        setPendingFocus(okFocus(answer.result, press), { allowFocusEntry: false });
      }
      render();
      void loadThread({ silent: true });
      return answer;
    }

    if (answer.kind === "refused") {
      const focusStillHere = isFocusStillAtPress(press.scopeKey);
      if (onRefused) {
        onRefused(answer.refused, press);
      } else {
        state.placeError = { place: place ?? "top", code: answer.refused.code, message: answer.refused.message };
      }
      if (focusStillHere && place === "label") {
        setPendingFocus(["details-label-budget", "details-label-save"], { allowFocusEntry: false });
      }
      render();
      void loadThread({ silent: true });
      return answer;
    }

    if (answer.kind === "payload_too_large") {
      activePressFocus.delete(press.scopeKey);
      state.placeError = { place: place ?? "top", code: answer.code, message: answer.message };
      render();
      return answer;
    }

    activePressFocus.delete(press.scopeKey);
    render();
    return answer;
  }

  async function runTaggedPress({ suffix, place, buttonKey, action, payload, label, onOk, okFocus, onRefused }) {
    if (!canSendChange()) return { ok: false, kind: "blocked" };
    const scopeKey = `${currentPrefix()}${suffix}`;
    if (broamStore.hasOpenPress(scopeKey, host, signal)) return { ok: false, kind: "blocked" };
    state.placeError = null;
    const origin = captureFocus(root);
    activePressFocus.set(scopeKey, origin ? { key: origin.key } : null);
    return broamStore.startPress({
      host,
      scopeKey,
      action,
      payload,
      label,
      summary: label,
      win,
      signal,
      meta: { place, buttonKey },
      onSettled: (settled) => {
        lastSettledBySelf = settled.press;
        settlePressOutcome(settled, { place, onOk, okFocus, onRefused });
      },
    });
  }

  async function retryDetailsPress(press) {
    if (!state.callerVerified || anyBusyPress()) return { ok: false, kind: "blocked" };
    const place = press.meta?.place ?? "top";
    const origin = captureFocus(root);
    activePressFocus.set(press.scopeKey, origin ? { key: origin.key } : null);
    return broamStore.retryPress(press.scopeKey, host, {
      signal,
      onSettled: (settled) => {
        lastSettledBySelf = settled.press;
        settlePressOutcome(settled, {
          place,
          onOk: (result) => {
            if (press.action === "override.grant") {
              state.otherForm = null;
              state.lastWithdrawn = false;
            } else if (press.action === "override.withdraw") {
              state.lastWithdrawn = true;
            } else if (press.action === "thread.label") {
              state.labelForm = null;
            }
            void result;
          },
          onRefused: (refused) => {
            if (press.action === "thread.label" && refused.code === "label-changed" && state.labelForm) {
              state.labelForm.refusal = refused.message;
            } else {
              state.placeError = { place, code: refused.code, message: refused.message };
            }
          },
        });
      },
    });
  }

  function dismissDetailsPress(press) {
    broamStore.dismissPress(press.scopeKey, host, signal);
    state.placeError = null;
    render();
  }

  // ---- Action helpers (always send the exact payload built for the drawn control, never newer state.threadView) ----

  function pressOverride(payload, buttonKey) {
    if (!payload) return;
    const label = payload.amount === "no-limit" ? "No limit override" : `${pct(payload.amount)} override`;
    void runTaggedPress({
      suffix: "override",
      place: "override",
      buttonKey,
      action: "override.grant",
      payload,
      label,
      onOk: () => {
        state.otherForm = null;
        state.lastWithdrawn = false;
      },
      okFocus: () => ["details-active-override-head", "details-head"],
    });
  }

  function pressWithdraw(payload, ovId) {
    if (!payload) return;
    void runTaggedPress({
      suffix: `withdraw:${ovId}`,
      place: "withdraw",
      buttonKey: `withdraw:${ovId}`,
      action: "override.withdraw",
      payload,
      label: "Withdraw override",
      onOk: () => {
        state.lastWithdrawn = true;
      },
      okFocus: () => ["details-active-override-head", "details-head"],
    });
  }

  function pressMove(payload, providerName) {
    if (!payload) return;
    void runTaggedPress({
      suffix: "move",
      place: "move",
      buttonKey: "move",
      action: "thread.move",
      payload,
      label: `Continue with ${providerName}`,
      okFocus: () => ["details-head"],
    });
  }

  function pressAsk(payload) {
    if (!payload) return;
    void runTaggedPress({
      suffix: "ask",
      place: "ask",
      buttonKey: "ask",
      action: "need.ask",
      payload,
      label: "Ask what it needs",
      okFocus: () => ["details-head"],
    });
  }

  function openLabelForm(drawn) {
    if (!drawn || !canSendChange()) return;
    const budgets = state.choices?.budgets ?? null;
    const baseOwnerVal = ownerSelectValue(drawn, budgets);
    const baseTypeVal = drawn.label?.["work-type"]?.value ?? "";
    state.labelForm = {
      baseLabel: structuredClone(drawn.label),
      baseOwnerState: {
        selectValue: baseOwnerVal,
        rawValue: drawn.label?.owner?.value ?? null,
        from: drawn.label?.owner?.from ?? null,
      },
      baseTypeState: {
        value: baseTypeVal,
        from: drawn.label?.["work-type"]?.from ?? null,
      },
      owner: baseOwnerVal,
      workType: baseTypeVal,
      wholePeriod: true,
      conflictOwner: false,
      conflictType: false,
      conflictMessage: null,
      refusal: null,
      choicesLoading: !state.choices,
    };
    setPendingFocus("details-label-budget", { allowFocusEntry: true });
    render();
    void loadChoices();
  }

  function submitLabelForm(drawn) {
    const form = state.labelForm;
    if (!form || !drawn || !canSendChange()) return;
    const ownerChanged = form.owner !== form.baseOwnerState.selectValue;
    const typeChanged = form.workType !== form.baseTypeState.value;
    if (!ownerChanged && !typeChanged) {
      state.labelForm = null;
      setPendingFocus("details-label-btn", { allowFocusEntry: true });
      render();
      return;
    }
    form.refusal = null;
    form.conflictOwner = false;
    form.conflictType = false;
    form.conflictMessage = null;
    const payload = {
      thread: drawn.thread,
      saw: structuredClone(form.baseLabel),
      "whole-period": Boolean(form.wholePeriod),
      ...(ownerChanged ? { owner: form.owner } : {}),
      ...(typeChanged ? { "work-type": form.workType || null } : {}),
    };
    void runTaggedPress({
      suffix: "label",
      place: "label",
      buttonKey: "label",
      action: "thread.label",
      payload,
      label: "Save thread label",
      onOk: () => {
        state.labelForm = null;
      },
      okFocus: () => ["details-label-btn"],
      onRefused: (refused) => {
        if (refused.code === "label-changed" && state.labelForm) {
          state.labelForm.refusal = refused.message;
        } else if (state.labelForm) {
          state.labelForm.refusal = refused.message;
        } else {
          state.placeError = { place: "label", code: refused.code, message: refused.message };
        }
      },
    });
  }

  // ---- Rendering ----

  function renderPressFeedback(place, presses) {
    const out = [];
    const matchingPresses = presses.filter((p) => (p.meta?.place ?? "top") === place);
    for (const press of matchingPresses) {
      if (press.stage === "checking") {
        out.push(
          h(
            "p",
            { class: "b-line", role: "status" },
            createIcon(doc, "loader-circle", "spin"),
            "No answer. Checking…",
          ),
        );
      } else if (press.stage === "open") {
        const retryKey = retryPressFocusKey(press);
        const dismissKey = dismissPressFocusKey(press);
        const retryBtn = reuseNode(
          retryKey,
          () => {
            const btn = createButton(doc, h, { kind: "b-primary", text: "Try again", focusId: retryKey });
            btn.addEventListener("click", () => btn._onPress?.());
            return btn;
          },
          (btn) => {
            btn.disabled = anyBusyPress();
            btn._onPress = () => void retryDetailsPress(press);
          },
        );
        const dismissBtn = reuseNode(
          dismissKey,
          () => {
            const btn = createButton(doc, h, { kind: "b-ghost", text: "Dismiss", focusId: dismissKey });
            btn.addEventListener("click", () => btn._onPress?.());
            return btn;
          },
          (btn) => {
            btn.disabled = anyBusyPress();
            btn._onPress = () => dismissDetailsPress(press);
          },
        );
        const boxKey = `w-press-box:${press.scopeKey}:${press.changeId}`;
        const box = reuseNode(
          boxKey,
          () => h("div", { class: "w-press-box", role: "alert" }),
          (el) => {
            const acts = reuseNode(`${boxKey}:acts`, () => h("div", { class: "b-acts" }));
            patchChildren(acts, [retryBtn, dismissBtn]);
            patchChildren(el, [
              h(
                "p",
                { class: "b-line b-error" },
                createIcon(doc, "circle-alert"),
                h("span", null, `Outcome unknown: ${press.label}.`),
              ),
              acts,
            ]);
          },
        );
        out.push(box);
      }
    }
    if (state.placeError && state.placeError.place === place) {
      out.push(
        h(
          "p",
          { class: "b-line b-error", role: "alert" },
          createIcon(doc, "circle-alert"),
          h("span", null, state.placeError.message),
        ),
      );
    }
    return out;
  }

  function renderUsageRows(drawn) {
    const used = drawn.used ?? [];
    if (used.length === 0) return null;
    const reasons = drawn.blocked?.reasons ?? [];
    const rows = [];
    for (const u of used) {
      const budgetTone = reasons.some((r) => r.pool === u.pool.id && r.kind === "budget");
      const budgetBarWidth = u.budget.share > 0 ? Math.min(100, (100 * u.budget.used) / u.budget.share) : u.budget.used > 0 ? 100 : 0;
      rows.push(
        h(
          "div",
          { class: "w-use" },
          h("span", null, `${drawn.budget.name}, ${u.pool.name}`),
          h("i", { "aria-hidden": "true" }, h("b", { class: budgetTone ? "b-tone" : null, style: `inline-size:${budgetBarWidth > 0 ? `max(${budgetBarWidth}%, 6px)` : "0"}` })),
          h("strong", { class: budgetTone ? "b-warning" : null }, `${round1(u.budget.used)} of ${pct(u.budget.share)}`),
        ),
      );
      if (u.cap) {
        const capTone = reasons.some((r) => r.pool === u.pool.id && r.kind === "type-cap");
        const capBarWidth = u.cap.share > 0 ? Math.min(100, (100 * u.cap.used) / u.cap.share) : u.cap.used > 0 ? 100 : 0;
        const capLabel = workTypeLabel(drawn.label?.["work-type"]?.value) || "Type limit";
        rows.push(
          h(
            "div",
            { class: "w-use" },
            h("span", null, capLabel),
            h("i", { "aria-hidden": "true" }, h("b", { class: capTone ? "b-tone" : null, style: `inline-size:${capBarWidth > 0 ? `max(${capBarWidth}%, 6px)` : "0"}` })),
            h("strong", { class: capTone ? "b-warning" : null }, `${round1(u.cap.used)} of ${pct(u.cap.share)}`),
          ),
        );
      }
      rows.push(
        h(
          "div",
          { class: "w-use w-plain" },
          h("span", null, used.length === 1 ? "This thread" : `This thread, ${u.pool.name}`),
          h("strong", null, pct(u.thread)),
        ),
      );
    }
    return h("div", { class: "w-uses" }, rows);
  }

  function renderEstimatedLine(drawn) {
    const used = drawn.used ?? [];
    if (!used.some((u) => u.estimated)) return null;
    const oldest = oldestEstimatedReadAt(used);
    return h(
      "p",
      { class: "b-dim b-line" },
      createIcon(doc, "clock"),
      oldest ? `Estimated, last read ${formatClockTime(oldest)}` : "Estimated",
    );
  }

  function renderLabelControl(drawn, presses) {
    const form = state.labelForm;
    const labelPress = presses.find((p) => p.action === "thread.label");
    const labelBusy = labelPress?.stage === "saving" || labelPress?.stage === "checking";

    if (form) {
      const budgetChoices = [...(state.choices?.budgets ?? [])];
      if (!budgetChoices.some((b) => b.id === drawn.budget.id)) {
        budgetChoices.push(drawn.budget);
      }
      if (!budgetChoices.some((b) => b.id === "unassigned")) {
        budgetChoices.push({ id: "unassigned", name: "Unassigned" });
      }
      const typeSlugs = [...(state.choices?.workTypes ?? [])];
      if (form.workType && !typeSlugs.includes(form.workType)) {
        typeSlugs.unshift(form.workType);
      }
      const moveLabel = "Move this week’s use";
      const formNotice = form.refusal || form.conflictMessage;
      const inputsDisabled = labelBusy || Boolean(state.transport);

      const budgetSel = reuseNode(
        "details-label-budget",
        () => {
          const sel = h("select", { id: "broam-lf-budget", class: "b-input", "data-focus": "details-label-budget" });
          sel.addEventListener("change", (e) => sel._onChange?.(e));
          return sel;
        },
        (sel) => {
          sel.disabled = inputsDisabled;
          const sig = JSON.stringify(budgetChoices.map((b) => [b.id, b.name]));
          if (sel._choiceSig !== sig) {
            sel._choiceSig = sig;
            sel.replaceChildren(...budgetChoices.map((b) => h("option", { value: b.id }, b.name)));
          }
          if (sel.value !== form.owner) sel.value = form.owner;
          sel._onChange = (e) => {
            const f = state.labelForm;
            if (!f) return;
            f.owner = e.currentTarget.value;
            f.conflictOwner = false;
            f.conflictType = false;
            f.conflictMessage = null;
            f.refusal = null;
            if (interaction.pointerDown) releasePointer();
            render();
          };
        },
      );

      const budgetField = reuseNode("w-label-budget-field", () =>
        h("div", { class: "b-f" }, h("label", { for: "broam-lf-budget" }, "Budget"), budgetSel),
      );
      patchChildren(budgetField, [budgetField.firstChild, budgetSel]);

      const typeSel = reuseNode(
        "details-label-type",
        () => {
          const sel = h("select", { id: "broam-lf-type", class: "b-input", "data-focus": "details-label-type" });
          sel.addEventListener("change", (e) => sel._onChange?.(e));
          return sel;
        },
        (sel) => {
          sel.disabled = inputsDisabled;
          const sig = JSON.stringify(typeSlugs);
          if (sel._choiceSig !== sig) {
            sel._choiceSig = sig;
            sel.replaceChildren(
              h("option", { value: "" }, "None"),
              ...typeSlugs.map((slug) => h("option", { value: slug }, workTypeLabel(slug))),
            );
          }
          if (sel.value !== form.workType) sel.value = form.workType;
          sel._onChange = (e) => {
            const f = state.labelForm;
            if (!f) return;
            f.workType = e.currentTarget.value;
            f.conflictOwner = false;
            f.conflictType = false;
            f.conflictMessage = null;
            f.refusal = null;
            if (interaction.pointerDown) releasePointer();
            render();
          };
        },
      );

      const typeField = reuseNode("w-label-type-field", () =>
        h("div", { class: "b-f" }, h("label", { for: "broam-lf-type" }, "Type of work"), typeSel),
      );
      patchChildren(typeField, [typeField.firstChild, typeSel]);

      const wholeInput = reuseNode(
        "details-label-whole",
        () => {
          const inp = h("input", { type: "checkbox", "data-focus": "details-label-whole" });
          inp.addEventListener("change", (e) => inp._onChange?.(e));
          return inp;
        },
        (inp) => {
          inp.checked = Boolean(form.wholePeriod);
          inp.disabled = inputsDisabled;
          inp._onChange = (e) => {
            const f = state.labelForm;
            if (!f) return;
            f.wholePeriod = e.currentTarget.checked;
            render();
          };
        },
      );

      const wholeWrap = reuseNode(
        "w-label-whole-wrap",
        () => h("label", { class: "b-check" }, wholeInput, h("span", null, moveLabel)),
        (wrap) => {
          const textSpan = wrap.lastChild;
          if (textSpan && textSpan.textContent !== moveLabel) textSpan.textContent = moveLabel;
        },
      );
      patchChildren(wholeWrap, [wholeInput, wholeWrap.lastChild]);

      const saveBtn = reuseNode(
        "details-label-save",
        () => h("button", { type: "submit", class: "b-btn b-primary", "data-focus": "details-label-save" }, "Save"),
        (btn) => {
          btn.disabled = !canSendChange();
          if (labelBusy) btn.setAttribute("aria-busy", "true");
          else btn.removeAttribute("aria-busy");
          const wantBusy = Boolean(labelBusy);
          if (btn._busyRendered !== wantBusy) {
            btn._busyRendered = wantBusy;
            patchChildren(btn, [wantBusy ? createIcon(doc, "loader-circle", "spin") : null, doc.createTextNode("Save")]);
          }
        },
      );

      const cancelBtn = reuseNode(
        "details-label-cancel",
        () => {
          const btn = createButton(doc, h, { kind: "b-ghost", text: "Cancel", focusId: "details-label-cancel" });
          btn.addEventListener("click", () => btn._onPress?.());
          return btn;
        },
        (btn) => {
          btn.disabled = labelBusy;
          btn._onPress = () => {
            state.labelForm = null;
            setPendingFocus("details-label-btn", { allowFocusEntry: true });
            render();
          };
        },
      );

      const actsRow = reuseNode("w-label-acts", () => h("div", { class: "b-acts" }));
      patchChildren(actsRow, [saveBtn, cancelBtn]);

      const noticeNode = formNotice
        ? reuseNode(
            "w-label-notice",
            () => h("p", { class: "b-line" }),
            (el) => {
              el.className = `b-line ${form.refusal ? "b-error" : "b-warning"}`;
              el.setAttribute("role", form.refusal ? "alert" : "status");
              const sig = `${Boolean(form.refusal)}:${formNotice}`;
              if (el._noticeSig !== sig) {
                el._noticeSig = sig;
                patchChildren(el, [createIcon(doc, form.refusal ? "circle-alert" : "info"), h("span", null, formNotice)]);
              }
            },
          )
        : null;

      const formEl = reuseNode(
        "w-label-form",
        () => {
          const el = h("form", { class: "w-form", "aria-label": "What this thread is for" });
          el.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              state.labelForm = null;
              setPendingFocus("details-label-btn", { allowFocusEntry: true });
              render();
            }
          });
          el.addEventListener("submit", (e) => {
            e.preventDefault();
            el._onSubmit?.();
          });
          return el;
        },
        (el) => {
          el._onSubmit = () => submitLabelForm(drawn);
        },
      );

      patchChildren(formEl, [noticeNode, ...renderPressFeedback("label", presses), budgetField, typeField, wholeWrap, actsRow]);
      return formEl;
    }

    const typeText = drawn.label?.["work-type"]?.value ? workTypeLabel(drawn.label["work-type"].value) : null;
    const labelSummary = typeText ? `${drawn.budget.name} · ${typeText}` : drawn.budget.name;
    const actionWord = drawn.budget.id === "unassigned" && !drawn.label?.owner?.value ? "Set budget" : "Change";
    const labelBtn = reuseNode(
      "details-label-btn",
      () => {
        const btn = h("button", { type: "button", class: "w-label", "data-focus": "details-label-btn" });
        btn.addEventListener("click", () => btn._onPress?.());
        return btn;
      },
      (btn) => {
        btn.disabled = !canSendChange();
        btn._onPress = () => openLabelForm(drawn);
        const sig = `${labelSummary}\0${actionWord}`;
        if (btn._labelSig !== sig) {
          btn._labelSig = sig;
          patchChildren(btn, [createIcon(doc, "tag"), h("span", null, labelSummary), h("em", null, actionWord)]);
        }
      },
    );
    return [renderPressFeedback("label", presses), labelBtn];
  }

  function renderAnotherForm(drawn, offer, ctx, busy, overridePress) {
    const form = state.otherForm;
    const parsed = parseOverrideAmount(form.text);
    const lastsText = parsed.ok ? formatLasts(offer["minutes-for-each-percent"], parsed.value) : null;
    const poolNames = andList((drawn.used ?? []).map((u) => u.pool.name)) || "provider";
    const isBusyOther = busy && overridePress?.meta?.buttonKey === "other";
    const showInvalid = !parsed.ok && (form.tried || form.text.trim() !== "");
    const hintText = parsed.ok ? (lastsText ?? "") : parsed.message;
    const hintId = "broam-another-hint";

    const labelEl = reuseNode(
      `w-another-label:${ctx.key}`,
      () => h("label", { class: "b-sr", for: "broam-another-input" }),
      (el) => {
        const text = `Percent of ${poolNames}’s week`;
        if (el.textContent !== text) el.textContent = text;
      },
    );

    const inputEl = reuseNode(
      ctx.inputKey,
      () => {
        const inp = h("input", {
          id: "broam-another-input",
          "data-focus": ctx.inputKey,
          type: "text",
          inputmode: "decimal",
          autocomplete: "off",
        });
        inp.addEventListener("input", (e) => inp._onInput?.(e));
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && e.isComposing) e.preventDefault();
        });
        return inp;
      },
      (inp) => {
        if (inp.value !== form.text) inp.value = form.text;
        if (showInvalid) inp.setAttribute("aria-invalid", "true");
        else inp.removeAttribute("aria-invalid");
        if (hintText) inp.setAttribute("aria-describedby", hintId);
        else inp.removeAttribute("aria-describedby");
        inp._onInput = (e) => {
          const f = state.otherForm;
          if (!f) return;
          f.text = e.currentTarget.value;
          render();
        };
      },
    );

    const fieldSpan = reuseNode(`w-another-field:${ctx.key}`, () =>
      h("span", { class: "b-field" }, inputEl, h("span", { "aria-hidden": "true" }, "%")),
    );
    patchChildren(fieldSpan, [inputEl, fieldSpan.lastChild]);

    const submitBtn = reuseNode(
      ctx.submitKey,
      () => h("button", { type: "submit", class: "b-btn b-primary", "data-focus": ctx.submitKey }, "Override"),
      (btn) => {
        btn.disabled = !parsed.ok || !canSendChange();
        if (isBusyOther) btn.setAttribute("aria-busy", "true");
        else btn.removeAttribute("aria-busy");
        const wantBusy = Boolean(isBusyOther);
        if (btn._busyRendered !== wantBusy) {
          btn._busyRendered = wantBusy;
          patchChildren(btn, [wantBusy ? createIcon(doc, "loader-circle", "spin") : null, doc.createTextNode("Override")]);
        }
      },
    );

    const hintEl = hintText
      ? reuseNode(
          `w-another-hint:${ctx.key}`,
          () => h("span", { id: hintId }),
          (el) => {
            el.className = showInvalid ? "b-error" : "b-dim";
            if (el.textContent !== hintText) el.textContent = hintText;
          },
        )
      : null;

    const formEl = reuseNode(
      `w-another-form:${ctx.key}`,
      () => {
        const el = h("form", { class: "b-another", novalidate: true });
        el.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            el._onEscape?.();
          }
        });
        el.addEventListener("submit", (e) => {
          e.preventDefault();
          el._onSubmit?.();
        });
        return el;
      },
      (el) => {
        el._onEscape = () => {
          state.otherForm = null;
          setPendingFocus(ctx.btnKey, { allowFocusEntry: true });
          render();
        };
        el._onSubmit = () => {
          const f = state.otherForm;
          if (!f) return;
          f.tried = true;
          const check = parseOverrideAmount(f.text);
          if (!check.ok || !canSendChange()) {
            render();
            return;
          }
          pressOverride(buildOverridePayload(drawn, check.value), "other");
        };
      },
    );

    patchChildren(formEl, [labelEl, fieldSpan, submitBtn, hintEl]);
    return formEl;
  }

  function renderOverrideGroup(drawn, blocked, presses) {
    const offer = blocked?.override;
    if (!offer) return null;
    const ctx = overrideContextOf(drawn);
    if (state.otherForm && state.otherForm.contextKey !== ctx.key) {
      state.otherForm = null;
    }
    const busy = !canSendChange();
    const overridePress = presses.find((p) => p.action === "override.grant");
    const busyKey = overridePress && (overridePress.stage === "saving" || overridePress.stage === "checking") ? overridePress.meta?.buttonKey : null;
    const highNeed = blocked.need?.state === "given" ? blocked.need.high : null;

    const amountButton = (amount, leftText, rightText, subText, highlight = false) => {
      const payload = buildOverridePayload(drawn, amount);
      const focusId = controlIdentityKey("details-override", payload, ctx.pools);
      const buttonKey = amount === "no-limit" ? "no-limit" : String(round1(amount));
      return reuseNode(
        focusId,
        () => {
          const btn = h("button", { type: "button", "data-focus": focusId, "data-amount": buttonKey });
          btn.addEventListener("click", () => btn._onPress?.());
          return btn;
        },
        (btn) => {
          btn.className = `w-amount${highlight ? " w-first" : ""}`;
          if (busyKey === buttonKey) btn.setAttribute("aria-busy", "true");
          else btn.removeAttribute("aria-busy");
          if (busy) btn.setAttribute("aria-disabled", "true");
          else btn.removeAttribute("aria-disabled");
          btn._onPress = () => {
            if (!canSendChange()) return;
            pressOverride(payload, buttonKey);
          };
          const sig = `${leftText}\0${rightText}\0${subText ?? ""}\0${busyKey === buttonKey}`;
          if (btn._btnSig !== sig) {
            btn._btnSig = sig;
            patchChildren(btn, [
              h("span", null, h("b", null, leftText), subText ? h("small", null, subText) : null),
              h("small", null, busyKey === buttonKey ? createIcon(doc, "loader-circle", "spin") : rightText),
            ]);
          }
        },
      );
    };

    const displayedAmounts = resolveDisplayedAmounts(drawn, offer.amounts, ctx.key);
    const noLimitDay = offer.until ? formatShortDay(offer.until) : "";

    const heading = reuseNode("details-override-head", () =>
      h(
        "p",
        { tabindex: "-1", "data-focus": "details-override-head" },
        h("b", null, "Override"),
        h("span", { class: "b-dim" }, "and the threads it starts"),
      ),
    );

    const anotherControl = state.otherForm
      ? renderAnotherForm(drawn, offer, ctx, busy, overridePress)
      : reuseNode(
          ctx.btnKey,
          () => {
            const btn = h("button", { type: "button", class: "w-amount", "data-focus": ctx.btnKey }, h("span", null, h("b", null, "Another amount")));
            btn.addEventListener("click", () => btn._onPress?.());
            return btn;
          },
          (btn) => {
            if (busy) btn.setAttribute("aria-disabled", "true");
            else btn.removeAttribute("aria-disabled");
            btn._onPress = () => {
              if (!canSendChange()) return;
              state.otherForm = { contextKey: ctx.key, text: "8", tried: false };
              setPendingFocus(ctx.inputKey, { allowFocusEntry: true, select: true });
              render();
            };
          },
        );

    const group = reuseNode("w-over", () => {
      const el = h("div", { class: "w-over", role: "group", "aria-label": "Override" });
      const onEnter = () => {
        state.pointerInOverrideList = true;
      };
      const onLeave = () => {
        if (!state.pointerInOverrideList) return;
        state.pointerInOverrideList = false;
        maybeReorderAmounts();
      };
      el.addEventListener("pointerenter", onEnter);
      el.addEventListener("mouseenter", onEnter);
      el.addEventListener("pointerleave", onLeave);
      el.addEventListener("mouseleave", onLeave);
      el.addEventListener("focusin", () => {
        state.focusInOverrideList = true;
      });
      el.addEventListener("focusout", (e) => {
        const next = e.relatedTarget;
        if (!next || !el.contains(next)) {
          state.focusInOverrideList = false;
          maybeReorderAmounts();
        }
      });
      return el;
    });

    patchChildren(group, [
      heading,
      ...renderPressFeedback("override", presses),
      ...displayedAmounts.map((amount) =>
        amountButton(
          amount,
          pct(amount),
          reserveLeavesText(offer["reserve-left"], amount),
          formatLasts(offer["minutes-for-each-percent"], amount),
          highNeed !== null && round1(amount) === round1(highNeed),
        ),
      ),
      anotherControl,
      amountButton("no-limit", noLimitDay ? `No limit until ${noLimitDay}` : "No limit", "", null, false),
    ]);
    return group;
  }

  function renderMoveControl(drawn, blocked, presses) {
    const ap = blocked?.["another-provider"];
    if (!ap || drawn.state !== "held" || !drawn["held-run"]) return null;
    const busy = !canSendChange();
    const movePress = presses.find((p) => p.action === "thread.move");
    const isBusyMove = Boolean(movePress && (movePress.stage === "saving" || movePress.stage === "checking"));
    const payload = buildMovePayload(drawn, ap);
    const focusId = controlIdentityKey("details-move", payload, ap.pool?.id ? [ap.pool.id] : []);

    const moveBtn = reuseNode(
      focusId,
      () => {
        const btn = h("button", { type: "button", class: "w-amount", "data-focus": focusId });
        btn.addEventListener("click", () => btn._onPress?.());
        return btn;
      },
      (btn) => {
        if (isBusyMove) btn.setAttribute("aria-busy", "true");
        else btn.removeAttribute("aria-busy");
        if (busy) btn.setAttribute("aria-disabled", "true");
        else btn.removeAttribute("aria-disabled");
        btn._onPress = () => {
          if (!canSendChange()) return;
          pressMove(payload, ap["provider-name"]);
        };
        const sig = `${ap.pool?.provider ?? ""}\0${ap["provider-name"]}\0${ap["model-name"]}\0${ap.left}\0${isBusyMove}`;
        if (btn._btnSig !== sig) {
          btn._btnSig = sig;
          patchChildren(btn, [
            h(
              "span",
              { class: "w-go" },
              createProviderMark(doc, ap.pool.provider, 14),
              h(
                "span",
                { class: "w-go-text" },
                h("b", null, `Continue with ${ap["provider-name"]}`),
                h("span", { class: "w-go-model" }, ap["model-name"]),
              ),
            ),
            h("small", null, isBusyMove ? createIcon(doc, "loader-circle", "spin") : `${pct(ap.left)} left`),
          ]);
        }
      },
    );

    const wrap = reuseNode("w-move-wrap", () => h("div", { class: "w-over" }));
    patchChildren(wrap, [...renderPressFeedback("move", presses), moveBtn]);
    return wrap;
  }

  function renderNeedAndAsk(drawn, blocked, presses) {
    if (!blocked) return null;
    const nodes = [];
    const need = blocked.need;
    if (need?.state === "given") {
      nodes.push(
        h(
          "div",
          { class: "w-need" },
          h("p", null, h("b", null, `Needs ${round1(need.low)}–${pct(need.high)}: `), need.what),
          need.how ? h("p", { class: "b-dim b-num" }, need.how) : null,
        ),
      );
    } else if (need?.state === "none") {
      nodes.push(h("p", { class: "b-dim" }, "No estimate"));
    }

    const ask = blocked.ask;
    if (ask && drawn.state === "held" && drawn["held-run"]) {
      const busy = !canSendChange();
      const askPress = presses.find((p) => p.action === "need.ask");
      const isBusyAsk = Boolean(askPress && (askPress.stage === "saving" || askPress.stage === "checking"));
      const payload = buildAskPayload(drawn);
      const focusId = controlIdentityKey("details-ask", payload, threadPoolIds(drawn));
      const askBtn = reuseNode(
        focusId,
        () => {
          const btn = h("button", { type: "button", "data-focus": focusId });
          btn.addEventListener("click", () => btn._onPress?.());
          return btn;
        },
        (btn) => {
          btn.className = ask["worth-it"] ? "b-btn" : "b-link";
          if (isBusyAsk) btn.setAttribute("aria-busy", "true");
          else btn.removeAttribute("aria-busy");
          if (busy) btn.setAttribute("aria-disabled", "true");
          else btn.removeAttribute("aria-disabled");
          btn._onPress = () => {
            if (!canSendChange()) return;
            pressAsk(payload);
          };
          if (btn._busyRendered !== isBusyAsk) {
            btn._busyRendered = isBusyAsk;
            patchChildren(btn, [isBusyAsk ? createIcon(doc, "loader-circle", "spin") : null, doc.createTextNode("Ask what it needs")]);
          }
        },
      );
      const askWrap = reuseNode("w-ask-wrap", () => h("div", { class: "w-ask" }));
      patchChildren(askWrap, [...renderPressFeedback("ask", presses), askBtn, h("small", { class: "b-dim b-num" }, `~${pct(ask.cost)}`)]);
      nodes.push(askWrap);
    } else {
      const askFeedback = renderPressFeedback("ask", presses);
      if (askFeedback.length > 0) nodes.push(...askFeedback);
    }

    return nodes.length > 0 ? nodes : null;
  }

  function render() {
    if (isInteractionLocked()) {
      state.deferredRender = true;
      return;
    }
    state.deferredRender = false;
    const savedFocus = captureFocus(root);
    const explicitFocus = pendingFocusKeys;
    const allowFocusEntry = pendingAllowFocusEntry;
    const selectInput = pendingSelectInput;
    pendingFocusKeys = [];
    pendingAllowFocusEntry = false;
    pendingSelectInput = false;

    const children = [];

    if (!state.scope?.isServerThread || !currentRef()) {
      state.drawnThread = null;
      children.push(h("p", { class: "b-dim" }, "Not started yet"));
      shell.replaceChildren(...children);
      pruneNodeCache();
      clearElapsedTicker();
      return;
    }

    if (state.loading && (!state.callerVerified || !state.threadView)) {
      state.drawnThread = null;
      shell.setAttribute("aria-busy", "true");
      children.push(
        h("i", { class: "b-skel", style: "inline-size:70%" }),
        h("i", { class: "b-skel", style: "inline-size:90%" }),
        h("i", { class: "b-skel", style: "inline-size:50%" }),
      );
      shell.replaceChildren(...children);
      pruneNodeCache();
      clearElapsedTicker();
      return;
    }
    shell.removeAttribute("aria-busy");

    // Before Broam has verified who asks, never render figures or buttons from an earlier session.
    if (!state.callerVerified) {
      state.drawnThread = null;
      if (state.transport?.kind === "denied") {
        children.push(
          h("p", { class: "w-head b-warning" }, createIcon(doc, "plug-zap"), h("span", null, "Broam is not connected")),
          h("p", { class: "b-dim" }, state.transport.message || "Set Broam’s address in Settings → Plugins."),
          h(
            "div",
            { class: "w-pad" },
            typeof host.openSettings === "function"
              ? createButton(doc, h, { text: "Open settings", focusId: "details-settings-btn", onclick: () => host.openSettings() })
              : null,
            createButton(doc, h, { kind: "b-ghost", iconName: "refresh-cw", text: "Retry", focusId: "details-retry-btn", onclick: () => void loadThread() }),
          ),
        );
      } else if (state.transport?.kind === "unauthenticated") {
        children.push(
          h("p", { class: "w-head b-error", role: "alert" }, createIcon(doc, "circle-alert"), h("span", null, "Sign-in ended")),
          h("p", { class: "b-dim" }, state.transport.message),
          h(
            "div",
            { class: "w-pad" },
            createButton(doc, h, { iconName: "refresh-cw", text: "Retry", focusId: "details-retry-btn", onclick: () => void loadThread() }),
          ),
        );
      } else if (state.transport?.kind === "refused") {
        children.push(
          h("p", { class: "b-dim" }, state.transport.message),
          h(
            "div",
            { class: "w-pad" },
            createButton(doc, h, { kind: "b-ghost", iconName: "refresh-cw", text: "Retry", focusId: "details-retry-btn", onclick: () => void loadThread() }),
          ),
        );
      } else if (state.transport?.kind === "unreachable") {
        children.push(
          h("p", { class: "w-head b-warning" }, createIcon(doc, "wifi-off"), h("span", null, "Broam can’t be reached")),
          h("p", { class: "b-dim" }, "Budgets may not be applied."),
          h(
            "div",
            { class: "w-pad" },
            createButton(doc, h, { iconName: "refresh-cw", text: "Retry", focusId: "details-retry-btn", onclick: () => void loadThread() }),
          ),
        );
      }
      shell.replaceChildren(...children.flat().filter(Boolean));
      pruneNodeCache();
      restoreFocus(root, savedFocus, explicitFocus, { allowFocusEntry });
      clearElapsedTicker();
      return;
    }

    const drawn = state.threadView;
    state.drawnThread = drawn;
    const presses = getThreadPresses();

    // Unreachable after figures were loaded: show last-known figures with age, no buttons (except Retry / open presses).
    if (state.transport?.kind === "unreachable") {
      const ageText = state.fetchedAt ? ` Figures from ${formatClockTime(state.fetchedAt)} (${formatAge(state.fetchedAt)}).` : "";
      const openPresses = presses.filter((p) => p.stage === "open");
      const retryUnreachableBtn = reuseNode("details-retry-btn", () =>
        createButton(doc, h, { kind: "b-ghost", iconName: "refresh-cw", text: "Retry", focusId: "details-retry-btn", onclick: () => void loadThread() }),
      );
      children.push(
        h("p", { class: "w-head b-warning", tabindex: "-1", "data-focus": "details-head" }, createIcon(doc, "wifi-off"), h("span", null, "Broam can’t be reached")),
        h("p", { class: "b-dim" }, `Budgets may not be applied.${ageText}`),
        openPresses.length > 0
          ? openPresses.map((openPress) => {
              const retryKey = retryPressFocusKey(openPress);
              const dismissKey = dismissPressFocusKey(openPress);
              const retryBtn = reuseNode(
                retryKey,
                () => {
                  const btn = createButton(doc, h, { kind: "b-primary", text: "Try again", focusId: retryKey });
                  btn.addEventListener("click", () => btn._onPress?.());
                  return btn;
                },
                (btn) => {
                  btn.disabled = anyBusyPress();
                  btn._onPress = () => void retryDetailsPress(openPress);
                },
              );
              const dismissBtn = reuseNode(
                dismissKey,
                () => {
                  const btn = createButton(doc, h, { kind: "b-ghost", text: "Dismiss", focusId: dismissKey });
                  btn.addEventListener("click", () => btn._onPress?.());
                  return btn;
                },
                (btn) => {
                  btn.disabled = anyBusyPress();
                  btn._onPress = () => dismissDetailsPress(openPress);
                },
              );
              const boxKey = `w-press-box:${openPress.scopeKey}:${openPress.changeId}`;
              return reuseNode(
                boxKey,
                () => h("div", { class: "w-press-box", role: "alert" }),
                (el) => {
                  const acts = reuseNode(`${boxKey}:acts`, () => h("div", { class: "b-acts" }));
                  patchChildren(acts, [retryBtn, dismissBtn]);
                  patchChildren(el, [
                    h("p", { class: "b-line b-error" }, createIcon(doc, "circle-alert"), h("span", null, `Outcome unknown: ${openPress.label}.`)),
                    acts,
                  ]);
                },
              );
            })
          : h("div", { class: "w-pad" }, retryUnreachableBtn),
        drawn ? renderUsageRows(drawn) : null,
        drawn ? renderLabelControl(drawn, presses) : null,
      );
      patchChildren(shell, children);
      pruneNodeCache();
      restoreFocus(root, savedFocus, explicitFocus, { allowFocusEntry });
      clearElapsedTicker();
      return;
    }

    if (!drawn) {
      patchChildren(shell, []);
      pruneNodeCache();
      clearElapsedTicker();
      return;
    }

    // Track which feedback places are rendered inline inside their action section;
    // any error or open press whose section vanished after a state transition renders at top.
    const renderedPlaces = new Set(["label"]);
    const openOverrides = (drawn.overrides ?? []).filter((ov) => ov.state === "open");
    const blocked = drawn.blocked;
    const providerLimit = isProviderLimitBlocked(blocked);
    const recentlyWithdrawn = openOverrides.length === 0 && (state.lastWithdrawn || (drawn.running && drawn.overrides?.[0]?.state === "withdrawn"));
    const topFeedbackSlot = [];
    let hasTopHeading = false;

    const makeHead = (key, cls, role, nodes) => {
      hasTopHeading = true;
      return reuseNode(
        key,
        () => h("p", { class: cls, tabindex: "-1", "data-focus": key, role: role ?? null }),
        (el) => {
          el.className = cls;
          if (role) el.setAttribute("role", role);
          else el.removeAttribute("role");
          patchChildren(el, nodes);
        },
      );
    };

    children.push(topFeedbackSlot);

    // 1. Gate / status header (`answering`, `blocked`/`held`, or `continued`).
    if (drawn.state === "answering" && blocked) {
      const since = blocked.need?.state === "asking" ? blocked.need.since : null;
      children.push(
        makeHead("details-head", "w-head b-info", "status", [
          createIcon(doc, "gauge"),
          h("span", null, "Estimating"),
          since ? h("span", { class: "b-num", "data-elapsed-since": since, "aria-hidden": "true" }, formatElapsedSeconds(since)) : null,
        ]),
        blocked.reasons?.length > 0 ? h("ul", { class: "w-why" }, blocked.reasons.map((r) => h("li", null, r.text))) : null,
      );
    } else if (blocked) {
      const reopensText = formatReopens(blocked.reopens, { short: true });
      const firstPoolName = drawn.used?.[0]?.pool?.name ?? "Provider";
      const headingText = providerLimit
        ? `${firstPoolName}’s limit is reached`
        : drawn.state === "held"
          ? `Held until ${reopensText}`
          : drawn.running
            ? `Next turn waits until ${reopensText}`
            : `Next message waits until ${reopensText}`;
      children.push(
        makeHead("details-head", "w-head b-warning", null, [createIcon(doc, "lock"), h("span", null, headingText)]),
        providerLimit && blocked.reasons.length === 1 ? null : h("ul", { class: "w-why" }, blocked.reasons.map((r) => h("li", null, r.text))),
      );
    } else if (drawn.continued) {
      children.push(
        makeHead("details-head", "w-head b-success", null, [createIcon(doc, "circle-check"), h("span", null, `Continued ${formatClockTime(drawn.continued.at)}`)]),
        h("p", { class: "b-dim" }, drawn.continued.text),
      );
    }

    // 2. Active overrides (always rendered whenever Broam gives open overrides, whatever `state` is).
    if (openOverrides.length > 0) {
      renderedPlaces.add("withdraw");
      const summaries = summarizeOpenOverrides(openOverrides);
      const overrideHeadKey = hasTopHeading ? "details-active-override-head" : "details-head";
      children.push(
        makeHead(overrideHeadKey, "w-head b-success", null, [createIcon(doc, "lock-open"), h("span", null, "Override")]),
        summaries.map((s) => {
          const until = formatReopens({ at: s.until, about: false });
          const main = s.noLimit
            ? `No limit on ${s.pool.name} until ${until}`
            : `${round1(s.used)} of ${pct(s.amount)} of ${s.pool.name} used, until ${until}`;
          const who = s.people.length > 0 ? `. ${andList(s.people)}` : "";
          return h("p", { class: "b-dim" }, `${main}${who}`);
        }),
        openOverrides.length > 1
          ? h(
              "p",
              { class: "b-dim" },
              openOverrides.map((ov) => `${ov.by} ${formatOverrideAmount(ov.amount)}`).join(" · "),
            )
          : null,
      );
    } else if (recentlyWithdrawn) {
      children.push(h("p", { class: "b-dim" }, "Override withdrawn. This turn runs to its end."));
    }

    // 3. Moved and ready-work release notices (always rendered whenever Broam gives them, whatever `state` is).
    if (drawn.moved) {
      children.push(
        hasTopHeading
          ? h("p", { class: "w-head b-info" }, createIcon(doc, "arrow-right"), h("span", null, `Moved from ${drawn.moved.from.name} to ${drawn.moved.to.name}`))
          : makeHead("details-head", "w-head b-info", null, [createIcon(doc, "arrow-right"), h("span", null, `Moved from ${drawn.moved.from.name} to ${drawn.moved.to.name}`)]),
        h("p", { class: "b-dim" }, `${drawn.moved.text}, ${formatShortTime(drawn.moved.at)}`),
      );
    }
    if (drawn.release) {
      children.push(
        hasTopHeading
          ? h("p", { class: "w-head b-info" }, createIcon(doc, "hourglass"), h("span", null, "Ready work"))
          : makeHead("details-head", "w-head b-info", null, [createIcon(doc, "hourglass"), h("span", null, "Ready work")]),
        h("p", { class: "b-dim" }, `${round1(drawn.release.used)} of ${pct(drawn.release.amount)} used, since ${formatClockTime(drawn.release.at)}`),
      );
    }

    // 4. Usage rows (always rendered whenever Broam gives them, whatever `state` is).
    const usageNode = renderUsageRows(drawn);
    if (!hasTopHeading) {
      if (usageNode) {
        usageNode.setAttribute("tabindex", "-1");
        usageNode.setAttribute("data-focus", "details-head");
        hasTopHeading = true;
      } else {
        children.push(h("span", { class: "b-sr", tabindex: "-1", "data-focus": "details-head" }, "Budget"));
        hasTopHeading = true;
      }
    }
    children.push(renderEstimatedLine(drawn), usageNode);

    // 5. Ways on when blocked or answering.
    if (drawn.state === "answering" && blocked) {
      if (blocked.override && !providerLimit) renderedPlaces.add("override");
      children.push(providerLimit ? h("p", { class: "b-dim" }, `Resets ${formatReopens(blocked.reopens, { short: true })}. No override.`) : renderOverrideGroup(drawn, blocked, presses));
    } else if (blocked) {
      const reopensText = formatReopens(blocked.reopens, { short: true });
      if (blocked["another-provider"] && drawn.state === "held" && drawn["held-run"]) renderedPlaces.add("move");
      if (blocked.ask && drawn.state === "held" && drawn["held-run"]) renderedPlaces.add("ask");
      if (blocked.override && !providerLimit) renderedPlaces.add("override");
      children.push(
        renderMoveControl(drawn, blocked, presses),
        renderNeedAndAsk(drawn, blocked, presses),
        providerLimit ? h("p", { class: "b-dim" }, `Resets ${reopensText}. No override.`) : renderOverrideGroup(drawn, blocked, presses),
      );
    }

    // 6. Active override withdrawal buttons (always rendered whenever Broam gives open overrides, whatever `state` is).
    if (openOverrides.length > 0) {
      const withdrawWrap = reuseNode("w-withdraw-wrap", () => h("div", { class: "w-pad" }));
      const withdrawBtns = openOverrides.map((ov) => {
        const payload = buildWithdrawPayload(ov);
        const ovPools = (ov.pools ?? []).map((p) => p?.pool?.id).filter(Boolean);
        const focusId = controlIdentityKey("details-withdraw", payload, ovPools);
        const wp = presses.find((p) => p.scopeKey === `${currentPrefix()}withdraw:${ov.id}`);
        const busyWp = Boolean(wp && (wp.stage === "saving" || wp.stage === "checking"));
        const btnLabel = openOverrides.length === 1 ? "Withdraw override" : `Withdraw ${ov.by} (${formatOverrideAmount(ov.amount)})`;
        return reuseNode(
          focusId,
          () => {
            const btn = h("button", { type: "button", class: "b-btn", "data-focus": focusId, "data-override-id": ov.id });
            btn.addEventListener("click", () => btn._onPress?.());
            return btn;
          },
          (btn) => {
            if (busyWp) btn.setAttribute("aria-busy", "true");
            else btn.removeAttribute("aria-busy");
            if (!canSendChange()) btn.setAttribute("aria-disabled", "true");
            else btn.removeAttribute("aria-disabled");
            btn._onPress = () => {
              if (!canSendChange()) return;
              pressWithdraw(payload, ov.id);
            };
            const sig = `${btnLabel}\0${busyWp}`;
            if (btn._btnSig !== sig) {
              btn._btnSig = sig;
              patchChildren(btn, [busyWp ? createIcon(doc, "loader-circle", "spin") : null, doc.createTextNode(btnLabel)]);
            }
          },
        );
      });
      patchChildren(withdrawWrap, withdrawBtns);
      children.push(renderPressFeedback("withdraw", presses), withdrawWrap);
    }

    // 7. Label control (always rendered whatever `state` is).
    children.push(renderLabelControl(drawn, presses));

    // Any error or open press whose section is no longer on screen (for example, `not-held` after a thread went on by itself)
    // is rendered at top so Broam's refusal words stay visible right beside the new state.
    const orphanPlaces = new Set(["top"]);
    if (state.placeError && !renderedPlaces.has(state.placeError.place)) {
      orphanPlaces.add(state.placeError.place);
    }
    for (const press of presses) {
      const p = press.meta?.place ?? "top";
      if (!renderedPlaces.has(p)) orphanPlaces.add(p);
    }
    for (const place of orphanPlaces) {
      topFeedbackSlot.push(...renderPressFeedback(place, presses));
    }

    patchChildren(shell, children);
    pruneNodeCache();
    const focusedKey = restoreFocus(root, savedFocus, explicitFocus, { allowFocusEntry });
    if (selectInput && focusedKey) {
      const el = [...root.querySelectorAll("[data-focus]")].find((n) => n.dataset.focus === focusedKey);
      el?.select?.();
    }
    if (savedFocus?.key && focusedKey && focusedKey !== savedFocus.key) {
      for (const entry of activePressFocus.values()) {
        if (entry?.key === savedFocus.key) entry.key = focusedKey;
      }
    }
    syncElapsedTicker();
  }

  const unsubStore = broamStore.subscribe(signal, (reason, detail) => {
    if (signal?.aborted) return;
    if (reason === "session") {
      resetSessionLocalState();
      if (detail?.callerChanged && state.scope?.isServerThread && currentRef()) {
        state.loading = true;
        render();
        if (isVisible()) void loadThread();
        return;
      }
      render();
      return;
    }
    if (reason === "press-settled" && detail?.press) {
      if (detail.press === lastSettledBySelf) {
        lastSettledBySelf = null;
        return;
      }
      if (detail.press.scopeKey.startsWith(currentPrefix()) && (state.callerVerified || detail.kind === "unauthenticated")) {
        settlePressOutcome(detail, { place: detail.press.meta?.place ?? "top" });
      } else if (detail.ok && state.callerVerified) {
        void loadThread({ silent: true });
      }
      return;
    }
    if (reason === "press") {
      if (detail === lastSettledBySelf) {
        lastSettledBySelf = null;
        return;
      }
      if (detail?.scopeKey?.startsWith(currentPrefix())) {
        render();
      }
      return;
    }
    if (reason === "change" && state.callerVerified && !detail?.scopeKey?.startsWith(currentPrefix())) {
      void loadThread({ silent: true });
    }
  });

  const onVisibilityChange = () => {
    if (signal?.aborted) return;
    if (isVisible()) {
      void loadThread({ silent: true });
    } else {
      pollTimer = clearTimer(pollTimer);
    }
  };
  doc.addEventListener("visibilitychange", onVisibilityChange);

  const dispose = () => {
    unsubSettings();
    unsubStore();
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    win?.removeEventListener("pointerup", onGlobalPointerUp, true);
    win?.removeEventListener("mouseup", onGlobalPointerUp, true);
    win?.removeEventListener("pointercancel", onGlobalPointerCancel, true);
    win?.removeEventListener("keyup", onGlobalKeyUp, true);
    win?.removeEventListener("blur", onWindowBlur);
    resetInteractionState();
    threadController?.abort();
    choicesController?.abort();
    pollTimer = clearTimer(pollTimer);
    clearElapsedTicker();
  };
  signal?.addEventListener("abort", dispose, { once: true });

  render();
  if (state.scope?.isServerThread && currentRef() && isVisible()) {
    void loadThread();
  }

  return {
    update(nextScope) {
      if (signal?.aborted) return;
      const prevRef = currentRef();
      const nextRef = nextScope?.thread ?? null;
      const sameThread =
        Boolean(prevRef && nextRef && prevRef.environmentId === nextRef.environmentId && prevRef.threadId === nextRef.threadId) &&
        Boolean(state.scope?.isServerThread) === Boolean(nextScope?.isServerThread);
      state.scope = nextScope ?? { thread: null, project: null, isServerThread: false };
      if (sameThread) {
        if (state.transport) void loadThread({ silent: true });
        return;
      }
      threadController?.abort();
      choicesController?.abort();
      pollTimer = clearTimer(pollTimer);
      clearElapsedTicker();
      resetInteractionState();
      activePressFocus.clear();
      nodeCache.clear();
      state.loading = Boolean(state.scope.isServerThread && nextRef);
      state.threadView = null;
      state.drawnThread = null;
      state.fetchedAt = null;
      state.transport = null;
      state.placeError = null;
      state.otherForm = null;
      state.labelForm = null;
      state.lastWithdrawn = false;
      state.pointerInOverrideList = false;
      state.focusInOverrideList = false;
      state.pinnedAmountOrder = null;
      state.pinnedOverrideContext = null;
      render();
      if (state.scope.isServerThread && nextRef && isVisible()) {
        void loadThread();
      }
    },
    focus() {
      const target = shell.querySelector(
        '[data-focus^="details-move:"], [data-focus^="details-override:"], [data-focus^="details-withdraw:"], [data-focus="details-label-btn"], [data-focus="details-retry-btn"], button, input, select, [tabindex="0"]',
      );
      target?.focus();
    },
    dispose,
  };
}

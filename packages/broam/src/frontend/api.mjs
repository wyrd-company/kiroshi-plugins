// Broam RPC client, lost-answer retry with the same change-id, chunked thread list loading,
// and session-scoped state shared across contributions in this plugin.
import { CALL_OPERATION, MAX_PAYLOAD_BYTES, MAX_THREADS_PER_CALL, PLUGIN_ID } from "./constants.mjs";
import { newChangeId, utf8Bytes } from "./format.mjs";

const PREFIX = `${PLUGIN_ID}/`;
const MAX_TIMEOUT_MS = 2_147_483_647;

function scheduleUntilDeadline(deadlineMs, fn) {
  let timer = null;
  let cancelled = false;
  const arm = () => {
    if (cancelled) return;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      timer = null;
      fn();
      return;
    }
    if (remaining > MAX_TIMEOUT_MS) {
      timer = setTimeout(arm, MAX_TIMEOUT_MS);
      timer?.unref?.();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (!cancelled) fn();
    }, remaining);
    timer?.unref?.();
  };
  arm();
  return () => {
    cancelled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export function normalizeErrorCode(error) {
  const raw = typeof error?.code === "string" ? error.code : "";
  return raw.startsWith(PREFIX) ? raw.slice(PREFIX.length) : raw || "backend_failed";
}

export function classifyTransportError(error) {
  const code = normalizeErrorCode(error);
  const message = typeof error?.message === "string" && error.message ? error.message : "Broam could not be reached.";
  if (code === "cancelled" || error?.name === "AbortError") return { ok: false, kind: "cancelled", code: "cancelled", message };
  if (code === "denied") return { ok: false, kind: "denied", code, message };
  if (code === "unauthenticated") return { ok: false, kind: "unauthenticated", code, message };
  if (code === "timeout" || code === "backend_failed" || code === "unavailable" || code === "invalid_reply") {
    return { ok: false, kind: "unreachable", code, message };
  }
  return { ok: false, kind: "unreachable", code, message };
}

/** Calls one Broam action through the Controller backend. Enforces the UTF-8 payload cap and session boundary at the common boundary. Never throws. */
export async function callBroam(host, action, payload, { signal, viewSignal } = {}) {
  const isCancelled = () => Boolean(signal?.aborted || viewSignal?.aborted);
  const guardSignal = viewSignal ?? signal;
  if (isCancelled()) return { ok: false, kind: "cancelled", code: "cancelled", message: "Cancelled.", sessionId: broamStore.sessionId };
  broamStore.syncSession(host, guardSignal);
  const requestSessionId = broamStore.sessionId;
  const input = { action, payload };
  const encodedBytes = utf8Bytes(JSON.stringify(input));
  if (encodedBytes > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      kind: "payload_too_large",
      code: "payload_too_large",
      message: "Request is too large to send. Choose fewer items and try again.",
      sessionId: requestSessionId,
    };
  }
  if (typeof host?.callOperation !== "function") {
    return { ok: false, kind: "unreachable", code: "unavailable", message: "Plugin operations are not available.", sessionId: requestSessionId };
  }
  try {
    const reply = await host.callOperation(CALL_OPERATION, {
      target: { kind: "controller" },
      input,
      ...(signal ? { signal } : {}),
    });
    if (isCancelled()) {
      return { ok: false, kind: "cancelled", code: "cancelled", message: "Cancelled.", sessionId: requestSessionId };
    }
    broamStore.syncSession(host, guardSignal);
    if (broamStore.sessionId !== requestSessionId) {
      return { ok: false, kind: "session_changed", code: "session_changed", message: "Session ended.", sessionId: requestSessionId };
    }
    const body = reply?.result;
    if (body && typeof body === "object") {
      if (Object.hasOwn(body, "result")) return { ok: true, result: body.result, sessionId: requestSessionId };
      if (Object.hasOwn(body, "refused")) return { ok: false, kind: "refused", refused: body.refused, sessionId: requestSessionId };
    }
    return { ok: false, kind: "unreachable", code: "invalid_reply", message: "Broam returned an unexpected response.", sessionId: requestSessionId };
  } catch (error) {
    const classified = classifyTransportError(error);
    if (isCancelled() || classified.kind === "cancelled") {
      return { ok: false, kind: "cancelled", code: "cancelled", message: "Cancelled.", sessionId: requestSessionId };
    }
    if (classified.kind === "unauthenticated") {
      if (broamStore.sessionId === requestSessionId) broamStore.endSession();
      return { ...classified, sessionId: requestSessionId };
    }
    broamStore.syncSession(host, guardSignal);
    if (broamStore.sessionId !== requestSessionId) {
      return { ok: false, kind: "session_changed", code: "session_changed", message: "Session ended.", sessionId: requestSessionId };
    }
    return { ...classified, sessionId: requestSessionId };
  }
}

/**
 * Submits a mutating Broam action with a stable `change-id`.
 * When the first answer is lost (unreachable/timeout/backend_failed), automatically retries once
 * with the exact same `change-id` so Broam deduplicates and never applies the change twice.
 */
export async function submitChange(host, action, payload, { changeId, signal, viewSignal, onStage, win } = {}) {
  const id = changeId ?? newChangeId(win);
  const body = { "change-id": id, ...payload };
  const callOpts = { signal, viewSignal: viewSignal ?? signal };
  onStage?.("saving", id);
  const first = await callBroam(host, action, body, callOpts);
  if (first.ok || first.kind !== "unreachable") return { ...first, changeId: id };
  if (signal?.aborted || viewSignal?.aborted) return { ...first, changeId: id };
  onStage?.("checking", id);
  const second = await callBroam(host, action, body, callOpts);
  return { ...second, changeId: id };
}

/**
 * Splits a list of Kiroshi `ThreadRef`s into Broam `threads` payload chunks,
 * each with at most 100 threads and at most 60,000 UTF-8 bytes as JSON (including the RPC envelope).
 */
export function chunkThreads(threads) {
  if (!threads || threads.length === 0) return [[]];
  const chunks = [];
  let current = [];
  // Full input envelope `{"action":"threads","payload":{"threads":[]}}` is 45 bytes.
  const ENVELOPE_BYTES = utf8Bytes(JSON.stringify({ action: "threads", payload: { threads: [] } }));
  let bytes = ENVELOPE_BYTES;
  for (const ref of threads) {
    const item = { workspace: ref.environmentId, thread: ref.threadId };
    const itemBytes = utf8Bytes(JSON.stringify(item));
    const sep = current.length === 0 ? 0 : 1;
    if (current.length > 0 && (current.length >= MAX_THREADS_PER_CALL || bytes + sep + itemBytes > MAX_PAYLOAD_BYTES)) {
      chunks.push(current);
      current = [item];
      bytes = ENVELOPE_BYTES + itemBytes;
    } else {
      current.push(item);
      bytes += sep + itemBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

const CAN_SPLIT_CODES = new Set(["backend_failed", "invalid_reply", "payload_too_large"]);

async function fetchThreadsChunk(host, chunk, { signal, viewSignal, splitsLeft = 2 } = {}) {
  const answer = await callBroam(host, "threads", { threads: chunk }, { signal, viewSignal });
  if (answer.ok || answer.kind === "cancelled" || answer.kind === "session_changed") return answer;
  if (splitsLeft > 0 && chunk.length > 1 && CAN_SPLIT_CODES.has(answer.code)) {
    const mid = Math.ceil(chunk.length / 2);
    const left = await fetchThreadsChunk(host, chunk.slice(0, mid), { signal, viewSignal, splitsLeft: splitsLeft - 1 });
    if (!left.ok) return left;
    const right = await fetchThreadsChunk(host, chunk.slice(mid), { signal, viewSignal, splitsLeft: splitsLeft - 1 });
    if (!right.ok) return right;
    return {
      ok: true,
      result: {
        threads: [...(left.result.threads ?? []), ...(right.result.threads ?? [])],
        budgets: right.result.budgets ?? left.result.budgets ?? [],
        "work-types": right.result["work-types"] ?? left.result["work-types"] ?? [],
      },
    };
  }
  return answer;
}

/**
 * Reads the Broam budget & work type for all listed threads across chunks.
 * On a reply-too-large failure (`backend_failed`/`invalid_reply`), splits a chunk in half at most twice.
 * Takes `budgets` and `work-types` whole from the last chunk's answer.
 */
export async function fetchThreads(host, threads, { signal, viewSignal } = {}) {
  const chunks = chunkThreads(threads);
  const entries = [];
  let budgets = [];
  let workTypes = [];
  for (const chunk of chunks) {
    const answer = await fetchThreadsChunk(host, chunk, { signal, viewSignal, splitsLeft: 2 });
    if (!answer.ok) return answer;
    entries.push(...(answer.result.threads ?? []));
    budgets = answer.result.budgets ?? [];
    workTypes = answer.result["work-types"] ?? [];
  }
  return { ok: true, result: { threads: entries, budgets, "work-types": workTypes } };
}

/**
 * Session-scoped store shared between the budget page and thread fields (and future details/composer).
 * Holds immutable open press records (action, exact payload, change-id, sessionId) and independent
 * Undo entries (each alive until its own `undo-until`) so they outlast draft edits, closed forms,
 * settings refreshes, and leaving the page.
 *
 * A session ends only on Kiroshi's certain sign-out signals: `onSettingsChange(null)` / `getSettings()`
 * becoming `null` after settings were present, or an `unauthenticated` response from `callOperation`.
 */
export const broamStore = {
  sessionId: 0,
  hasSeenSettings: false,
  callerKey: null, // Reserved for an opaque caller key when Broam's overview carries one.
  overview: null,
  presses: new Map(),
  undos: [],
  listeners: new Set(),

  _clearAllUndos() {
    for (const entry of this.undos) entry.cancelTimer?.();
    this.undos = [];
  },

  endSession() {
    this.sessionId += 1;
    this.hasSeenSettings = false;
    this.callerKey = null;
    this.overview = null;
    this.presses.clear();
    this._clearAllUndos();
    this.notify("session");
  },

  // Reserved hook for a future opaque caller key on Broam's overview; no-op while absent.
  syncCaller(callerKey) {
    if (typeof callerKey !== "string" || !callerKey) return;
    if (this.callerKey !== null && this.callerKey !== callerKey) {
      this.endSession();
    }
    this.callerKey = callerKey;
  },

  observeSettings(snapshot) {
    if (snapshot === null) {
      if (this.hasSeenSettings) this.endSession();
    } else if (snapshot !== undefined) {
      this.hasSeenSettings = true;
    }
  },

  syncSession(host, signal) {
    // A view or field whose signal has aborted has ended; Kiroshi's guarded getSettings()
    // returns null for disposed views even while the user remains signed in.
    if (signal?.aborted) return;
    if (typeof host?.getSettings === "function") {
      this.observeSettings(host.getSettings());
    }
  },

  subscribeHost(host, signal) {
    if (signal?.aborted) return () => {};
    this.syncSession(host, signal);
    if (typeof host?.onSettingsChange !== "function") return () => {};
    let active = true;
    const unsub = host.onSettingsChange((next) => {
      if (active && !signal?.aborted) this.observeSettings(next);
    });
    const cleanup = () => {
      if (!active) return;
      active = false;
      if (typeof unsub === "function") unsub();
    };
    signal?.addEventListener("abort", cleanup, { once: true });
    return cleanup;
  },

  setOverview(overview, sessionId = this.sessionId) {
    if (sessionId !== this.sessionId) return false;
    this.overview = overview;
    this.notify("overview");
    return true;
  },

  getPresses(host, signal) {
    if (host) this.syncSession(host, signal);
    return [...this.presses.values()].filter((press) => press.sessionId === this.sessionId);
  },

  getPress(scopeKey, host, signal) {
    if (host) this.syncSession(host, signal);
    const press = this.presses.get(scopeKey) ?? null;
    return press && press.sessionId === this.sessionId ? press : null;
  },

  hasOpenPress(scopeKey, host, signal) {
    return Boolean(this.getPress(scopeKey, host, signal));
  },

  getUndos(host, signal) {
    if (host) this.syncSession(host, signal);
    const now = Date.now();
    let pruned = false;
    const kept = [];
    for (const entry of this.undos) {
      if (entry.sessionId !== this.sessionId || entry.undoUntilMs <= now) {
        entry.cancelTimer?.();
        pruned = true;
      } else {
        kept.push(entry);
      }
    }
    if (pruned) this.undos = kept;
    return [...this.undos];
  },

  addUndo({ changeId, text, undoUntil, sessionId = this.sessionId, silent = false }) {
    if (sessionId !== this.sessionId) return false;
    const undoUntilMs = undoUntil ? Date.parse(undoUntil) : NaN;
    if (!changeId || !Number.isFinite(undoUntilMs) || undoUntilMs <= Date.now()) return false;
    this.removeUndo(changeId, { silent: true });
    const sessionAtAdd = this.sessionId;
    const entry = {
      changeId,
      text,
      undoUntil,
      undoUntilMs,
      sessionId: sessionAtAdd,
      cancelTimer: null,
    };
    entry.cancelTimer = scheduleUntilDeadline(undoUntilMs, () => {
      if (this.sessionId !== sessionAtAdd) return;
      this.removeUndo(changeId);
    });
    this.undos = [entry, ...this.undos];
    if (!silent) this.notify("undo");
    return true;
  },

  removeUndo(changeId, { silent = false } = {}) {
    const idx = this.undos.findIndex((entry) => entry.changeId === changeId);
    if (idx === -1) return false;
    const [removed] = this.undos.splice(idx, 1);
    removed.cancelTimer?.();
    if (!silent) this.notify("undo");
    return true;
  },

  async startPress({ host, scopeKey, action, payload, label, summary, win, signal, isUndo = false, undoTargetId = null, onSettled = null }) {
    if (signal?.aborted) return { ok: false, kind: "cancelled" };
    this.syncSession(host, signal);
    const existing = this.getPress(scopeKey, host, signal);
    if (existing) return { ok: false, kind: "blocked", press: existing };

    const id = newChangeId(win);
    const press = {
      id,
      scopeKey,
      action,
      payload: structuredClone(payload),
      label,
      summary: summary ?? label,
      sessionId: this.sessionId,
      stage: "saving",
      needsRecheck: false,
      error: null,
      isUndo,
      undoTargetId,
    };
    this.presses.set(scopeKey, press);
    this.notify("press", press);
    return this._runPress(press, host, signal, onSettled);
  },

  async retryPress(scopeKey, host, { signal, onSettled = null } = {}) {
    if (signal?.aborted) return { ok: false, kind: "cancelled" };
    this.syncSession(host, signal);
    const press = this.getPress(scopeKey, host, signal);
    if (!press || press.stage !== "open") return { ok: false, kind: "missing" };
    return this._runPress(press, host, signal, onSettled);
  },

  /**
   * Automatically re-checks any press that was cancelled when its view ended, sending the exact same
   * record once more with stage "checking" as soon as a living page or thread field is mounted again.
   */
  recheckCancelledPresses(host, signal) {
    if (signal?.aborted || typeof host?.callOperation !== "function") return Promise.resolve([]);
    const pending = this.getPresses(host, signal).filter((press) => press.stage === "open" && press.needsRecheck);
    if (pending.length === 0) return Promise.resolve([]);
    const runs = [];
    for (const press of pending) {
      // Claim synchronously before awaiting so sibling mounts never send duplicate re-checks.
      press.needsRecheck = false;
      press.stage = "checking";
      press.error = null;
      this.notify("press", press);
      runs.push(this._runPress(press, host, signal, null, { singleCheck: true }));
    }
    return Promise.all(runs);
  },

  async _runPress(press, host, signal, onSettled = null, { singleCheck = false } = {}) {
    if (!singleCheck) {
      press.stage = "saving";
      press.needsRecheck = false;
      press.error = null;
      this.notify("press", press);
    }

    const answer = singleCheck
      ? {
          ...(await callBroam(host, press.action, { "change-id": press.id, ...press.payload }, { signal, viewSignal: signal })),
          changeId: press.id,
        }
      : await submitChange(host, press.action, press.payload, {
          changeId: press.id,
          signal,
          viewSignal: signal,
          onStage: (stage) => {
            if (this.presses.get(press.scopeKey) === press && press.sessionId === this.sessionId) {
              press.stage = stage;
              this.notify("press", press);
            }
          },
        });

    if (answer.kind === "unauthenticated") {
      const settled = { ...answer, changeId: press.id, press };
      onSettled?.(settled);
      this.notify("press-settled", settled);
      return settled;
    }

    if (press.sessionId !== this.sessionId || answer.kind === "session_changed") {
      return { ok: false, kind: "session_changed", press };
    }

    if (answer.ok) {
      if (this.presses.get(press.scopeKey) === press) {
        this.presses.delete(press.scopeKey);
      }
      if (answer.result?.division && this.overview) {
        this.overview = { ...this.overview, division: answer.result.division };
      }
      const summaryText = typeof press.summary === "function" ? press.summary(answer.result) : press.summary;
      let addedUndo = false;
      if (press.isUndo && press.undoTargetId) {
        this.removeUndo(press.undoTargetId, { silent: true });
      } else {
        addedUndo = this.addUndo({
          changeId: press.id,
          text: summaryText,
          undoUntil: answer.result?.["undo-until"] ?? null,
          sessionId: press.sessionId,
          silent: true,
        });
      }
      const settled = { ...answer, changeId: press.id, press, summaryText, addedUndo };
      onSettled?.(settled);
      this.notify("press-settled", settled);
      this.notify("change", press);
      return settled;
    }

    if (answer.kind === "refused" || answer.kind === "payload_too_large") {
      if (this.presses.get(press.scopeKey) === press) {
        this.presses.delete(press.scopeKey);
      }
      const settled = { ...answer, changeId: press.id, press };
      onSettled?.(settled);
      this.notify("press-settled", settled);
      return settled;
    }

    press.stage = "open";
    press.needsRecheck = answer.kind === "cancelled";
    press.error = answer.kind === "cancelled" ? "Left the page before Broam answered." : answer.message;
    const settled = { ...answer, changeId: press.id, press };
    onSettled?.(settled);
    this.notify("press", press);
    return settled;
  },

  notify(reason = "change", detail = null) {
    for (const listener of [...this.listeners]) listener(reason, detail);
  },

  subscribe(signal, listener) {
    this.listeners.add(listener);
    signal?.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
    return () => this.listeners.delete(listener);
  },
};

// Broam RPC client, lost-answer retry with the same change-id, chunked thread list loading,
// and session-scoped state shared across contributions in this plugin.
import { CALL_OPERATION, MAX_PAYLOAD_BYTES, MAX_THREADS_PER_CALL, PLUGIN_ID } from "./constants.mjs";
import { newChangeId, utf8Bytes } from "./format.mjs";

const PREFIX = `${PLUGIN_ID}/`;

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

/** Calls one Broam action through the Controller backend. Enforces the UTF-8 payload cap at the common boundary. Never throws. */
export async function callBroam(host, action, payload, { signal } = {}) {
  if (signal?.aborted) return { ok: false, kind: "cancelled", code: "cancelled", message: "Cancelled." };
  const input = { action, payload };
  const encodedBytes = utf8Bytes(JSON.stringify(input));
  if (encodedBytes > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      kind: "payload_too_large",
      code: "payload_too_large",
      message: "Request is too large to send. Choose fewer items and try again.",
    };
  }
  if (typeof host?.callOperation !== "function") {
    return { ok: false, kind: "unreachable", code: "unavailable", message: "Plugin operations are not available." };
  }
  try {
    const reply = await host.callOperation(CALL_OPERATION, {
      target: { kind: "controller" },
      input,
      ...(signal ? { signal } : {}),
    });
    const body = reply?.result;
    if (body && typeof body === "object") {
      if (Object.hasOwn(body, "result")) return { ok: true, result: body.result };
      if (Object.hasOwn(body, "refused")) return { ok: false, kind: "refused", refused: body.refused };
    }
    return { ok: false, kind: "unreachable", code: "invalid_reply", message: "Broam returned an unexpected response." };
  } catch (error) {
    return classifyTransportError(error);
  }
}

/**
 * Submits a mutating Broam action with a stable `change-id`.
 * When the first answer is lost (unreachable/timeout/backend_failed), automatically retries once
 * with the exact same `change-id` so Broam deduplicates and never applies the change twice.
 */
export async function submitChange(host, action, payload, { changeId, signal, onStage, win } = {}) {
  const id = changeId ?? newChangeId(win);
  const body = { "change-id": id, ...payload };
  onStage?.("saving", id);
  const first = await callBroam(host, action, body, { signal });
  if (first.ok || first.kind !== "unreachable") return { ...first, changeId: id };
  if (signal?.aborted) return { ...first, changeId: id };
  onStage?.("checking", id);
  const second = await callBroam(host, action, body, { signal });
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

async function fetchThreadsChunk(host, chunk, { signal, splitsLeft = 2 } = {}) {
  const answer = await callBroam(host, "threads", { threads: chunk }, { signal });
  if (answer.ok || answer.kind === "cancelled") return answer;
  if (splitsLeft > 0 && chunk.length > 1 && CAN_SPLIT_CODES.has(answer.code)) {
    const mid = Math.ceil(chunk.length / 2);
    const left = await fetchThreadsChunk(host, chunk.slice(0, mid), { signal, splitsLeft: splitsLeft - 1 });
    if (!left.ok) return left;
    const right = await fetchThreadsChunk(host, chunk.slice(mid), { signal, splitsLeft: splitsLeft - 1 });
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
export async function fetchThreads(host, threads, { signal } = {}) {
  const chunks = chunkThreads(threads);
  const entries = [];
  let budgets = [];
  let workTypes = [];
  for (const chunk of chunks) {
    const answer = await fetchThreadsChunk(host, chunk, { signal, splitsLeft: 2 });
    if (!answer.ok) return answer;
    entries.push(...(answer.result.threads ?? []));
    budgets = answer.result.budgets ?? [];
    workTypes = answer.result["work-types"] ?? [];
  }
  return { ok: true, result: { threads: entries, budgets, "work-types": workTypes } };
}

/**
 * Session-scoped store shared between the budget page and thread fields (and future details/composer).
 * Holds immutable open press records (action, exact payload, change-id, session) so each press
 * outlasts draft edits, closed forms, and leaving the page until its outcome is known, and resets
 * completely when another person signs in.
 */
export const broamStore = {
  session: undefined,
  overview: null,
  presses: new Map(),
  listeners: new Set(),

  syncSession(host) {
    const snapshot = typeof host?.getSettings === "function" ? host.getSettings() : undefined;
    if (snapshot !== undefined && snapshot !== this.session) {
      this.overview = null;
      this.presses.clear();
      this.session = snapshot;
    }
  },

  setOverview(overview) {
    this.overview = overview;
    this.notify("overview");
  },

  getPresses(host) {
    if (host) this.syncSession(host);
    return [...this.presses.values()].filter((press) => press.session === this.session);
  },

  getPress(scopeKey, host) {
    if (host) this.syncSession(host);
    const press = this.presses.get(scopeKey) ?? null;
    return press && press.session === this.session ? press : null;
  },

  hasOpenPress(scopeKey, host) {
    return Boolean(this.getPress(scopeKey, host));
  },

  async startPress({ host, scopeKey, action, payload, label, summary, win, signal, isUndo = false, undoTargetId = null }) {
    this.syncSession(host);
    const existing = this.getPress(scopeKey);
    if (existing) return { ok: false, kind: "blocked", press: existing };

    const id = newChangeId(win);
    const press = {
      id,
      scopeKey,
      action,
      payload: structuredClone(payload),
      label,
      summary: summary ?? label,
      session: this.session,
      stage: "saving",
      error: null,
      isUndo,
      undoTargetId,
    };
    this.presses.set(scopeKey, press);
    this.notify("press");
    return this._runPress(press, host, signal);
  },

  async retryPress(scopeKey, host, { signal } = {}) {
    this.syncSession(host);
    const press = this.getPress(scopeKey);
    if (!press || press.stage !== "open") return { ok: false, kind: "missing" };
    return this._runPress(press, host, signal);
  },

  async _runPress(press, host, signal) {
    press.stage = "saving";
    press.error = null;
    this.notify("press");

    const answer = await submitChange(host, press.action, press.payload, {
      changeId: press.id,
      signal,
      onStage: (stage) => {
        if (this.presses.get(press.scopeKey) === press && press.session === this.session) {
          press.stage = stage;
          this.notify("press");
        }
      },
    });

    if (press.session !== this.session) {
      return { ok: false, kind: "session_changed", press };
    }

    if (answer.ok || answer.kind === "refused" || answer.kind === "payload_too_large") {
      if (this.presses.get(press.scopeKey) === press) {
        this.presses.delete(press.scopeKey);
      }
      this.notify("press");
      return { ...answer, changeId: press.id, press };
    }

    press.stage = "open";
    press.error = answer.kind === "cancelled" ? "Left the page before Broam answered." : answer.message;
    this.notify("press");
    return { ...answer, changeId: press.id, press };
  },

  notify(reason = "change") {
    for (const listener of [...this.listeners]) listener(reason);
  },

  subscribe(signal, listener) {
    this.listeners.add(listener);
    signal?.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
    return () => this.listeners.delete(listener);
  },
};

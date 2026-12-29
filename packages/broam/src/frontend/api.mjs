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

/** Calls one Broam action through the Controller backend. Never throws. */
export async function callBroam(host, action, payload, { signal } = {}) {
  if (signal?.aborted) return { ok: false, kind: "cancelled", code: "cancelled", message: "Cancelled." };
  if (typeof host?.callOperation !== "function") {
    return { ok: false, kind: "unreachable", code: "unavailable", message: "Plugin operations are not available." };
  }
  try {
    const reply = await host.callOperation(CALL_OPERATION, {
      target: { kind: "controller" },
      input: { action, payload },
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
 * each with at most 100 threads and at most 60,000 UTF-8 bytes as JSON.
 */
export function chunkThreads(threads) {
  if (!threads || threads.length === 0) return [[]];
  const chunks = [];
  let current = [];
  // Envelope `{"threads":[]}` is 14 bytes.
  let bytes = 14;
  for (const ref of threads) {
    const item = { workspace: ref.environmentId, thread: ref.threadId };
    const itemBytes = utf8Bytes(JSON.stringify(item));
    const sep = current.length === 0 ? 0 : 1;
    if (current.length > 0 && (current.length >= MAX_THREADS_PER_CALL || bytes + sep + itemBytes > MAX_PAYLOAD_BYTES)) {
      chunks.push(current);
      current = [item];
      bytes = 14 + itemBytes;
    } else {
      current.push(item);
      bytes += sep + itemBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Reads the Broam budget & work type for all listed threads across chunks.
 * Takes `budgets` and `work-types` whole from the last chunk's answer.
 */
export async function fetchThreads(host, threads, { signal } = {}) {
  const chunks = chunkThreads(threads);
  const entries = [];
  let budgets = [];
  let workTypes = [];
  for (const chunk of chunks) {
    const answer = await callBroam(host, "threads", { threads: chunk }, { signal });
    if (!answer.ok) return answer;
    entries.push(...(answer.result.threads ?? []));
    budgets = answer.result.budgets ?? [];
    workTypes = answer.result["work-types"] ?? [];
  }
  return { ok: true, result: { threads: entries, budgets, "work-types": workTypes } };
}

/**
 * Session-scoped store shared between the budget page and thread fields (and future details/composer).
 * Resets automatically when Kiroshi replaces the settings snapshot on a new sign-in.
 */
export const broamStore = {
  session: null,
  overview: null,
  listeners: new Set(),

  syncSession(host) {
    const snapshot = typeof host?.getSettings === "function" ? host.getSettings() : undefined;
    if (snapshot !== undefined && snapshot !== this.session) {
      this.overview = null;
      this.session = snapshot;
    }
  },

  setOverview(overview) {
    this.overview = overview;
    this.notify("overview");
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

// Formatting and key helpers. Never calculates budget rules or divisions.

export const round1 = (value) => Math.round(value * 10) / 10;

export const pct = (value) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return "–";
  return `${round1(value)}%`;
};

export const andList = (items) => {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
};

export const workTypeLabel = (slug) => {
  if (!slug) return "";
  const spaced = String(slug).replaceAll("-", " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

export const utf8Bytes = (text) => new TextEncoder().encode(text).length;

/** Deterministic key for matching a previewed payload against the exact payload to save. */
export const payloadSignature = (value) => JSON.stringify(value);

export function newChangeId(win) {
  const cryptoObj = win?.crypto ?? globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === "function") return cryptoObj.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoObj?.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u, "$1-$2-$3-$4-$5");
}

function safeDate(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Formats a UTC timestamp as "Thu 14:00" (or "Wed 09:00") in the viewer's local time. */
export function formatShortTime(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", ...(timeZone ? { timeZone } : {}) }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(date);
  return `${weekday} ${time}`;
}

/** Formats a UTC timestamp as "Wednesday 09:00" in the viewer's local time. */
export function formatLongTime(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long", ...(timeZone ? { timeZone } : {}) }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(date);
  return `${weekday} ${time}`;
}

/** Formats a UTC timestamp as "09:48" in the viewer's local time. */
export function formatClockTime(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** Formats a UTC timestamp as "12 January". */
export function formatDate(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", ...(timeZone ? { timeZone } : {}) }).format(date);
}

export function formatShortDay(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** Formats a future duration from `nowMs` to `iso`, such as "2d 23h" or "4h 10m". */
export function formatDurationUntil(iso, nowMs = Date.now()) {
  const date = safeDate(iso);
  if (!date) return "";
  const diffMin = Math.max(0, Math.round((date.getTime() - nowMs) / 60_000));
  if (diffMin < 1) return "< 1m";
  const days = Math.floor(diffMin / 1440);
  const hours = Math.floor((diffMin % 1440) / 60);
  const mins = diffMin % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

/** Formats how old `iso` is relative to `nowMs`, such as "3m ago" or "just now". */
export function formatAge(iso, nowMs = Date.now()) {
  const date = safeDate(iso);
  if (!date) return "";
  const diffMin = Math.max(0, Math.floor((nowMs - date.getTime()) / 60_000));
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/** Formats a Broam `Reopening` object, always adding "about" when `reopening.about` is true. */
export function formatReopens(reopening, { short = true, timeZone } = {}) {
  if (!reopening?.at) return "";
  const formatted = short ? formatShortTime(reopening.at, { timeZone }) : formatLongTime(reopening.at, { timeZone });
  return reopening.about ? `about ${formatted}` : formatted;
}

export function sourceKey(source) {
  if (source.kind === "workspace") return `ws:${source.workspace}`;
  if (source.kind === "project") return `pr:${source.workspace}/${source.project}`;
  return `tg:${source["thread-group"]}`;
}

export function sameSource(a, b) {
  return sourceKey(a) === sourceKey(b);
}

export function targetKey(target) {
  if (target.kind === "reserve") return "reserve";
  if (target.kind === "type-cap") return `cap:${target["work-type"]}`;
  return `budget:${target.budget}`;
}

export function targetName(division, target) {
  if (target.kind === "reserve") return "Reserve";
  if (target.kind === "type-cap") return workTypeLabel(target["work-type"]);
  return division.budgets.find((b) => b.id === target.budget)?.name ?? target.budget;
}

/** Returns the starting share and pool-exception flag for `target` on `poolId` in `division`. */
export function startingShareOf(division, target, poolId) {
  if (!division || !target) return { exists: false, share: null, differs: false };
  if (target.kind === "reserve") {
    const reserve = division.reserve;
    if (!reserve) return { exists: false, share: null, differs: false };
    if (poolId === null) return { exists: true, share: reserve.share, differs: false };
    const pool = (reserve.pools ?? []).find((p) => p.pool === poolId);
    return pool ? { exists: true, share: pool.share, differs: Boolean(pool.differs) } : { exists: false, share: null, differs: false };
  }
  if (target.kind === "type-cap") {
    const cap = (division.caps ?? []).find((c) => c["work-type"] === target["work-type"]);
    if (!cap) return { exists: false, share: null, differs: false };
    if (poolId === null) return { exists: true, share: cap.share, differs: false };
    const pool = (cap.pools ?? []).find((p) => p.pool === poolId);
    return pool ? { exists: true, share: pool.share, differs: Boolean(pool.differs) } : { exists: false, share: null, differs: false };
  }
  const budget = (division.budgets ?? []).find((b) => b.id === target.budget);
  if (!budget) return { exists: false, share: null, differs: false };
  if (poolId === null) return { exists: true, share: budget.share, differs: false };
  const pool = (budget.pools ?? []).find((p) => p.pool === poolId);
  return pool ? { exists: true, share: pool.share, differs: Boolean(pool.differs) } : { exists: false, share: null, differs: false };
}

/** True when setting `share` (or `clear`) produces no net change against `starting`. */
export function isUnchangedShare(starting, { share = null, clear = false }, poolId) {
  if (!starting?.exists) return Boolean(clear);
  if (clear) return poolId !== null ? !starting.differs : false;
  if (starting.share === null || share === null) return false;
  return round1(share) === round1(starting.share);
}

export const DIVISION_CHANGED_MESSAGE = "The division of the week changed since you saw it.";

export const sameTrimmed = (a, b) => String(a ?? "").trim() === String(b ?? "").trim();

/** Returns the budget id that directly lists `key` in its covers in `division`, or `null`. */
export function directCoverOwner(division, key) {
  for (const b of division?.budgets ?? []) {
    if ((b.covers ?? []).some((s) => sourceKey(s) === key)) return b.id;
  }
  return null;
}

/** Normalizes a share/limit/reserve draft input against `prevBase` so base and draft states compare uniformly. */
export function shareFieldState(prevBase, { text = "", clear = false }, poolId) {
  if (clear) {
    if (!prevBase?.exists) return { exists: false, share: null, differs: false };
    if (poolId !== null) {
      return prevBase.differs ? { exists: true, share: null, differs: false, cleared: true } : prevBase;
    }
    return { exists: false, share: null, differs: false };
  }
  const parsed = parsePercentInput(text);
  if (!parsed.ok) return { invalid: true, raw: String(text) };
  if (poolId !== null) {
    const unchanged = prevBase?.exists && prevBase.share !== null && round1(parsed.value) === round1(prevBase.share);
    return { exists: true, share: round1(parsed.value), differs: unchanged ? Boolean(prevBase.differs) : true };
  }
  return { exists: true, share: round1(parsed.value), differs: false };
}

/** True when two normalized share/limit/reserve states represent the same value. */
export function sameShareState(a, b) {
  if (a?.invalid || b?.invalid) return Boolean(a?.invalid && b?.invalid && a.raw === b.raw);
  if (Boolean(a?.cleared) !== Boolean(b?.cleared)) return false;
  if (Boolean(a?.exists) !== Boolean(b?.exists)) return false;
  if (Boolean(a?.differs) !== Boolean(b?.differs)) return false;
  if (a?.share === null || a?.share === undefined) return b?.share === null || b?.share === undefined;
  if (b?.share === null || b?.share === undefined) return false;
  return round1(a.share) === round1(b.share);
}

/**
 * Reconciles one form field when rebuilding on a newer division.
 * Compares the division the form had before (`prevBase`) with the new division (`nextBase`):
 * - If another session changed the field (`!same(prevBase, nextBase)`), take `nextBase` and drop the person's change.
 *   Reports `conflict: true` when the person had an active change (`!same(current, prevBase)`).
 * - Otherwise (`same(prevBase, nextBase)`), keep `current`.
 */
export function rebaseField({ prevBase, nextBase, current, same = Object.is }) {
  const peerChanged = !same(prevBase, nextBase);
  const userChanged = !same(current, prevBase);
  if (peerChanged) {
    return { value: nextBase, changed: false, conflict: userChanged };
  }
  return { value: current, changed: userChanged, conflict: false };
}

/**
 * Single rule for every choice field (<select>) when its available choices renew:
 * a choice that is still available (or equals what is saved, or is empty when allowed) stays;
 * a gone choice falls back to what is saved (`saved`, the value the form started from), never to nothing
 * unless `saved` itself is empty and allowed, or falls back to the first remaining valid choice for new-item forms.
 */
export function reconcileChoiceField({ current, saved, validValues, allowEmpty = false, savedAlwaysValid = false }) {
  const cur = current ?? "";
  const base = saved ?? "";
  const list = validValues ?? [];
  const valid = new Set(list);
  if (cur === "" && (allowEmpty || list.length === 0)) return { value: "", conflict: false };
  if (cur === base && (savedAlwaysValid || valid.has(base) || (base === "" && allowEmpty))) {
    return { value: cur, conflict: false };
  }
  if (valid.has(cur)) return { value: cur, conflict: false };
  const baseUsable = base !== "" ? savedAlwaysValid || valid.has(base) : allowEmpty;
  const fallback = baseUsable ? base : list[0] ?? "";
  return { value: fallback, conflict: true };
}

export function poolNameById(division, poolId) {
  return division?.pools?.find((p) => p.id === poolId)?.name ?? "provider";
}

/** Summarizes a budget's `covers` array in words using the workspaces and thread groups from `overview`. */
export function describeCovers(covers, overview) {
  const workspaces = overview?.workspaces ?? [];
  const groups = overview?.["thread-groups"] ?? [];
  const envNames = [];
  const projectNames = [];
  const groupNames = [];
  for (const source of covers ?? []) {
    if (source.kind === "workspace") {
      const ws = workspaces.find((w) => w.id === source.workspace);
      envNames.push(ws?.name ?? source.workspace);
    } else if (source.kind === "project") {
      const ws = workspaces.find((w) => w.id === source.workspace);
      const proj = ws?.projects.find((p) => p.id === source.project);
      projectNames.push(proj?.name ?? source.project);
    } else if (source.kind === "thread-group") {
      const grp = groups.find((g) => g.id === source["thread-group"]);
      groupNames.push(grp?.name ?? source["thread-group"]);
    }
  }
  const parts = [];
  if (envNames.length) parts.push(andList(envNames));
  if (projectNames.length) parts.push(`${projectNames.length > 1 ? "projects" : "project"} ${andList(projectNames)}`);
  if (groupNames.length) parts.push(`thread ${groupNames.length > 1 ? "groups" : "group"} ${andList(groupNames)}`);
  return andList(parts);
}

/** Parses a percentage input (tenths supported) within [0, 100]. */
export function parsePercentInput(raw) {
  const cleaned = String(raw ?? "").trim().replace(/%$/u, "").trim();
  if (cleaned === "") return { ok: false, message: "Enter a number." };
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { ok: false, message: "Not a number." };
  if (value < 0 || value > 100) return { ok: false, message: "0% to 100%." };
  return { ok: true, value: round1(value) };
}

/** Parses an override amount: tenths from 0.1 to 100. Rejects zero, out-of-range, and finer than tenths. */
export function parseOverrideAmount(raw) {
  const cleaned = String(raw ?? "").trim().replace(/%$/u, "").trim();
  if (cleaned === "") return { ok: false, message: "From 0.1 to 100" };
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0.1 || value > 100) return { ok: false, message: "From 0.1 to 100" };
  const rounded = round1(value);
  if (Math.abs(value - rounded) > 1e-9) return { ok: false, message: "From 0.1 to 100, in tenths" };
  return { ok: true, value: rounded };
}

/** Formats about how long an override lasts at `minutesPerPercent`, or `null` when unknown. */
export function formatLasts(minutesPerPercent, amount) {
  if (minutesPerPercent === null || minutesPerPercent === undefined || !Number.isFinite(minutesPerPercent)) return null;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) return null;
  const totalMinutes = minutesPerPercent * amount;
  if (totalMinutes < 5) return `~${Math.max(1, Math.round(totalMinutes))} min`;
  if (totalMinutes < 55) return `~${Math.round(totalMinutes / 5) * 5} min`;
  const halfHours = Math.round(totalMinutes / 30) / 2;
  const formatted = String(halfHours).replace(".5", "½").replace(/^0/u, "");
  return `~${formatted} h`;
}

/** Formats elapsed seconds since an ISO timestamp, such as "4 s". */
export function formatElapsedSeconds(sinceIso, nowMs = Date.now()) {
  const date = safeDate(sinceIso);
  if (!date) return "0 s";
  return `${Math.max(0, Math.floor((nowMs - date.getTime()) / 1000))} s`;
}

/** Formats a Broam `Amount` ("no-limit" or tenths percent). */
export function formatOverrideAmount(amount) {
  if (amount === "no-limit") return "No limit";
  return pct(amount);
}

/** Formats a UTC timestamp's weekday in full, such as "Wednesday". */
export function formatLongDay(iso, { timeZone } = {}) {
  const date = safeDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", ...(timeZone ? { timeZone } : {}) }).format(date);
}

export function noteText(division, note) {
  const poolName = poolNameById(division, note.pool);
  if (note.kind === "less") return `${poolName}: ${pct(note.share)} (all that is left there)`;
  if (note.kind === "more") return `${poolName}: ${pct(note.share)} (its epics need that much)`;
  if (note.kind === "keeps") return `${poolName}: keeps ${pct(note.share)}`;
  if (note.kind === "follows") return `${poolName}: ${pct(note.share)} (follows its product)`;
  return `${poolName}: ${pct(note.share)}`;
}

export function renderEffectLines({ h, division, effect, primaryTargetKey = null }) {
  const nodes = [];
  for (const note of effect.notes ?? []) {
    nodes.push(h("span", { class: "b-dim" }, `${noteText(division, note)}. `));
  }
  const groupGates = (items) => {
    const byTarget = new Map();
    for (const item of items ?? []) {
      const k = targetKey(item.target);
      if (!byTarget.has(k)) byTarget.set(k, { target: item.target, entries: [] });
      byTarget.get(k).entries.push(item);
    }
    return [...byTarget.values()];
  };
  for (const group of groupGates(effect.opens)) {
    const same = primaryTargetKey && targetKey(group.target) === primaryTargetKey;
    const pools = andList(group.entries.map((e) => poolNameById(division, e.pool)));
    nodes.push(h("span", { class: "b-success" }, `Opens ${same ? "" : `${targetName(division, group.target)} `}on ${pools}. `));
  }
  for (const group of groupGates(effect.closes)) {
    const same = primaryTargetKey && targetKey(group.target) === primaryTargetKey;
    const pools = andList(
      group.entries.map((e) => {
        const name = poolNameById(division, e.pool);
        return e.until ? `${name} until ${formatReopens(e.until)}` : name;
      }),
    );
    nodes.push(h("span", { class: "b-warning" }, `Closes ${same ? "" : `${targetName(division, group.target)} `}on ${pools}. `));
  }
  return nodes;
}

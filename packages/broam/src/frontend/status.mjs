// Single source of truth for enforcement mode and both visible and spoken states of
// budgets, type-of-work limits, coding agents, and held threads.
import { formatReopens, formatShortTime, pct, round1 } from "./format.mjs";

/**
 * Returns what the last answer establishes about budget enforcement:
 * - "unknown": Broam cannot be reached right now; show last-known states muted.
 * - "not-applied": Broam answered and reported Xolotl is silent; budgets are not applied.
 * - "confirmed": Broam answered and Xolotl is answering.
 */
export function enforcementMode(state) {
  if (state.transport?.kind === "unreachable") return "unknown";
  if (state.overview?.["xolotl-silent-since"]) return "not-applied";
  return "confirmed";
}

/**
 * Computes both the visible badge/text and the screen-reader spoken text for a budget slice,
 * a type-of-work limit cell, a coding agent, or a held thread from one rule.
 */
export function describeState(kind, item, mode, opts = {}) {
  if (kind === "budget") {
    const slice = item;
    const parts = [`${pct(slice.used)} used of ${pct(slice.share)}`];
    if (slice.line !== null && slice.line !== undefined) parts.push(`even pace ${pct(slice.line)}`);
    if (slice.forecast !== null && slice.forecast !== undefined) parts.push(`forecast ${pct(slice.forecast)}`);

    if (mode === "not-applied") {
      if (slice.state === "closed" && (slice.share > 0 || slice.used > 0)) {
        parts.push("not applied");
        return { badge: { text: "Not applied", tone: "muted", icon: "lock-open" }, spoken: parts.join(", ") };
      }
      return { badge: null, spoken: parts.join(", ") };
    }

    let badge = null;
    let statusSpoken = null;
    if (slice.share > 0 || slice.used > 0) {
      if (slice.state === "closed") {
        const until = slice.reopens ? ` until ${formatReopens(slice.reopens)}` : "";
        badge = { text: `Closed${until}`, tone: mode === "unknown" ? "muted" : "warning", icon: "lock" };
        statusSpoken = `closed${until}`;
      } else if (slice.state === "narrowed") {
        badge = { text: "One at a time", tone: mode === "unknown" ? "muted" : "warning", icon: "gauge" };
        statusSpoken = "one at a time";
      } else if (slice.loan && slice.loan.borrowed > 0) {
        badge = { text: `Borrowed ${pct(slice.loan.borrowed)}`, tone: mode === "unknown" ? "muted" : "info", icon: "arrow-right", iconCls: "b-in" };
        statusSpoken = `${pct(slice.loan.borrowed)} borrowed`;
      } else if (slice["runs-out-at"]) {
        const when = formatShortTime(slice["runs-out-at"]);
        badge = { text: `Runs out ${when}`, tone: "muted", icon: "clock" };
        statusSpoken = `runs out ${when}`;
      } else if (slice.lent > 0) {
        badge = { text: `Lent ${pct(slice.lent)}`, tone: "muted", icon: "arrow-right" };
        statusSpoken = `${pct(slice.lent)} lent`;
      }
    }

    if (statusSpoken) {
      parts.push(mode === "unknown" ? `last known ${statusSpoken}, may not be applied` : statusSpoken);
    }
    return { badge, spoken: parts.join(", ") };
  }

  if (kind === "limit") {
    const cp = item;
    const parts = [`${pct(cp.used)} used of ${pct(cp.share)}`];
    if (cp.state === "closed") {
      if (mode === "not-applied") {
        parts.push("not applied");
        return { badge: { text: "Not applied", tone: "muted", icon: "lock-open" }, spoken: parts.join(", ") };
      }
      const until = cp.reopens ? ` until ${formatReopens(cp.reopens)}` : "";
      parts.push(mode === "unknown" ? `last known closed${until}, may not be applied` : `closed${until}`);
      return {
        badge: { text: `Closed${until}`, tone: mode === "unknown" ? "muted" : "warning", icon: "lock" },
        spoken: parts.join(", "),
      };
    }
    return { badge: null, spoken: parts.join(", ") };
  }

  if (kind === "agent") {
    const agent = item;
    const firstRun = Boolean(opts.firstRun);
    if (mode === "not-applied") {
      return { text: "Not applied", spoken: `${agent.name}: not applied`, tone: "muted", icon: "lock-open", showRepair: false };
    }
    if (agent.state === "not-asking") {
      const turns = agent["turns-without-asking"];
      const since = agent.since ? ` since ${formatShortTime(agent.since)}` : "";
      const text = `${turns} ${turns === 1 ? "turn" : "turns"}${since} without asking`;
      return {
        text,
        spoken: mode === "unknown" ? `${agent.name}: last known ${text}, may not be applied` : `${agent.name}: ${text}`,
        tone: mode === "unknown" ? "muted" : "warning",
        icon: "triangle-alert",
        showRepair: mode === "confirmed",
      };
    }
    if (agent.state === "waiting") {
      const text = "No message yet";
      return {
        text,
        spoken: mode === "unknown" ? `${agent.name}: last known ${text.toLowerCase()}, may not be applied` : `${agent.name}: ${text.toLowerCase()}`,
        tone: "muted",
        icon: "clock",
        showRepair: false,
      };
    }
    const text = firstRun ? "Asks before each turn" : "Held to budgets";
    return {
      text,
      spoken: mode === "unknown" ? `${agent.name}: last known ${text.toLowerCase()}, may not be applied` : `${agent.name}: ${text.toLowerCase()}`,
      tone: mode === "unknown" ? "muted" : "success",
      icon: "circle-check",
      showRepair: false,
    };
  }

  if (kind === "held") {
    const held = item;
    if (mode === "not-applied") {
      return { shown: false, why: "", badge: null, spoken: "" };
    }
    const needsPerson = held.state === "needs-person";
    const why = needsPerson ? "Waiting for a person to continue" : (held.reasons ?? []).map((r) => r.text).join(" · ");
    const badge = needsPerson
      ? { text: "Needs a person", tone: mode === "unknown" ? "muted" : "warning", icon: "hand" }
      : held.reopens
        ? { text: `Until ${formatReopens(held.reopens)}`, tone: mode === "unknown" ? "muted" : "warning", icon: "lock" }
        : null;
    const title = held.title || held.thread.thread;
    const needSpoken = held.need ? `needs ${round1(held.need.low)} to ${pct(held.need.high)}` : null;
    const detail = [why, needSpoken, badge?.text].filter(Boolean).join(", ");
    const spoken = mode === "unknown" ? `${title}: last known ${detail}, may not be applied` : `${title}: ${detail}`;
    return { shown: true, why, badge, spoken };
  }

  return { badge: null, spoken: "" };
}

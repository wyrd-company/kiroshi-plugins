// Thread list fields: Budget (display, group, filter) and Type of work (group, filter).
// Shares one Broam `threads` fetcher across both observers, chunks requests by count and bytes,
// and only calls `sink.setChoices` with the complete list after all chunks return.
import { broamStore, fetchThreads } from "./api.mjs";
import { BUDGET_FIELD_ICON, FALLBACK_WORK_TYPE_CHOICES, MAX_FIELD_CHOICES, WORK_TYPE_FIELD_ICON } from "./constants.mjs";
import { workTypeLabel } from "./format.mjs";

const threadRefKey = (ref) => `${ref.environmentId}\0${ref.threadId}`;
const broamRefKey = (ref) => `${ref.workspace}\0${ref.thread}`;
const DEFAULT_BUDGET_CHOICES = Object.freeze([{ value: "unassigned", label: "Unassigned" }]);
const DEFAULT_WORK_TYPE_CHOICES = Object.freeze([...FALLBACK_WORK_TYPE_CHOICES]);
const defaultChoicesFor = (fieldId) => (fieldId === "thread-budget" ? DEFAULT_BUDGET_CHOICES : DEFAULT_WORK_TYPE_CHOICES);

/** Builds a valid Kiroshi choice list for Budget (1..50 items, preserving Unassigned). */
export function buildBudgetChoices(budgets) {
  const seen = new Set();
  const choices = [];
  for (const item of budgets ?? []) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    choices.push({ value: item.id, label: (item.name || item.id).slice(0, 60) });
  }
  if (!seen.has("unassigned")) {
    choices.push({ value: "unassigned", label: "Unassigned" });
  }
  if (choices.length <= MAX_FIELD_CHOICES) return choices;
  const unassigned = choices.find((c) => c.value === "unassigned");
  const head = choices.filter((c) => c.value !== "unassigned").slice(0, MAX_FIELD_CHOICES - 1);
  return unassigned ? [...head, unassigned] : choices.slice(0, MAX_FIELD_CHOICES);
}

/** Builds a valid Kiroshi choice list for Type of work (1..50 items, falls back if empty). */
export function buildWorkTypeChoices(workTypes) {
  const seen = new Set();
  const choices = [];
  for (const slug of workTypes ?? []) {
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    choices.push({ value: slug, label: workTypeLabel(slug).slice(0, 60) });
    if (choices.length >= MAX_FIELD_CHOICES) break;
  }
  return choices.length > 0 ? choices : [...FALLBACK_WORK_TYPE_CHOICES];
}

function choicesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].value !== b[i].value || a[i].label !== b[i].label) return false;
  }
  return true;
}

/** Shared coordinator so both thread fields share one Broam `threads` round-trip. */
const fieldCoordinator = {
  observers: new Map(), // id -> { sink, threads, callOperation, getSettings, signal, lastChoices }
  requestSeq: 0,
  controller: null,
  timer: null,

  scheduleRefresh() {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, 0);
  },

  async refresh() {
    if (this.observers.size === 0) return;
    const active = [...this.observers.values()].filter((obs) => !obs.signal.aborted && typeof obs.callOperation === "function");
    if (active.length === 0) return;

    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    const seq = ++this.requestSeq;

    // Union of listed threads across both fields (usually identical).
    const byKey = new Map();
    for (const obs of active) {
      for (const ref of obs.threads) byKey.set(threadRefKey(ref), ref);
    }
    const owner = active[0];
    const host = { callOperation: owner.callOperation, getSettings: owner.getSettings };
    broamStore.syncSession(host, owner.signal);

    const combined = AbortSignal.any([owner.signal, controller.signal]);
    const answer = await fetchThreads(host, [...byKey.values()], { signal: combined, viewSignal: owner.signal });
    if (seq !== this.requestSeq || controller.signal.aborted || owner.signal.aborted) return;

    if (!answer.ok) {
      if (answer.kind === "session_changed") {
        this.scheduleRefresh();
        return;
      }
      if (answer.kind !== "cancelled") {
        const message =
          answer.kind === "denied"
            ? answer.message || "Broam is not connected."
            : answer.kind === "refused"
              ? answer.refused?.message || "Broam refused to list thread budgets."
              : answer.message || "Could not read thread budgets from Broam.";
        for (const obs of [...this.observers.values()]) {
          if (!obs.signal.aborted) obs.sink.fail(message);
        }
      }
      return;
    }

    if (answer.result.caller) {
      const callerSync = broamStore.syncCaller(answer.result.caller, answer.sessionId);
      if (callerSync.changed || callerSync.sessionId !== broamStore.sessionId) return;
    }

    const { threads: entries, budgets, "work-types": workTypes } = answer.result;
    const byThread = new Map(entries.map((entry) => [broamRefKey(entry.thread), entry]));
    const budgetChoices = buildBudgetChoices(budgets);
    const budgetValid = new Set(budgetChoices.map((c) => c.value));
    const workTypeChoices = buildWorkTypeChoices(workTypes);
    const workTypeValid = new Set(workTypeChoices.map((c) => c.value));

    const budgetObs = this.observers.get("thread-budget");
    if (budgetObs && !budgetObs.signal.aborted) {
      if (!choicesEqual(budgetObs.lastChoices, budgetChoices)) {
        budgetObs.sink.setChoices?.(budgetChoices);
        budgetObs.lastChoices = budgetChoices;
      }
      budgetObs.sink.set(
        budgetObs.threads.map((thread) => {
          const entry = byThread.get(threadRefKey(thread));
          const value = entry && budgetValid.has(entry.budget) ? entry.budget : null;
          return { thread, value };
        }),
      );
    }

    const workObs = this.observers.get("work-type");
    if (workObs && !workObs.signal.aborted) {
      if (!choicesEqual(workObs.lastChoices, workTypeChoices)) {
        workObs.sink.setChoices?.(workTypeChoices);
        workObs.lastChoices = workTypeChoices;
      }
      workObs.sink.set(
        workObs.threads.map((thread) => {
          const entry = byThread.get(threadRefKey(thread));
          const value = entry?.["work-type"] && workTypeValid.has(entry["work-type"]) ? entry["work-type"] : null;
          return { thread, value };
        }),
      );
    }
  },

  register(fieldId, context) {
    const obs = {
      sink: context.sink,
      threads: context.threads,
      callOperation: context.callOperation,
      getSettings: context.getSettings,
      onSettingsChange: context.onSettingsChange,
      signal: context.signal,
      lastChoices: null,
    };
    this.observers.set(fieldId, obs);
    const unsubSettings = broamStore.subscribeHost(obs, context.signal);
    const unsubStore = broamStore.subscribe(context.signal, (reason, detail) => {
      if (reason === "session") {
        this.controller?.abort();
        this.controller = null;
        this.requestSeq += 1;
        const defaults = defaultChoicesFor(fieldId);
        if (!obs.signal.aborted) {
          obs.sink.setChoices?.(defaults);
          obs.sink.set(obs.threads.map((thread) => ({ thread, value: null })));
        }
        obs.lastChoices = defaults;
        if (detail?.callerChanged) this.scheduleRefresh();
      } else if (reason === "change") {
        this.scheduleRefresh();
      }
    });
    const cleanup = () => {
      unsubSettings();
      unsubStore();
      if (this.observers.get(fieldId) === obs) this.observers.delete(fieldId);
      if (this.observers.size === 0) {
        this.controller?.abort();
        this.controller = null;
        if (this.timer !== null) {
          clearTimeout(this.timer);
          this.timer = null;
        }
      }
    };
    context.signal.addEventListener("abort", cleanup, { once: true });
    this.scheduleRefresh();
    return {
      update: (nextThreads) => {
        obs.threads = nextThreads;
        this.scheduleRefresh();
      },
      dispose: cleanup,
    };
  },
};

export function createThreadFieldContributions() {
  return [
    {
      point: "thread-field",
      id: "thread-budget",
      title: "Budget",
      order: 0,
      icon: BUDGET_FIELD_ICON,
      singular: "budget",
      plural: "budgets",
      valueType: "choice",
      choices: [...DEFAULT_BUDGET_CHOICES],
      capabilities: ["display", "group", "filter"],
      observe(context) {
        return fieldCoordinator.register("thread-budget", context);
      },
    },
    {
      point: "thread-field",
      id: "work-type",
      title: "Type of work",
      order: 1,
      icon: WORK_TYPE_FIELD_ICON,
      singular: "type of work",
      plural: "types of work",
      valueType: "choice",
      choices: [...DEFAULT_WORK_TYPE_CHOICES],
      capabilities: ["group", "filter"],
      observe(context) {
        return fieldCoordinator.register("work-type", context);
      },
    },
  ];
}

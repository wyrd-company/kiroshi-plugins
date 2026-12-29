import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { buildSource } from "../scripts/build.mjs";
import definition, { buildBudgetChoices, buildWorkTypeChoices, chunkThreads } from "../src/frontend.mjs";
import { createBackendCallOperation, WS_BUILD } from "./fixtures.mjs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).kiroshi;

const settle = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 15));
};

test("frontend bundle is self-contained, up to date, and conforms to Kiroshi contract 1.3", () => {
  const source = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");
  assert.equal(source, buildSource(), "src/frontend.mjs must match build.mjs output");
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(|\brequire\(/mu);
  assert.doesNotMatch(source, /(?:window|document)\.addEventListener/u);

  assert.equal(definition.pluginId, manifest.pluginId);
  assert.equal(definition.contractVersion, "1.3");
  assert.equal(definition.contributions.length, 4);
  assert.equal(new Set(definition.contributions.map((c) => c.id)).size, definition.contributions.length, "contribution ids must be unique across the plugin");

  const page = definition.contributions.find((c) => c.point === "sidebar-page");
  assert.equal(page.id, "budget");
  assert.equal(page.title, "Budget");
  assert.match(page.icon, /http:\/\/www\.w3\.org\/2000\/svg/u);
  assert.ok(new TextEncoder().encode(page.icon).length <= 8192);

  const details = definition.contributions.find((c) => c.point === "thread-details-widget");
  assert.equal(details.id, "thread-details");
  assert.equal(details.title, "Budget");
  assert.equal(typeof details.mount, "function");

  const fields = definition.contributions.filter((c) => c.point === "thread-field");
  assert.deepEqual(
    fields.map(({ id, title, singular, plural, valueType, capabilities }) => ({ id, title, singular, plural, valueType, capabilities })),
    [
      { id: "thread-budget", title: "Budget", singular: "budget", plural: "budgets", valueType: "choice", capabilities: ["display", "group", "filter"] },
      { id: "work-type", title: "Type of work", singular: "type of work", plural: "types of work", valueType: "choice", capabilities: ["group", "filter"] },
    ],
  );
  for (const field of fields) {
    assert.match(field.icon, /http:\/\/www\.w3\.org\/2000\/svg/u);
    assert.ok(field.choices.length >= 1 && field.choices.length <= 50);
  }
});

test("chunkThreads splits by 100-thread cap and 60,000-byte UTF-8 payload cap", () => {
  assert.deepEqual(chunkThreads([]), [[]]);

  const many = Array.from({ length: 205 }, (_, i) => ({ environmentId: WS_BUILD, threadId: `t-${i}` }));
  const byCount = chunkThreads(many);
  assert.deepEqual(byCount.map((c) => c.length), [100, 100, 5]);
  for (const chunk of byCount) {
    assert.ok(new TextEncoder().encode(JSON.stringify({ threads: chunk })).length <= 60_000);
  }

  // Multi-byte UTF-8 thread IDs (~4,000 bytes each -> must split well before 100 threads).
  const wideId = "é".repeat(2000);
  const heavy = Array.from({ length: 20 }, (_, i) => ({ environmentId: WS_BUILD, threadId: `${wideId}-${i}` }));
  const byBytes = chunkThreads(heavy);
  assert.ok(byBytes.length >= 2);
  for (const chunk of byBytes) {
    assert.ok(chunk.length <= 100);
    assert.ok(new TextEncoder().encode(JSON.stringify({ threads: chunk })).length <= 60_000);
  }
  assert.equal(byBytes.flat().length, 20);
});

test("choice builders keep unassigned, cap at 50, and never emit empty choices", () => {
  const budgets = Array.from({ length: 60 }, (_, i) => ({ id: `b-${i}`, name: `Budget ${i}` }));
  const built = buildBudgetChoices(budgets);
  assert.equal(built.length, 50);
  assert.equal(built.at(-1).value, "unassigned");

  assert.ok(buildWorkTypeChoices([]).length >= 1);
  assert.deepEqual(buildWorkTypeChoices(["dependency-updates", "review"]), [
    { value: "dependency-updates", label: "Dependency updates" },
    { value: "review", label: "Review" },
  ]);
});

test("budget and work-type fields share one chunked fetch and call setChoices once with whole list from last chunk", async () => {
  const calls = [];
  const callOperation = createBackendCallOperation(async ({ action, payload }) => {
    calls.push({ action, payload });
    assert.equal(action, "threads");
    const isLast = calls.length === 2;
    return {
      result: {
        result: {
          threads: payload.threads.slice(0, 1).map((t) => ({
            thread: t,
            budget: "storefront",
            "work-type": "review",
            held: false,
          })),
          budgets: isLast
            ? [
                { id: "storefront", name: "Storefront" },
                { id: "billing", name: "Billing" },
                { id: "unassigned", name: "Unassigned" },
              ]
            : [{ id: "storefront", name: "Storefront" }],
          "work-types": isLast ? ["building", "review"] : ["building"],
        },
      },
    };
  });

  const threads = Array.from({ length: 105 }, (_, i) => ({ environmentId: WS_BUILD, threadId: `thread-${i}` }));
  const budgetChoicesCalls = [];
  const budgetValues = [];
  const workChoicesCalls = [];
  const workValues = [];
  const ac = new AbortController();

  const budgetField = definition.contributions.find((c) => c.id === "thread-budget" && c.point === "thread-field");
  const workField = definition.contributions.find((c) => c.id === "work-type" && c.point === "thread-field");
  const settings = Object.freeze({});

  const obs1 = budgetField.observe({
    threads,
    signal: ac.signal,
    callOperation,
    getSettings: () => settings,
    sink: {
      setChoices: (c) => budgetChoicesCalls.push(c),
      set: (entries) => budgetValues.push(entries),
      fail: (msg) => assert.fail(`unexpected fail: ${msg}`),
    },
  });
  const obs2 = workField.observe({
    threads,
    signal: ac.signal,
    callOperation,
    getSettings: () => settings,
    sink: {
      setChoices: (c) => workChoicesCalls.push(c),
      set: (entries) => workValues.push(entries),
      fail: (msg) => assert.fail(`unexpected fail: ${msg}`),
    },
  });

  await settle();
  ac.abort();
  obs1?.dispose?.();
  obs2?.dispose?.();

  // Two chunks for 105 threads, shared by both fields (not 4 calls!).
  assert.equal(calls.length, 2);
  assert.equal(calls[0].payload.threads.length, 100);
  assert.equal(calls[1].payload.threads.length, 5);

  // setChoices called ONCE per field with the whole list from the LAST chunk.
  assert.equal(budgetChoicesCalls.length, 1);
  assert.deepEqual(
    budgetChoicesCalls[0].map((c) => c.value),
    ["storefront", "billing", "unassigned"],
  );
  assert.equal(workChoicesCalls.length, 1);
  assert.deepEqual(
    workChoicesCalls[0].map((c) => c.value),
    ["building", "review"],
  );

  assert.equal(budgetValues.at(-1).length, 105);
  assert.equal(budgetValues.at(-1)[0].value, "storefront");
  assert.equal(budgetValues.at(-1)[1].value, null);
  assert.equal(budgetValues.at(-1)[100].value, "storefront");
  assert.equal(workValues.at(-1)[0].value, "review");
  assert.equal(workValues.at(-1)[1].value, null);
});

test("fields fail cleanly when connection is denied (no address configured)", async () => {
  const failures = [];
  const callOperation = createBackendCallOperation(async () => ({
    error: { code: "denied", message: "No address is configured for wyrd.broam.service." },
  }));
  const ac = new AbortController();
  const budgetField = definition.contributions.find((c) => c.id === "thread-budget" && c.point === "thread-field");
  budgetField.observe({
    threads: [],
    signal: ac.signal,
    callOperation,
    getSettings: () => Object.freeze({}),
    sink: {
      setChoices: () => {},
      set: () => {},
      fail: (msg) => failures.push(msg),
    },
  });
  await settle();
  ac.abort();
  assert.equal(failures.length, 1);
  assert.match(failures[0], /No address is configured/u);
});

test("thread-field observer subscribes to onSettingsChange and clears session state on null settings", async () => {
  const { broamStore } = await import("../src/frontend/api.mjs");
  const { createThreadFieldContributions } = await import("../src/frontend/fields.mjs");
  const listeners = new Set();
  const snap = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });
  const ac = new AbortController();
  const budgetField = createThreadFieldContributions().find((c) => c.id === "thread-budget");
  const callOperation = createBackendCallOperation(async () => ({
    result: { result: { threads: [], budgets: [{ id: "unassigned", name: "Unassigned" }], "work-types": [] } },
  }));

  budgetField.observe({
    threads: [],
    signal: ac.signal,
    callOperation,
    getSettings: () => snap,
    onSettingsChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    sink: { setChoices: () => {}, set: () => {}, fail: () => {} },
  });
  await settle();
  assert.equal(listeners.size, 1, "thread-field observer must subscribe to onSettingsChange");

  // Non-null refresh keeps session alive; null clears it cleanly.
  const idBefore = broamStore.sessionId;
  for (const fn of [...listeners]) fn(Object.freeze({ effective: {}, revisions: { baseRevision: 2, personalRevision: 1 } }));
  assert.equal(broamStore.sessionId, idBefore);
  for (const fn of [...listeners]) fn(null);
  assert.notEqual(broamStore.sessionId, idBefore);
  ac.abort();
});

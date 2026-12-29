// Regression tests for review rules A-H.
// Each test reproduces the exact failure reported in code review before the fix.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import plugin, { chunkThreads } from "../src/frontend.mjs";
import { createBackendCallOperation, makeOverview } from "./fixtures.mjs";

const waitTick = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

let envSeq = 0;
function createPageEnv(onAction, { settings = Object.freeze({ test: ++envSeq }), width = 1280, visibilityState = "visible" } = {}) {
  const win = new Window({ width, height: 900 });
  const activeDesc = Object.getOwnPropertyDescriptor(win.ShadowRoot.prototype, "activeElement");
  if (activeDesc?.get) {
    Object.defineProperty(win.ShadowRoot.prototype, "activeElement", {
      get() {
        try {
          return activeDesc.get.call(this);
        } catch {
          return null;
        }
      },
    });
  }
  let currentVisibility = visibilityState;
  Object.defineProperty(win.document, "visibilityState", {
    get: () => currentVisibility,
    configurable: true,
  });

  const el = win.document.createElement("div");
  el.getBoundingClientRect = () => ({ width, height: 900, left: 0, top: 0, right: width, bottom: 900 });
  win.document.body.append(el);

  const callOperation = createBackendCallOperation(onAction);
  const ac = new AbortController();
  let currentSettings = settings;
  const settingsListeners = new Set();
  const host = {
    callOperation,
    getSettings: () => currentSettings,
    onSettingsChange: (fn) => {
      settingsListeners.add(fn);
      return () => settingsListeners.delete(fn);
    },
    openThread: () => {},
    openSettings: () => {},
    openPage: () => {},
    navigate: () => {},
    reportError: () => {},
  };

  const pageContrib = plugin.contributions.find((c) => c.point === "sidebar-page");
  const instance = pageContrib.mount({ element: el, scope: { location: { path: "", search: {} } }, signal: ac.signal, host });
  const root = el.shadowRoot;
  const setVisibility = (next) => {
    currentVisibility = next;
    win.document.dispatchEvent(new win.Event("visibilitychange"));
  };
  const setSettings = (next, { notify = false } = {}) => {
    currentSettings = next;
    if (notify) {
      for (const fn of [...settingsListeners]) fn(next);
    }
  };
  const signOut = () => setSettings(null, { notify: true });
  const cleanup = () => {
    ac.abort();
    instance.dispose();
    win.close();
  };
  return { win, el, root, host, instance, setVisibility, setSettings, signOut, cleanup };
}

test("Rule A: open press survives leaving page, changed draft never reuses old ID, Undo retry keeps ID, new sign-in hides prior presses", async (t) => {
  const overview = makeOverview();
  const seen = [];
  let editFailCount = 4; // 2 attempts on first press (both fail -> press stays open) + 2 on retry if needed
  let undoFailCount = 2; // 2 attempts on first Undo press (both fail -> undo press stays open)
  const settingsAna = Object.freeze({ user: "ana" });
  const settingsBen = Object.freeze({ user: "ben" });

  const handler = async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: overview } };
    if (action === "budget.preview") {
      return {
        result: {
          result: {
            division: overview.division,
            budget: typeof payload.budget === "string" ? payload.budget : "new",
            changes: [],
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "budget.edit") {
      if (editFailCount > 0) {
        editFailCount -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      const b = overview.division.budgets.find((x) => x.id === payload.budget);
      if (b) b.name = payload.name;
      return { result: { result: { budget: payload.budget, "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "change.undo") {
      if (undoFailCount > 0) {
        undoFailCount -= 1;
        return { error: { code: "timeout", message: "Undo timed out." } };
      }
      return { result: { result: { undone: payload.undo } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  };

  // 1. Open edit for Billing, type "Name A", press Save -> 2 timeouts -> press stays open.
  const env1 = createPageEnv(handler, { settings: settingsAna });
  t.after(() => env1.cleanup());
  await waitTick(40);
  env1.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  env1.root.querySelector('[data-focus="edit-btn-billing"]').click();
  await waitTick(10);
  const nameInput = env1.root.querySelector('[data-focus="ef-name-billing"]');
  nameInput.value = "Name A";
  nameInput.dispatchEvent(new env1.win.Event("input", { bubbles: true }));
  await waitTick(180);
  env1.root.querySelector("form.b-detail").dispatchEvent(new env1.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(60);

  const editCalls1 = seen.filter((c) => c.action === "budget.edit");
  assert.equal(editCalls1.length, 2);
  const idA = editCalls1[0].payload["change-id"];
  assert.equal(editCalls1[1].payload["change-id"], idA);
  assert.equal(editCalls1[0].payload.name, "Name A");

  // Type "Name B" in the form while Name A's press is open!
  const nameInput2 = env1.root.querySelector('[data-focus="ef-name-billing"]');
  nameInput2.value = "Name B";
  nameInput2.dispatchEvent(new env1.win.Event("input", { bubbles: true }));
  await waitTick(15);

  // Attempting to submit the form for Name B must NOT start a new press or reuse A's ID with B's payload.
  env1.root.querySelector("form.b-detail").dispatchEvent(new env1.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(40);
  const callsAfterB = seen.filter((c) => c.action === "budget.edit");
  assert.equal(callsAfterB.length, 2, "must not send Name B while Name A's outcome is still open");

  // Leave the page and reopen it as the SAME person (ana): open press for Name A must survive!
  env1.cleanup();
  const env2 = createPageEnv(handler, { settings: settingsAna });
  t.after(() => env2.cleanup());
  await waitTick(40);
  assert.match(env2.root.textContent, /Name A/, "reopened page must still show open press for Name A");
  const retryBtn = env2.root.querySelector('[data-action="retry-press"], [data-focus="retry-overview-btn"]');
  assert.ok(retryBtn, "reopened page must offer Try again for the open press");

  // Retry succeeds -> must resend Name A's exact payload and ID, and report Name A (never Name B).
  editFailCount = 0;
  retryBtn.click();
  await waitTick(60);
  const editCallsAfterRetry = seen.filter((c) => c.action === "budget.edit");
  assert.equal(editCallsAfterRetry.length, 3);
  assert.equal(editCallsAfterRetry[2].payload["change-id"], idA);
  assert.equal(editCallsAfterRetry[2].payload.name, "Name A");
  assert.match(env2.root.textContent, /Name A saved/);

  // 2. Press Undo -> 2 timeouts -> Undo press stays open with its ID across remount, and retry sends same Undo ID!
  env2.root.querySelector('[data-action="toast-undo"]').click();
  await waitTick(60);
  const undoCalls1 = seen.filter((c) => c.action === "change.undo");
  assert.equal(undoCalls1.length, 2);
  const undoId = undoCalls1[0].payload["change-id"];
  assert.equal(undoCalls1[1].payload["change-id"], undoId);

  // Sign out Ana (Kiroshi clears settings to null) before Ben signs in: Ana's open Undo press must NOT be shown!
  env2.signOut();
  env2.cleanup();
  const envBen = createPageEnv(handler, { settings: settingsBen });
  t.after(() => {
    envBen.signOut();
    envBen.cleanup();
  });
  await waitTick(40);
  assert.doesNotMatch(envBen.root.textContent, /Undo/, "another person must not see prior user's open press");
});

test("Rule B: Add budget and shares cannot save when preview failed or is stale, and offer Retry preview", async (t) => {
  const overview = makeOverview();
  let failPreview = true;
  let addCalled = 0;
  let shareSaveCalled = 0;

  const env = createPageEnv(async ({ action, payload }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "budget.preview") {
      if (failPreview) return { error: { code: "backend_failed", message: "Preview reply too large." } };
      return {
        result: {
          result: {
            division: overview.division,
            budget: "docs",
            changes: [{ target: { kind: "budget", budget: "docs" }, pool: null, from: 0, to: 10, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } }],
            notes: [],
            opens: [],
            closes: [],
            offers: [],
          },
        },
      };
    }
    if (action === "budget.add") {
      addCalled += 1;
      return { result: { result: { budget: "docs", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    if (action === "shares.preview") {
      if (failPreview) return { error: { code: "backend_failed", message: "Preview failed." } };
      return { result: { result: { division: overview.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "shares.save") {
      shareSaveCalled += 1;
      return { result: { result: { "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Open Add budget, fill Name, Share, Covers -> preview fails with backend_failed.
  env.root.querySelector('[data-focus="add-budget-btn"]').click();
  await waitTick(20);
  const name = env.root.querySelector("#af-name");
  name.value = "Docs";
  name.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  const share = env.root.querySelector("#af-share");
  share.value = "10";
  share.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  env.root.querySelector('[data-focus="add-cov-chk-pr:2f9d1c52-0b1f-4a37-9f1d-8b7a6c5d4e3f/project-docs"]').click();
  await waitTick(200);

  // Submit button must be disabled, form submit / Enter must NOT send budget.add, and Retry preview must be offered.
  const submitBtn = env.root.querySelector('form.b-place button[type="submit"]');
  assert.equal(submitBtn.disabled, true, "Add budget must be disabled when preview failed");
  env.root.querySelector("form.b-place").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(30);
  assert.equal(addCalled, 0, "submitAddForm handler must refuse to send budget.add without a matching preview");
  const retryPreviewBtn = env.root.querySelector('[data-focus="retry-add-preview-btn"]');
  assert.ok(retryPreviewBtn, "must offer Retry preview when budget.preview fails");

  // Now allow preview to succeed via Retry preview -> Add budget becomes enabled!
  failPreview = false;
  retryPreviewBtn.click();
  await waitTick(40);
  assert.equal(env.root.querySelector('form.b-place button[type="submit"]').disabled, false);

  // Close Add budget and verify Enter on shares input also refuses to save when shares.preview failed.
  env.root.querySelector("form.b-place button.b-ghost").click();
  await waitTick(20);
  failPreview = true;
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(20);
  const shareInp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  shareInp.value = "18";
  shareInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  shareInp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(30);
  assert.equal(shareSaveCalled, 0, "Enter must not save shares when shares.preview failed");
  assert.ok(env.root.querySelector('[data-focus="retry-shares-preview-btn"]'), "must offer Retry preview when shares.preview fails");
});

test("Rule C: Xolotl silent aligns visible and spoken text; unreachable says 'may not be applied' with no 15s and muted states; visibility-aware refresh works while editing", async (t) => {
  const overview = makeOverview();
  overview["xolotl-silent-since"] = "2027-03-07T09:42:00Z";
  let overviewCalls = 0;
  let unreachable = false;

  const env = createPageEnv(async ({ action }) => {
    if (action === "overview") {
      overviewCalls += 1;
      if (unreachable) return { error: { code: "unavailable", message: "Unreachable." } };
      return { result: { result: overview } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // 1. Xolotl silent: cell visible text AND aria-label must BOTH say "not applied" (never "closed until").
  const checkoutClaudeCell = env.root.querySelector('[data-focus="cell-budget:storefront/checkout-epic-claude/7d"]');
  assert.match(checkoutClaudeCell.textContent, /Not applied/);
  assert.doesNotMatch(checkoutClaudeCell.getAttribute("aria-label"), /closed until/i);
  assert.match(checkoutClaudeCell.getAttribute("aria-label"), /not applied/i);

  // 2. Broam unreachable: banner says "Budgets may not be applied." (NO "15 seconds"), last states shown muted.
  overview["xolotl-silent-since"] = null;
  overview.at = new Date(Date.now() - 12 * 60_000).toISOString();
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  unreachable = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);

  assert.match(env.root.textContent, /Broam can’t be reached\./);
  assert.match(env.root.textContent, /Budgets may not be applied\./);
  assert.doesNotMatch(env.root.textContent, /15 seconds/);
  const envsSection = env.root.querySelector("#environments");
  assert.equal(envsSection.querySelectorAll(".b-success").length, 0, "unreachable must show agent states muted, not green");
  assert.ok(envsSection.querySelector(".b-muted"), "unreachable must show last states muted");

  // 3. Refresh immediately when shown again even while editing, without wiping the open draft!
  unreachable = false;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  env.root.querySelector('[data-focus="add-budget-btn"]').click();
  await waitTick(20);
  env.root.querySelector("#af-name").value = "Unsaved draft";
  env.root.querySelector("#af-name").dispatchEvent(new env.win.Event("input", { bubbles: true }));

  const beforeShowCalls = overviewCalls;
  env.setVisibility("hidden");
  await waitTick(20);
  assert.equal(overviewCalls, beforeShowCalls, "must not refresh when hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.ok(overviewCalls > beforeShowCalls, "must refresh immediately when shown again, even while editing");
  assert.equal(env.root.querySelector("#af-name").value, "Unsaved draft", "refresh must not touch the active draft");
});

test("Rule D: oversized payload is refused before calling host; threads splits in half at most twice and fails fields instead of keeping stale labels", async () => {
  let hostCalls = 0;
  const host = {
    async callOperation() {
      hostCalls += 1;
      return { result: { result: {} } };
    },
    getSettings: () => Object.freeze({ user: "ana" }),
  };

  // Single oversized thread ref must be refused before host.callOperation is called.
  const hugeId = "x".repeat(65_000);
  const chunks = chunkThreads([{ environmentId: "env", threadId: hugeId }]);
  assert.equal(chunks.length, 1);

  const budgetField = plugin.contributions.find((c) => c.point === "thread-field" && c.id === "thread-budget");
  const failures = [];
  const sets = [];
  const ac = new AbortController();
  budgetField.observe({
    threads: [{ environmentId: "env", threadId: hugeId }],
    signal: ac.signal,
    callOperation: host.callOperation,
    getSettings: host.getSettings,
    sink: {
      set: (v) => sets.push(v),
      setChoices: () => {},
      fail: (msg) => failures.push(msg),
    },
  });
  await waitTick(40);
  assert.equal(hostCalls, 0, "oversized payload must never be sent to host.callOperation");
  assert.equal(failures.length, 1, "field must report failure when payload cannot fit");
  ac.abort();

  // Splitting on backend_failed: 8 threads -> fails at 8 -> splits to 4+4 (level 1) -> succeeds!
  const sizes = [];
  let maxAcceptable = 4;
  const splitHost = {
    async callOperation(_op, { input }) {
      const list = input.payload.threads;
      sizes.push(list.length);
      if (list.length > maxAcceptable) {
        const err = new Error("Reply exceeded limit");
        err.code = "backend_failed";
        throw err;
      }
      return {
        result: {
          result: {
            threads: list.map((t) => ({ thread: t, budget: "billing", "work-type": "building", held: false })),
            budgets: [{ id: "billing", name: "Billing" }, { id: "unassigned", name: "Unassigned" }],
            "work-types": ["building"],
          },
        },
      };
    },
    getSettings: () => Object.freeze({ user: "ana" }),
  };
  const threads8 = Array.from({ length: 8 }, (_, i) => ({ environmentId: "env", threadId: `t-${i}` }));
  const ac2 = new AbortController();
  const sets2 = [];
  const fails2 = [];
  const obs = budgetField.observe({
    threads: threads8,
    signal: ac2.signal,
    callOperation: splitHost.callOperation,
    getSettings: splitHost.getSettings,
    sink: {
      set: (v) => sets2.push(v),
      setChoices: () => {},
      fail: (msg) => fails2.push(msg),
    },
  });
  await waitTick(60);
  assert.deepEqual(sizes, [8, 4, 4], "must split chunk in half on backend_failed");
  assert.equal(fails2.length, 0);
  assert.equal(sets2.at(-1).length, 8);

  // Now fail even after 2 splits (maxAcceptable = 0) -> must fail field instead of leaving old labels!
  sizes.length = 0;
  maxAcceptable = 0;
  obs.update(threads8);
  await waitTick(60);
  assert.deepEqual(sizes, [8, 4, 2], "must split at most twice (8 -> 4 -> 2) and stop");
  assert.equal(fails2.length, 1, "must report field failure when split still fails");
  ac2.abort();
});

test("Rule E: pointercancel, blur, Escape cancel drag without preview; fractional bounds [least, most] are respected strictly", async (t) => {
  const overview = makeOverview();
  // Give Storefront fractional most = 55.6 and least = 10.4
  overview.division.budgets[0].most = 55.6;
  overview.division.budgets[0].least = 10.4;
  overview.division.budgets[0].share = 55;
  let previewCalls = [];

  const env = createPageEnv(async ({ action, payload }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "shares.preview") {
      previewCalls.push(payload.changes);
      return { result: { result: { division: overview.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Keyboard ArrowRight from 55 when most=55.6 must clamp to 55.6, NOT 56!
  const edge = env.root.querySelector('[data-focus="edge-budget:storefront"]');
  edge.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await waitTick(40);
  assert.equal(previewCalls.length, 1);
  assert.equal(previewCalls[0][0].share, 55.6, "must clamp to fractional most (55.6), never round to 56");

  // Cancel draft, then test pointercancel mid-drag must NOT send shares.preview!
  env.root.querySelector('[data-focus="cancel-shares-btn"]').click();
  await waitTick(20);
  previewCalls = [];

  const bar = env.root.querySelector(".d-bar");
  bar.getBoundingClientRect = () => ({ width: 500, height: 80, left: 0, top: 0, right: 500, bottom: 80 });
  const edge2 = env.root.querySelector('[data-focus="edge-budget:storefront"]');
  edge2.dispatchEvent(new env.win.Event("pointerdown", { bubbles: true, cancelable: true }));
  const moveEv = new env.win.Event("pointermove", { bubbles: true });
  moveEv.clientX = -100;
  env.win.dispatchEvent(moveEv);
  env.win.dispatchEvent(new env.win.Event("pointercancel", { bubbles: true }));
  await waitTick(40);
  assert.equal(previewCalls.length, 0, "pointercancel must cancel drag without calling shares.preview");
});

test("Rule F: focus returns to usable control on Escape cancel and Enter save (to Undo)", async (t) => {
  const overview = makeOverview();
  const env = createPageEnv(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "shares.preview") {
      return { result: { result: { division: overview.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "shares.save") {
      return { result: { result: { "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  // Open Billing share input on bar, press Escape -> focus must return to bar-share-budget:billing!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(20);
  const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp.focus();
  inp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitTick(20);
  assert.equal(env.root.activeElement?.dataset?.focus, "bar-share-budget:billing", "Escape must return focus to the share button");

  // Open again, type 18, wait for preview, press Enter -> focus must move to Undo!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(20);
  const inp2 = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp2.value = "18";
  inp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  inp2.focus();
  inp2.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(60);
  assert.equal(env.root.activeElement?.dataset?.action, "toast-undo", "Enter save must move focus to Undo");
});

test("Rule G: Undo expires exactly at Broam's undo-until (short 120ms deadline disappears on time, 10m deadline is not capped at 60s)", async (t) => {
  const overview = makeOverview();
  let undoMs = 120;
  const env = createPageEnv(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "lending.save") {
      return { result: { result: { "undo-until": new Date(Date.now() + undoMs).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  env.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(40);
  assert.ok(env.root.querySelector('[data-action="toast-undo"]'), "Undo must appear immediately while before undo-until");

  await waitTick(160);
  assert.equal(Boolean(env.root.querySelector('[data-action="toast-undo"]')), false, "Undo must disappear at undo-until (120ms), not stay 8 seconds");
});

test("Rule H: Covers never guesses before preview and displays Broam's resolved destinations (including environment fallback) and moved usage", async (t) => {
  const overview = makeOverview();
  // Billing owns build-box workspace; Storefront owns project-store inside build-box.
  overview.workspaces[0]["covered-by"] = "billing";
  let allowPreview = false;
  const env = createPageEnv(async ({ action, payload }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "budget.preview") {
      if (!allowPreview) return { error: { code: "backend_failed", message: "Preview unavailable." } };
      const covers = [];
      const hasStore = payload.covers.some((s) => s.kind === "project" && s.project === "project-store");
      const hasBilling = payload.covers.some((s) => s.kind === "project" && s.project === "project-billing");
      if (!hasStore) {
        covers.push({
          source: { kind: "project", workspace: "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11", project: "project-store" },
          routes: [{ from: { id: "storefront", name: "Storefront" }, to: { id: "billing", name: "Billing" }, used: [{ pool: "claude/7d", used: 8.4 }] }],
        });
      }
      if (hasBilling) {
        covers.push({
          source: { kind: "project", workspace: "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11", project: "project-billing" },
          routes: [{ from: { id: "billing", name: "Billing" }, to: { id: "storefront", name: "Storefront" }, used: [{ pool: "claude/7d", used: 10.5 }] }],
        });
      }
      return {
        result: {
          result: { division: overview.division, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers, offers: [] },
        },
      };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(30);

  // Without a preview, unticking project-store must NOT guess "Moves to Unassigned" or any destination!
  const storeChk = env.root.querySelector('[data-focus="edit-storefront-chk-pr:3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11/project-store"]');
  storeChk.click();
  await waitTick(30);
  assert.doesNotMatch(env.root.textContent, /Moves to Unassigned/i, "unticking must not guess Unassigned");
  assert.doesNotMatch(env.root.textContent, /Moves to /i, "unticking must guess nothing without a preview");
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, true, "Save stays disabled without preview");
  assert.ok(env.root.querySelector('[data-focus="retry-edit-preview-btn-storefront"]'), "Retry preview offered when edit preview fails");

  // Once Broam previews, unticking project-store shows Broam's resolved fallback ("Moves to Billing · 8.4% of Claude") and ticking project-billing shows "Moves from Billing · 10.5% of Claude".
  allowPreview = true;
  env.root.querySelector('[data-focus="edit-storefront-chk-pr:3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11/project-billing"]').click();
  await waitTick(40);
  assert.match(env.root.textContent, /Moves to Billing · 8\.4% of Claude/);
  assert.match(env.root.textContent, /Moves from Billing · 10\.5% of Claude/);
  assert.match(env.root.textContent, /Moves 18\.9% of Claude this week\./);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false, "Save enables once exact draft is previewed");
});

test("Round 2 Rule 1: settings refresh keeps open press and same change-id; only null settings or unauthenticated ends session", async (t) => {
  const overview = makeOverview();
  const seen = [];
  let holdFailCount = 2;
  let unauth = false;

  const env = createPageEnv(
    async ({ action, payload }) => {
      seen.push({ action, payload: structuredClone(payload) });
      if (unauth) return { error: { code: "unauthenticated", message: "Session expired." } };
      if (action === "overview") return { result: { result: overview } };
      if (action === "workspace.hold") {
        if (holdFailCount > 0) {
          holdFailCount -= 1;
          return { error: { code: "timeout", message: "Timed out." } };
        }
        return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
      }
      return { result: { refused: { code: "invalid-call", message: action } } };
    },
    { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) },
  );
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  const wsId = overview.workspaces[0].id;
  env.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(60);

  const holdCalls1 = seen.filter((c) => c.action === "workspace.hold");
  assert.equal(holdCalls1.length, 2);
  const firstId = holdCalls1[0].payload["change-id"];
  assert.equal(holdCalls1[1].payload["change-id"], firstId);

  // Kiroshi settings refresh replaces the snapshot with a new equal object (same signed-in person).
  env.setSettings(Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }), { notify: false });
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);

  // Also notify with a new non-null snapshot (e.g. a setting changed for the same person).
  env.setSettings(Object.freeze({ effective: {}, revisions: { baseRevision: 2, personalRevision: 1 } }), { notify: true });
  await waitTick(20);

  // Open press must still be present, pressing the same action must NOT send a new ID, and Try again must resend firstId.
  const retryBtn = env.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`);
  assert.ok(retryBtn, "open press retry must survive settings snapshot replacement");

  env.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(40);
  assert.equal(seen.filter((c) => c.action === "workspace.hold").length, 2, "must not send a new ID while press is open");

  holdFailCount = 0;
  retryBtn.click();
  await waitTick(60);
  const holdCallsAfter = seen.filter((c) => c.action === "workspace.hold");
  assert.equal(holdCallsAfter.length, 3);
  assert.equal(holdCallsAfter[2].payload["change-id"], firstId, "retry after settings refresh must keep original change-id");

  // Trigger another open press, then verify unauthenticated ends the session and clears it.
  holdFailCount = 2;
  env.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(60);
  assert.ok(env.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`));

  unauth = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.equal(Boolean(env.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`)), false, "unauthenticated must clear prior session presses");
});

test("Round 2 Rule 2: single mutation guard blocks open editors when unreachable; preview never clears or sets enforcement state", async (t) => {
  const overview = makeOverview();
  let overviewDown = false;
  let previewDown = false;
  let shareSaves = 0;
  let addSaves = 0;
  let editSaves = 0;
  let capSaves = 0;

  const env = createPageEnv(async ({ action, payload }) => {
    if (action === "overview") {
      if (overviewDown) return { error: { code: "unavailable", message: "Overview unreachable." } };
      return { result: { result: overview } };
    }
    if (action === "shares.preview") {
      if (previewDown) return { error: { code: "unavailable", message: "Preview timed out." } };
      return { result: { result: { division: overview.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "budget.preview") {
      return { result: { result: { division: overview.division, budget: "docs", changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "shares.save") {
      if (payload.changes?.[0]?.target?.kind === "type-cap") capSaves += 1;
      else shareSaves += 1;
      return { result: { result: { "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    if (action === "budget.add") {
      addSaves += 1;
      return { result: { result: { budget: "docs", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    if (action === "budget.edit") {
      editSaves += 1;
      return { result: { result: { budget: payload.budget, "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  // 1. Open share input, get a valid preview, then let overview fail -> Enter in still-open input must NOT send shares.save!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp.value = "18";
  inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  overviewDown = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.match(env.root.textContent, /Broam can’t be reached\./);

  const openInp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  openInp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);
  assert.equal(shareSaves, 0, "Enter in open share editor must not send shares.save while unreachable");
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, true, "Save button must be disabled while unreachable");

  // 2. While overview is still unreachable, let a preview finish -> must NOT clear unreachable banner or promote cached holds!
  openInp.value = "19";
  openInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.match(env.root.textContent, /Broam can’t be reached\./, "shares.preview reply must NOT clear unreachable enforcement banner");
  assert.equal(env.root.querySelector("#environments").querySelectorAll(".b-success").length, 0, "shares.preview reply must NOT promote cached agent holds to confirmed");

  // 3. Recover overview -> failing shares.preview alone must NOT claim Broam overview is unreachable!
  overviewDown = false;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.doesNotMatch(env.root.textContent, /Broam can’t be reached\./);

  previewDown = true;
  const openInp2 = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  openInp2.value = "17";
  openInp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.doesNotMatch(env.root.textContent, /Broam can’t be reached\./, "failed preview must not change enforcement state");
  assert.ok(env.root.querySelector('[data-focus="retry-shares-preview-btn"]'));

  // 4. Open Add budget, Edit budget, and Cap edit while reachable, then make overview fail -> none can submit!
  previewDown = false;
  env.root.querySelector('[data-focus="cancel-shares-btn"]').click();
  await waitTick(20);
  env.root.querySelector('[data-focus="add-budget-btn"]').click();
  await waitTick(20);
  env.root.querySelector("#af-name").value = "Docs";
  env.root.querySelector("#af-name").dispatchEvent(new env.win.Event("input", { bubbles: true }));
  env.root.querySelector("#af-share").value = "10";
  env.root.querySelector("#af-share").dispatchEvent(new env.win.Event("input", { bubbles: true }));
  env.root.querySelector('[data-focus="add-cov-chk-pr:2f9d1c52-0b1f-4a37-9f1d-8b7a6c5d4e3f/project-docs"]').click();
  await waitTick(200);

  overviewDown = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.equal(env.root.querySelector('form.b-place button[type="submit"]').disabled, true, "Add budget submit must disable while unreachable");
  env.root.querySelector("form.b-place").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(30);
  assert.equal(addSaves, 0, "Add budget handler must not send while unreachable");

  // Edit budget open while unreachable
  overviewDown = false;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  env.root.querySelector("form.b-place button.b-ghost").click();
  await waitTick(15);
  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(15);
  env.root.querySelector('[data-focus="edit-btn-billing"]').click();
  await waitTick(15);
  overviewDown = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, true, "Edit budget submit must disable while unreachable");
  env.root.querySelector("form.b-detail").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(30);
  assert.equal(editSaves, 0, "Edit budget handler must not send while unreachable");

  // Cap edit open while unreachable
  overviewDown = false;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  env.root.querySelector('[data-focus="cap-share-dependency-updates"]').click();
  await waitTick(30);
  const capInp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp.value = "12";
  capInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  overviewDown = true;
  env.setVisibility("hidden");
  env.setVisibility("visible");
  await waitTick(40);
  env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]').dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(30);
  assert.equal(capSaves, 0, "Cap edit Enter must not send while unreachable");
});

test("Round 2 Rule 3: delayed async reply never steals focus moved outside the plugin or to another control inside it", async (t) => {
  const overview = makeOverview();
  let releaseSave = null;

  const env = createPageEnv(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "shares.preview") {
      return { result: { result: { division: overview.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "shares.save") {
      await new Promise((resolve) => {
        releaseSave = resolve;
      });
      return { result: { result: { "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  // Outside input in the host page (outside shadow DOM).
  const outsideInput = env.win.document.createElement("input");
  outsideInput.id = "outside-input";
  env.win.document.body.append(outsideInput);

  // Part A: hold save reply, move focus outside the plugin, release reply -> focus must stay on outsideInput!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp.value = "18";
  inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  inp.focus();
  inp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(20);
  assert.ok(releaseSave, "save should be in flight");

  outsideInput.focus();
  assert.equal(env.win.document.activeElement?.id, "outside-input");
  assert.equal(Boolean(env.root.activeElement), false);

  releaseSave();
  releaseSave = null;
  await waitTick(60);
  assert.equal(env.win.document.activeElement?.id, "outside-input", "delayed reply must not steal focus from outside the plugin");
  assert.equal(Boolean(env.root.activeElement), false, "shadow root must not take focus when user focused outside");

  // Part B: hold save reply, move focus to ANOTHER control inside the plugin, release reply -> focus stays there!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp2 = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp2.value = "19";
  inp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  inp2.focus();
  inp2.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(20);
  assert.ok(releaseSave, "second save should be in flight");

  const storefrontTwist = env.root.querySelector('[data-focus="twist-storefront"]');
  storefrontTwist.focus();
  assert.equal(env.root.activeElement?.dataset?.focus, "twist-storefront");

  releaseSave();
  releaseSave = null;
  await waitTick(60);
  assert.equal(env.root.activeElement?.dataset?.focus, "twist-storefront", "delayed reply must not move focus away from another control the user moved to");
});

test("Round 2 Rule 4: each Undo lives independently until its own undo-until across refusals, other presses, and retries", async (t) => {
  const overview = makeOverview();
  const seen = [];
  let holdChangeId = null;

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: overview } };
    if (action === "workspace.hold") {
      holdChangeId = payload["change-id"];
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "workspace.remove") {
      return { result: { refused: { code: "still-running", message: "Workspace has active threads." } } };
    }
    if (action === "lending.save") {
      return { result: { result: { "undo-until": new Date(Date.now() + 180).toISOString() } } };
    }
    if (action === "change.undo") {
      return { result: { result: { undone: payload.undo } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(40);

  const ws1 = overview.workspaces[0].id;
  const ws2 = overview.workspaces[1].id;

  // 1. Save a workspace hold with 10 minutes to undo it.
  env.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${ws1}"]`).click();
  await waitTick(50);
  assert.ok(holdChangeId);
  assert.ok(env.root.querySelector('[data-action="toast-undo"]'), "first Undo must appear");

  // 2. Try removing another workspace -> refused! First Undo MUST remain available!
  env.root.querySelector(`[data-action="ws-rm"][data-workspace-id="${ws2}"]`).click();
  await waitTick(50);
  assert.match(env.root.textContent, /Workspace has active threads\./, "refusal notice must show");
  assert.ok(env.root.querySelector('[data-action="toast-undo"]'), "refusal of another action must NOT remove the first Undo");

  // 3. Save a second action (lending) with a short 180ms undo-until -> newest shown, earlier still in reach!
  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(15);
  env.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(50);
  assert.match(env.root.textContent, /Billing:/, "newest Undo must be shown");
  const moreBtn = env.root.querySelector('[data-focus="toast-undo-more"]');
  assert.ok(moreBtn, "earlier still-valid Undo must be reachable via compact toggle");
  moreBtn.click();
  await waitTick(15);
  const olderUndoBtn = env.root.querySelector(`[data-action="toast-undo"][data-change-id="${holdChangeId}"]`);
  assert.ok(olderUndoBtn, "expanding must expose the earlier workspace hold Undo");

  // 4. Wait for only the short lending Undo to expire -> workspace hold Undo stays and still works!
  await waitTick(200);
  assert.equal(Boolean(env.root.querySelector('[data-focus="toast-undo-more"]')), false, "toggle disappears once only one Undo remains");
  const survivingUndo = env.root.querySelector('[data-action="toast-undo"]');
  assert.ok(survivingUndo, "first Undo with 10m deadline must still be visible after shorter Undo expires");
  survivingUndo.click();
  await waitTick(50);
  const undoCalls = seen.filter((c) => c.action === "change.undo");
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].payload.undo, holdChangeId, "surviving Undo must undo the workspace hold change-id");
});

test("Round 3: confirmed save settles draft, Undo, and focus immediately before slow follow-up overview, surviving page leave and session end", async (t) => {
  const overview1 = makeOverview();
  const overview2 = makeOverview();
  overview2.division.budgets.find((b) => b.id === "billing").share = 18;
  const seen = [];
  let holdNextOverview = false;
  let releaseOverview = null;
  let nextOverviewReply = () => ({ result: { result: overview2 } });

  const handler = async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      if (holdNextOverview) {
        holdNextOverview = false;
        await new Promise((resolve) => {
          releaseOverview = resolve;
        });
        return nextOverviewReply();
      }
      return { result: { result: overview1 } };
    }
    if (action === "shares.preview") {
      return { result: { result: { division: overview2.division, budget: null, changes: [], notes: [], opens: [], closes: [], offers: [] } } };
    }
    if (action === "shares.save") {
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  };

  // Case 1: Slow follow-up overview after save -> draft is retired and Undo is live immediately (no duplicate Save possible).
  const env1 = createPageEnv(handler, { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) });
  t.after(() => {
    env1.signOut();
    env1.cleanup();
  });
  await waitTick(40);

  env1.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp1 = env1.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp1.value = "18";
  inp1.dispatchEvent(new env1.win.Event("input", { bubbles: true }));
  await waitTick(180);

  holdNextOverview = true;
  inp1.focus();
  inp1.dispatchEvent(new env1.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(50);

  assert.equal(Boolean(releaseOverview), true, "follow-up overview should still be in flight");
  assert.equal(Boolean(env1.root.querySelector('[data-action="save-shares"]')), false, "saved draft and Save button must be retired immediately before overview returns");
  assert.equal(Boolean(env1.root.querySelector('[data-action="toast-undo"]')), true, "Undo must appear immediately before overview returns");
  assert.equal(env1.root.activeElement?.dataset?.action, "toast-undo", "focus must move to Undo immediately before overview returns");

  releaseOverview();
  releaseOverview = null;
  await waitTick(50);
  assert.equal(seen.filter((c) => c.action === "shares.save").length, 1);

  // Case 2: Leaving the page while the follow-up overview is slow must NOT lose the confirmed save's Undo!
  env1.signOut();
  env1.cleanup();
  const env2 = createPageEnv(handler, { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) });
  t.after(() => {
    env2.signOut();
    env2.cleanup();
  });
  await waitTick(40);

  env2.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp2 = env2.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp2.value = "18";
  inp2.dispatchEvent(new env2.win.Event("input", { bubbles: true }));
  await waitTick(180);

  holdNextOverview = true;
  inp2.focus();
  inp2.dispatchEvent(new env2.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);

  // Leave page BEFORE slow overview finishes (without signing out).
  env2.cleanup();
  releaseOverview?.();
  releaseOverview = null;

  // Reopen page as the same person -> Undo MUST still be present!
  const env2b = createPageEnv(handler, { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) });
  t.after(() => {
    env2b.signOut();
    env2b.cleanup();
  });
  await waitTick(40);
  assert.equal(Boolean(env2b.root.querySelector('[data-action="toast-undo"]')), true, "confirmed save Undo must survive leaving the page while follow-up overview is slow");

  // Case 3: Follow-up overview returns unauthenticated -> clears old session Undo and never leaks it into next sign-in.
  env2b.signOut();
  env2b.cleanup();
  const env3 = createPageEnv(handler, { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) });
  t.after(() => {
    env3.signOut();
    env3.cleanup();
  });
  await waitTick(40);

  env3.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(15);
  const inp3 = env3.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp3.value = "18";
  inp3.dispatchEvent(new env3.win.Event("input", { bubbles: true }));
  await waitTick(180);

  holdNextOverview = true;
  nextOverviewReply = () => ({ error: { code: "unauthenticated", message: "Session expired." } });
  inp3.focus();
  inp3.dispatchEvent(new env3.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);
  releaseOverview?.();
  releaseOverview = null;
  await waitTick(40);

  assert.equal(Boolean(env3.root.querySelector('[data-action="toast-undo"]')), false, "unauthenticated follow-up overview must leave no Undo behind");

  // Next person signs in -> must see ZERO Undos from prior session.
  env3.cleanup();
  nextOverviewReply = () => ({ result: { result: overview1 } });
  const envNext = createPageEnv(handler, { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) });
  t.after(() => {
    envNext.signOut();
    envNext.cleanup();
  });
  await waitTick(40);
  assert.equal(Boolean(envNext.root.querySelector('[data-action="toast-undo"]')), false, "new session must never receive old session Undo");
});

test("Round 3: late read answer (overview or preview) arriving after session end is dropped and never overwrites the next session", async (t) => {
  const overviewSession1 = makeOverview();
  overviewSession1.division.budgets[0].name = "OldSessionBudget";
  const overviewSession2 = makeOverview();
  overviewSession2.division.budgets[0].name = "NewSessionBudget";

  let releaseOldOverview = null;
  let sessionNum = 1;

  const env = createPageEnv(
    async ({ action }) => {
      if (action === "overview") {
        if (sessionNum === 1) {
          return await new Promise((resolve) => {
            releaseOldOverview = () => resolve({ result: { result: overviewSession1 } });
          });
        }
        return { result: { result: overviewSession2 } };
      }
      return { result: { refused: { code: "invalid-call", message: action } } };
    },
    { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) },
  );
  t.after(() => {
    env.signOut();
    env.cleanup();
  });
  await waitTick(30);
  assert.equal(Boolean(releaseOldOverview), true, "session 1 overview should be in flight");

  // Session 1 ends via null settings, then session 2 signs in and loads overviewSession2.
  env.signOut();
  sessionNum = 2;
  env.setSettings(Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }), { notify: true });
  // Simulate session 2 mounting a fresh page while session 1's slow promise still resolves.
  const env2 = createPageEnv(
    async ({ action }) => {
      if (action === "overview") return { result: { result: overviewSession2 } };
      return { result: { refused: { code: "invalid-call", message: action } } };
    },
    { settings: Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) },
  );
  t.after(() => {
    env2.signOut();
    env2.cleanup();
  });
  await waitTick(40);
  assert.match(env2.root.textContent, /NewSessionBudget/);

  // Now resolve session 1's late overview response -> must be DROPPED and NOT overwrite broamStore or session 2!
  releaseOldOverview();
  await waitTick(40);
  assert.doesNotMatch(env.root.textContent, /OldSessionBudget/, "late session 1 overview must be dropped after session end");
  assert.match(env2.root.textContent, /NewSessionBudget/, "session 2 must keep its own overview");
});

/**
 * Faithful replica of Kiroshi 0.6.0's view/field lifecycle guards and Controller sign-out/suspension flow:
 * - `packages/frontend-extensions/src/lifecycle.ts` (`teardown`, `guardedHost.getSettings` returning `null`
 *   when `!isCurrent`, `guardedHost.onSettingsChange` auto-unsubscribing on abort, `guardedHost.callOperation`
 *   combining `current.controller.signal` and rejecting with `{ code: "cancelled" }` when disposed)
 * - `packages/frontend-extensions/src/fields.ts` (same guards for `hostThreadField`)
 * - `derivation/web/kiroshi/activation.ts` (`transitionSignedOut` calling `clearPluginSettings()` ->
 *   `onSettingsChange(null)` synchronously BEFORE disposing views/fields; plugin disable/enable disposing
 *   views/fields WITHOUT clearing settings; `callOperation` rejecting with `cancelled` on abort)
 */
function createKiroshiLifecycleHarness(onAction, { initialSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }) } = {}) {
  const baseCallOperation = createBackendCallOperation(onAction);
  let settings = initialSettings;
  const settingsListeners = new Set();
  const mountedViews = new Set();
  const mountedFields = new Set();
  const inFlightAborts = new Set();

  const rawCallOperation = (operation, options = {}) => {
    if (options.signal?.aborted) {
      return Promise.reject(Object.assign(new Error("The operation call was cancelled."), { code: "cancelled" }));
    }
    const callAc = new AbortController();
    inFlightAborts.add(callAc);
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, val) => {
        if (settled) return;
        settled = true;
        inFlightAborts.delete(callAc);
        options.signal?.removeEventListener("abort", onAbort);
        callAc.signal.removeEventListener("abort", onAbort);
        fn(val);
      };
      const onAbort = () => done(reject, Object.assign(new Error("The operation call was cancelled."), { code: "cancelled" }));
      options.signal?.addEventListener("abort", onAbort, { once: true });
      callAc.signal.addEventListener("abort", onAbort, { once: true });
      baseCallOperation(operation, options).then(
        (res) => done(resolve, res),
        (err) => done(reject, err),
      );
    });
  };

  const subscribeSettings = (fn) => {
    settingsListeners.add(fn);
    return () => settingsListeners.delete(fn);
  };

  const mountPage = ({ width = 1280 } = {}) => {
    const win = new Window({ width, height: 900 });
    const activeDesc = Object.getOwnPropertyDescriptor(win.ShadowRoot.prototype, "activeElement");
    if (activeDesc?.get) {
      Object.defineProperty(win.ShadowRoot.prototype, "activeElement", {
        get() {
          try {
            return activeDesc.get.call(this);
          } catch {
            return null;
          }
        },
      });
    }
    const el = win.document.createElement("div");
    el.getBoundingClientRect = () => ({ width, height: 900, left: 0, top: 0, right: width, bottom: 900 });
    win.document.body.append(el);

    const controller = new AbortController();
    let live = true;
    const isCurrent = () => live;

    // Matches Kiroshi 0.6.0 `lifecycle.ts` guardedHost exactly.
    const guardedHost = Object.freeze({
      callOperation(operation, callOptions = {}) {
        if (!isCurrent()) {
          return Promise.reject(Object.assign(new Error("The contribution is no longer active."), { code: "cancelled" }));
        }
        const combined = callOptions.signal ? AbortSignal.any([controller.signal, callOptions.signal]) : controller.signal;
        return rawCallOperation(operation, { ...callOptions, signal: combined });
      },
      getSettings() {
        if (!isCurrent()) return null;
        return settings;
      },
      onSettingsChange(listener) {
        if (!isCurrent() || typeof listener !== "function") return () => {};
        const stop = subscribeSettings((next) => {
          if (isCurrent()) listener(next);
        });
        const cleanup = () => stop();
        controller.signal.addEventListener("abort", cleanup, { once: true });
        return cleanup;
      },
      openThread: () => {},
      openSettings: () => {},
      openPage: () => {},
      navigate: () => {},
      reportError: () => {},
    });

    const pageContrib = plugin.contributions.find((c) => c.point === "sidebar-page");
    const instance = pageContrib.mount({ element: el, scope: { location: { path: "", search: {} } }, signal: controller.signal, host: guardedHost });
    const root = el.shadowRoot;

    const handle = {
      win,
      el,
      root,
      host: guardedHost,
      dispose() {
        if (!live) return;
        live = false;
        controller.abort();
        instance?.dispose?.();
        el.remove();
        win.close();
        mountedViews.delete(handle);
      },
    };
    mountedViews.add(handle);
    return handle;
  };

  const mountField = (fieldId = "thread-budget", threads = []) => {
    const controller = new AbortController();
    let live = true;
    const isCurrent = () => live;
    const values = [];
    const failures = [];
    const fieldContrib = plugin.contributions.find((c) => c.point === "thread-field" && c.id === fieldId);
    const observer = fieldContrib.observe({
      threads,
      signal: controller.signal,
      callOperation(operation, callOptions = {}) {
        if (!isCurrent()) {
          return Promise.reject(Object.assign(new Error("The thread field is no longer active."), { code: "cancelled" }));
        }
        const combined = callOptions.signal ? AbortSignal.any([controller.signal, callOptions.signal]) : controller.signal;
        return rawCallOperation(operation, { ...callOptions, signal: combined });
      },
      getSettings() {
        if (!isCurrent()) return null;
        return settings;
      },
      onSettingsChange(listener) {
        if (!isCurrent() || typeof listener !== "function") return () => {};
        const stop = subscribeSettings((next) => {
          if (isCurrent()) listener(next);
        });
        const cleanup = () => stop();
        controller.signal.addEventListener("abort", cleanup, { once: true });
        return cleanup;
      },
      sink: {
        set: (entries) => values.push(entries),
        setChoices: () => {},
        fail: (msg) => failures.push(msg),
      },
    });
    const handle = {
      values,
      failures,
      dispose() {
        if (!live) return;
        live = false;
        controller.abort();
        observer?.dispose?.();
        mountedFields.delete(handle);
      },
    };
    mountedFields.add(handle);
    return handle;
  };

  const signOut = () => {
    // Matches `activation.ts:770-818` (`transitionSignedOut`): abort calls, clearPluginSettings -> onSettingsChange(null) while still live, then dispose all contributions.
    for (const ac of [...inFlightAborts]) ac.abort();
    settings = null;
    for (const fn of [...settingsListeners]) fn(null);
    for (const v of [...mountedViews]) v.dispose();
    for (const f of [...mountedFields]) f.dispose();
  };

  const signIn = (nextSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } })) => {
    settings = nextSettings;
  };

  const disablePlugin = () => {
    // Disabling a plugin disposes mounted views/fields WITHOUT clearing settings or ending the session.
    for (const v of [...mountedViews]) v.dispose();
    for (const f of [...mountedFields]) f.dispose();
  };

  return { mountPage, mountField, signOut, signIn, disablePlugin };
}

test("Round 4/5 (Kiroshi 0.6.0 guarded lifecycle): nothing auto-sends on mount for same or other person; Try again sends same record once; Dismiss sends nothing and refreshes overview", async (t) => {
  const overview = makeOverview();
  const seen = [];
  let holdSave = false;
  let releaseSave = null;
  let holdOverview = false;
  let releaseOverview = null;

  const kiroshi = createKiroshiLifecycleHarness(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      if (holdOverview) {
        holdOverview = false;
        await new Promise((resolve) => {
          releaseOverview = resolve;
        });
      }
      return { result: { result: overview } };
    }
    if (action === "workspace.hold") {
      if (holdSave) {
        holdSave = false;
        await new Promise((resolve) => {
          releaseSave = resolve;
        });
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "threads") {
      return { result: { result: { threads: [], budgets: [{ id: "unassigned", name: "Unassigned" }], "work-types": ["building"] } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => kiroshi.signOut());

  const wsId = overview.workspaces[0].id;

  // 1. Leaving AFTER a confirmed save while the follow-up overview is still in flight -> disposed host returns null settings on cancelled overview -> MUST NOT end session or lose Undo/figures!
  const p1 = kiroshi.mountPage();
  await waitTick(40);
  holdOverview = true;
  p1.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(40);
  assert.equal(Boolean(p1.root.querySelector('[data-action="toast-undo"]')), true, "Undo registered immediately on confirmed save");
  assert.equal(Boolean(releaseOverview), true, "follow-up overview still in flight");

  p1.dispose();
  releaseOverview?.();
  releaseOverview = null;
  await waitTick(30);

  const p2 = kiroshi.mountPage();
  // Until the first overview after opening confirms the caller, show loading state with no cached figures or Undo.
  assert.doesNotMatch(p2.root.textContent, /Storefront/, "cached figures stay hidden until first overview confirms caller");
  assert.equal(Boolean(p2.root.querySelector('[data-action="toast-undo"]')), false, "Undo stays hidden until first overview confirms caller");
  await waitTick(40);
  assert.match(p2.root.textContent, /Storefront/, "figures render once overview confirms the same caller");
  assert.equal(Boolean(p2.root.querySelector('[data-action="toast-undo"]')), true, "10-minute Undo reappears once overview confirms the same caller");

  // 2. Leaving DURING an unanswered save -> nothing auto-sends on page OR thread-field mount; Try again sends the exact same record once!
  const holdCallsBefore = seen.filter((c) => c.action === "workspace.hold").length;
  holdSave = true;
  p2.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(30);
  assert.equal(Boolean(releaseSave), true, "workspace.hold should be in flight");
  const sentId = seen.filter((c) => c.action === "workspace.hold").at(-1).payload["change-id"];

  p2.dispose();
  releaseSave?.();
  releaseSave = null;
  await waitTick(30);

  // Mount a thread field AND the budget page -> ZERO automatic mutations sent!
  const fieldSame = kiroshi.mountField("thread-budget");
  const p3 = kiroshi.mountPage();
  await waitTick(60);
  assert.equal(
    seen.filter((c) => c.action === "workspace.hold").length,
    holdCallsBefore + 1,
    "mounting thread field and page with an open press must send ZERO automatic mutations",
  );
  assert.match(p3.root.textContent, /Outcome unknown: build-box: measured only\./, "page shows what the open press was");
  const retryBtn = p3.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`);
  const dismissBtn = p3.root.querySelector(`[data-action="dismiss-press"][data-scope-key="ws-hold-${wsId}"]`);
  assert.ok(retryBtn && dismissBtn, "open press shows both Try again and Dismiss");

  // Pressing Try again sends that exact same record once and settles it.
  retryBtn.click();
  await waitTick(50);
  const retryCalls = seen.filter((c) => c.action === "workspace.hold").slice(holdCallsBefore);
  assert.equal(retryCalls.length, 2, "Try again sends the same record once");
  assert.equal(retryCalls[1].payload["change-id"], sentId, "Try again reuses the exact same change-id");
  assert.equal(Boolean(p3.root.querySelector('[data-focus="toast-undo-more"]')), true, "settled retry registers its Undo alongside prior Undo");
  fieldSame.dispose();

  // 3. Another person signs in after an unmounted sign-out -> mounting their thread field and page sends ZERO mutations; Dismiss drops the record without sending any mutation and reads overview again!
  holdSave = true;
  p3.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(30);
  const holdCallsBeforeOther = seen.filter((c) => c.action === "workspace.hold").length;

  // Disable (dispose all views & fields), then sign out while none are mounted (simulating Kiroshi's unmounted sign-out gap) and sign in as another person.
  kiroshi.disablePlugin();
  releaseSave?.();
  releaseSave = null;
  await waitTick(30);
  kiroshi.signOut();
  kiroshi.signIn(Object.freeze({ effective: {}, revisions: { baseRevision: 2, personalRevision: 1 } }));

  const fieldOther = kiroshi.mountField("thread-budget");
  const pOther = kiroshi.mountPage();
  await waitTick(60);
  assert.equal(
    seen.filter((c) => c.action === "workspace.hold").length,
    holdCallsBeforeOther,
    "another person mounting thread field and page must NEVER auto-send prior person's open press",
  );

  // Dismiss gives the record up without sending any mutation and reads overview again.
  const overviewsBeforeDismiss = seen.filter((c) => c.action === "overview").length;
  const dismissOther = pOther.root.querySelector(`[data-action="dismiss-press"][data-scope-key="ws-hold-${wsId}"]`);
  assert.ok(dismissOther, "Dismiss is available to drop the open press explicitly");
  dismissOther.click();
  await waitTick(50);
  assert.equal(seen.filter((c) => c.action === "workspace.hold").length, holdCallsBeforeOther, "Dismiss must send ZERO mutations");
  assert.equal(Boolean(pOther.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`)), false, "Dismiss removes the open press");
  assert.ok(seen.filter((c) => c.action === "overview").length > overviewsBeforeDismiss, "Dismiss reads overview again");
  fieldOther.dispose();

  // 4. Real sign-out while page is open (`onSettingsChange(null)` while live, then dispose) -> clears presses, Undos, and cached figures!
  kiroshi.signOut();
  kiroshi.signIn(Object.freeze({ effective: {}, revisions: { baseRevision: 3, personalRevision: 1 } }));
  holdOverview = true;
  const pNext = kiroshi.mountPage();
  assert.doesNotMatch(pNext.root.textContent, /Storefront/, "real sign-out must clear previous person's cached figures");
  assert.equal(Boolean(pNext.root.querySelector('[data-action="toast-undo"]')), false, "real sign-out must clear previous person's Undos");
  pNext.dispose();
  releaseOverview?.();
  releaseOverview = null;
});

test("Division revision: saves send the preview's revision (never a newer overview revision), show one-sentence refusal where pressed, show draft on new division, and wait for a press", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  let serverOverview = makeOverview();
  serverOverview.division.revision = 4;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = next.budgets.find((x) => x.id === ch.target.budget);
          if (b) b.share = ch.share;
        }
      }
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 15, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 17 } })),
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = serverOverview.division.budgets.find((x) => x.id === ch.target.budget);
          if (b) b.share = ch.share;
        }
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "budget.preview") {
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      const covers = [];
      if (b) {
        const beforeKeys = new Set(b.covers.map((c) => JSON.stringify(c)));
        const afterKeys = new Set(payload.covers.map((c) => JSON.stringify(c)));
        for (const prev of b.covers) {
          if (!afterKeys.has(JSON.stringify(prev))) {
            covers.push({
              source: prev,
              routes: [{ from: { id: b.id, name: b.name }, to: { id: "unassigned", name: "Unassigned" }, used: [{ pool: "claude/7d", used: 2.1 }] }],
            });
          }
        }
        for (const added of payload.covers) {
          if (!beforeKeys.has(JSON.stringify(added))) {
            covers.push({
              source: added,
              routes: [{ from: { id: "unassigned", name: "Unassigned" }, to: { id: b.id, name: payload.name }, used: [] }],
            });
          }
        }
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers, offers: [] },
        },
      };
    }
    if (action === "budget.edit") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "lending.save") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) b.lends = payload.lends;
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // 1. Share draft previewed at revision 4; meanwhile another person changes the division to revision 5 and a background overview refresh loads revision 5.
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp.value = "18";
  inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false);

  serverOverview.division.revision = 5;
  serverOverview.division.budgets.find((b) => b.id === "storefront").share = 52;
  env.setVisibility("visible");
  await waitTick(40);

  // Pressing Save MUST send revision 4 (from the preview), NOT revision 5 (from the newer background overview)!
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(80);
  const shareSaves1 = seen.filter((c) => c.action === "shares.save");
  assert.equal(shareSaves1.length, 1, "page must NOT auto-resend shares.save after division-changed refusal");
  assert.equal(shareSaves1[0].payload.revision, 4, "Save must send the preview's revision (4), never the newer overview revision (5)");

  // Refusal sentence appears right in .d-says where Save was pressed, draft is re-previewed on rev 5, and Save waits for a press.
  const saysText = env.root.querySelector(".d-says")?.textContent ?? "";
  assert.match(saysText, /The division of the week changed since you saw it\./);
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false, "Save re-enables once draft is previewed on rev 5");

  // Pressing Save again sends revision 5 with a new change-id and succeeds.
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(60);
  const shareSaves2 = seen.filter((c) => c.action === "shares.save");
  assert.equal(shareSaves2.length, 2);
  assert.equal(shareSaves2[1].payload.revision, 5);
  assert.notEqual(shareSaves2[1].payload["change-id"], shareSaves2[0].payload["change-id"]);

  // 2. Two people editing Storefront: Person A opens Edit at rev 6 and renames to "Shop"; Person B adds project-deps to Storefront (rev 7).
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  const nameInput = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput.value = "Shop";
  nameInput.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  // Person B adds project-deps to Storefront's covers on the server -> revision becomes 7.
  serverOverview.division.revision = 7;
  serverOverview.division.budgets.find((b) => b.id === "storefront").covers.push({ kind: "project", workspace: WS, project: "project-deps" });
  serverOverview.workspaces[0].projects.find((p) => p.id === "project-deps")["covered-by"] = "storefront";

  // Person A presses Save -> sends rev 6 -> refused -> sees refusal in Edit form and preserves Person B's added project-deps on rev 7!
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(80);
  const editSaves1 = seen.filter((c) => c.action === "budget.edit");
  assert.equal(editSaves1.length, 1, "page must NOT auto-resend budget.edit after refusal");
  assert.equal(editSaves1[0].payload.revision, 6);
  const editText = env.root.querySelector("form.b-detail")?.textContent ?? "";
  assert.match(editText, /The division of the week changed since you saw it\./);
  assert.equal(
    env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`)?.checked,
    true,
    "rename-only draft must preserve cover added by Person B when rebasing onto rev 7",
  );

  // Person A presses Save again -> sends rev 7 WITH project-deps intact and succeeds.
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const editSaves2 = seen.filter((c) => c.action === "budget.edit");
  assert.equal(editSaves2.length, 2);
  assert.equal(editSaves2[1].payload.revision, 7);
  assert.equal(
    editSaves2[1].payload.covers.some((s) => s.kind === "project" && s.project === "project-deps"),
    true,
    "saved rename must keep Person B's added cover",
  );

  // 3. Lending toggle sends current revision and shows refusal sentence inline in detail when stale.
  serverOverview.division.revision = 9;
  env.root.querySelector('[data-action="lends"][data-budget-id="storefront"]').click();
  await waitTick(60);
  const lendsCalls = seen.filter((c) => c.action === "lending.save");
  assert.equal(lendsCalls.length, 1);
  assert.equal(lendsCalls[0].payload.revision, 8);
  assert.match(env.root.querySelector(".b-detail")?.textContent ?? "", /The division of the week changed since you saw it\./);
});

test("Division revision: lost answer retry keeps exact change-id and old revision; undo between preview and save causes refusal and rebase", async (t) => {
  let serverOverview = makeOverview();
  serverOverview.division.revision = 4;
  const seen = [];
  let failSaveCount = 2;
  const applied = new Map();

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "shares.preview") {
      return {
        result: {
          result: { division: structuredClone(serverOverview.division), budget: null, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
        },
      };
    }
    if (action === "shares.save") {
      if (failSaveCount > 0) {
        failSaveCount -= 1;
        // First attempt actually landed on the server and raised revision to 5, while both replies timed out!
        if (failSaveCount === 1) {
          serverOverview.division.revision = 5;
          applied.set(payload["change-id"], { "undo-until": new Date(Date.now() + 600_000).toISOString() });
        }
        return { error: { code: "timeout", message: "Timed out." } };
      }
      if (applied.has(payload["change-id"])) {
        // Known change-id wins before revision check!
        return { result: { result: applied.get(payload["change-id"]) } };
      }
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const ans = { "undo-until": new Date(Date.now() + 600_000).toISOString() };
      applied.set(payload["change-id"], ans);
      return { result: { result: ans } };
    }
    if (action === "change.undo") {
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp.value = "17";
  inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  // First press times out twice (both attempts use rev 4 and same change-id); server already advanced to rev 6 via another person.
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(80);
  serverOverview.division.revision = 6;
  const firstTwo = seen.filter((c) => c.action === "shares.save");
  assert.equal(firstTwo.length, 2);
  assert.equal(firstTwo[0].payload.revision, 4);
  assert.equal(firstTwo[1].payload.revision, 4);
  assert.equal(firstTwo[0].payload["change-id"], firstTwo[1].payload["change-id"]);

  // Pressing Try again resends exact same change-id and original revision 4, getting the first answer rather than a refusal!
  const retryBtn = env.root.querySelector('[data-action="retry-press"][data-scope-key="shares"]');
  assert.ok(retryBtn);
  retryBtn.click();
  await waitTick(60);
  const allSaves = seen.filter((c) => c.action === "shares.save");
  assert.equal(allSaves.length, 3);
  assert.equal(allSaves[2].payload.revision, 4);
  assert.equal(allSaves[2].payload["change-id"], firstTwo[0].payload["change-id"]);
  assert.ok(env.root.querySelector('[data-action="toast-undo"]'), "lost-answer retry settled with original Undo");

  // Undo between preview and save: preview at rev 6, then undo raises server rev to 7 -> save at rev 6 is refused and draft rebases onto rev 7.
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const inp2 = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  inp2.value = "19";
  inp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  serverOverview.division.revision = 7; // another person undid a prior change
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(80);
  const afterUndo = seen.filter((c) => c.action === "shares.save");
  assert.equal(afterUndo.length, 4, "must not auto-resend after undo-induced refusal");
  assert.equal(afterUndo[3].payload.revision, 6);
  assert.match(env.root.querySelector(".d-says")?.textContent ?? "", /The division of the week changed since you saw it\./);
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false, "draft rebased on rev 7 waits for press");
});

test("Caller switch: opaque caller key change drops prior person's open press, Undo, drafts, and figures without any Kiroshi sign-out signal", async (t) => {
  const anaOverview = makeOverview({ caller: "caller-ana-opaque-key-1111" });
  const bobOverview = makeOverview({ caller: "caller-bob-opaque-key-2222" });
  bobOverview.division.budgets.find((b) => b.id === "storefront").name = "Bob Workspace Budget";

  let activeCaller = "ana";
  let failHoldCount = 2;
  const seen = [];

  const handler = async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload), caller: activeCaller });
    if (action === "overview") return { result: { result: structuredClone(activeCaller === "ana" ? anaOverview : bobOverview) } };
    if (action === "lending.save") return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    if (action === "workspace.hold") {
      if (failHoldCount > 0) {
        failHoldCount -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  };

  const sharedSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });

  // 1. Alice makes a confirmed change (creating a 10m Undo) AND starts a workspace hold that times out (leaving an open press).
  const envAna = createPageEnv(handler, { settings: sharedSettings });
  t.after(() => envAna.cleanup());
  await waitTick(40);

  envAna.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  envAna.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(40);
  assert.ok(envAna.root.querySelector('[data-action="toast-undo"]'), "Alice has an active Undo");

  const wsId = anaOverview.workspaces[0].id;
  envAna.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${wsId}"]`).click();
  await waitTick(60);
  assert.ok(envAna.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`), "Alice has an open unanswered press");

  // 2. Alice closes the page. Kiroshi emits NO sign-out signal (`onSettingsChange(null)` never fires!).
  envAna.cleanup();

  // 3. Bob signs in and opens the Budget page. Broam's overview returns Bob's opaque caller key.
  activeCaller = "bob";
  const envBob = createPageEnv(handler, { settings: sharedSettings });
  t.after(() => envBob.cleanup());
  await waitTick(60);

  // Alice's open press, Alice's Undo, and Alice's cached figures are all gone, and Bob's own overview is displayed!
  assert.equal(Boolean(envBob.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]`)), false, "Alice's open press must be dropped on caller change");
  assert.equal(Boolean(envBob.root.querySelector('[data-action="toast-undo"]')), false, "Alice's Undo must be dropped on caller change");
  assert.match(envBob.root.textContent, /Bob Workspace Budget/, "Bob's overview must render cleanly after caller switch");
  assert.equal(seen.filter((c) => c.caller === "bob" && c.action !== "overview").length, 0, "no mutation sent for Bob on mount");
});

test("Session and preview guards: remount hides cached figures/presses/Undo until first overview confirms caller, delayed unauthenticated from old session is dropped, and Covers uses preview ownership + multi-route formatting + env revision", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const anaOverview = makeOverview({ caller: "caller-ana-round1" });
  anaOverview.division.revision = 4;
  const bobOverview = makeOverview({ caller: "caller-bob-round1" });
  bobOverview.division.revision = 4;
  bobOverview.division.budgets.find((b) => b.id === "storefront").name = "Bob Storefront";

  let activeCaller = "ana";
  let holdOverview = false;
  let releaseOverview = null;
  let holdNextPress = false;
  let rejectHeldPress = null;
  let failHoldCount = 2;
  const seen = [];

  const handler = async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload), caller: activeCaller });
    if (action === "overview") {
      if (holdOverview) {
        holdOverview = false;
        await new Promise((resolve) => {
          releaseOverview = resolve;
        });
      }
      return { result: { result: structuredClone(activeCaller === "ana" ? anaOverview : bobOverview) } };
    }
    if (action === "lending.save") {
      if (holdNextPress) {
        holdNextPress = false;
        return await new Promise((resolve) => {
          rejectHeldPress = () => resolve({ error: { code: "unauthenticated", message: "Signed out." } });
        });
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "workspace.hold") {
      if (failHoldCount > 0) {
        failHoldCount -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
    }
    if (action === "workspace.remove") {
      return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
    }
    if (action === "budget.preview") {
      const next = structuredClone(bobOverview.division);
      // Another session gave project-deps to Billing BEFORE overview refreshed; preview reflects that!
      const billing = next.budgets.find((b) => b.id === "billing");
      billing.covers = [...billing.covers, { kind: "project", workspace: WS, project: "project-deps" }];
      const sf = next.budgets.find((b) => b.id === "storefront");
      sf.covers = structuredClone(payload.covers);
      const hasSearch = payload.covers.some((s) => s.kind === "thread-group" && s["thread-group"] === "g-search");
      const covers = [];
      if (hasSearch) {
        covers.push({
          source: { kind: "thread-group", "thread-group": "g-search" },
          routes: [
            { from: { id: "billing", name: "Billing" }, to: { id: "storefront", name: "Bob Storefront" }, used: [{ pool: "claude/7d", used: 3 }] },
            { from: { id: "unassigned", name: "Unassigned" }, to: { id: "storefront", name: "Bob Storefront" }, used: [{ pool: "claude/7d", used: 2 }] },
          ],
        });
      } else {
        covers.push({
          source: { kind: "thread-group", "thread-group": "g-search" },
          routes: [
            { from: { id: "storefront", name: "Bob Storefront" }, to: { id: "billing", name: "Billing" }, used: [{ pool: "claude/7d", used: 3 }] },
            { from: { id: "storefront", name: "Bob Storefront" }, to: { id: "storefront", name: "Storefront" }, used: [{ pool: "claude/7d", used: 2 }] },
          ],
        });
      }
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers, offers: [] },
        },
      };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  };

  const sharedSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });

  // 1. Alice leaves an unanswered workspace.hold open AND has an Undo, then closes the page.
  const envAna = createPageEnv(handler, { settings: sharedSettings });
  t.after(() => envAna.cleanup());
  await waitTick(40);
  envAna.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  envAna.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(40);
  envAna.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${WS}"]`).click();
  await waitTick(60);
  const holdSent = seen.filter((c) => c.action === "workspace.hold");
  assert.equal(holdSent[0].payload.revision, 4, "workspace.hold must send division revision");
  assert.ok(envAna.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${WS}"]`));
  envAna.cleanup();

  // 2. Reproduction (Ruling 5): Bob opens the page with the first overview held open -> NO cached figures, NO Try again, NO Undo!
  activeCaller = "bob";
  holdOverview = true;
  const envBob = createPageEnv(handler, { settings: sharedSettings });
  t.after(() => envBob.cleanup());
  await waitTick(30);
  assert.equal(Boolean(releaseOverview), true, "first overview should still be held open");
  assert.doesNotMatch(envBob.root.textContent, /Storefront/, "must show no cached figures before caller is verified");
  assert.equal(Boolean(envBob.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${WS}"]`)), false, "must show no Try again before caller is verified");
  assert.equal(Boolean(envBob.root.querySelector('[data-action="toast-undo"]')), false, "must show no Undo before caller is verified");

  // Release Bob's overview -> Alice's state is dropped and Bob's page renders cleanly.
  releaseOverview();
  releaseOverview = null;
  await waitTick(50);
  assert.match(envBob.root.textContent, /Bob Storefront/);
  assert.equal(Boolean(envBob.root.querySelector(`[data-action="retry-press"][data-scope-key="ws-hold-${WS}"]`)), false);

  // 3. Reproduction (Ruling 6): hold a press in Bob's session, switch caller to Alice via overview refresh, then reject Bob's old press with unauthenticated -> Alice's page stays enabled!
  envBob.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  holdNextPress = true;
  envBob.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(30);
  assert.equal(Boolean(rejectHeldPress), true, "old press must be in flight");

  activeCaller = "ana";
  envBob.setVisibility("visible");
  await waitTick(50);
  assert.equal(envBob.root.querySelector('[data-focus="add-budget-btn"]').disabled, false, "new caller page is enabled before old error settles");

  rejectHeldPress();
  rejectHeldPress = null;
  await waitTick(50);
  assert.equal(envBob.root.querySelector('[data-focus="add-budget-btn"]').disabled, false, "delayed unauthenticated error from old session must NOT disable new caller's page");
  assert.doesNotMatch(envBob.root.textContent, /Sign in/i, "delayed unauthenticated error from old session must NOT show sign-in banner");

  // 4. Reproduction (Ruling 7 & 8): Covers reads effective ownership from preview division (not stale overview) and renders multi-route thread-group moves!
  envBob.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  envBob.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  // Tick build-box environment; preview division says Billing owns project-deps (even though old overview said project-deps was uncovered).
  envBob.root.querySelector(`[data-focus="edit-storefront-chk-ws:${WS}"]`).click();
  await waitTick(50);
  const depsChk = envBob.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`);
  assert.equal(depsChk.checked, false, "project owned by Billing in preview division must NOT appear checked as inherited");
  assert.equal(depsChk.disabled, false, "project owned by Billing in preview division must NOT appear disabled as inherited");
  assert.match(envBob.root.querySelector("form.b-detail").textContent, /Stays in Billing/);
  // Unticked multi-route thread group renders each resolved route cleanly.
  assert.match(envBob.root.querySelector("form.b-detail").textContent, /Moves to Billing · 3% of Claude, Storefront · 2% of Claude/);
  // Ticking that thread group renders each origin route cleanly.
  envBob.root.querySelector('[data-focus="edit-storefront-chk-tg:g-search"]').click();
  await waitTick(50);
  assert.match(envBob.root.querySelector("form.b-detail").textContent, /Moves from Billing · 3% of Claude, Unassigned · 2% of Claude/);

  // 5. Environment Remove sends revision and displays refusal inline where pressed.
  envBob.root.querySelector(`[data-action="ws-rm"][data-workspace-id="${WS}"]`).click();
  await waitTick(50);
  const rmCall = seen.find((c) => c.action === "workspace.remove");
  assert.equal(rmCall?.payload.revision, 4, "workspace.remove must send division revision");
  assert.match(envBob.root.querySelector(`#env-${WS}`).textContent, /The division of the week changed since you saw it\./);
});

test("Draft as delta and form-revision alignment: new environment on rename, concurrent add/remove, concurrent tick takeover, gone project pruning, shares with added/removed budgets, and bounded sync", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const WS_NEW = "9a4c2d10-1b2e-4f88-9c31-7e6d5c4b3a22";
  let serverOverview = makeOverview({ caller: "caller-delta-1" });
  serverOverview.division.revision = 4;
  let alwaysAdvancePreview = false;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };

    if (action === "budget.preview") {
      if (alwaysAdvancePreview) serverOverview.division.revision += 1;
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      if (!b) return { result: { refused: { code: "not-found", message: "Budget not found." } } };
      // Validate all sources exist in serverOverview.
      const validKeys = new Set();
      for (const ws of serverOverview.workspaces) {
        validKeys.add(`ws:${ws.id}`);
        for (const p of ws.projects) validKeys.add(`pr:${ws.id}/${p.id}`);
      }
      for (const tg of serverOverview["thread-groups"]) validKeys.add(`tg:${tg.id}`);
      const keyOf = (s) => (s.kind === "workspace" ? `ws:${s.workspace}` : s.kind === "project" ? `pr:${s.workspace}/${s.project}` : `tg:${s["thread-group"]}`);
      if (payload.covers.some((s) => !validKeys.has(keyOf(s)))) {
        return { result: { refused: { code: "not-found", message: "Source no longer exists." } } };
      }

      const covers = [];
      const beforeKeys = new Set(b.covers.map(keyOf));
      const afterKeys = new Set(payload.covers.map(keyOf));
      for (const prev of b.covers) {
        if (!afterKeys.has(keyOf(prev))) {
          covers.push({
            source: prev,
            routes: [{ from: { id: b.id, name: b.name }, to: { id: "unassigned", name: "Unassigned" }, used: [] }],
          });
        }
      }
      for (const added of payload.covers) {
        if (!beforeKeys.has(keyOf(added))) {
          const prevOwner = next.budgets.find((other) => other.id !== b.id && other.covers.some((c) => keyOf(c) === keyOf(added)));
          const from = prevOwner ? { id: prevOwner.id, name: prevOwner.name } : { id: "unassigned", name: "Unassigned" };
          if (prevOwner) prevOwner.covers = prevOwner.covers.filter((c) => keyOf(c) !== keyOf(added));
          covers.push({
            source: added,
            routes: [{ from, to: { id: b.id, name: payload.name }, used: [] }],
          });
        }
      }
      b.name = payload.name;
      b.covers = structuredClone(payload.covers);
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers, offers: [] },
        },
      };
    }

    if (action === "budget.edit") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }

    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = next.budgets.find((x) => x.id === ch.target.budget);
          if (!b) return { result: { refused: { code: "not-found", message: "Budget removed." } } };
          b.share = ch.share;
        }
      }
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 40, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }

    if (action === "shares.save") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = serverOverview.division.budgets.find((x) => x.id === ch.target.budget);
          if (b) b.share = ch.share;
        }
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }

    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // 1. Reviewer's reproduction: open Edit on Storefront at rev 4; another session joins new-box and gives new-box to Storefront (rev 6); rename before overview refreshes.
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);

  serverOverview.workspaces.push({
    id: WS_NEW,
    name: "new-box",
    address: "http://new-box:3773",
    "client-ids": ["agents/new-box"],
    held: true,
    "unreachable-since": null,
    "covered-by": "storefront",
    "coding-agents": [],
    projects: [],
    "without-thread": [],
  });
  serverOverview.division.budgets.find((b) => b.id === "storefront").covers.push({ kind: "workspace", workspace: WS_NEW });
  serverOverview.division.revision = 6;

  const nameInput = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput.value = "Shop";
  nameInput.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(260);

  // Page reloaded overview at rev 6, built rows with new-box checked, re-previewed at rev 6, and did NOT offer to erase new-box!
  const newBoxChk = env.root.querySelector(`[data-focus="edit-storefront-chk-ws:${WS_NEW}"]`);
  assert.ok(newBoxChk, "new-box row must appear in Covers after syncing overview");
  assert.equal(newBoxChk.checked, true, "rename alone must keep new-box checked");
  assert.doesNotMatch(env.root.querySelector("form.b-detail").textContent, /Moves to Unassigned/);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false);

  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const edit1 = seen.filter((c) => c.action === "budget.edit").at(-1);
  assert.equal(edit1.payload.revision, 6);
  assert.equal(edit1.payload.name, "Shop");
  assert.equal(edit1.payload.covers.some((s) => s.kind === "workspace" && s.workspace === WS_NEW), true, "Save must preserve new-box");

  // 2. Rename while another session both adds project-deps AND removes project-store on the same budget.
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  const sfBudget = serverOverview.division.budgets.find((b) => b.id === "storefront");
  sfBudget.covers = sfBudget.covers.filter((s) => !(s.kind === "project" && s.project === "project-store"));
  sfBudget.covers.push({ kind: "project", workspace: WS, project: "project-deps" });
  serverOverview.workspaces[0].projects.find((p) => p.id === "project-store")["covered-by"] = null;
  serverOverview.workspaces[0].projects.find((p) => p.id === "project-deps")["covered-by"] = "storefront";
  serverOverview.division.revision += 1;
  const revForAddRemove = serverOverview.division.revision;

  const nameInput2 = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput2.value = "Core";
  nameInput2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(260);

  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`)?.checked, true, "added cover kept");
  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`)?.checked, false, "removed cover stays unchecked");
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const edit2 = seen.filter((c) => c.action === "budget.edit").at(-1);
  assert.equal(edit2.payload.revision, revForAddRemove);
  assert.equal(edit2.payload.covers.some((s) => s.kind === "project" && s.project === "project-deps"), true);
  assert.equal(edit2.payload.covers.some((s) => s.kind === "project" && s.project === "project-store"), false);

  // 3. Tick project-store while another session gives project-store to Billing -> rebuild drops tick and shows conflict; re-ticking after seeing Billing owns it previews Moves from Billing!
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  serverOverview.division.budgets.find((b) => b.id === "billing").covers.push({ kind: "project", workspace: WS, project: "project-store" });
  serverOverview.workspaces[0].projects.find((p) => p.id === "project-store")["covered-by"] = "billing";
  serverOverview.division.revision += 1;

  env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`).click();
  await waitTick(100);
  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`)?.checked, false, "concurrent cover takeover drops tick on rebuild");
  assert.match(env.root.querySelector("form.b-detail").textContent, /The division of the week changed since you saw it\./);

  // Re-ticking project-store after seeing it belongs to Billing now counts as a deliberate change and previews Moves from Billing.
  env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`).click();
  await waitTick(80);
  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`)?.checked, true, "re-tick after rebuild stays checked");
  assert.match(env.root.querySelector("form.b-detail").textContent, /Moves from Billing/);

  // 4. Gone project drops silently from the draft when its project disappears meanwhile.
  serverOverview.workspaces[0].projects = serverOverview.workspaces[0].projects.filter((p) => p.id !== "project-store");
  serverOverview.division.budgets.find((b) => b.id === "billing").covers = serverOverview.division.budgets.find((b) => b.id === "billing").covers.filter((s) => !(s.kind === "project" && s.project === "project-store"));
  serverOverview.division.revision += 1;
  const revAfterGone = serverOverview.division.revision;
  const nameInput3 = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput3.value = "Core 2";
  nameInput3.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(260);
  assert.equal(Boolean(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-store"]`)), false, "gone project dropped from checklist");
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false, "form recovers cleanly without gone project");
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const edit3 = seen.filter((c) => c.action === "budget.edit").at(-1);
  assert.equal(edit3.payload.revision, revAfterGone);
  assert.equal(edit3.payload.covers.some((s) => s.kind === "project" && s.project === "project-store"), false);

  // 5. Bounded sync when division keeps changing: no infinite loop, Save stays disabled, Retry preview offered.
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  const previewsBeforeStorm = seen.filter((c) => c.action === "budget.preview").length;
  alwaysAdvancePreview = true;
  const nameInput4 = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput4.value = "Storm";
  nameInput4.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(320);
  alwaysAdvancePreview = false;
  const stormPreviews = seen.filter((c) => c.action === "budget.preview").length - previewsBeforeStorm;
  assert.ok(stormPreviews >= 2 && stormPreviews <= 4, `expected bounded preview sync attempts, got ${stormPreviews}`);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, true, "Save stays off while preview and overview revisions disagree");
  assert.ok(env.root.querySelector('[data-focus="retry-edit-preview-btn-storefront"]'), "Retry preview offered when sync stops");
  env.root.querySelector('form.b-detail button.b-ghost').click();
  await waitTick(20);

  // 6. Shares draft while another budget is added meanwhile: syncs overview, keeps only the user's changed share, never touches the new budget!
  const freshBudget = structuredClone(serverOverview.division.budgets.find((b) => b.id === "billing"));
  freshBudget.id = "docs-team";
  freshBudget.name = "Docs team";
  freshBudget.share = 10;
  freshBudget.covers = [];
  serverOverview.division.budgets.splice(serverOverview.division.budgets.length - 1, 0, freshBudget);
  serverOverview.division.revision += 1;
  const revWithNewBudget = serverOverview.division.revision;

  const overviewsBeforeShare = seen.filter((c) => c.action === "overview").length;
  const previewsBeforeShare = seen.filter((c) => c.action === "shares.preview").length;
  env.root.querySelector('[data-focus="bar-share-budget:storefront"]').click();
  await waitTick(10);
  const shareInp = env.root.querySelector('[data-focus="bar-share-budget:storefront-input"]');
  shareInp.value = "45";
  shareInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(240);
  assert.ok(seen.filter((c) => c.action === "overview").length > overviewsBeforeShare, "newer shares.preview revision must reload overview first");
  assert.ok(seen.filter((c) => c.action === "shares.preview").length >= previewsBeforeShare + 2, "shares.preview must re-run after reloading overview");
  assert.match(env.root.textContent, /Docs team/, "overview synced so newly added budget is visible");
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false);
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(60);
  const shareSave = seen.filter((c) => c.action === "shares.save").at(-1);
  assert.equal(shareSave.payload.revision, revWithNewBudget);
  assert.deepEqual(shareSave.payload.changes, [{ target: { kind: "budget", budget: "storefront" }, pool: null, share: 45 }], "shares.save sends only the changed budget share");

  // 7. Shares draft when one of two drafted budgets is removed meanwhile: gone budget drops silently and the remaining change still saves!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const billingInp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  billingInp.value = "12";
  billingInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  // Another session removes Billing while Ana now edits Storefront in the same draft!
  serverOverview.division.budgets = serverOverview.division.budgets.filter((b) => b.id !== "billing");
  serverOverview.division.revision += 1;
  const revAfterBudgetRemoved = serverOverview.division.revision;

  env.root.querySelector('[data-focus="bar-share-budget:storefront"]').click();
  await waitTick(10);
  const sfInp2 = env.root.querySelector('[data-focus="bar-share-budget:storefront-input"]');
  sfInp2.value = "48";
  sfInp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(260);
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false, "draft recovers cleanly after Billing disappears");
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(60);
  const shareSave2 = seen.filter((c) => c.action === "shares.save").at(-1);
  assert.equal(shareSave2.payload.revision, revAfterBudgetRemoved);
  assert.deepEqual(shareSave2.payload.changes, [{ target: { kind: "budget", budget: "storefront" }, pool: null, share: 48 }], "removed budget dropped from shares draft");
});

test("Remove budget names the form's row revision even while edit preview is pending and a newer overview arrived", async (t) => {
  const WS_NEW = "9a4c2d10-1b2e-4f88-9c31-7e6d5c4b3a22";
  const serverOverview = makeOverview({ caller: "caller-rm-rev-1" });
  serverOverview.division.revision = 4;
  let holdNextPreview = false;
  let releasePreview = null;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "budget.preview") {
      if (holdNextPreview) {
        holdNextPreview = false;
        await new Promise((resolve) => {
          releasePreview = resolve;
        });
      }
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
        },
      };
    }
    if (action === "budget.remove") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      serverOverview.division.budgets = serverOverview.division.budgets.filter((b) => b.id !== payload.budget);
      return { result: { result: { "counts-in": { id: "unassigned", name: "Unassigned" }, "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Open Edit on Storefront at rev 4.
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);

  // Type into Name to clear editing.effect and hold the new preview in flight while another session adds new-box at rev 6.
  holdNextPreview = true;
  const nameInput = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput.value = "Storefront renamed";
  nameInput.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(Boolean(releasePreview), true, "edit preview should still be pending");

  serverOverview.workspaces.push({
    id: WS_NEW,
    name: "new-box",
    address: "http://new-box:3773",
    "client-ids": ["agents/new-box"],
    held: true,
    "unreachable-since": null,
    "covered-by": "storefront",
    "coding-agents": [],
    projects: [],
    "without-thread": [],
  });
  serverOverview.division.budgets.find((b) => b.id === "storefront").covers.push({ kind: "workspace", workspace: WS_NEW });
  serverOverview.division.revision = 6;

  // Regular background overview refresh completes at rev 6 BEFORE the edit preview returns!
  env.setVisibility("visible");
  await waitTick(50);

  // Press Remove budget while the form's rows are still from rev 4 -> MUST send rev 4, NOT rev 6!
  const rmBtn = [...env.root.querySelectorAll("form.b-detail button")].find((b) => /Remove budget/.test(b.textContent));
  assert.ok(rmBtn);
  rmBtn.click();
  await waitTick(60);

  const firstRemove = seen.filter((c) => c.action === "budget.remove")[0];
  assert.equal(firstRemove?.payload.revision, 4, "Remove budget must name the form's row revision (4), not newer state.overview (6)");
  assert.equal(serverOverview.division.budgets.some((b) => b.id === "storefront"), true, "Storefront must stay intact on stale revision refusal");
  assert.match(env.root.querySelector("form.b-detail")?.textContent ?? "", /The division of the week changed since you saw it\./);

  // Release the stale preview; the rebase onto rev 6 shows the unseen new-box cover inside the form.
  releasePreview();
  releasePreview = null;
  await waitTick(80);
  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-ws:${WS_NEW}"]`)?.checked, true, "rebased form reveals unseen cover from rev 6");

  // Pressing Remove budget again now sends rev 6 and succeeds.
  const rmBtn2 = [...env.root.querySelectorAll("form.b-detail button")].find((b) => /Remove budget/.test(b.textContent));
  rmBtn2.click();
  await waitTick(60);
  const secondRemove = seen.filter((c) => c.action === "budget.remove")[1];
  assert.equal(secondRemove?.payload.revision, 6);
  assert.equal(serverOverview.division.budgets.some((b) => b.id === "storefront"), false);
});

test("Changes are detected by comparing against starting values: reverted name, share, and limit count as no change", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const serverOverview = makeOverview({ caller: "caller-compare-1" });
  serverOverview.division.revision = 4;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "budget.preview") {
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
        },
      };
    }
    if (action === "budget.edit") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = next.budgets.find((x) => x.id === ch.target.budget);
          if (b) b.share = ch.share;
        } else if (ch.target.kind === "type-cap") {
          const c = next.caps.find((x) => x["work-type"] === ch.target["work-type"]);
          if (c && ch.share !== null) c.share = ch.share;
        }
      }
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 40, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = serverOverview.division.budgets.find((x) => x.id === ch.target.budget);
          if (b) b.share = ch.share;
        } else if (ch.target.kind === "type-cap") {
          const c = nextCap(serverOverview.division, ch.target["work-type"]);
          if (c && ch.share !== null) c.share = ch.share;
        }
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  const nextCap = (div, wt) => div.caps.find((x) => x["work-type"] === wt);
  t.after(() => env.cleanup());
  await waitTick(40);

  // 1. Edit budget: Save is disabled on open (nothing changed), enabled after typing a new name, disabled again when restored to starting name.
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, true, "Save must stay disabled when nothing changed");

  const nameInput = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInput.value = "Temp";
  nameInput.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false, "Save enabled when name differs from starting name");

  nameInput.value = "Storefront";
  nameInput.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, true, "restoring starting name counts as no change and disables Save");

  // Another session renames Storefront -> "Shop Core" (rev 5); user ticks project-deps -> sync adopts "Shop Core" instead of overwriting it!
  serverOverview.division.budgets.find((b) => b.id === "storefront").name = "Shop Core";
  serverOverview.division.revision = 5;
  env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`).click();
  await waitTick(120);
  assert.equal(env.root.querySelector('[data-focus="ef-name-storefront"]').value, "Shop Core", "reverted name adopts concurrent rename");
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false);
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const editCall = seen.filter((c) => c.action === "budget.edit").at(-1);
  assert.equal(editCall.payload.revision, 5);
  assert.equal(editCall.payload.name, "Shop Core", "Save must preserve the other session's rename");

  // 2. Share draft: typing Billing 15 -> 20 -> 15 removes Billing from the draft (no Save, nothing sent); combined with Storefront 45 + concurrent Billing 18, Save sends only Storefront!
  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const billInp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  billInp.value = "20";
  billInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.ok(env.root.querySelector('[data-action="save-shares"]'), "Save offered when share differs");

  billInp.value = "15";
  billInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(Boolean(env.root.querySelector('[data-action="save-shares"]')), false, "reverting share back to starting value removes Save");
  billInp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);
  assert.equal(seen.filter((c) => c.action === "shares.save").length, 0, "Enter on reverted share must send nothing");

  // Edit Storefront -> 45 and Billing -> 20 -> 15 while another session sets Billing -> 18 (rev 7).
  env.root.querySelector('[data-focus="bar-share-budget:storefront"]').click();
  await waitTick(10);
  const sfInp = env.root.querySelector('[data-focus="bar-share-budget:storefront-input"]');
  sfInp.value = "45";
  sfInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
  await waitTick(10);
  const billInp2 = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
  billInp2.value = "20";
  billInp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  billInp2.value = "15";
  billInp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  serverOverview.division.budgets.find((b) => b.id === "billing").share = 18;
  serverOverview.division.revision = 7;
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(100);
  // Refused on rev 6, rebased on rev 7 -> click Save again and verify only Storefront is sent!
  assert.equal(env.root.querySelector('[data-action="save-shares"]').disabled, false);
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(60);
  const shareSave = seen.filter((c) => c.action === "shares.save").at(-1);
  assert.equal(shareSave.payload.revision, 7);
  assert.deepEqual(shareSave.payload.changes, [{ target: { kind: "budget", budget: "storefront" }, pool: null, share: 45 }], "reverted Billing share must not be sent");
  assert.equal(serverOverview.division.budgets.find((b) => b.id === "billing").share, 18, "concurrent Billing share preserved");

  // 3. Type cap editor: opening existing cap (3%) disables Save; typing 8 enables Save; restoring 3 disables Save and sends nothing.
  const savesBeforeCap = seen.filter((c) => c.action === "shares.save").length;
  env.root.querySelector('[data-focus="cap-share-dependency-updates"]').click();
  await waitTick(40);
  const capSaveBtn = () => [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
  assert.equal(capSaveBtn()?.disabled, true, "existing cap Save starts disabled when unchanged");

  const capInp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp.value = "8";
  capInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(capSaveBtn()?.disabled, false, "cap Save enabled when value differs");

  capInp.value = "3";
  capInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  assert.equal(capSaveBtn()?.disabled, true, "restoring starting cap value disables Save");
  capInp.dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);
  assert.equal(seen.filter((c) => c.action === "shares.save").length, savesBeforeCap, "Enter on reverted cap sends nothing");
});

test("Every revision-sending press names the revision drawn at that place when a newer overview arrives", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const serverOverview = makeOverview({ caller: "caller-every-press-1" });
  serverOverview.division.revision = 4;
  let holdEditPreview = false;
  let releaseEditPreview = null;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 40, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "budget.preview") {
      if (holdEditPreview) {
        holdEditPreview = false;
        await new Promise((resolve) => {
          releaseEditPreview = resolve;
        });
      }
      const next = structuredClone(serverOverview.division);
      return {
        result: {
          result: { division: next, budget: payload.budget?.name ? "docs" : payload.budget, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
        },
      };
    }
    if (["shares.save", "budget.add", "budget.edit", "budget.remove", "lending.save", "workspace.hold", "workspace.remove"].includes(action)) {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  const advanceAndRefreshOverview = async (rev) => {
    serverOverview.division.revision = rev;
    env.setVisibility("visible");
    await waitTick(50);
  };

  // 1. Share draft (shares.save): built at rev 4, overview advances to rev 6 -> Save sends rev 4.
  env.root.querySelector('[data-focus="bar-share-budget:storefront"]').click();
  await waitTick(10);
  const sfInp = env.root.querySelector('[data-focus="bar-share-budget:storefront-input"]');
  sfInp.value = "45";
  sfInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  await advanceAndRefreshOverview(6);
  env.root.querySelector('[data-action="save-shares"]').click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "shares.save").at(-1).payload.revision, 4, "share draft Save names form revision (4), not overview (6)");

  // 6a. Lending switch (lending.save) while share draft effect is drawn at rev 6 and overview advances to rev 8 -> sends drawnDivisionRevision (6)!
  await advanceAndRefreshOverview(8);
  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  env.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "lending.save").at(-1).payload.revision, 6, "lending switch names drawn division revision (6), not overview (8)");
  env.root.querySelector('[data-focus="cancel-shares-btn"]').click();
  await waitTick(20);

  // 2. Type cap editor (shares.save): built at rev 8, overview advances to rev 10 -> Save sends rev 8.
  env.root.querySelector('[data-focus="cap-share-dependency-updates"]').click();
  await waitTick(20);
  const capInp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp.value = "8";
  capInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  await advanceAndRefreshOverview(10);
  const capSave = [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
  capSave.click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "shares.save").at(-1).payload.revision, 8, "type cap Save names form revision (8), not overview (10)");
  const capCancel = [...env.root.querySelectorAll(".d-says button.b-ghost")].find((b) => /Cancel/.test(b.textContent));
  capCancel.click();
  await waitTick(20);

  // 3. Add budget (budget.add): built at rev 10, overview advances to rev 12 -> Add sends rev 10.
  env.root.querySelector('[data-focus="add-budget-btn"]').click();
  await waitTick(20);
  const addName = env.root.querySelector('[data-focus="af-name"]');
  addName.value = "Docs";
  addName.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  const addShare = env.root.querySelector('[data-focus="af-share"]');
  addShare.value = "10";
  addShare.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  env.root.querySelector(`[data-focus="add-cov-chk-pr:${WS}/project-deps"]`).click();
  await waitTick(200);
  await advanceAndRefreshOverview(12);
  env.root.querySelector('form.b-place button[type="submit"]').click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "budget.add").at(-1).payload.revision, 10, "Add budget names form revision (10), not overview (12)");
  env.root.querySelector('form.b-place button.b-ghost').click();
  await waitTick(20);

  // 4. Edit budget Save (budget.edit): built at rev 12, overview advances to rev 14 -> Save sends rev 12.
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  const editName = env.root.querySelector('[data-focus="ef-name-storefront"]');
  editName.value = "Shop";
  editName.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(200);
  await advanceAndRefreshOverview(14);
  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "budget.edit").at(-1).payload.revision, 12, "Edit budget Save names form revision (12), not overview (14)");

  // 5. Edit budget Remove (budget.remove): rebased at rev 14, clear preview and hold it pending, overview advances to rev 16 -> Remove sends rev 14.
  await waitTick(80);
  holdEditPreview = true;
  const editName2 = env.root.querySelector('[data-focus="ef-name-storefront"]');
  editName2.value = "Shop 2";
  editName2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  await advanceAndRefreshOverview(16);
  const rmBtn = [...env.root.querySelectorAll("form.b-detail button")].find((b) => /Remove budget/.test(b.textContent));
  rmBtn.click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "budget.remove").at(-1).payload.revision, 14, "Remove budget names form revision (14), not overview (16)");
  releaseEditPreview?.();
  await waitTick(80);
  env.root.querySelector('form.b-detail button.b-ghost').click();
  await waitTick(20);

  // 6b. Lending switch outside any form (lending.save): drawn overview is rev 16, server advances to rev 18 -> sends rev 16.
  serverOverview.division.revision = 18;
  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  env.root.querySelector('[data-action="lends"][data-budget-id="billing"]').click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "lending.save").at(-1).payload.revision, 16, "lending switch outside form names drawn overview revision (16)");

  // 7. Environment Hold/Measure only (workspace.hold): drawn overview is now rev 18, server advances to rev 20 -> sends rev 18.
  serverOverview.division.revision = 20;
  env.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${WS}"]`).click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "workspace.hold").at(-1).payload.revision, 18, "workspace.hold names drawn overview revision (18)");

  // 8. Environment Remove (workspace.remove): drawn overview is now rev 20, server advances to rev 22 -> sends rev 20.
  serverOverview.division.revision = 22;
  env.root.querySelector(`[data-action="ws-rm"][data-workspace-id="${WS}"]`).click();
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "workspace.remove").at(-1).payload.revision, 20, "workspace.remove names drawn overview revision (20)");
});

test("Field-by-field rebuild table: name, cover (project, environment, group), share, limit, and reserve across all six cases", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const CASES = [
    "only-me",
    "only-peer",
    "both-different",
    "both-same",
    "reverted-before-rebuild",
    "type-old-value-after-rebuild",
  ];

  const makeHarness = () => {
    const serverOverview = makeOverview({ caller: "caller-table-1" });
    serverOverview.division.revision = 4;
    const seen = [];
    const env = createPageEnv(async ({ action, payload }) => {
      seen.push({ action, payload: structuredClone(payload) });
      if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
      if (action === "budget.preview") {
        const next = structuredClone(serverOverview.division);
        const b = next.budgets.find((x) => x.id === payload.budget);
        if (b) {
          b.name = payload.name;
          b.covers = structuredClone(payload.covers);
        }
        return {
          result: {
            result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
          },
        };
      }
      if (action === "budget.edit") {
        if (payload.revision !== serverOverview.division.revision) {
          return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
        }
        serverOverview.division.revision += 1;
        const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
        if (b) {
          b.name = payload.name;
          b.covers = structuredClone(payload.covers);
        }
        return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
      }
      if (action === "shares.preview") {
        const next = structuredClone(serverOverview.division);
        for (const ch of payload.changes) {
          if (ch.target.kind === "budget") {
            const b = next.budgets.find((x) => x.id === ch.target.budget);
            if (b) b.share = ch.share;
          } else if (ch.target.kind === "reserve") {
            next.reserve.share = ch.share;
          } else if (ch.target.kind === "type-cap") {
            const c = next.caps.find((x) => x["work-type"] === ch.target["work-type"]);
            if (c && ch.share !== null) c.share = ch.share;
          }
        }
        return {
          result: {
            result: {
              division: next,
              budget: null,
              changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 10, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
              notes: [],
              opens: [],
              closes: [],
              covers: [],
              offers: [],
            },
          },
        };
      }
      if (action === "shares.save") {
        if (payload.revision !== serverOverview.division.revision) {
          return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
        }
        serverOverview.division.revision += 1;
        for (const ch of payload.changes) {
          if (ch.target.kind === "budget") {
            const b = serverOverview.division.budgets.find((x) => x.id === ch.target.budget);
            if (b) b.share = ch.share;
          } else if (ch.target.kind === "reserve") {
            serverOverview.division.reserve.share = ch.share;
          } else if (ch.target.kind === "type-cap") {
            const c = serverOverview.division.caps.find((x) => x["work-type"] === ch.target["work-type"]);
            if (c && ch.share !== null) c.share = ch.share;
          }
        }
        return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
      }
      return { result: { refused: { code: "invalid-call", message: action } } };
    });
    return { env, serverOverview, seen };
  };

  const fields = [
    {
      name: "name",
      open: async ({ env }) => {
        env.root.querySelector('[data-focus="twist-storefront"]').click();
        await waitTick(10);
        env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
        await waitTick(40);
      },
      setUser: async ({ env }, val) => {
        const inp = env.root.querySelector('[data-focus="ef-name-storefront"]');
        inp.value = val;
        inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
        await waitTick(180);
      },
      userVal: "My Name",
      peerVal: "Peer Name",
      startVal: "Storefront",
      applyPeer: ({ serverOverview }, val) => {
        serverOverview.division.budgets.find((b) => b.id === "storefront").name = val;
        serverOverview.division.revision += 1;
      },
      applyUnrelatedPeer: ({ serverOverview }) => {
        serverOverview.division.budgets.find((b) => b.id === "billing").share = 17;
        serverOverview.division.revision += 1;
      },
      triggerRebuild: async ({ env }) => {
        env.setVisibility("visible");
        await waitTick(40);
        // Trigger form rebuild via ticking/unticking or typing current value (or clicking Save if enabled).
        const save = env.root.querySelector('form.b-detail button[type="submit"]');
        if (save && !save.disabled) {
          save.click();
          await waitTick(100);
        } else {
          const inp = env.root.querySelector('[data-focus="ef-name-storefront"]');
          inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
          await waitTick(200);
        }
      },
      readDisplay: ({ env }) => env.root.querySelector('[data-focus="ef-name-storefront"]').value,
      readConflict: ({ env }) => env.root.querySelector("form.b-detail")?.textContent ?? "",
      canSave: ({ env }) => !env.root.querySelector('form.b-detail button[type="submit"]').disabled,
      saveAndReadSaved: async ({ env, seen }) => {
        env.root.querySelector('form.b-detail button[type="submit"]').click();
        await waitTick(60);
        return seen.filter((c) => c.action === "budget.edit").at(-1)?.payload.name;
      },
    },
    ...([
      { name: "cover-project", chk: `edit-storefront-chk-pr:${WS}/project-deps`, src: { kind: "project", workspace: WS, project: "project-deps" } },
      { name: "cover-workspace", chk: `edit-storefront-chk-ws:${WS}`, src: { kind: "workspace", workspace: WS } },
      { name: "cover-group", chk: "edit-storefront-chk-tg:g-search", src: { kind: "thread-group", "thread-group": "g-search" } },
    ].map(({ name, chk, src }) => {
      const sameSrc = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      return {
        name,
        open: async ({ env }) => {
          env.root.querySelector('[data-focus="twist-storefront"]').click();
          await waitTick(10);
          env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
          await waitTick(40);
        },
        setUser: async ({ env }, val) => {
          const el = env.root.querySelector(`[data-focus="${chk}"]`);
          const wantChecked = val === "storefront";
          if (el.checked !== wantChecked) {
            el.click();
            await waitTick(120);
          }
        },
        userVal: "storefront",
        peerVal: "billing",
        startVal: "unassigned",
        applyPeer: ({ serverOverview }, val) => {
          for (const b of serverOverview.division.budgets) {
            b.covers = b.covers.filter((c) => !sameSrc(c, src));
          }
          if (val !== "unassigned") {
            serverOverview.division.budgets.find((b) => b.id === val).covers.push(structuredClone(src));
          }
          serverOverview.division.revision += 1;
        },
        applyUnrelatedPeer: ({ serverOverview }) => {
          serverOverview.division.budgets.find((b) => b.id === "billing").share = 17;
          serverOverview.division.revision += 1;
        },
        triggerRebuild: async ({ env }) => {
          env.setVisibility("visible");
          await waitTick(40);
          const save = env.root.querySelector('form.b-detail button[type="submit"]');
          if (save && !save.disabled) {
            save.click();
            await waitTick(100);
          } else {
            const inp = env.root.querySelector('[data-focus="ef-name-storefront"]');
            inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
            await waitTick(200);
          }
        },
        readDisplay: ({ env }) => (env.root.querySelector(`[data-focus="${chk}"]`)?.checked ? "storefront" : "not-storefront"),
        expectedDisplay: (val) => (val === "storefront" ? "storefront" : "not-storefront"),
        readConflict: ({ env }) => env.root.querySelector("form.b-detail")?.textContent ?? "",
        canSave: ({ env }) => !env.root.querySelector('form.b-detail button[type="submit"]').disabled,
        saveAndReadSaved: async ({ env, seen }) => {
          env.root.querySelector('form.b-detail button[type="submit"]').click();
          await waitTick(60);
          const covers = seen.filter((c) => c.action === "budget.edit").at(-1)?.payload.covers ?? [];
          return covers.some((c) => sameSrc(c, src)) ? "storefront" : "unassigned";
        },
        // For "after rebuild I choose the old value on purpose": since peer gave it to Billing (unchecked on Storefront),
        // choosing Storefront (or unticking if both-same gave it to Storefront) is a deliberate change.
        afterRebuildTarget: "storefront",
      };
    })),
    {
      name: "share",
      open: async ({ env }) => {
        env.root.querySelector('[data-focus="bar-share-budget:billing"]').click();
        await waitTick(10);
      },
      setUser: async ({ env }, val) => {
        const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
        inp.value = String(val);
        inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
        await waitTick(180);
      },
      userVal: "22",
      peerVal: "18",
      startVal: "15",
      applyPeer: ({ serverOverview }, val) => {
        serverOverview.division.budgets.find((b) => b.id === "billing").share = Number(val);
        serverOverview.division.revision += 1;
      },
      applyUnrelatedPeer: ({ serverOverview }) => {
        serverOverview.division.budgets.find((b) => b.id === "storefront").share = 38;
        serverOverview.division.revision += 1;
      },
      triggerRebuild: async ({ env }) => {
        env.setVisibility("visible");
        await waitTick(40);
        const save = env.root.querySelector('[data-action="save-shares"]');
        if (save && !save.disabled) {
          save.click();
          await waitTick(100);
        } else {
          const inp = env.root.querySelector('[data-focus="bar-share-budget:billing-input"]');
          inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
          await waitTick(200);
        }
      },
      readDisplay: ({ env }) => env.root.querySelector('[data-focus="bar-share-budget:billing-input"]').value,
      readConflict: ({ env }) => env.root.querySelector(".d-says")?.textContent ?? "",
      canSave: ({ env }) => Boolean(env.root.querySelector('[data-action="save-shares"]') && !env.root.querySelector('[data-action="save-shares"]').disabled),
      saveAndReadSaved: async ({ env, seen }) => {
        env.root.querySelector('[data-action="save-shares"]').click();
        await waitTick(60);
        return String(seen.filter((c) => c.action === "shares.save").at(-1)?.payload.changes[0]?.share);
      },
    },
    {
      name: "limit",
      open: async ({ env }) => {
        env.root.querySelector('[data-focus="cap-share-dependency-updates"]').click();
        await waitTick(20);
      },
      setUser: async ({ env }, val) => {
        const inp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
        inp.value = String(val);
        inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
        await waitTick(180);
      },
      userVal: "12",
      peerVal: "8",
      startVal: "3",
      applyPeer: ({ serverOverview }, val) => {
        serverOverview.division.caps.find((c) => c["work-type"] === "dependency-updates").share = Number(val);
        serverOverview.division.revision += 1;
      },
      applyUnrelatedPeer: ({ serverOverview }) => {
        serverOverview.division.budgets.find((b) => b.id === "billing").share = 17;
        serverOverview.division.revision += 1;
      },
      triggerRebuild: async ({ env }) => {
        env.setVisibility("visible");
        await waitTick(40);
        const save = [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
        if (save && !save.disabled) {
          save.click();
          await waitTick(100);
        } else {
          const inp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
          inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
          await waitTick(200);
        }
      },
      readDisplay: ({ env }) => env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]').value,
      readConflict: ({ env }) => [...env.root.querySelectorAll(".d-says")].at(-1)?.textContent ?? "",
      canSave: ({ env }) => {
        const save = [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
        return Boolean(save && !save.disabled);
      },
      saveAndReadSaved: async ({ env, seen }) => {
        const save = [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
        save.click();
        await waitTick(60);
        return String(seen.filter((c) => c.action === "shares.save").at(-1)?.payload.changes[0]?.share);
      },
    },
    {
      name: "reserve",
      open: async ({ env }) => {
        env.root.querySelector('[data-focus="bar-share-reserve"]').click();
        await waitTick(10);
      },
      setUser: async ({ env }, val) => {
        const inp = env.root.querySelector('[data-focus="bar-share-reserve-input"]');
        inp.value = String(val);
        inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
        await waitTick(180);
      },
      userVal: "14",
      peerVal: "8",
      startVal: "10",
      applyPeer: ({ serverOverview }, val) => {
        serverOverview.division.reserve.share = Number(val);
        serverOverview.division.revision += 1;
      },
      applyUnrelatedPeer: ({ serverOverview }) => {
        serverOverview.division.budgets.find((b) => b.id === "billing").share = 17;
        serverOverview.division.revision += 1;
      },
      triggerRebuild: async ({ env }) => {
        env.setVisibility("visible");
        await waitTick(40);
        const save = env.root.querySelector('[data-action="save-shares"]');
        if (save && !save.disabled) {
          save.click();
          await waitTick(100);
        } else {
          const inp = env.root.querySelector('[data-focus="bar-share-reserve-input"]');
          inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
          await waitTick(200);
        }
      },
      readDisplay: ({ env }) => env.root.querySelector('[data-focus="bar-share-reserve-input"]').value,
      readConflict: ({ env }) => env.root.querySelector(".d-says")?.textContent ?? "",
      canSave: ({ env }) => Boolean(env.root.querySelector('[data-action="save-shares"]') && !env.root.querySelector('[data-action="save-shares"]').disabled),
      saveAndReadSaved: async ({ env, seen }) => {
        env.root.querySelector('[data-action="save-shares"]').click();
        await waitTick(60);
        return String(seen.filter((c) => c.action === "shares.save").at(-1)?.payload.changes[0]?.share);
      },
    },
  ];

  for (const field of fields) {
    const expDisplay = field.expectedDisplay ?? ((v) => v);
    for (const kind of CASES) {
      const h = makeHarness();
      try {
        await waitTick(35);
        await field.open(h);

        if (kind === "only-me") {
          await field.setUser(h, field.userVal);
          field.applyUnrelatedPeer(h);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.userVal), `${field.name} [${kind}]: keeps user value`);
          assert.equal(field.canSave(h), true, `${field.name} [${kind}]: Save stays enabled`);
          assert.equal(await field.saveAndReadSaved(h), field.userVal, `${field.name} [${kind}]: saves user value`);
        } else if (kind === "only-peer") {
          field.applyPeer(h, field.peerVal);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.peerVal), `${field.name} [${kind}]: takes peer value`);
          assert.doesNotMatch(field.readConflict(h), /The division of the week changed since you saw it\./, `${field.name} [${kind}]: no conflict when untouched`);
          assert.equal(field.canSave(h), false, `${field.name} [${kind}]: Save disabled`);
        } else if (kind === "both-different") {
          await field.setUser(h, field.userVal);
          field.applyPeer(h, field.peerVal);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.peerVal), `${field.name} [${kind}]: drops user draft and takes peer value`);
          assert.match(field.readConflict(h), /The division of the week changed since you saw it\./, `${field.name} [${kind}]: shows conflict sentence`);
          assert.equal(field.canSave(h), false, `${field.name} [${kind}]: Save disabled after dropping conflicting draft`);
        } else if (kind === "both-same") {
          await field.setUser(h, field.userVal);
          field.applyPeer(h, field.userVal);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.userVal), `${field.name} [${kind}]: shows agreed value`);
          assert.match(field.readConflict(h), /The division of the week changed since you saw it\./, `${field.name} [${kind}]: shows conflict sentence`);
          assert.equal(field.canSave(h), false, `${field.name} [${kind}]: Save disabled when already equal to new division`);
        } else if (kind === "reverted-before-rebuild") {
          await field.setUser(h, field.userVal);
          await field.setUser(h, field.startVal);
          field.applyPeer(h, field.peerVal);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.peerVal), `${field.name} [${kind}]: reverted draft takes peer value`);
          assert.doesNotMatch(field.readConflict(h), /The division of the week changed since you saw it\./, `${field.name} [${kind}]: no conflict after revert`);
          assert.equal(field.canSave(h), false, `${field.name} [${kind}]: Save disabled`);
        } else if (kind === "type-old-value-after-rebuild") {
          await field.setUser(h, field.userVal);
          field.applyPeer(h, field.peerVal);
          await field.triggerRebuild(h);
          assert.equal(field.readDisplay(h), expDisplay(field.peerVal), `${field.name} [${kind}]: rebuilt to peer value first`);
          const deliberate = field.afterRebuildTarget ?? field.startVal;
          await field.setUser(h, deliberate);
          assert.equal(field.canSave(h), true, `${field.name} [${kind}]: deliberate edit after rebuild enables Save`);
          assert.equal(await field.saveAndReadSaved(h), deliberate, `${field.name} [${kind}]: deliberate edit after rebuild is saved`);
        }
      } finally {
        h.env.cleanup();
      }
    }
  }
});

test("Concurrent rebuild reproductions: edit name reverted after rebase and work-type limit restored after peer update", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  const serverOverview = makeOverview({ caller: "caller-repro-r4" });
  serverOverview.division.revision = 4;
  const seen = [];

  const env = createPageEnv(async ({ action, payload }) => {
    seen.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: structuredClone(serverOverview) } };
    if (action === "budget.preview") {
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return {
        result: {
          result: { division: next, budget: payload.budget, changes: [], notes: [], opens: [], closes: [], covers: [], offers: [] },
        },
      };
    }
    if (action === "budget.edit") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) {
        b.name = payload.name;
        b.covers = structuredClone(payload.covers);
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      for (const ch of payload.changes) {
        if (ch.target.kind === "type-cap") {
          const c = next.caps.find((x) => x["work-type"] === ch.target["work-type"]);
          if (c && ch.share !== null) c.share = ch.share;
        }
      }
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: payload.changes.map((ch) => ({ target: ch.target, pool: ch.pool, from: 3, to: ch.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (payload.revision !== serverOverview.division.revision) {
        return { result: { refused: { code: "division-changed", message: "The division of the week changed since you saw it." } } };
      }
      serverOverview.division.revision += 1;
      for (const ch of payload.changes) {
        if (ch.target.kind === "type-cap") {
          const c = serverOverview.division.caps.find((x) => x["work-type"] === ch.target["work-type"]);
          if (c && ch.share !== null) c.share = ch.share;
        }
      }
      return { result: { result: { "undo-until": new Date(Date.now() + 600_000).toISOString() } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Reproduction 1: Open Storefront, enter temporary name "Temp", let another session rename to "Shop Core", tick project-deps to trigger rebase while "Temp" is still in the field.
  // The rebase drops "Temp", puts "Shop Core" into Name with the conflict sentence, keeps project-deps ticked, and Save preserves "Shop Core"!
  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(40);
  const nameInp = env.root.querySelector('[data-focus="ef-name-storefront"]');
  nameInp.value = "Temp";
  nameInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  serverOverview.division.budgets.find((b) => b.id === "storefront").name = "Shop Core";
  serverOverview.division.revision = 5;

  env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`).click();
  await waitTick(120);
  assert.equal(env.root.querySelector('[data-focus="ef-name-storefront"]').value, "Shop Core", "rebase drops temporary name and shows peer's rename");
  assert.match(env.root.querySelector("form.b-detail").textContent, /The division of the week changed since you saw it\./);
  assert.equal(env.root.querySelector(`[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]`).checked, true, "untouched cover change is kept");
  assert.equal(env.root.querySelector('form.b-detail button[type="submit"]').disabled, false);

  env.root.querySelector('form.b-detail button[type="submit"]').click();
  await waitTick(60);
  const editCall = seen.filter((c) => c.action === "budget.edit").at(-1);
  assert.equal(editCall.payload.revision, 5);
  assert.equal(editCall.payload.name, "Shop Core", "Save preserves peer's rename");

  // Reproduction 2: Open existing 3% work-type limit, type 12%, another session sets limit to 8%, overview refreshes while editor stays open, person restores 3% and presses Enter.
  // Rebuild sees peer changed 3% -> 8%, updates input to 8%, disables Save, and Enter sends nothing!
  env.root.querySelector('[data-focus="cap-share-dependency-updates"]').click();
  await waitTick(20);
  const capInp = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp.value = "12";
  capInp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  serverOverview.division.caps.find((c) => c["work-type"] === "dependency-updates").share = 8;
  serverOverview.division.revision += 1;
  env.setVisibility("visible");
  await waitTick(50);

  const savesBefore = seen.filter((c) => c.action === "shares.save").length;
  const capInp2 = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp2.value = "3";
  capInp2.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);

  assert.equal(env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]').value, "8", "restoring 3% during peer change updates input to peer's 8%");
  const capSave = [...env.root.querySelectorAll(".d-says button.b-primary")].find((b) => /Save/.test(b.textContent));
  assert.equal(capSave?.disabled, true, "Save stays disabled after taking peer's 8%");
  env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]').dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(40);
  assert.equal(seen.filter((c) => c.action === "shares.save").length, savesBefore, "Enter sends nothing instead of overwriting peer's 8%");

  // After seeing 8% in the editor, typing 3% on purpose IS a change and IS saved.
  const capInp3 = env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]');
  capInp3.value = "3";
  capInp3.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(180);
  env.root.querySelector('[data-focus="cap-input-dependency-updates-all"]').dispatchEvent(new env.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitTick(60);
  assert.equal(seen.filter((c) => c.action === "shares.save").length, savesBefore + 1);
  assert.equal(seen.filter((c) => c.action === "shares.save").at(-1).payload.changes[0].share, 3);
});

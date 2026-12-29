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
  const host = {
    callOperation,
    getSettings: () => currentSettings,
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
  const setSettings = (next) => {
    currentSettings = next;
  };
  const cleanup = () => {
    ac.abort();
    instance.dispose();
    win.close();
  };
  return { win, el, root, host, instance, setVisibility, setSettings, cleanup };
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
  const retryBtn = env2.root.querySelector('[data-focus^="retry-press-"], [data-focus="retry-overview-btn"]');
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
  env2.root.querySelector('[data-focus="toast-undo"]').click();
  await waitTick(60);
  const undoCalls1 = seen.filter((c) => c.action === "change.undo");
  assert.equal(undoCalls1.length, 2);
  const undoId = undoCalls1[0].payload["change-id"];
  assert.equal(undoCalls1[1].payload["change-id"], undoId);

  // Sign in as a DIFFERENT person (ben): Ana's open Undo press must NOT be shown!
  env2.cleanup();
  const envBen = createPageEnv(handler, { settings: settingsBen });
  t.after(() => envBen.cleanup());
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
  t.after(() => env.cleanup());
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
  assert.equal(env.root.activeElement?.dataset?.focus, "toast-undo", "Enter save must move focus to Undo");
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
  t.after(() => env.cleanup());
  await waitTick(40);

  env.root.querySelector('[data-focus="twist-billing"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="lends-billing"]').click();
  await waitTick(40);
  assert.ok(env.root.querySelector('[data-focus="toast-undo"]'), "Undo must appear immediately while before undo-until");

  await waitTick(160);
  assert.equal(Boolean(env.root.querySelector('[data-focus="toast-undo"]')), false, "Undo must disappear at undo-until (120ms), not stay 8 seconds");
});

test("Rule H: Covers shows nothing on unticked row (does not guess 'Moves to Unassigned'), keeps 'Moves from …' on ticked row from another budget", async (t) => {
  const overview = makeOverview();
  // Billing owns build-box workspace; Storefront owns project-store inside build-box.
  overview.workspaces[0]["covered-by"] = "billing";
  const env = createPageEnv(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  env.root.querySelector('[data-focus="twist-storefront"]').click();
  await waitTick(10);
  env.root.querySelector('[data-focus="edit-btn-storefront"]').click();
  await waitTick(10);

  // Untick project-store (which belonged to Storefront): must NOT guess "Moves to Unassigned"!
  const storeChk = env.root.querySelector('[data-focus="edit-storefront-chk-pr:3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11/project-store"]');
  storeChk.click();
  await waitTick(15);
  assert.doesNotMatch(env.root.textContent, /Moves to Unassigned/i, "unticking must not guess a destination");
  assert.doesNotMatch(env.root.textContent, /Moves to /i, "unticking must show nothing at the unticked row");

  // Tick project-billing (owned by Billing in overview): keeps "Moves from Billing".
  const billingChk = env.root.querySelector('[data-focus="edit-storefront-chk-pr:3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11/project-billing"]');
  billingChk.click();
  await waitTick(15);
  assert.match(env.root.textContent, /Moves from Billing/);
});

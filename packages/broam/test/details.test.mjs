// Unit, lifecycle, and contract tests for the Broam thread details widget (`thread-details-widget`)
// plus caller-key syncing in thread fields and spoken `need` in budget page held threads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";

import { broamStore } from "../src/frontend/api.mjs";
import { describeState } from "../src/frontend/status.mjs";
import plugin from "../src/frontend.mjs";
import { createBackendCallOperation, makeThreadView, WS_BUILD } from "./fixtures.mjs";

const waitTick = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

let envSeq = 0;
function createDetailsEnv(onAction, {
  scope = { thread: { environmentId: WS_BUILD, threadId: "thread-address" }, project: { environmentId: WS_BUILD, projectId: "project-store" }, isServerThread: true },
  settings = Object.freeze({ test: ++envSeq }),
  width = 262,
  visibilityState = "visible",
  pollIdleMs = 60_000,
  pollAnsweringMs = 60_000,
} = {}) {
  const win = new Window({ width, height: 800 });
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

  const outsideInput = win.document.createElement("input");
  outsideInput.id = "outside-input";
  win.document.body.append(outsideInput);

  const el = win.document.createElement("div");
  el.getBoundingClientRect = () => ({ width, height: 600, left: 0, top: 0, right: width, bottom: 600 });
  win.document.body.append(el);

  const rawCallOperation = createBackendCallOperation(onAction);
  const ac = new AbortController();
  let live = true;
  let currentSettings = settings;
  const settingsListeners = new Set();
  let openedSettings = 0;

  // Matches Kiroshi 0.6.0 lifecycle.ts guardedHost: disposed views return null settings and reject with cancelled.
  const host = Object.freeze({
    getSettings: () => (live ? currentSettings : null),
    onSettingsChange: (fn) => {
      if (!live) return () => {};
      settingsListeners.add(fn);
      const stop = () => settingsListeners.delete(fn);
      ac.signal.addEventListener("abort", stop, { once: true });
      return stop;
    },
    openSettings: () => {
      openedSettings += 1;
    },
    openThread: () => {},
    openPage: () => {},
    navigate: () => {},
    reportError: () => {},
    callOperation: (operation, options = {}) => {
      if (!live) return Promise.reject(Object.assign(new Error("The contribution is no longer active."), { code: "cancelled" }));
      const combined = options.signal ? AbortSignal.any([ac.signal, options.signal]) : ac.signal;
      return rawCallOperation(operation, { ...options, signal: combined });
    },
  });

  const contrib = plugin.contributions.find((c) => c.point === "thread-details-widget");
  assert.ok(contrib, "thread-details-widget contribution must be registered");
  const instance = contrib.mount({ element: el, scope, signal: ac.signal, host, pollIdleMs, pollAnsweringMs });
  const root = el.shadowRoot;
  const text = () => root.textContent.replaceAll(/\s+/gu, " ").trim();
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
    live = false;
    ac.abort();
    instance.dispose();
    win.close();
  };
  return { win, el, root, outsideInput, host, instance, text, setVisibility, setSettings, signOut, getOpenedSettings: () => openedSettings, cleanup };
}

test("Held thread renders reasons, reopens, model name on Continue with, Ask what it needs, and override amounts without auto-asking", async (t) => {
  const calls = [];
  const view = makeThreadView();
  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: view } };
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  assert.deepEqual(calls.map((c) => c.action), ["thread"], "never auto-calls need.ask or overview on mount");
  const content = env.text();
  assert.match(content, /Held until/u);
  assert.match(content, /Checkout has used its 40% of Claude's week and 2\.2% borrowed/u);
  assert.match(content, /Continue with Antigravity/u);
  assert.match(content, /Gemini 3\.8 Flash/u, "model name must be visible before pressing Continue with");
  assert.match(content, /25% left/u);
  assert.match(content, /Ask what it needs/u);
  assert.match(content, /~0\.2%/u);
  assert.match(content, /1%/u);
  assert.match(content, /3%/u);
  assert.match(content, /5%/u);
  assert.match(content, /reserve 9%/u);
  assert.match(content, /~1 h/u);
  assert.match(content, /No limit until/u);
  assert.match(content, /Checkout · Review/u);

  const askBtn = env.root.querySelector('[data-focus^="details-ask:"]');
  assert.equal(askBtn.className, "b-btn", "worth-it=true renders Ask what it needs as prominent button");

  // worth-it=false renders Ask what it needs as plain link.
  view.blocked.ask["worth-it"] = false;
  env.setVisibility("visible");
  await waitTick(40);
  const askLink = env.root.querySelector('[data-focus^="details-ask:"]');
  assert.equal(askLink.className, "b-link", "worth-it=false renders Ask what it needs as plain link");
});

test("Press on held thread names drawn held-run and drawn model (never newer poll); blocked thread omits held-run", async (t) => {
  const calls = [];
  let currentView = makeThreadView({ "held-run": "run-old-1" });
  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "override.grant") {
      return {
        result: {
          result: {
            "undo-until": null,
            override: {
              id: "ov-new",
              thread: currentView.thread,
              title: "Address form validation",
              budget: currentView.budget,
              by: "Ana Lee",
              at: "2027-03-07T10:00:01Z",
              amount: payload.amount,
              state: "open",
              pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
            },
          },
        },
      };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Press 3% on held thread -> sends held-run "run-old-1", model "claude-opus-5-6", amount 3.
  env.root.querySelector('[data-focus^="details-override:"][data-amount="3"]').click();
  await waitTick(40);
  const grantCall = calls.find((c) => c.action === "override.grant");
  assert.ok(grantCall);
  assert.equal(grantCall.payload["held-run"], "run-old-1");
  assert.equal(grantCall.payload.amount, 3);
  assert.equal(grantCall.payload["provider-instance"], "claudeAgent");
  assert.equal(grantCall.payload.model, "claude-opus-5-6");

  // Blocked (not held) thread omits held-run on override.grant, and hides Continue with and Ask what it needs.
  currentView = makeThreadView({
    state: "blocked",
    "held-run": null,
    blocked: {
      ...makeThreadView().blocked,
      "another-provider": null,
      ask: null,
    },
  });
  env.setVisibility("visible");
  await waitTick(40);
  assert.equal(env.root.querySelector('[data-focus^="details-move:"]'), null);
  assert.equal(env.root.querySelector('[data-focus^="details-ask:"]'), null);
  assert.match(env.text(), /Next message waits until/u);

  env.root.querySelector('[data-focus^="details-override:"][data-amount="no-limit"]').click();
  await waitTick(40);
  const noLimitCall = calls.filter((c) => c.action === "override.grant").at(-1);
  assert.equal(noLimitCall.payload.amount, "no-limit");
  assert.equal(Object.hasOwn(noLimitCall.payload, "held-run"), false, "blocked thread must omit held-run");
});

test("Thread going on by itself: stale held-run is refused with not-held, shows refusal words and refreshes to free state", async (t) => {
  const calls = [];
  let threadGoneOn = false;
  const heldView = makeThreadView({ "held-run": "run-4a19" });
  const freeView = makeThreadView({
    state: "free",
    "held-run": null,
    running: true,
    blocked: null,
    continued: { at: "2027-03-07T09:00:00Z", text: "Claude's week reset" },
  });

  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: threadGoneOn ? freeView : heldView } };
    if (action === "override.grant" || action === "thread.move" || action === "need.ask") {
      if (threadGoneOn) {
        return { result: { refused: { code: "not-held", message: "The thread changed since you saw it." } } };
      }
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Thread resumes by itself before the next poll; user presses 3% on the drawn held view.
  threadGoneOn = true;
  env.root.querySelector('[data-focus^="details-override:"][data-amount="3"]').click();
  await waitTick(50);

  const grant = calls.find((c) => c.action === "override.grant");
  assert.equal(grant.payload["held-run"], "run-4a19");
  const content = env.text();
  assert.match(content, /The thread changed since you saw it\./u, "must keep Broam's refusal words visible");
  assert.match(content, /Continued/u, "must show refreshed new state alongside refusal");
  assert.match(content, /Claude's week reset/u);
  assert.equal(env.root.querySelector('[data-focus^="details-override:"]'), null);
});

test("Two people overriding at the same time: both refused not-held case and stacked overrides total case", async (t) => {
  // Case A: first person's override already moved the thread on -> second person refused with not-held and sees first person's override.
  const heldView = makeThreadView({ "held-run": "run-race-1" });
  const overriddenByBen = makeThreadView({
    state: "free",
    "held-run": null,
    running: true,
    blocked: null,
    overrides: [
      {
        id: "ov-ben",
        thread: heldView.thread,
        title: "Address form validation",
        budget: heldView.budget,
        by: "Ben Ito",
        at: "2027-03-07T10:00:00Z",
        amount: 3,
        state: "open",
        pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
      },
    ],
  });
  let afterBen = false;
  const envA = createDetailsEnv(async ({ action }) => {
    if (action === "thread") return { result: { result: afterBen ? overriddenByBen : heldView } };
    if (action === "override.grant") {
      afterBen = true;
      return { result: { refused: { code: "not-held", message: "The thread is no longer held on that run." } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => envA.cleanup());
  await waitTick(40);
  envA.root.querySelector('[data-focus^="details-override:"][data-amount="3"]').click();
  await waitTick(50);
  assert.match(envA.text(), /The thread is no longer held on that run\./u);
  assert.match(envA.text(), /Override/u);
  assert.match(envA.text(), /0 of 3% of Claude used/u);
  assert.match(envA.text(), /Ben Ito/u);

  // Case B: both grants fell in the moment before -> Broam returns both open overrides -> details show combined total (6%) and individual Withdraw buttons.
  const stackedView = makeThreadView({
    state: "free",
    "held-run": null,
    running: true,
    blocked: null,
    overrides: [
      {
        id: "ov-ana",
        thread: heldView.thread,
        title: "Address form validation",
        budget: heldView.budget,
        by: "Ana Lee",
        at: "2027-03-07T10:00:01Z",
        amount: 3,
        state: "open",
        pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0.4, until: "2027-03-10T09:00:00Z" }],
      },
      {
        id: "ov-ben",
        thread: heldView.thread,
        title: "Address form validation",
        budget: heldView.budget,
        by: "Ben Ito",
        at: "2027-03-07T10:00:00Z",
        amount: 3,
        state: "open",
        pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0.2, until: "2027-03-10T09:00:00Z" }],
      },
    ],
  });
  const withdrawCalls = [];
  const envB = createDetailsEnv(async ({ action, payload }) => {
    if (action === "thread") return { result: { result: stackedView } };
    if (action === "override.withdraw") {
      withdrawCalls.push(payload);
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => envB.cleanup());
  await waitTick(40);
  const textB = envB.text();
  assert.match(textB, /0\.6 of 6% of Claude used/u, "must display summed total across simultaneous open overrides");
  assert.match(textB, /Ana Lee 3% · Ben Ito 3%/u);
  assert.ok(envB.root.querySelector('[data-focus^="details-withdraw:"][data-override-id="ov-ana"]'));
  assert.ok(envB.root.querySelector('[data-focus^="details-withdraw:"][data-override-id="ov-ben"]'));
  envB.root.querySelector('[data-focus^="details-withdraw:"][data-override-id="ov-ana"]').click();
  await waitTick(40);
  assert.equal(withdrawCalls.length, 1);
  assert.equal(withdrawCalls[0].override, "ov-ana");
});

test("Lost answer retries once with same change-id, survives remount without auto-replaying, and caller switch drops prior person's press", async (t) => {
  const calls = [];
  let failGrants = 2;
  let caller = "caller-ana-001";
  const handler = async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: makeThreadView({ caller }) } };
    if (action === "override.grant") {
      if (failGrants > 0) {
        failGrants -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { "undo-until": null, override: { id: "ov-1", thread: payload.thread, title: "Address", budget: { id: "storefront/checkout-epic", name: "Checkout" }, by: "Ana", at: "2027-03-07T10:00:01Z", amount: 3, state: "open", pools: [] } } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  };

  const settings = Object.freeze({ session: "shared-host" });
  const env1 = createDetailsEnv(handler, { settings });
  t.after(() => env1.cleanup());
  await waitTick(40);

  env1.root.querySelector('[data-focus^="details-override:"][data-amount="3"]').click();
  await waitTick(60);
  const firstTwo = calls.filter((c) => c.action === "override.grant");
  assert.equal(firstTwo.length, 2, "must automatically retry once on lost answer");
  assert.equal(firstTwo[0].payload["change-id"], firstTwo[1].payload["change-id"], "retry must use exact same change-id");
  assert.ok(env1.root.querySelector('[data-focus^="details-retry-press:"]'), "open press offers Try again");
  assert.ok(env1.root.querySelector('[data-focus^="details-dismiss-press:"]'), "open press offers Dismiss");

  // Unmount (Kiroshi guarded disposal returns null settings) and remount as SAME caller:
  // open press survives and does NOT auto-replay!
  env1.cleanup();
  const env2 = createDetailsEnv(handler, { settings });
  t.after(() => env2.cleanup());
  await waitTick(50);
  assert.equal(calls.filter((c) => c.action === "override.grant").length, 2, "remount must NOT auto-replay open press");
  assert.ok(env2.root.querySelector('[data-focus^="details-retry-press:"]'), "open press survives remount for same caller");

  // Switch caller on Broam (no Kiroshi sign-out event) -> remount as Ben drops Ana's open press!
  env2.cleanup();
  caller = "caller-ben-002";
  const env3 = createDetailsEnv(handler, { settings });
  t.after(() => env3.cleanup());
  await waitTick(50);
  assert.equal(env3.root.querySelector('[data-focus^="details-retry-press:"]'), null, "caller switch must drop prior person's open press");
});

test("Before first thread answer verifies caller, no cached figures or buttons from an earlier session are shown", async (t) => {
  let resolveThread;
  const pending = new Promise((r) => {
    resolveThread = r;
  });
  const env = createDetailsEnv(async ({ action }) => {
    if (action === "thread") {
      await pending;
      return { result: { result: makeThreadView({ caller: "caller-fresh-999" }) } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());

  assert.ok(env.root.querySelector('[aria-busy="true"]'), "shows loading skeleton before caller is verified");
  assert.equal(env.root.querySelectorAll("button").length, 0, "no buttons before caller is verified");
  assert.doesNotMatch(env.text(), /Checkout|Override|Continue with/u);

  resolveThread();
  await waitTick(40);
  assert.match(env.text(), /Checkout/u);
  assert.ok(env.root.querySelector('[data-focus^="details-override:"][data-amount="1"]'));
});

test("Label form sends only changed fields with saw, reconciles peer edits field-by-field, and handles label-changed without auto-resending", async (t) => {
  const calls = [];
  let currentView = makeThreadView({
    label: {
      owner: { value: "storefront", from: "project" },
      "work-type": { value: "review", from: "thread" },
      operator: { value: "ana", from: "thread" },
    },
    budget: { id: "storefront", name: "Storefront" },
  });
  let refuseOnce = false;

  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: currentView.caller,
            threads: [],
            budgets: [
              { id: "storefront", name: "Storefront" },
              { id: "storefront/checkout-epic", name: "Checkout" },
              { id: "billing", name: "Billing" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["building", "review", "orchestration"],
          },
        },
      };
    }
    if (action === "thread.label") {
      if (refuseOnce) {
        refuseOnce = false;
        currentView = makeThreadView({
          ...currentView,
          label: {
            owner: { value: "billing", from: "thread" },
            "work-type": { value: "review", from: "thread" },
            operator: { value: "ana", from: "thread" },
          },
          budget: { id: "billing", name: "Billing" },
        });
        return { result: { refused: { code: "label-changed", message: "The thread's budget changed since you saw it." } } };
      }
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  // Open label form, change ONLY Type of work to "building" -> owner must be omitted (project inheritance preserved!).
  env.root.querySelector('[data-focus="details-label-btn"]').click();
  await waitTick(40);
  const typeSel = env.root.querySelector('[data-focus="details-label-type"]');
  typeSel.value = "building";
  typeSel.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  await waitTick(10);

  env.root.querySelector("form.w-form").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(50);

  const labelCall1 = calls.find((c) => c.action === "thread.label");
  assert.ok(labelCall1);
  assert.equal(Object.hasOwn(labelCall1.payload, "owner"), false, "unchanged owner must be omitted");
  assert.equal(labelCall1.payload["work-type"], "building");
  assert.deepEqual(labelCall1.payload.saw, currentView.label);
  assert.equal(labelCall1.payload["whole-period"], true);

  // Now test label-changed refusal + field-by-field reconciliation:
  // User edits BOTH budget -> Checkout and type -> orchestration; peer changed budget -> Billing meanwhile.
  env.root.querySelector('[data-focus="details-label-btn"]').click();
  await waitTick(40);
  const budgetSel = env.root.querySelector('[data-focus="details-label-budget"]');
  budgetSel.value = "storefront/checkout-epic";
  budgetSel.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  const typeSel2 = env.root.querySelector('[data-focus="details-label-type"]');
  typeSel2.value = "orchestration";
  typeSel2.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  await waitTick(10);

  refuseOnce = true;
  env.root.querySelector("form.w-form").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(60);

  assert.equal(calls.filter((c) => c.action === "thread.label").length, 2, "must NOT auto-resend after label-changed");
  assert.match(env.text(), /The thread's budget changed since you saw it\./u);
  assert.equal(env.root.querySelector('[data-focus="details-label-budget"]').value, "billing", "peer-changed field takes peer value");
  assert.equal(env.root.querySelector('[data-focus="details-label-type"]').value, "orchestration", "untouched peer field keeps user's edit");

  // Deliberate second press of Save now sends updated saw (billing) and ONLY work-type (since budget matches peer's billing).
  env.root.querySelector("form.w-form").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(50);
  const labelCall3 = calls.filter((c) => c.action === "thread.label").at(-1);
  assert.equal(Object.hasOwn(labelCall3.payload, "owner"), false);
  assert.equal(labelCall3.payload["work-type"], "orchestration");
  assert.equal(labelCall3.payload.saw.owner.value, "billing");
});

test("Answering state keeps override amounts pressable with held-run and shows given/none answers and provider-limit state", async (t) => {
  const calls = [];
  let view = makeThreadView({
    state: "answering",
    "held-run": "run-ans-1",
    blocked: {
      ...makeThreadView().blocked,
      "another-provider": null,
      ask: null,
      need: { state: "asking", since: new Date(Date.now() - 4500).toISOString() },
    },
  });
  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: view } };
    if (action === "override.grant") return { result: { result: { "undo-until": null, override: { id: "ov-ans", thread: view.thread, title: "Address", budget: view.budget, by: "Ana", at: "2027-03-07T10:00:01Z", amount: payload.amount, state: "open", pools: [] } } } };
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  assert.match(env.text(), /Estimating/u);
  assert.ok(env.root.querySelector("[data-elapsed-since]"), "shows elapsed seconds while estimating");
  assert.ok(env.root.querySelector('[data-focus^="details-override:"][data-amount="3"]'), "override amounts stay pressable while estimating");

  // Press 3% while answering -> sends held-run "run-ans-1".
  env.root.querySelector('[data-focus^="details-override:"][data-amount="3"]').click();
  await waitTick(40);
  const grant = calls.find((c) => c.action === "override.grant");
  assert.equal(grant.payload["held-run"], "run-ans-1");

  // Given answer puts high end first and highlights it.
  view = makeThreadView({
    state: "held",
    "held-run": "run-ans-1",
    blocked: {
      ...makeThreadView().blocked,
      ask: null,
      override: { ...makeThreadView().blocked.override, amounts: [2, 1, 3] },
      need: { state: "given", low: 1, high: 2, what: "the error text, a check at phone width", how: "6–9 requests at 0.2%" },
    },
  });
  env.setVisibility("visible");
  await waitTick(40);
  assert.match(env.text(), /Needs 1–2%: the error text, a check at phone width/u);
  assert.match(env.text(), /6–9 requests at 0\.2%/u);
  const firstAmountBtn = env.root.querySelector('[data-focus^="details-override:"][data-amount="2"]');
  assert.match(firstAmountBtn.textContent, /2%/u);
  assert.ok(firstAmountBtn.classList.contains("w-first"), "high end of need is highlighted first");

  // None answer shows "No estimate".
  view = makeThreadView({
    state: "held",
    "held-run": "run-ans-1",
    blocked: { ...makeThreadView().blocked, ask: null, need: { state: "none" } },
  });
  env.setVisibility("visible");
  await waitTick(40);
  assert.match(env.text(), /No estimate/u);

  // Provider limit hides overrides and shows Continue with + Resets ... No override.
  view = makeThreadView({
    state: "held",
    "held-run": "run-ans-1",
    blocked: {
      reasons: [{ kind: "provider-limit", text: "Claude's own limit is reached", pool: "claude/7d" }],
      reopens: { at: "2027-03-10T09:00:00Z", about: false },
      "another-provider": makeThreadView().blocked["another-provider"],
      override: null,
      ask: null,
      need: null,
      "small-threads": null,
    },
  });
  env.setVisibility("visible");
  await waitTick(40);
  assert.match(env.text(), /Claude’s limit is reached/u);
  assert.match(env.text(), /No override\./u);
  assert.ok(env.root.querySelector('[data-focus^="details-move:"]'), "Continue with stays available on provider limit");
  assert.equal(env.root.querySelector('[data-focus^="details-override:"]'), null);
});

test("Another amount validates tenths [0.1, 100] and rejects 0, 101, and 0.15 without calling Broam", async (t) => {
  const calls = [];
  const env = createDetailsEnv(async ({ action, payload }) => {
    calls.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: makeThreadView() } };
    if (action === "override.grant") return { result: { result: { "undo-until": null, override: { id: "ov-c", thread: payload.thread, title: "Address", budget: { id: "storefront/checkout-epic", name: "Checkout" }, by: "Ana", at: "2027-03-07T10:00:01Z", amount: payload.amount, state: "open", pools: [] } } } };
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => env.cleanup());
  await waitTick(40);

  env.root.querySelector('[data-focus^="details-another-btn:"]').click();
  await waitTick(10);

  for (const bad of ["0", "101", "0.15", "abc"]) {
    const inp = env.root.querySelector('[data-focus^="details-another-input:"]');
    inp.value = bad;
    inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
    await waitTick(10);
    env.root.querySelector("form.b-another").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
    await waitTick(10);
  }
  assert.equal(calls.filter((c) => c.action === "override.grant").length, 0, "invalid amounts must never be sent");

  const inp = env.root.querySelector('[data-focus^="details-another-input:"]');
  inp.value = "2.5";
  inp.dispatchEvent(new env.win.Event("input", { bubbles: true }));
  await waitTick(10);
  env.root.querySelector("form.b-another").dispatchEvent(new env.win.Event("submit", { bubbles: true, cancelable: true }));
  await waitTick(40);
  const sent = calls.filter((c) => c.action === "override.grant");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.amount, 2.5);
});

test("Thread fields sync opaque caller key from ThreadList without calling overview, and held-thread spoken text includes need", async (t) => {
  const { createThreadFieldContributions } = await import("../src/frontend/fields.mjs");
  broamStore.endSession();
  const heldInfo = describeState(
    "held",
    {
      thread: { workspace: WS_BUILD, thread: "thread-address" },
      title: "Address form validation",
      state: "waiting",
      reasons: [{ kind: "budget", text: "Checkout has used its 40%", pool: "claude/7d" }],
      reopens: { at: "2027-03-10T09:00:00Z", about: false },
      need: { low: 1, high: 2 },
    },
    "confirmed",
  );
  assert.match(heldInfo.spoken, /needs 1 to 2%/u, "budget page held thread screen-reader text includes need");

  const calls = [];
  let caller = "caller-fields-1";
  const callOperation = createBackendCallOperation(async ({ action, payload }) => {
    calls.push({ action, payload });
    assert.equal(action, "threads", "fields must never call overview");
    return {
      result: {
        result: {
          caller,
          threads: payload.threads.map((th) => ({ thread: th, budget: "storefront", "work-type": "review", held: false })),
          budgets: [{ id: "storefront", name: "Storefront" }, { id: "unassigned", name: "Unassigned" }],
          "work-types": ["review"],
        },
      },
    };
  });

  const ac = new AbortController();
  t.after(() => ac.abort());
  const budgetField = createThreadFieldContributions().find((c) => c.id === "thread-budget");
  const obs = budgetField.observe({
    threads: [{ environmentId: WS_BUILD, threadId: "t-1" }],
    signal: ac.signal,
    callOperation,
    getSettings: () => Object.freeze({}),
    sink: { setChoices: () => {}, set: () => {}, fail: () => {} },
  });
  await waitTick(40);
  const firstSession = broamStore.sessionId;
  assert.equal(broamStore.callerKey, "caller-fields-1");

  caller = "caller-fields-2";
  obs.update([{ environmentId: WS_BUILD, threadId: "t-2" }]);
  await waitTick(40);
  assert.notEqual(broamStore.sessionId, firstSession, "caller change in ThreadList must rotate session");
  assert.equal(broamStore.callerKey, "caller-fields-2");
});

test("Label form 2-field x 6-case field-by-field rebuild table (owner and work-type)", async (t) => {
  const cases = [
    { name: "neither changed", userEdit: null, peerEdit: null, expectVal: "base", expectConflict: false },
    { name: "user only", userEdit: "user", peerEdit: null, expectVal: "user", expectConflict: false },
    { name: "peer only", userEdit: null, peerEdit: "peer", expectVal: "peer", expectConflict: false },
    { name: "both different", userEdit: "user", peerEdit: "peer", expectVal: "peer", expectConflict: true },
    { name: "both same", userEdit: "peer", peerEdit: "peer", expectVal: "peer", expectConflict: true },
    { name: "user reverted then peer", userEdit: "revert", peerEdit: "peer", expectVal: "peer", expectConflict: false },
  ];

  const fields = [
    {
      field: "owner",
      selector: '[data-focus="details-label-budget"]',
      base: "storefront",
      user: "storefront/checkout-epic",
      peer: "billing",
      applyPeer: (view, val) => ({
        ...view,
        label: { ...view.label, owner: { value: val, from: "thread" } },
        budget: { id: val, name: val === "billing" ? "Billing" : "Storefront" },
      }),
    },
    {
      field: "work-type",
      selector: '[data-focus="details-label-type"]',
      base: "review",
      user: "building",
      peer: "orchestration",
      applyPeer: (view, val) => ({
        ...view,
        label: { ...view.label, "work-type": { value: val, from: "thread" } },
      }),
    },
  ];

  for (const spec of fields) {
    for (const c of cases) {
      let currentView = makeThreadView({
        label: {
          owner: { value: "storefront", from: "project" },
          "work-type": { value: "review", from: "thread" },
          operator: { value: "ana", from: "thread" },
        },
        budget: { id: "storefront", name: "Storefront" },
      });

      const env = createDetailsEnv(async ({ action }) => {
        if (action === "thread") return { result: { result: currentView } };
        if (action === "threads") {
          return {
            result: {
              result: {
                caller: currentView.caller,
                threads: [],
                budgets: [
                  { id: "storefront", name: "Storefront" },
                  { id: "storefront/checkout-epic", name: "Checkout" },
                  { id: "billing", name: "Billing" },
                  { id: "unassigned", name: "Unassigned" },
                ],
                "work-types": ["building", "review", "orchestration"],
              },
            },
          };
        }
        return { result: { refused: { code: "invalid-call", message: action } } };
      });

      await waitTick(35);
      env.root.querySelector('[data-focus="details-label-btn"]').click();
      await waitTick(35);

      const pick = (val) => {
        const el = env.root.querySelector(spec.selector);
        el.value = val;
        el.dispatchEvent(new env.win.Event("change", { bubbles: true }));
      };

      if (c.userEdit === "user") pick(spec.user);
      else if (c.userEdit === "peer") pick(spec.peer);
      else if (c.userEdit === "revert") {
        pick(spec.user);
        pick(spec.base);
      }

      if (c.peerEdit === "peer") {
        currentView = spec.applyPeer(currentView, spec.peer);
      }
      env.setVisibility("visible");
      await waitTick(35);

      const expected = c.expectVal === "base" ? spec.base : c.expectVal === "user" ? spec.user : spec.peer;
      const expectedNotice =
        spec.field === "owner"
          ? "The thread's budget changed since you saw it."
          : "The thread's type of work changed since you saw it.";
      assert.equal(env.root.querySelector(spec.selector).value, expected, `${spec.field} / ${c.name}: value`);
      assert.equal(
        env.text().includes(expectedNotice),
        c.expectConflict,
        `${spec.field} / ${c.name}: conflict notice`,
      );
      env.cleanup();
    }
  }

  // When both budget and type of work conflict on a newer answer, show the combined sentence.
  let bothView = makeThreadView({
    label: {
      owner: { value: "storefront", from: "project" },
      "work-type": { value: "review", from: "thread" },
      operator: { value: "ana", from: "thread" },
    },
    budget: { id: "storefront", name: "Storefront" },
  });
  const bothEnv = createDetailsEnv(async ({ action }) => {
    if (action === "thread") return { result: { result: bothView } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: bothView.caller,
            threads: [],
            budgets: [
              { id: "storefront", name: "Storefront" },
              { id: "storefront/checkout-epic", name: "Checkout" },
              { id: "billing", name: "Billing" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["building", "review", "orchestration"],
          },
        },
      };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  t.after(() => bothEnv.cleanup());
  await waitTick(35);
  bothEnv.root.querySelector('[data-focus="details-label-btn"]').click();
  await waitTick(35);
  const bSel = bothEnv.root.querySelector('[data-focus="details-label-budget"]');
  bSel.value = "storefront/checkout-epic";
  bSel.dispatchEvent(new bothEnv.win.Event("change", { bubbles: true }));
  const tSel = bothEnv.root.querySelector('[data-focus="details-label-type"]');
  tSel.value = "building";
  tSel.dispatchEvent(new bothEnv.win.Event("change", { bubbles: true }));

  bothView = makeThreadView({
    ...bothView,
    label: {
      owner: { value: "billing", from: "thread" },
      "work-type": { value: "orchestration", from: "thread" },
      operator: { value: "ana", from: "thread" },
    },
    budget: { id: "billing", name: "Billing" },
  });
  bothEnv.setVisibility("visible");
  await waitTick(35);
  assert.equal(bothEnv.root.querySelector('[data-focus="details-label-budget"]').value, "billing");
  assert.equal(bothEnv.root.querySelector('[data-focus="details-label-type"]').value, "orchestration");
  assert.ok(bothEnv.text().includes("The thread changed since you saw it."));
});

test("Screen states: draft, unlabelled, estimated reading, unlearned, moved, release, denied, unauthenticated, unreachable, and update() thread switch", async (t) => {
  let mode = "ok";
  let currentView = makeThreadView({
    state: "free",
    "held-run": null,
    blocked: null,
    label: { owner: { value: null, from: null }, "work-type": { value: null, from: null }, operator: { value: null, from: null } },
    budget: { id: "unassigned", name: "Unassigned" },
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 0.4, budget: { used: 10.1, share: 20 }, cap: null, estimated: true, "read-at": "2027-03-07T08:55:00Z" }],
    moved: { from: { id: "claude/7d", provider: "claude", name: "Claude" }, to: { id: "codex/7d", provider: "codex", name: "Codex" }, at: "2027-03-06T15:10:00Z", text: "Checkout closed on Claude" },
  });

  // 1. Draft thread (isServerThread: false) makes no Broam calls.
  const calls = [];
  const env = createDetailsEnv(
    async ({ action }) => {
      calls.push(action);
      if (mode === "denied") return { error: { code: "denied", message: "No address configured." } };
      if (mode === "unauthenticated") return { error: { code: "unauthenticated", message: "Please sign in again." } };
      if (mode === "unreachable") return { error: { code: "unavailable", message: "Connection refused." } };
      if (action === "threads") return { result: { result: { caller: currentView.caller, threads: [], budgets: [], "work-types": [] } } };
      return { result: { result: currentView } };
    },
    { scope: { thread: { environmentId: WS_BUILD, threadId: "draft-1" }, project: null, isServerThread: false } },
  );
  t.after(() => env.cleanup());
  await waitTick(30);
  assert.equal(calls.length, 0);
  assert.match(env.text(), /Not started yet/u);

  // Empty work-types from Broam shows only the present type (never invents fallback types).
  currentView = {
    ...currentView,
    label: { owner: { value: null, from: null }, "work-type": { value: "writing", from: "thread" }, operator: { value: null, from: null } },
  };
  env.instance.update({ thread: { environmentId: WS_BUILD, threadId: "thread-moved" }, project: null, isServerThread: true });
  await waitTick(40);
  assert.match(env.text(), /Moved from Claude to Codex/u);
  assert.match(env.text(), /Checkout closed on Claude/u);
  assert.match(env.text(), /Estimated, last read/u);
  assert.match(env.text(), /Unassigned/u);
  assert.match(env.text(), /Set budget/u);
  env.root.querySelector('[data-focus="details-label-btn"]').click();
  await waitTick(40);
  const typeOpts = [...env.root.querySelectorAll('#broam-lf-type option')].map((o) => o.value);
  assert.deepEqual(typeOpts, ["", "writing"], "empty work-types must show only None and the present type, never guessed types");
  env.root.querySelector('[data-focus="details-label-cancel"]').click();
  await waitTick(20);

  // 3. Unlearned (minutes-for-each-percent: null) shows amounts without duration hints.
  currentView = makeThreadView({
    blocked: {
      ...makeThreadView().blocked,
      override: { ...makeThreadView().blocked.override, "minutes-for-each-percent": null },
    },
  });
  env.setVisibility("visible");
  await waitTick(40);
  assert.doesNotMatch(env.text(), /~\d+ (min|h)/u, "unlearned omits duration hints");
  assert.match(env.text(), /reserve 9%/u);

  // 4. Unreachable after loaded -> shows "Budgets may not be applied." (no 15s), keeps usage rows, disables label button, hides override buttons.
  mode = "unreachable";
  env.setVisibility("visible");
  await waitTick(40);
  assert.match(env.text(), /Broam can’t be reached/u);
  assert.match(env.text(), /Budgets may not be applied\./u);
  assert.doesNotMatch(env.text(), /15 seconds/u);
  assert.match(env.text(), /42\.2 of 40%/u);
  assert.equal(env.root.querySelector('[data-focus^="details-override:"]'), null);
  assert.equal(env.root.querySelector('[data-focus="details-label-btn"]').disabled, true);

  // 5. Denied -> Open settings calls host.openSettings().
  mode = "denied";
  env.signOut();
  env.setSettings(Object.freeze({ fresh: 1 }), { notify: true });
  env.instance.update({ thread: { environmentId: WS_BUILD, threadId: "thread-denied" }, project: null, isServerThread: true });
  await waitTick(40);
  assert.match(env.text(), /Broam is not connected/u);
  env.root.querySelector('[data-focus="details-settings-btn"]').click();
  assert.equal(env.getOpenedSettings(), 1);

  // 6. Unauthenticated -> Sign-in ended, zero cached figures.
  mode = "unauthenticated";
  env.instance.update({ thread: { environmentId: WS_BUILD, threadId: "thread-unauth" }, project: null, isServerThread: true });
  await waitTick(40);
  assert.match(env.text(), /Sign-in ended/u);
  assert.doesNotMatch(env.text(), /42\.2 of 40%/u);
});

test("details words avoid interface jargon ('label', 'Type limit') and Save stays disabled when nothing is to save (#35)", async (t) => {
  broamStore.endSession();
  let labelFails = false;
  const view = makeThreadView({
    state: "open",
    blocked: null,
    "held-run": null,
    label: {
      owner: { value: "storefront", from: "thread" },
      "work-type": { value: null, from: null },
    },
    used: [
      {
        pool: { id: "claude/7d", provider: "claude", name: "Claude" },
        thread: 1.2,
        budget: { used: 10, share: 40 },
        cap: { used: 2, share: 10 },
        estimated: false,
        "read-at": "2027-03-07T09:58:00Z",
      },
    ],
  });
  const env = createDetailsEnv(async ({ action }) => {
    if (action === "thread") return { result: { result: structuredClone(view) } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: view.caller,
            threads: [],
            budgets: [{ id: "storefront", name: "Storefront" }, { id: "billing", name: "Billing" }],
            "work-types": ["building"],
          },
        },
      };
    }
    if (action === "thread.label" && labelFails) {
      return { error: { code: "timeout", message: "Timed out." } };
    }
    return { result: { result: structuredClone(view) } };
  });
  t.after(env.cleanup);
  await waitTick(40);

  // Fallback cap row label says "Type of work limit", not "Type limit".
  assert.match(env.text(), /Type of work limit/u);
  assert.doesNotMatch(env.text(), /\bType limit\b/u);

  // Open Change form, uncheck Move this week’s use with no edits -> Save is disabled (#35).
  env.root.querySelector('[data-focus="details-label-btn"]').click();
  await waitTick(40);
  const cb = env.root.querySelector('[data-focus="details-label-whole"]');
  cb.checked = false;
  cb.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  assert.equal(env.root.querySelector('[data-action="label-save"]').disabled, true);

  // Pick Billing (whole-period unchecked) -> Save enables; lost answer says "Change budget", not "label".
  const bSel = env.root.querySelector('[data-focus="details-label-budget"]');
  bSel.value = "billing";
  bSel.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  assert.equal(env.root.querySelector('[data-action="label-save"]').disabled, false);
  labelFails = true;
  env.root.querySelector('[data-action="label-save"]').click();
  await waitTick(60);
  assert.match(env.text(), /Outcome unknown: Change budget\./u);
  assert.doesNotMatch(env.text(), /\blabel\b/iu);
  assert.doesNotMatch(env.text(), /move this week’s use\./u);

  // Dismiss, check Move this week’s use too, and resend -> notice names both the budget change and the move.
  env.root.querySelector('[data-focus^="details-dismiss-press"]').click();
  await waitTick(30);
  const cb2 = env.root.querySelector('[data-focus="details-label-whole"]');
  cb2.checked = true;
  cb2.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  env.root.querySelector('[data-action="label-save"]').click();
  await waitTick(60);
  assert.match(env.text(), /Outcome unknown: Change budget and move this week’s use\./u);

  // Dismiss, also pick a type of work -> notice names budget, type of work, and moving this week’s use.
  env.root.querySelector('[data-focus^="details-dismiss-press"]').click();
  await waitTick(30);
  const tSel = env.root.querySelector('[data-focus="details-label-type"]');
  tSel.value = "building";
  tSel.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  env.root.querySelector('[data-action="label-save"]').click();
  await waitTick(60);
  assert.match(env.text(), /Outcome unknown: Change budget, type of work, and move this week’s use\./u);
  assert.doesNotMatch(env.text(), /\blabel\b/iu);
});

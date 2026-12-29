// Real Chromium browser tests for the thread details widget (`thread-details-widget`)
// exercising the built `src/frontend.mjs` bundle + `src/backend.mjs` inside light/dark T3 Code theme variables.
// Covers: override / refused / lost answer, move / refused / lost answer, need.ask / refused / lost answer,
// thread going on by itself while open, second person overriding at the same time (both cases),
// label editing with peer conflict, keyboard & focus isolation, zero dialogs, and desktop/phone layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import { launchBrowser } from "./cdp.mjs";
import { createBackendCallOperation, makeThreadView, WS_BUILD } from "./fixtures.mjs";

const FRONTEND_SOURCE = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");

const DETAILS_HOST_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broam Thread Details Browser Test</title>
  <style>
    :root {
      --background: #ffffff; --foreground: #18181b; --card: #fafafa; --popover: #ffffff;
      --primary: #2563eb; --primary-foreground: #ffffff; --muted-foreground: #71717a;
      --border: #e4e4e7; --input: #d4d4d8; --ring: #2563eb;
      --warning: #d97706; --warning-foreground: #b45309;
      --error: #dc2626; --error-foreground: #b91c1c;
      --success: #16a34a; --success-foreground: #15803d;
      --info: #2563eb; --info-foreground: #1d4ed8;
    }
    html.dark {
      --background: #0a0a0a; --foreground: #fafafa; --card: #141414; --popover: #171717;
      --primary: #3b82f6; --primary-foreground: #ffffff; --muted-foreground: #a1a1aa;
      --border: #27272a; --input: #3f3f46; --ring: #60a5fa;
      --warning: #f59e0b; --warning-foreground: #fbbf24;
      --error: #ef4444; --error-foreground: #f87171;
      --success: #22c55e; --success-foreground: #4ade80;
      --info: #3b82f6; --info-foreground: #60a5fa;
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; background: var(--background); color: var(--foreground); font: 14px/20px system-ui, -apple-system, sans-serif; }
    .card { width: 262px; max-width: 100%; border: 1px solid var(--border); border-radius: 12px; background: var(--card); padding: 6px 0 8px; }
    @media (max-width: 640px) { .card { width: 100%; } }
  </style>
</head>
<body>
  <main>
    <input id="outside-host-input" type="text" aria-label="Composer message" />
    <aside class="card" aria-label="Thread details">
      <div id="mount"></div>
    </aside>
  </main>
  <script type="module">
    import plugin from "/frontend.mjs";
    let currentSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });
    const settingsListeners = new Set();
    const baseHost = {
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
      async callOperation(operation, options) {
        const res = await fetch("/api/call", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ operation, target: options.target, input: options.input }),
          signal: options.signal,
        });
        const body = await res.json();
        if (!res.ok) throw Object.assign(new Error(body.message || "Call failed"), { code: body.code || "backend_failed" });
        return body;
      },
    };
    const contrib = plugin.contributions.find((c) => c.point === "thread-details-widget");
    const defaultScope = {
      thread: { environmentId: "${WS_BUILD}", threadId: "thread-address" },
      project: { environmentId: "${WS_BUILD}", projectId: "project-store" },
      isServerThread: true,
    };
    const mount = (scope = defaultScope) => {
      const ac = new AbortController();
      let live = true;
      const card = document.querySelector(".card");
      let el = document.getElementById("mount");
      if (el) el.remove();
      el = document.createElement("div");
      el.id = "mount";
      card.append(el);
      const guardedHost = Object.freeze({
        ...baseHost,
        getSettings: () => (live ? baseHost.getSettings() : null),
        onSettingsChange: (fn) => {
          if (!live) return () => {};
          const stop = baseHost.onSettingsChange((next) => { if (live) fn(next); });
          ac.signal.addEventListener("abort", stop, { once: true });
          return stop;
        },
        callOperation: (operation, options = {}) => {
          if (!live) return Promise.reject(Object.assign(new Error("The contribution is no longer active."), { code: "cancelled" }));
          const combined = options.signal ? AbortSignal.any([ac.signal, options.signal]) : ac.signal;
          return baseHost.callOperation(operation, { ...options, signal: combined });
        },
      });
      const instance = contrib.mount({ element: el, scope, signal: ac.signal, host: guardedHost, pollIdleMs: 60000, pollAnsweringMs: 60000 });
      window.__detailsTest = {
        el,
        instance,
        ac,
        getRoot: () => el.shadowRoot,
        refresh: () => document.dispatchEvent(new Event("visibilitychange")),
        remount: (nextScope = scope) => {
          live = false;
          ac.abort();
          instance.dispose();
          return mount(nextScope);
        },
      };
      return window.__detailsTest;
    };
    mount();
  </script>
</body>
</html>`;

async function startDetailsHarness(onAction) {
  const callOperation = createBackendCallOperation(onAction);
  const server = createServer(async (req, res) => {
    if (req.url === "/frontend.mjs") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(FRONTEND_SOURCE);
      return;
    }
    if (req.url === "/api/call" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { operation, target, input } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      try {
        const out = await callOperation(operation, { target, input });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
      } catch (error) {
        res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ code: error.code ?? "backend_failed", message: error.message }));
      }
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(DETAILS_HOST_HTML);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

const waitFor = async (page, fnExpr, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(fnExpr);
    if (ok) return ok;
    await new Promise((r) => setTimeout(r, 35));
  }
  const text = await page.evaluate("window.__detailsTest.getRoot().textContent");
  throw new Error(`Timed out waiting for: ${fnExpr}\nText was: ${text.slice(0, 400)}`);
};

test("Chromium details: override, refused override, lost-answer override (same change-id + remount), and withdraw", async (t) => {
  let currentView = makeThreadView({ "held-run": "run-ov-1" });
  const recorded = [];
  let mode = "refuse"; // "refuse" -> "lost-twice" -> "ok"
  const appliedGrants = new Map();

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "override.grant") {
      if (mode === "refuse") {
        return { result: { refused: { code: "provider-limit", message: "The provider's own limit is reached, and no override passes that." } } };
      }
      const id = payload["change-id"];
      if (!appliedGrants.has(id)) {
        appliedGrants.set(id, {
          id: "ov-granted-1",
          thread: payload.thread,
          title: "Address form validation",
          budget: currentView.budget,
          by: "Ana Lee",
          at: "2027-03-07T10:00:01Z",
          amount: payload.amount,
          state: "open",
          pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
        });
        currentView = makeThreadView({ state: "free", "held-run": null, running: true, blocked: null, overrides: [appliedGrants.get(id)] });
      }
      if (mode === "lost-twice") {
        return { error: { code: "timeout", message: "Timed out." } };
      }
      currentView = makeThreadView({ state: "free", "held-run": null, running: true, blocked: null, overrides: [appliedGrants.get(id)] });
      return { result: { result: { "undo-until": null, override: appliedGrants.get(id) } } };
    }
    if (action === "override.withdraw") {
      currentView = makeThreadView({
        state: "free",
        "held-run": null,
        running: true,
        blocked: null,
        overrides: [{ ...appliedGrants.values().next().value, state: "withdrawn" }],
      });
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Held until")');

  // 1. Refused override shows Broam's exact refusal inline inside the override group.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-override-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("The provider\'s own limit is reached")');
  const firstGrant = recorded.find((r) => r.action === "override.grant");
  assert.equal(firstGrant.payload["held-run"], "run-ov-1");
  assert.equal(firstGrant.payload.amount, 3);

  // 2. Lost answer on override: automatic retry uses exact same change-id; survives remount without auto-replay; Try again completes it.
  mode = "lost-twice";
  const countBefore = recorded.filter((r) => r.action === "override.grant").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-override-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-retry-press\\"]") !== null');
  const lostCalls = recorded.filter((r) => r.action === "override.grant").slice(countBefore);
  assert.equal(lostCalls.length, 2, "must auto-retry once after lost answer");
  assert.equal(lostCalls[0].payload["change-id"], lostCalls[1].payload["change-id"]);

  // Remount must NOT auto-replay.
  currentView = makeThreadView({ "held-run": "run-ov-1" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-retry-press\\"]") !== null');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(recorded.filter((r) => r.action === "override.grant").length, countBefore + 2);

  // Try again sends the exact same change-id and settles to Override active!
  mode = "ok";
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-retry-press"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-withdraw-0\\"]") !== null');
  const allLost = recorded.filter((r) => r.action === "override.grant").slice(countBefore);
  assert.equal(allLost.length, 3);
  assert.equal(allLost[2].payload["change-id"], allLost[0].payload["change-id"]);
  assert.equal(appliedGrants.size, 1, "grant applied once, never twice");

  // 3. Withdraw override.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-withdraw-0"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Override withdrawn. This turn runs to its end.")');
});

test("Chromium details: move (visible model name), refused move, lost-answer move, and need.ask (refused, lost-answer, estimating, given)", async (t) => {
  let currentView = makeThreadView({ "held-run": "run-mv-1" });
  const recorded = [];
  let moveMode = "refuse"; // "refuse" -> "lost-once" -> "ok"
  let askMode = "refuse"; // "refuse" -> "lost-once" -> "ok"

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "thread.move") {
      if (moveMode === "refuse") {
        return { result: { refused: { code: "no-room", message: "Something blocks the thread on the other provider too, by now." } } };
      }
      if (moveMode === "lost-once") {
        moveMode = "ok";
        return { error: { code: "timeout", message: "Timed out." } };
      }
      currentView = makeThreadView({
        state: "free",
        "held-run": null,
        running: true,
        blocked: null,
        moved: {
          from: { id: "claude/7d", provider: "claude", name: "Claude" },
          to: { id: "antigravity/gemini-weekly", provider: "antigravity", name: "Gemini" },
          at: "2027-03-07T10:02:00Z",
          text: "Moved to Gemini",
        },
      });
      return { result: { result: { "undo-until": null } } };
    }
    if (action === "need.ask") {
      if (askMode === "refuse") {
        return { result: { refused: { code: "no-price", message: "The thread has no requests yet, so an answer could not be turned into a percentage." } } };
      }
      if (askMode === "lost-once") {
        askMode = "ok";
        return { error: { code: "timeout", message: "Timed out." } };
      }
      currentView = makeThreadView({
        state: "answering",
        "held-run": "run-mv-1",
        blocked: {
          ...makeThreadView().blocked,
          "another-provider": null,
          ask: null,
          need: { state: "asking", since: new Date(Date.now() - 3000).toISOString() },
        },
      });
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-move-btn\\"]") !== null');

  // Verify model name is visible before pressing Continue with.
  const moveBtnText = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-move-btn\\"]").textContent');
  assert.match(moveBtnText, /Continue with Antigravity/u);
  assert.match(moveBtnText, /Gemini 3\.8 Flash/u);
  assert.match(moveBtnText, /25% left/u);

  // 1. Refused need.ask -> shows Broam's refusal inline.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-ask-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("The thread has no requests yet")');

  // 2. Lost answer on need.ask -> retries with exact same change-id -> enters Estimating with ticking seconds and pressable overrides!
  askMode = "lost-once";
  const askBefore = recorded.filter((r) => r.action === "need.ask").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-ask-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Estimating")');
  const askRetryCalls = recorded.filter((r) => r.action === "need.ask").slice(askBefore);
  assert.equal(askRetryCalls.length, 2);
  assert.equal(askRetryCalls[0].payload["change-id"], askRetryCalls[1].payload["change-id"]);
  assert.equal(askRetryCalls[0].payload["held-run"], "run-mv-1");
  assert.equal(Object.hasOwn(askRetryCalls[0].payload, "message-id"), false);

  // While Estimating, focus kept in outside input does NOT jump when elapsed seconds tick or poll resolves!
  await page.evaluate(`document.getElementById("outside-host-input").focus()`);
  assert.equal(await page.evaluate("document.activeElement?.id"), "outside-host-input");
  const sec1 = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-elapsed-since]").textContent');
  await new Promise((r) => setTimeout(r, 1150));
  const sec2 = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-elapsed-since]").textContent');
  assert.notEqual(sec1, sec2, "elapsed seconds tick live while estimating");
  assert.equal(await page.evaluate("document.activeElement?.id"), "outside-host-input", "ticking seconds must never steal focus");

  // Answer arrives ("given") -> high end first, highlighted.
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-mv-1",
    blocked: {
      ...makeThreadView().blocked,
      ask: null,
      override: { ...makeThreadView().blocked.override, amounts: [2, 1, 3] },
      need: { state: "given", low: 1, high: 2, what: "the error text, a check at phone width", how: "6–9 requests at 0.2%" },
    },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Needs 1–2%: the error text")');
  assert.equal(await page.evaluate("document.activeElement?.id"), "outside-host-input", "background poll must never steal focus");

  // 3. Refused move -> shows refusal inline.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-move-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Something blocks the thread on the other provider too")');

  // 4. Lost answer on move -> retries with exact same change-id and held-run -> settles to Moved state.
  moveMode = "lost-once";
  const moveBefore = recorded.filter((r) => r.action === "thread.move").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-move-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Moved from Claude to Gemini")');
  const moveRetryCalls = recorded.filter((r) => r.action === "thread.move").slice(moveBefore);
  assert.equal(moveRetryCalls.length, 2);
  assert.equal(moveRetryCalls[0].payload["change-id"], moveRetryCalls[1].payload["change-id"]);
  assert.equal(moveRetryCalls[0].payload["held-run"], "run-mv-1");
  assert.equal(moveRetryCalls[0].payload.model, "gemini-3.8-flash");
});

test("Chromium details: thread goes on by itself, concurrent overrides (refusal + stacked total), keyboard/dialog/phone checks", async (t) => {
  let scenario = "self-resume"; // "self-resume" -> "race-refused" -> "race-stacked"
  let currentView = makeThreadView({ "held-run": "run-live-1" });
  const recorded = [];

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "override.grant") {
      if (scenario === "self-resume") {
        currentView = makeThreadView({ state: "free", "held-run": null, running: true, blocked: null, continued: { at: "2027-03-07T09:00:00Z", text: "Claude's week reset" } });
        return { result: { refused: { code: "not-held", message: "The thread changed since you saw it." } } };
      }
      if (scenario === "race-refused") {
        currentView = makeThreadView({
          state: "free",
          "held-run": null,
          running: true,
          blocked: null,
          overrides: [
            {
              id: "ov-peer",
              thread: payload.thread,
              title: "Address form validation",
              budget: currentView.budget,
              by: "Ben Ito",
              at: "2027-03-07T10:00:00Z",
              amount: 3,
              state: "open",
              pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
            },
          ],
        });
        return { result: { refused: { code: "not-held", message: "The thread changed since you saw it." } } };
      }
      // race-stacked: both grants applied in the moment before thread resumed!
      currentView = makeThreadView({
        state: "free",
        "held-run": null,
        running: true,
        blocked: null,
        overrides: [
          {
            id: "ov-mine",
            thread: payload.thread,
            title: "Address form validation",
            budget: currentView.budget,
            by: "Ana Lee",
            at: "2027-03-07T10:00:01Z",
            amount: 3,
            state: "open",
            pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
          },
          {
            id: "ov-peer",
            thread: payload.thread,
            title: "Address form validation",
            budget: currentView.budget,
            by: "Ben Ito",
            at: "2027-03-07T10:00:00Z",
            amount: 3,
            state: "open",
            pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }],
          },
        ],
      });
      return { result: { result: { "undo-until": null, override: currentView.overrides[0] } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Held until")');

  // Keyboard check: open Another amount -> Escape returns focus to trigger button -> no dialogs anywhere.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-another-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus === "details-another-input"');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelectorAll("dialog, [role=\\"dialog\\"]").length'), 0);
  await page.evaluate(`window.__detailsTest.getRoot().activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus === "details-another-btn"');

  // 1. Thread goes on by itself while details are open.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-override-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Continued")');
  assert.match(await page.evaluate("window.__detailsTest.getRoot().textContent"), /The thread changed since you saw it\./u);

  // 2. Second person overrides at the same time -> Case A: refused with not-held, shows first person's override.
  scenario = "race-refused";
  currentView = makeThreadView({ "held-run": "run-live-2" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-override-1\\"]") !== null');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-override-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("0 of 3% of Claude used")');
  const raceAText = await page.evaluate("window.__detailsTest.getRoot().textContent");
  assert.match(raceAText, /The thread changed since you saw it\./u);
  assert.match(raceAText, /Ben Ito/u);

  // 3. Second person overrides at the same time -> Case B: both grants apply -> shows combined total (6%).
  scenario = "race-stacked";
  currentView = makeThreadView({ "held-run": "run-live-3" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-override-1\\"]") !== null');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-override-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("0 of 6% of Claude used")');

  // 4. Phone width & dark mode check: zero horizontal overflow, touch targets >= 40px on .w-amount.
  currentView = makeThreadView({ "held-run": "run-phone" });
  await page.evaluate(`document.documentElement.classList.add("dark"); window.__detailsTest.remount();`);
  await page.setViewport(390, 844);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-move-btn\\"]") !== null');
  const phoneOverflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
  assert.equal(phoneOverflow, false, "no horizontal overflow at phone width");
  const amountHeight = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-override-0\\"]").getBoundingClientRect().height');
  assert.ok(amountHeight >= 40, `expected mobile amount height >= 40, got ${amountHeight}`);
});

test("Chromium details: label editing with saw, label-changed peer reconciliation, caller switch, and ARIA/keyboard audit", async (t) => {
  let caller = "caller-ana-browser-1";
  let currentView = makeThreadView({
    caller,
    label: {
      owner: { value: "storefront", from: "project" },
      "work-type": { value: "review", from: "thread" },
      operator: { value: "ana", from: "thread" },
    },
    budget: { id: "storefront", name: "Storefront" },
  });
  let refuseLabelOnce = true;
  let failMoveTwice = 0;
  const recorded = [];

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: { ...currentView, caller } } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller,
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
      if (refuseLabelOnce) {
        refuseLabelOnce = false;
        currentView = {
          ...currentView,
          label: {
            owner: { value: "billing", from: "thread" },
            "work-type": { value: "review", from: "thread" },
            operator: { value: "ana", from: "thread" },
          },
          budget: { id: "billing", name: "Billing" },
        };
        return { result: { refused: { code: "label-changed", message: "The thread's budget changed since you saw it." } } };
      }
      currentView = {
        ...currentView,
        label: {
          ...currentView.label,
          ...(payload["work-type"] !== undefined ? { "work-type": { value: payload["work-type"], from: "thread" } } : {}),
        },
      };
      return { result: { result: { "undo-until": null } } };
    }
    if (action === "thread.move") {
      if (failMoveTwice > 0) {
        failMoveTwice -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { "undo-until": null } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');

  // 1. Open label form -> focus moves to Budget select; every control has an accessible label.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus === "details-label-budget"');
  await waitFor(page, 'window.__detailsTest.getRoot().querySelectorAll("#broam-lf-budget option").length >= 4');

  const a11yCheck = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const unnamedBtns = [...r.querySelectorAll("button")].filter((b) => !(b.getAttribute("aria-label") || b.textContent.trim())).length;
    const unlabeledInputs = [...r.querySelectorAll("select, input:not([type=checkbox])")].filter((el) => !el.id || !r.querySelector('label[for="' + el.id + '"]')).length;
    const dialogs = r.querySelectorAll('dialog, [role="dialog"]').length;
    return { unnamedBtns, unlabeledInputs, dialogs };
  })()`);
  assert.deepEqual(a11yCheck, { unnamedBtns: 0, unlabeledInputs: 0, dialogs: 0 });

  // Edit both budget -> Checkout and work-type -> building; peer changed budget -> Billing meanwhile.
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const b = r.querySelector('[data-focus="details-label-budget"]');
    b.value = "storefront/checkout-epic";
    b.dispatchEvent(new Event("change", { bubbles: true }));
    const t = r.querySelector('[data-focus="details-label-type"]');
    t.value = "building";
    t.dispatchEvent(new Event("change", { bubbles: true }));
    r.querySelector('[data-focus="details-label-save"]').click();
  })()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-budget\\"]")?.value === "billing"');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-type\\"]").value'), "building");
  assert.match(await page.evaluate("window.__detailsTest.getRoot().textContent"), /The thread's budget changed since you saw it\./u);
  assert.equal(recorded.filter((r) => r.action === "thread.label").length, 1, "must not auto-resend on label-changed");

  // Deliberate Save now sends updated saw and only work-type: "building" (omits owner).
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-save"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');
  const labelCalls = recorded.filter((r) => r.action === "thread.label");
  assert.equal(labelCalls.length, 2);
  assert.equal(Object.hasOwn(labelCalls[1].payload, "owner"), false);
  assert.equal(labelCalls[1].payload["work-type"], "building");
  assert.equal(labelCalls[1].payload.saw.owner.value, "billing");

  // 2. Caller switch in Chromium drops prior person's open press without any Kiroshi sign-out event.
  failMoveTwice = 2;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-move-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-retry-press\\"]") !== null');

  caller = "caller-ben-browser-2";
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-move-btn\\"]") !== null');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-retry-press\\"]")'), null, "caller switch must drop prior person's open press");
});

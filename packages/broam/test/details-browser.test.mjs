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
import { createBackendCallOperation, makeOverview, makeThreadView, WS_BUILD } from "./fixtures.mjs";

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
    <section id="page-host" aria-label="Budget page"></section>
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
    const pageContrib = plugin.contributions.find((c) => c.point === "sidebar-page");
    const budgetField = plugin.contributions.find((c) => c.point === "thread-field" && c.id === "thread-budget");
    const workTypeField = plugin.contributions.find((c) => c.point === "thread-field" && c.id === "work-type");
    const makeMountFields = (threadIds) => {
      const fac = new AbortController();
      const published = [];
      const choices = [];
      const workPublished = [];
      const workChoices = [];
      const failures = [];
      const threads = threadIds.map((threadId) => ({ environmentId: "${WS_BUILD}", threadId }));
      const obsBudget = budgetField.observe({
        threads,
        signal: fac.signal,
        callOperation: baseHost.callOperation,
        getSettings: baseHost.getSettings,
        onSettingsChange: baseHost.onSettingsChange,
        sink: {
          setChoices: (c) => choices.push(c),
          set: (entries) => published.push(entries),
          fail: (msg) => failures.push(msg),
        },
      });
      const obsWork = workTypeField.observe({
        threads,
        signal: fac.signal,
        callOperation: baseHost.callOperation,
        getSettings: baseHost.getSettings,
        onSettingsChange: baseHost.onSettingsChange,
        sink: {
          setChoices: (c) => workChoices.push(c),
          set: (entries) => workPublished.push(entries),
          fail: (msg) => failures.push(msg),
        },
      });
      window.__fieldsTest = {
        published,
        choices,
        workPublished,
        workChoices,
        failures,
        updateThreads: (nextIds) => {
          const next = nextIds.map((threadId) => ({ environmentId: "${WS_BUILD}", threadId }));
          obsBudget.update?.(next);
          obsWork.update?.(next);
        },
        dispose: () => {
          fac.abort();
          obsBudget?.dispose?.();
          obsWork?.dispose?.();
        },
      };
      return window.__fieldsTest;
    };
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
        updateThread: (threadId) => {
          instance.update({
            thread: { environmentId: "${WS_BUILD}", threadId },
            project: { environmentId: "${WS_BUILD}", projectId: "project-store" },
            isServerThread: true,
          });
        },
        mountPage: () => {
          const pac = new AbortController();
          const hostEl = document.getElementById("page-host");
          hostEl.replaceChildren();
          const pEl = document.createElement("div");
          hostEl.append(pEl);
          const pInst = pageContrib.mount({
            element: pEl,
            scope: { location: { path: "", search: {} } },
            signal: pac.signal,
            host: baseHost,
          });
          window.__pageTest = { getRoot: () => pEl.shadowRoot, dispose: () => { pac.abort(); pInst.dispose(); } };
          return window.__pageTest;
        },
        mountFields: (threadIds) => makeMountFields(threadIds),
        remount: (nextScope = scope) => {
          live = false;
          ac.abort();
          instance.dispose();
          return mount(nextScope);
        },
      };
      return window.__detailsTest;
    };
    window.__mountDetails = mount;
    if (!new URLSearchParams(location.search).has("noAutoMount")) {
      mount();
    } else {
      window.__detailsTest = {
        mountFields: (threadIds) => makeMountFields(threadIds),
      };
    }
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
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("The provider\'s own limit is reached")');
  const firstGrant = recorded.find((r) => r.action === "override.grant");
  assert.equal(firstGrant.payload["held-run"], "run-ov-1");
  assert.equal(firstGrant.payload.amount, 3);

  // 2. Lost answer on override: automatic retry uses exact same change-id; survives remount without auto-replay; Try again completes it.
  mode = "lost-twice";
  const countBefore = recorded.filter((r) => r.action === "override.grant").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]") !== null');
  const lostCalls = recorded.filter((r) => r.action === "override.grant").slice(countBefore);
  assert.equal(lostCalls.length, 2, "must auto-retry once after lost answer");
  assert.equal(lostCalls[0].payload["change-id"], lostCalls[1].payload["change-id"]);

  // Remount must NOT auto-replay.
  currentView = makeThreadView({ "held-run": "run-ov-1" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]") !== null');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(recorded.filter((r) => r.action === "override.grant").length, countBefore + 2);

  // Try again sends the exact same change-id and settles to Override active!
  mode = "ok";
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-retry-press:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-withdraw:\\"][data-override-id=\\"ov-granted-1\\"]") !== null');
  const allLost = recorded.filter((r) => r.action === "override.grant").slice(countBefore);
  assert.equal(allLost.length, 3);
  assert.equal(allLost[2].payload["change-id"], allLost[0].payload["change-id"]);
  assert.equal(appliedGrants.size, 1, "grant applied once, never twice");

  // 3. Withdraw override.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-withdraw:"][data-override-id="ov-granted-1"]').click()`);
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
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-move:\\"]") !== null');

  // Verify model name is visible before pressing Continue with.
  const moveBtnText = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-move:\\"]").textContent');
  assert.match(moveBtnText, /Continue with Antigravity/u);
  assert.match(moveBtnText, /Gemini 3\.8 Flash/u);
  assert.match(moveBtnText, /25% left/u);

  // 1. Refused need.ask -> shows Broam's refusal inline.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-ask:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("The thread has no requests yet")');

  // 2. Lost answer on need.ask -> retries with exact same change-id -> enters Estimating with ticking seconds and pressable overrides!
  askMode = "lost-once";
  const askBefore = recorded.filter((r) => r.action === "need.ask").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-ask:"]').click()`);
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
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-move:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Something blocks the thread on the other provider too")');

  // 4. Lost answer on move -> retries with exact same change-id and held-run -> settles to Moved state.
  moveMode = "lost-once";
  const moveBefore = recorded.filter((r) => r.action === "thread.move").length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-move:"]').click()`);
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
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-another-btn:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus?.startsWith("details-another-input:")');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelectorAll("dialog, [role=\\"dialog\\"]").length'), 0);
  await page.evaluate(`window.__detailsTest.getRoot().activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus?.startsWith("details-another-btn:")');

  // 1. Thread goes on by itself while details are open.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Continued")');
  assert.match(await page.evaluate("window.__detailsTest.getRoot().textContent"), /The thread changed since you saw it\./u);

  // 2. Second person overrides at the same time -> Case A: refused with not-held, shows first person's override.
  scenario = "race-refused";
  currentView = makeThreadView({ "held-run": "run-live-2" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]") !== null');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("0 of 3% of Claude used")');
  const raceAText = await page.evaluate("window.__detailsTest.getRoot().textContent");
  assert.match(raceAText, /The thread changed since you saw it\./u);
  assert.match(raceAText, /Ben Ito/u);

  // 3. Second person overrides at the same time -> Case B: both grants apply -> shows combined total (6%).
  scenario = "race-stacked";
  currentView = makeThreadView({ "held-run": "run-live-3" });
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]") !== null');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("0 of 6% of Claude used")');

  // 4. Phone width & dark mode check: zero horizontal overflow, touch targets >= 40px on .w-amount.
  currentView = makeThreadView({ "held-run": "run-phone" });
  await page.evaluate(`document.documentElement.classList.add("dark"); window.__detailsTest.remount();`);
  await page.setViewport(390, 844);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-move:\\"]") !== null');
  const phoneOverflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
  assert.equal(phoneOverflow, false, "no horizontal overflow at phone width");
  const amountHeight = await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"1\\"]").getBoundingClientRect().height');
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
    r.querySelector('[data-action="label-save"]').click();
  })()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-budget\\"]")?.value === "billing"');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-type\\"]").value'), "building");
  assert.match(await page.evaluate("window.__detailsTest.getRoot().textContent"), /The thread's budget changed since you saw it\./u);
  assert.equal(recorded.filter((r) => r.action === "thread.label").length, 1, "must not auto-resend on label-changed");

  // Deliberate Save now sends updated saw and only work-type: "building" (omits owner).
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-action="label-save"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');
  const labelCalls = recorded.filter((r) => r.action === "thread.label");
  assert.equal(labelCalls.length, 2);
  assert.equal(Object.hasOwn(labelCalls[1].payload, "owner"), false);
  assert.equal(labelCalls[1].payload["work-type"], "building");
  assert.equal(labelCalls[1].payload.saw.owner.value, "billing");

  // 2. Caller switch in Chromium drops prior person's open press without any Kiroshi sign-out event.
  failMoveTwice = 2;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-move:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]") !== null');

  caller = "caller-ben-browser-2";
  await page.evaluate(`window.__detailsTest.remount()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-move:\\"]") !== null');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]")'), null, "caller switch must drop prior person's open press");
});

test("Chromium review repro 1 (r5090317430): control identity by action, stable order under pointer/focus, and vanished control lands on heading", async (t) => {
  let currentView = makeThreadView({
    state: "answering",
    "held-run": "run-r1",
    blocked: {
      ...makeThreadView().blocked,
      "another-provider": null,
      ask: null,
      need: { state: "asking", since: new Date(Date.now() - 2000).toISOString() },
      override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] },
    },
  });
  const recorded = [];
  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "override.grant" || action === "thread.move") {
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
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]") !== null');

  // A. Keyboard repro: focus 3% while estimating [1, 3, 5], poll returns [2, 1, 3, 5] ->
  // 3% stays the EXACT SAME DOM element, keeps position [1, 3, 5, 2], keeps focus, and Enter sends amount: 3!
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    window.__btn3 = r.querySelector('[data-focus^="details-override:"][data-amount="3"]');
    window.__btn3.focus();
  })()`);
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-r1",
    blocked: {
      ...makeThreadView().blocked,
      ask: null,
      need: { state: "given", low: 1, high: 2, what: "finish check", how: "4 requests" },
      override: { ...makeThreadView().blocked.override, amounts: [2, 1, 3, 5] },
    },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"2\\"]") !== null');

  const kbState = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const btns = [...r.querySelectorAll('[data-focus^="details-override:"]')].map((b) => b.dataset.amount).filter((a) => a !== "no-limit");
    const sameEl = r.querySelector('[data-focus^="details-override:"][data-amount="3"]') === window.__btn3;
    const activeAmount = r.activeElement?.dataset?.amount ?? null;
    return { btns, sameEl, activeAmount };
  })()`);
  assert.equal(kbState.sameEl, true, "3% button must stay the exact same DOM element across poll");
  assert.equal(kbState.activeAmount, "3", "focus must stay on 3%, never move to 1%");
  assert.deepEqual(
    kbState.btns.slice(0, 4),
    ["1", "3", "5", "2"],
    "while focus is in the list, existing amounts keep their place and new 2% appends at end",
  );

  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 80));
  const grantCalls = recorded.filter((c) => c.action === "override.grant");
  assert.equal(grantCalls.length, 1);
  assert.equal(grantCalls[0].payload.amount, 3, "Enter on focused 3% must grant 3%, never 1%");

  // B. Pointer stability: hover over 3% in [1, 3, 5], poll brings [2, 1, 3, 5] -> 3% stays at exact Y,
  // then when both pointer AND focus leave, order is put right to [2, 1, 3, 5]!
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-r1-ptr",
    blocked: { ...makeThreadView().blocked, override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] } },
  });
  await page.evaluate(`document.getElementById("outside-host-input").focus(); window.__detailsTest.refresh();`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]")?.dataset?.focus?.includes("run-r1-ptr")');
  const beforeRect = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const g = r.querySelector('.w-over[role="group"]');
    const b = r.querySelector('[data-focus^="details-override:"][data-amount="3"]');
    const gr = g.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    return { x: br.left + br.width / 2, y: br.top + br.height / 2, relTop: Math.round(br.top - gr.top) };
  })()`);
  await page.mouse("mouseMoved", beforeRect.x, beforeRect.y, { buttons: 0 });
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-r1-ptr",
    blocked: {
      ...makeThreadView().blocked,
      override: { ...makeThreadView().blocked.override, amounts: [2, 1, 3, 5] },
    },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"2\\"]") !== null');
  const whileHovered = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const g = r.querySelector('.w-over[role="group"]');
    const b = r.querySelector('[data-focus^="details-override:"][data-amount="3"]');
    return {
      relTop: Math.round(b.getBoundingClientRect().top - g.getBoundingClientRect().top),
      order: [...r.querySelectorAll('[data-focus^="details-override:"]')].map((el) => el.dataset.amount).filter((a) => a !== "no-limit"),
    };
  })()`);
  assert.equal(whileHovered.relTop, beforeRect.relTop, "3% must not shift inside the override list under the pointer");
  assert.deepEqual(whileHovered.order, ["1", "3", "5", "2"]);
  // Move pointer away -> both pointer and focus are out -> order updates to [2, 1, 3, 5]!
  await page.mouse("mouseMoved", 2, 2, { buttons: 0 });
  await waitFor(page, 'window.__detailsTest.getRoot().querySelectorAll("[data-focus^=\\"details-override:\\"]")[0]?.dataset?.amount === "2"');

  // C. Vanished control (3% removed, and move model changed): focus goes to part heading where Enter does nothing!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').focus()`);
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-r1-ptr",
    blocked: { ...makeThreadView().blocked, override: { ...makeThreadView().blocked.override, amounts: [1, 5] } },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]") === null');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().activeElement?.dataset?.focus'), "details-override-head");
  const countBeforeHeadEnter = recorded.filter((c) => c.action === "override.grant" || c.action === "thread.move").length;
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(recorded.filter((c) => c.action === "override.grant" || c.action === "thread.move").length, countBeforeHeadEnter, "Enter on heading must do nothing");

  // Move button changes model -> old move button disappears -> focus lands on details-head, Enter does nothing!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-move:"]').focus()`);
  currentView = makeThreadView({
    state: "held",
    "held-run": "run-r1-ptr",
    blocked: {
      ...makeThreadView().blocked,
      "another-provider": {
        ...makeThreadView().blocked["another-provider"],
        "provider-instance": "codex/default",
        "provider-name": "Codex",
        model: "gpt-6.2",
        "model-name": "GPT 6.2",
      },
    },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Continue with Codex")');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().activeElement?.dataset?.focus'), "details-head");
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(recorded.filter((c) => c.action === "thread.move").length, 0, "Enter after model changed must not move to the new model");
});

test("Chromium review repros 2 & 5 (r5090317640, r5090318313): split caller mismatch discards whole batch and caller change restarts details, page, and fields", async (t) => {
  let caller = "caller-ana-shared";
  let splitMismatchOnce = true;
  let splitStep = 0;
  const recorded = [];

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload), caller });
    if (action === "thread") {
      return {
        result: {
          result: makeThreadView({
            caller,
            budget: caller === "caller-ana-shared" ? { id: "storefront", name: "Ana Budget" } : { id: "billing", name: "Ben Budget" },
          }),
        },
      };
    }
    if (action === "overview") {
      const ov = makeOverview({ caller });
      ov.division.budgets.find((b) => b.id === "storefront").name = caller === "caller-ana-shared" ? "Ana Budget" : "Ben Budget";
      return { result: { result: ov } };
    }
    if (action === "threads") {
      if (splitMismatchOnce && payload.threads.length === 2) {
        return { error: { code: "backend_failed", message: "Too large" } };
      }
      if (splitMismatchOnce && payload.threads.length === 1) {
        splitStep += 1;
        if (splitStep === 1) {
          return {
            result: {
              result: {
                caller: "caller-ana-shared",
                threads: [{ thread: payload.threads[0], budget: "storefront", "work-type": "review", held: false }],
                budgets: [{ id: "storefront", name: "Ana Budget" }, { id: "unassigned", name: "Unassigned" }],
                "work-types": ["review"],
              },
            },
          };
        }
        splitMismatchOnce = false;
        caller = "caller-ben-shared";
        return {
          result: {
            result: {
              caller: "caller-ben-shared",
              threads: [{ thread: payload.threads[0], budget: "billing", "work-type": "building", held: false }],
              budgets: [{ id: "billing", name: "Ben Budget" }, { id: "unassigned", name: "Unassigned" }],
              "work-types": ["building"],
            },
          },
        };
      }
      return {
        result: {
          result: {
            caller,
            threads: payload.threads.map((th) => ({
              thread: th,
              budget: caller === "caller-ana-shared" ? "storefront" : "billing",
              "work-type": caller === "caller-ana-shared" ? "review" : "building",
              held: false,
            })),
            budgets: [
              { id: "storefront", name: "Ana Budget" },
              { id: "billing", name: "Ben Budget" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["review", "building"],
          },
        },
      };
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
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Ana Budget")');

  // Mount Budget page AND thread fields alongside details (all sharing broamStore).
  await page.evaluate(`window.__detailsTest.mountPage()`);
  await waitFor(page, 'window.__pageTest.getRoot().textContent.includes("Ana Budget")');

  // Trigger a split threads fetch where left half is Ana and right half is Ben!
  await page.evaluate(`window.__detailsTest.mountFields(["thread-a", "thread-b"])`);

  // All three mounted contributions (details, page, fields) must automatically clear Ana and refresh to Ben!
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Ben Budget")');
  await waitFor(page, 'window.__pageTest.getRoot().textContent.includes("Ben Budget")');
  await waitFor(page, 'window.__fieldsTest.published.some((batch) => batch.length === 2 && batch.every((e) => e.value === "billing"))');

  // Crucially: fields must NEVER have published a mixed Ana+Ben batch (`storefront` + `billing` together)!
  const mixedBatch = await page.evaluate(`window.__fieldsTest.published.some((batch) => batch.some((e) => e.value === "storefront") && batch.some((e) => e.value === "billing"))`);
  assert.equal(mixedBatch, false, "split caller mismatch must never publish mixed Ana+Ben rows");

  // Cold-start repro 5 (unmasked): fresh page where broamStore.callerKey is still null (no prior details/overview read).
  // A size-triggered split returning Ana on the left half and Ben on the right half MUST be dropped by mergeThreadParts!
  caller = "caller-ana-shared";
  splitMismatchOnce = true;
  splitStep = 0;
  const pageCold = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await pageCold.close();
  });
  await pageCold.goto(`${harness.url}?noAutoMount=1`);
  await pageCold.evaluate(`window.__detailsTest.mountFields(["thread-a", "thread-b"])`);
  await waitFor(pageCold, 'window.__fieldsTest.published.some((batch) => batch.length === 2 && batch.every((e) => e.value === "billing"))');
  const coldMixed = await pageCold.evaluate(`window.__fieldsTest.published.some((batch) => batch.some((e) => e.value === "storefront") && batch.some((e) => e.value === "billing"))`);
  assert.equal(coldMixed, false, "cold-start split caller mismatch must never publish mixed Ana+Ben rows");
});

test("Chromium review repro 3 (r5090317896): delayed refusal/open press stays bound to initiating thread and never leaks across thread switches", async (t) => {
  let releaseThreadARefusal = null;
  let modeA = "delay-refusal"; // "delay-refusal" -> "lost"
  const recorded = [];

  const viewFor = (threadId) =>
    makeThreadView({
      thread: { workspace: WS_BUILD, thread: threadId },
      "held-run": threadId === "thread-a" ? "run-A" : "run-B",
      budget: threadId === "thread-a" ? { id: "storefront", name: "Alpha Budget" } : { id: "billing", name: "Beta Budget" },
    });

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: viewFor(payload.thread.thread) } };
    if (action === "override.grant" && payload.thread.thread === "thread-a") {
      if (modeA === "delay-refusal") {
        await new Promise((r) => { releaseThreadARefusal = r; });
        return { result: { refused: { code: "not-held", message: "The thread changed since you saw it." } } };
      }
      return { error: { code: "timeout", message: "Timed out." } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    releaseThreadARefusal?.();
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await page.evaluate(`window.__detailsTest.updateThread("thread-a")`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]")?.dataset?.focus?.includes("run-A")');

  // Press 3% on Thread A, switch widget to Thread B before Thread A's refusal returns.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  for (let i = 0; i < 40 && !releaseThreadARefusal; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.ok(releaseThreadARefusal, "Thread A override must be in flight");

  await page.evaluate(`window.__detailsTest.updateThread("thread-b")`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]")?.dataset?.focus?.includes("run-B")');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').focus()`);

  // Release Thread A's refusal -> Thread B must show ZERO refusal words and keep its focus!
  releaseThreadARefusal();
  await new Promise((r) => setTimeout(r, 120));
  const textB = await page.evaluate("window.__detailsTest.getRoot().textContent");
  assert.doesNotMatch(textB, /The thread changed since you saw it\./u, "Thread A refusal must never appear on Thread B");
  assert.ok((await page.evaluate('window.__detailsTest.getRoot().activeElement?.dataset?.focus ?? ""')).includes("run-B"));

  // Now create a lost-answer open press on Thread A, switch to Thread B (absent), switch back to Thread A (restored!).
  modeA = "lost";
  await page.evaluate(`window.__detailsTest.updateThread("thread-a")`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]")?.dataset?.focus?.includes("run-A")');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]") !== null');

  await page.evaluate(`window.__detailsTest.updateThread("thread-b")`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]")?.dataset?.focus?.includes("run-B")');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]")'), null, "Thread A open press must not appear on Thread B");

  await page.evaluate(`window.__detailsTest.updateThread("thread-a")`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-retry-press:\\"]") !== null');
});

test("Chromium review repros 4 & 6 (r5090318115, r5090323158): open override and moved stay visible when held on provider limit, and move-usage checkbox says Move this week's use", async (t) => {
  const openOv = {
    id: "ov-weekly-1",
    thread: { workspace: WS_BUILD, thread: "thread-address" },
    title: "Address form validation",
    budget: { id: "storefront/checkout-epic", name: "Checkout" },
    by: "Ana Lee",
    at: "2027-03-07T09:50:00Z",
    amount: 3,
    state: "open",
    pools: [{ pool: { id: "codex/7d", provider: "codex", name: "Codex" }, used: 0.4, until: "2027-03-10T09:00:00Z" }],
  };
  let currentView = makeThreadView({
    state: "held",
    "held-run": "run-plim-1",
    used: [{ pool: { id: "codex/7d", provider: "codex", name: "Codex" }, thread: 1.1, budget: { used: 22, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
    overrides: [openOv],
    moved: {
      from: { id: "claude/7d", provider: "claude", name: "Claude" },
      to: { id: "codex/7d", provider: "codex", name: "Codex" },
      at: "2027-03-06T15:10:00Z",
      text: "Checkout closed on Claude",
    },
    blocked: {
      reasons: [{ kind: "provider-limit", text: "Codex's 5-hour limit is reached", pool: "codex/7d" }],
      reopens: { at: "2027-03-07T12:00:00Z", about: false },
      "another-provider": makeThreadView().blocked["another-provider"],
      override: null,
      ask: null,
      need: null,
      "small-threads": null,
    },
  });
  const recorded = [];
  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: currentView.caller,
            threads: [],
            budgets: [{ id: "storefront/checkout-epic", name: "Checkout" }, { id: "billing", name: "Billing" }],
            "work-types": ["review", "building"],
          },
        },
      };
    }
    if (action === "override.withdraw") {
      currentView = { ...currentView, overrides: [{ ...openOv, state: "withdrawn" }] };
      return { result: { result: { "undo-until": null } } };
    }
    if (action === "thread.label") {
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
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-withdraw:\\"][data-override-id=\\"ov-weekly-1\\"]") !== null');

  const cardText = await page.evaluate("window.__detailsTest.getRoot().textContent");
  assert.match(cardText, /Codex’s limit is reached/u);
  assert.match(cardText, /0\.4 of 3% of Codex used/u, "active weekly override summary stays visible while held on provider limit");
  assert.match(cardText, /Moved from Claude to Codex/u, "moved notice stays visible while held");
  assert.match(cardText, /Withdraw override/u, "Withdraw button stays visible while held on provider limit");

  // Repro 6: open label form -> checkbox says "Move this week’s use" (no single-provider figure) and Save sends whole-period: true.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-whole\\"]") !== null');
  const checkText = await page.evaluate('window.__detailsTest.getRoot().querySelector(".b-check").textContent.trim()');
  assert.equal(checkText, "Move this week’s use", "checkbox must describe whole-period effect across all providers with no single-provider figure");
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const b = r.querySelector('[data-focus="details-label-budget"]');
    b.value = "billing";
    b.dispatchEvent(new Event("change", { bubbles: true }));
    r.querySelector('[data-action="label-save"]').click();
  })()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');
  const labelCall = recorded.find((c) => c.action === "thread.label");
  assert.equal(labelCall.payload["whole-period"], true);

  // Withdraw button works even while held on provider limit!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-withdraw:"][data-override-id="ov-weekly-1"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-withdraw:\\"][data-override-id=\\"ov-weekly-1\\"]") === null');
  assert.equal(recorded.find((c) => c.action === "override.withdraw").payload.override, "ov-weekly-1");
});

test("Chromium review round 2 repro 1 (r5090615211): control identity includes provider, model, pools, and held-run; changes move focus to heading", async (t) => {
  let currentView = makeThreadView({
    state: "blocked",
    "held-run": null,
    model: { "provider-instance": "claudeAgent", model: "claude-opus-5-6" },
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
    blocked: { ...makeThreadView().blocked, "another-provider": null, ask: null, override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] } },
  });
  const recorded = [];
  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "override.grant") return { result: { result: { "undo-until": null } } };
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
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-override:\\"][data-amount=\\"3\\"]") !== null');

  // 1. Model & provider change on a blocked thread with identical amount 3% and state "blocked":
  // old 3% disappears, focus moves to Override heading, and Enter sends ZERO override.grant!
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    window.__claudeBtn3 = r.querySelector('[data-focus^="details-override:"][data-amount="3"]');
    window.__claudeBtn3.focus();
  })()`);
  currentView = makeThreadView({
    state: "blocked",
    "held-run": null,
    model: { "provider-instance": "codexAgent", model: "gpt-6.2" },
    used: [{ pool: { id: "codex/7d", provider: "codex", name: "Codex" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
    blocked: { ...makeThreadView().blocked, "another-provider": null, ask: null, override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] } },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Checkout, Codex")');
  const afterModelChange = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    return {
      sameEl: r.querySelector('[data-focus^="details-override:"][data-amount="3"]') === window.__claudeBtn3,
      activeFocus: r.activeElement?.dataset?.focus ?? null,
    };
  })()`);
  assert.equal(afterModelChange.sameEl, false, "3% control on Codex must be a new element, never reusing Claude's 3%");
  assert.equal(afterModelChange.activeFocus, "details-override-head", "focus must move to Override heading when model changes");
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(recorded.filter((c) => c.action === "override.grant").length, 0, "Enter on heading after model change must grant nothing");

  // 2. Pool change alone (same provider, same model, same amount 3%, same state) ALSO creates a new control and moves focus to heading!
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    window.__codex7dBtn3 = r.querySelector('[data-focus^="details-override:"][data-amount="3"]');
    window.__codex7dBtn3.focus();
  })()`);
  currentView = makeThreadView({
    state: "blocked",
    "held-run": null,
    model: { "provider-instance": "codexAgent", model: "gpt-6.2" },
    used: [{ pool: { id: "codex/5h", provider: "codex", name: "Codex 5h" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
    blocked: {
      ...makeThreadView().blocked,
      reasons: [{ kind: "budget", text: "Checkout has used its 40% of Codex 5h", pool: "codex/5h" }],
      "another-provider": null,
      ask: null,
      override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] },
    },
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Codex 5h")');
  const afterPoolChange = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    return {
      sameEl: r.querySelector('[data-focus^="details-override:"][data-amount="3"]') === window.__codex7dBtn3,
      activeFocus: r.activeElement?.dataset?.focus ?? null,
    };
  })()`);
  assert.equal(afterPoolChange.sameEl, false, "pool change must create a new override button");
  assert.equal(afterPoolChange.activeFocus, "details-override-head", "focus must move to Override heading when pool changes");
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(recorded.filter((c) => c.action === "override.grant").length, 0, "Enter on heading after pool change must grant nothing");

  // 3. Held-run change while Another amount form is open closes the stale form and moves focus to Override heading!
  currentView = makeThreadView({ state: "held", "held-run": "run-r2-a" });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-another-btn:\\"]")?.dataset?.focus?.includes("run-r2-a")');
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-another-btn:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().activeElement?.dataset?.focus?.startsWith("details-another-input:")');
  currentView = makeThreadView({ state: "held", "held-run": "run-r2-b" });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-another-btn:\\"]")?.dataset?.focus?.includes("run-r2-b")');
  assert.equal(await page.evaluate('window.__detailsTest.getRoot().activeElement?.dataset?.focus'), "details-override-head");
});

test("Chromium review round 3 repros (r5090880791, r5090880933, issue #30): no drawing gate means rapid key releases, lostpointercapture, Escape, and typing never lock or rewind draws", async (t) => {
  let currentView = makeThreadView({
    state: "held",
    "held-run": "run-r3-nogate",
    model: { "provider-instance": "claudeAgent", model: "claude-opus-5-6" },
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
  });
  const harness = await startDetailsHarness(async ({ action }) => {
    if (action === "thread") return { result: { result: currentView } };
    return { result: { result: { "undo-until": null } } };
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
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("42.2 of 40%")');

  // 1. r5090880791: focus a preset override, hold A and S, release both rapidly -> subsequent polls draw immediately!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a", windowsVirtualKeyCode: 65 });
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "s", code: "KeyS", text: "s", windowsVirtualKeyCode: 83 });
  await Promise.all([
    page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 }),
    page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "s", code: "KeyS", windowsVirtualKeyCode: 83 }),
  ]);
  for (const nextUsed of [38.1, 36.4]) {
    currentView = makeThreadView({
      ...currentView,
      used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.5, budget: { used: nextUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
    });
    await page.evaluate(`window.__detailsTest.refresh()`);
    await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${nextUsed} of 40%`)})`);
  }

  // 2. r5090880933: press a preset override, lose pointer capture without pointerup/pointercancel, leave pointer in card -> polls draw immediately!
  const btn3Rect = await page.evaluate(`(() => {
    const b = window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]');
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await page.mouse("mouseMoved", btn3Rect.x, btn3Rect.y, { buttons: 0 });
  await page.mouse("mousePressed", btn3Rect.x, btn3Rect.y, { buttons: 1 });
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').dispatchEvent(new Event("lostpointercapture", { bubbles: true }))`);
  for (const nextUsed of [34.2, 32.8]) {
    currentView = makeThreadView({
      ...currentView,
      used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.6, budget: { used: nextUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:10Z" }],
    });
    await page.evaluate(`window.__detailsTest.refresh()`);
    await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${nextUsed} of 40%`)})`);
  }
  await page.mouse("mouseReleased", 2, 2, { buttons: 0 });

  // 3. Issue #30: Right Arrow held during poll, Escape pressed, newer poll arrives, next Right Arrow never rewinds to older figure!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-override:"][data-amount="3"]').focus()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  currentView = makeThreadView({
    ...currentView,
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 2.2, budget: { used: 31.0, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:20Z" }],
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("2.2%")');
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  currentView = makeThreadView({
    ...currentView,
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 4.4, budget: { used: 31.0, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:30Z" }],
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("4.4%")');
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  assert.match(await page.evaluate("window.__detailsTest.getRoot().textContent"), /4\.4%/u, "must never rewind to older 2.2% figure");

  // 4. Text field while composing / typing: renewals draw immediately without replacing or overwriting the focused input!
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-another-btn:"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-another-input:\\"]") !== null');
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const inp = r.querySelector('[data-focus^="details-another-input:"]');
    window.__anotherFormEl = r.querySelector("form.b-another");
    window.__anotherInputEl = inp;
    inp.focus();
    inp.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    inp.value = "2.5";
  })()`);
  currentView = makeThreadView({
    ...currentView,
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 4.9, budget: { used: 28.5, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:40Z" }],
  });
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("28.5 of 40%")');
  const imeCheck = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const inp = r.querySelector('[data-focus^="details-another-input:"]');
    return {
      sameForm: r.querySelector("form.b-another") === window.__anotherFormEl,
      sameInput: inp === window.__anotherInputEl,
      stillFocused: r.activeElement === window.__anotherInputEl,
      valuePreserved: inp.value,
    };
  })()`);
  assert.deepEqual(imeCheck, { sameForm: true, sameInput: true, stillFocused: true, valuePreserved: "2.5" });
});

test("Chromium split-press contract: every control kind with renewal between down and up sends when meaning stays the same, and sends nothing when meaning changes", async (t) => {
  let seq = 0;
  let currentView = makeThreadView({ "held-run": "run-split-0" });
  const recorded = [];
  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: currentView.caller,
            threads: [],
            budgets: [
              { id: "storefront/checkout-epic", name: "Checkout" },
              { id: "billing", name: "Billing" },
              { id: "peer-budget", name: "Peer Budget" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["review", "building"],
          },
        },
      };
    }
    return { result: { result: { "undo-until": null } } };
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

  const kinds = ["override", "another", "move", "ask", "withdraw", "label"];
  for (const mode of ["same-meaning", "different-meaning"]) {
    for (const kind of kinds) {
      seq += 1;
      const threadId = `thread-split-${seq}`;
      const runId = `run-split-${seq}`;
      const nextRunId = `run-split-next-${seq}`;
      const ovId = `ov-split-${seq}`;
      const nextOvId = `ov-split-next-${seq}`;
      const moveModelA = `gemini-3.8-flash-${seq}`;
      const moveModelB = `gpt-6.2-alt-${seq}`;
      const updatedUsed = 30 + seq;

      currentView = makeThreadView({
        thread: { workspace: WS_BUILD, thread: threadId },
        state: kind === "withdraw" || kind === "label" ? "free" : "held",
        "held-run": kind === "withdraw" || kind === "label" ? null : runId,
        model: { "provider-instance": "claudeAgent", model: "claude-opus-5-6" },
        used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
        blocked:
          kind === "withdraw" || kind === "label"
            ? null
            : {
                ...makeThreadView().blocked,
                "another-provider": { ...makeThreadView().blocked["another-provider"], model: moveModelA, "model-name": `Model ${seq}`, left: 25 },
                override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5], "reserve-left": 12 },
              },
        overrides:
          kind === "withdraw"
            ? [{ id: ovId, thread: { workspace: WS_BUILD, thread: threadId }, title: "Address", budget: { id: "storefront/checkout-epic", name: "Checkout" }, by: "Ana Lee", at: "2027-03-07T09:50:00Z", amount: 3, state: "open", pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }] }]
            : [],
      });

      await page.evaluate(`window.__detailsTest.updateThread(${JSON.stringify(threadId)})`);
      const selector =
        kind === "override"
          ? `[data-focus^="details-override:"][data-amount="3"]`
          : kind === "another"
            ? `[data-focus^="details-another-btn:"]`
            : kind === "move"
              ? `[data-focus^="details-move:"]`
              : kind === "ask"
                ? `[data-focus^="details-ask:"]`
                : kind === "withdraw"
                  ? `[data-focus^="details-withdraw:"][data-override-id="${ovId}"]`
                  : `[data-focus="details-label-btn"]`;
      await waitFor(page, `window.__detailsTest.getRoot().querySelector(${JSON.stringify(selector)}) !== null && window.__detailsTest.getRoot().textContent.includes("42.2 of 40%")`);

      if (kind === "label") {
        await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
        await waitFor(page, 'window.__detailsTest.getRoot().querySelector("#broam-lf-budget option[value=\\"billing\\"]") !== null');
        await page.evaluate(`(() => {
          const r = window.__detailsTest.getRoot();
          const b = r.querySelector('[data-focus="details-label-budget"]');
          b.value = "billing";
          b.dispatchEvent(new Event("change", { bubbles: true }));
          const t = r.querySelector('[data-focus="details-label-type"]');
          t.value = "building";
          t.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
      } else if (kind === "another") {
        await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-another-btn:"]').click()`);
        await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-another-submit:\\"]") !== null');
      }

      const targetSelector =
        kind === "label"
          ? '[data-action="label-save"]'
          : kind === "another"
            ? '[data-focus^="details-another-submit:"]'
            : selector;
      const rect = await page.evaluate(`(() => {
        const el = window.__detailsTest.getRoot().querySelector(${JSON.stringify(targetSelector)});
        window.__pressedEl = el;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);

      await page.mouse("mouseMoved", rect.x, rect.y, { buttons: 0 });
      await page.mouse("mousePressed", rect.x, rect.y, { buttons: 1 });

      // Prepare renewal that arrives AND draws while mouse is held down!
      if (mode === "same-meaning") {
        currentView = {
          ...currentView,
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.9, budget: { used: updatedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: currentView.blocked
            ? {
                ...currentView.blocked,
                "another-provider": { ...currentView.blocked["another-provider"], left: 22 },
                override: { ...currentView.blocked.override, amounts: [2, 1, 3, 5], "reserve-left": 10.5 },
              }
            : null,
        };
      } else if (kind === "override" || kind === "another" || kind === "ask") {
        // Different meaning: thread switches to Codex + new held-run!
        currentView = {
          ...currentView,
          "held-run": nextRunId,
          model: { "provider-instance": "codexAgent", model: "gpt-6.2" },
          used: [{ pool: { id: "codex/7d", provider: "codex", name: "Codex" }, thread: 1.9, budget: { used: updatedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: { ...currentView.blocked, override: { ...currentView.blocked.override, amounts: [1, 3, 5] } },
        };
      } else if (kind === "move") {
        // Different meaning: Continue with target switches to moveModelB!
        currentView = {
          ...currentView,
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.9, budget: { used: updatedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: {
            ...currentView.blocked,
            "another-provider": { ...currentView.blocked["another-provider"], "provider-instance": "codex/alt", model: moveModelB, "model-name": "Replacement Model" },
          },
        };
      } else if (kind === "withdraw") {
        // Different meaning: override replaced by a different override ID!
        currentView = {
          ...currentView,
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.9, budget: { used: updatedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          overrides: [{ ...currentView.overrides[0], id: nextOvId }],
        };
      } else if (kind === "label") {
        // Different meaning: peer changed Budget while Save was pressed!
        currentView = {
          ...currentView,
          label: { ...currentView.label, owner: { value: "peer-budget", from: "thread" } },
          budget: { id: "peer-budget", name: "Peer Budget" },
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.9, budget: { used: updatedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
        };
      }

      const countBefore = recorded.length;
      await page.evaluate(`window.__detailsTest.refresh()`);
      // Wait for the renewal to actually draw in the DOM while mouse is STILL held down!
      await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${updatedUsed} of 40%`)})`);

      const stillSameEl = await page.evaluate(`window.__detailsTest.getRoot().querySelector(${JSON.stringify(targetSelector)}) === window.__pressedEl`);
      if (mode === "same-meaning") {
        assert.equal(stillSameEl, true, `${kind}: same-meaning renewal must keep exact pressed element mounted`);
      } else {
        assert.equal(stillSameEl, false, `${kind}: different-meaning renewal must replace pressed element before release`);
      }

      // Release pointer at the exact coordinates where press began.
      await page.mouse("mouseReleased", rect.x, rect.y, { buttons: 0 });

      if (mode === "same-meaning") {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && recorded.slice(countBefore).filter((c) => c.action !== "thread" && c.action !== "threads").length === 0) {
          await new Promise((r) => setTimeout(r, 20));
        }
        const sent = recorded.slice(countBefore).filter((c) => c.action !== "thread" && c.action !== "threads");
        assert.equal(sent.length, 1, `${mode}/${kind}: press must be sent when meaning stayed the same`);
        if (kind === "override") {
          assert.equal(sent[0].action, "override.grant");
          assert.equal(sent[0].payload.amount, 3);
          assert.equal(sent[0].payload["held-run"], runId);
        } else if (kind === "another") {
          assert.equal(sent[0].action, "override.grant");
          assert.equal(sent[0].payload.amount, 8);
          assert.equal(sent[0].payload["held-run"], runId);
        } else if (kind === "move") {
          assert.equal(sent[0].action, "thread.move");
          assert.equal(sent[0].payload.model, moveModelA);
        } else if (kind === "ask") {
          assert.equal(sent[0].action, "need.ask");
          assert.equal(sent[0].payload["held-run"], runId);
        } else if (kind === "withdraw") {
          assert.equal(sent[0].action, "override.withdraw");
          assert.equal(sent[0].payload.override, ovId);
        } else if (kind === "label") {
          assert.equal(sent[0].action, "thread.label");
          assert.equal(sent[0].payload.owner, "billing");
          assert.equal(sent[0].payload["work-type"], "building");
        }
      } else {
        // Wait for browser event loop to drain after mouseReleased (no action may be sent!).
        await page.evaluate(`new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)))`);
        const sent = recorded.slice(countBefore).filter((c) => c.action !== "thread" && c.action !== "threads");
        assert.equal(sent.length, 0, `${mode}/${kind}: different-meaning renewal between down and up must send nothing`);
      }
    }
  }
});

test("Chromium review round 2 repro 3 (r5090615825): caller change immediately clears thread-list choices, values, and filters before new read completes", async (t) => {
  let caller = "caller-ana-r2-fields";
  let releaseCallerBThreads = null;
  let holdCallerBThreads = false;

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    if (action === "thread") {
      return {
        result: {
          result: makeThreadView({
            caller,
            budget: caller === "caller-ana-r2-fields" ? { id: "ana-secret", name: "Ana Secret Budget" } : { id: "ben-team", name: "Ben Team Budget" },
          }),
        },
      };
    }
    if (action === "threads") {
      if (caller === "caller-ben-r2-fields" && holdCallerBThreads) {
        await new Promise((resolve) => {
          releaseCallerBThreads = resolve;
        });
      }
      if (caller === "caller-ana-r2-fields") {
        return {
          result: {
            result: {
              caller,
              threads: payload.threads.map((th) => ({ thread: th, budget: "ana-secret", "work-type": "incident-triage", held: false })),
              budgets: [
                { id: "ana-secret", name: "Ana Secret Budget" },
                { id: "unassigned", name: "Unassigned" },
              ],
              "work-types": ["incident-triage", "review"],
            },
          },
        };
      }
      return {
        result: {
          result: {
            caller,
            threads: payload.threads.map((th) => ({ thread: th, budget: "ben-team", "work-type": "building", held: false })),
            budgets: [
              { id: "ben-team", name: "Ben Team Budget" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["building", "review"],
          },
        },
      };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    releaseCallerBThreads?.();
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Ana Secret Budget")');

  await page.evaluate(`window.__detailsTest.mountFields(["thread-x"])`);
  await waitFor(page, 'window.__fieldsTest.choices.at(-1)?.some((c) => c.value === "ana-secret")');
  await waitFor(page, 'window.__fieldsTest.workChoices.at(-1)?.some((c) => c.value === "incident-triage")');

  // Switch to Caller B and HOLD Caller B's threads response, then let details detect Caller B first.
  caller = "caller-ben-r2-fields";
  holdCallerBThreads = true;
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().textContent.includes("Ben Team Budget")');

  // Wait until Caller B's threads fetch is actually held in flight.
  for (let i = 0; i < 40 && !releaseCallerBThreads; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.ok(releaseCallerBThreads, "Caller B threads refresh must be in flight");

  // While Caller B's threads read is STILL PENDING:
  // both fields must have already cleared values to null AND reset choices so ZERO Caller A choices or filters remain!
  const midSwitch = await page.evaluate(`({
    budgetValues: window.__fieldsTest.published.at(-1),
    budgetChoices: window.__fieldsTest.choices.at(-1),
    workValues: window.__fieldsTest.workPublished.at(-1),
    workChoices: window.__fieldsTest.workChoices.at(-1),
    failures: window.__fieldsTest.failures,
  })`) ;
  assert.deepEqual(midSwitch.failures, []);
  assert.equal(midSwitch.budgetValues[0].value, null, "budget row values must clear to null at once on caller change");
  assert.equal(midSwitch.workValues[0].value, null, "work-type row values must clear to null at once on caller change");
  assert.equal(
    midSwitch.budgetChoices.some((c) => c.value === "ana-secret"),
    false,
    "previous caller's budget choice must vanish from sidebar filter before new read returns",
  );
  assert.deepEqual(
    midSwitch.budgetChoices,
    [{ value: "unassigned", label: "Unassigned" }],
    "budget choices reset immediately to session-independent default",
  );
  assert.equal(
    midSwitch.workChoices.some((c) => c.value === "incident-triage"),
    false,
    "previous caller's custom work-type choice must vanish before new read returns",
  );
  // Mirror Kiroshi's forgetTakenChoices: any filter Caller A had on ana-secret or incident-triage is gone at once!
  const remainingBudgetFilter = ["ana-secret"].filter((k) => midSwitch.budgetChoices.some((c) => c.value === k));
  const remainingWorkFilter = ["incident-triage"].filter((k) => midSwitch.workChoices.some((c) => c.value === k));
  assert.deepEqual(remainingBudgetFilter, []);
  assert.deepEqual(remainingWorkFilter, []);

  // Release Caller B's threads response -> Caller B's choices and values publish cleanly!
  holdCallerBThreads = false;
  releaseCallerBThreads();
  await waitFor(page, 'window.__fieldsTest.choices.at(-1)?.some((c) => c.value === "ben-team")');
  await waitFor(page, 'window.__fieldsTest.published.at(-1)?.[0]?.value === "ben-team"');
  await waitFor(page, 'window.__fieldsTest.workPublished.at(-1)?.[0]?.value === "building"');
});

test("Chromium review round 4 (r5091120612, issue #31): Save is keyed by its exact outgoing payload across held-Space and per-field split presses, and Move this week’s use works on its own", async (t) => {
  let seq = 0;
  let currentView = makeThreadView();
  const recorded = [];
  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") return { result: { result: currentView } };
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: currentView.caller,
            threads: [],
            budgets: [
              { id: "storefront/checkout-epic", name: "Checkout" },
              { id: "storefront", name: "Storefront" },
              { id: "billing", name: "Billing" },
              { id: "peer-budget", name: "Peer Budget" },
              { id: "unassigned", name: "Unassigned" },
            ],
            "work-types": ["review", "building", "orchestration"],
          },
        },
      };
    }
    return { result: { result: { "undo-until": null } } };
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

  const openAndEditBoth = async (threadId) => {
    currentView = makeThreadView({
      thread: { workspace: WS_BUILD, thread: threadId },
      state: "free",
      "held-run": null,
      blocked: null,
      label: {
        owner: { value: "storefront/checkout-epic", from: "project" },
        "work-type": { value: "review", from: "thread" },
        operator: { value: "ana", from: "thread" },
      },
      budget: { id: "storefront/checkout-epic", name: "Checkout" },
      used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
    });
    await page.evaluate(`window.__detailsTest.updateThread(${JSON.stringify(threadId)})`);
    await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null && window.__detailsTest.getRoot().textContent.includes("42.2 of 40%")');
    await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
    await waitFor(page, 'window.__detailsTest.getRoot().querySelector("#broam-lf-budget option[value=\\"billing\\"]") !== null');
    await page.evaluate(`(() => {
      const r = window.__detailsTest.getRoot();
      const b = r.querySelector('[data-focus="details-label-budget"]');
      b.value = "billing";
      b.dispatchEvent(new Event("change", { bubbles: true }));
      const wt = r.querySelector('[data-focus="details-label-type"]');
      wt.value = "building";
      wt.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  };

  // 1. Exact r5091120612 held-Space reproduction: Checkout epic removed elsewhere so same owner label resolves to Storefront.
  // Releasing Space after renewal rebases owner must send ZERO thread.label calls!
  seq += 1;
  await openAndEditBoth(`thread-r4-space-${seq}`);
  await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    window.__saveBeforeSpace = r.querySelector('[data-action="label-save"]');
    window.__saveBeforeSpace.focus();
  })()`);
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", text: " ", windowsVirtualKeyCode: 32 });

  const countBeforeSpace = recorded.length;
  currentView = {
    ...currentView,
    // Same label.owner ("storefront/checkout-epic") now resolves to parent Storefront!
    budget: { id: "storefront", name: "Storefront" },
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.5, budget: { used: 41.1, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
  };
  await page.evaluate(`window.__detailsTest.refresh()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-budget\\"]")?.value === "storefront"');

  const afterRebase = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    return {
      sameSave: r.querySelector('[data-action="label-save"]') === window.__saveBeforeSpace,
      activeFocus: r.activeElement?.dataset?.focus ?? null,
      text: r.textContent,
    };
  })()`);
  assert.equal(afterRebase.sameSave, false, "Save must be replaced when rebasing drops owner from the outgoing payload");
  assert.equal(afterRebase.activeFocus, "details-head", "focus must leave vanished Save for the non-actionable heading");
  assert.match(afterRebase.text, /The thread's budget changed since you saw it\./u);

  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
  await page.evaluate(`new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)))`);
  assert.equal(
    recorded.slice(countBeforeSpace).filter((c) => c.action === "thread.label").length,
    0,
    "releasing Space after budget rebased to Storefront must send nothing",
  );

  // 2. Pointer split-press through Save with EACH field changed by the renewal (plus same-meaning control).
  const cases = [
    {
      name: "resolved-budget-changed",
      expectSend: false,
      mutate: (v, used) => ({
        ...v,
        budget: { id: "storefront", name: "Storefront" },
        used: [{ ...v.used[0], budget: { ...v.used[0].budget, used } }],
      }),
    },
    {
      name: "owner-label-changed",
      expectSend: false,
      mutate: (v, used) => ({
        ...v,
        label: { ...v.label, owner: { value: "peer-budget", from: "thread" } },
        budget: { id: "peer-budget", name: "Peer Budget" },
        used: [{ ...v.used[0], budget: { ...v.used[0].budget, used } }],
      }),
    },
    {
      name: "work-type-changed",
      expectSend: false,
      mutate: (v, used) => ({
        ...v,
        label: { ...v.label, "work-type": { value: "orchestration", from: "thread" } },
        used: [{ ...v.used[0], budget: { ...v.used[0].budget, used } }],
      }),
    },
    {
      name: "both-fields-changed",
      expectSend: false,
      mutate: (v, used) => ({
        ...v,
        label: { ...v.label, owner: { value: "peer-budget", from: "thread" }, "work-type": { value: "orchestration", from: "thread" } },
        budget: { id: "peer-budget", name: "Peer Budget" },
        used: [{ ...v.used[0], budget: { ...v.used[0].budget, used } }],
      }),
    },
    {
      name: "usage-only-same-payload",
      expectSend: true,
      mutate: (v, used) => ({
        ...v,
        used: [{ ...v.used[0], budget: { ...v.used[0].budget, used } }],
      }),
    },
  ];

  for (const c of cases) {
    seq += 1;
    await openAndEditBoth(`thread-r4-split-${seq}`);
    const rect = await page.evaluate(`(() => {
      const el = window.__detailsTest.getRoot().querySelector('[data-action="label-save"]');
      window.__pressedSave = el;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await page.mouse("mouseMoved", rect.x, rect.y, { buttons: 0 });
    await page.mouse("mousePressed", rect.x, rect.y, { buttons: 1 });

    const countBefore = recorded.length;
    const nextUsed = 30 + seq;
    currentView = c.mutate(currentView, nextUsed);
    await page.evaluate(`window.__detailsTest.refresh()`);
    await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${nextUsed} of 40%`)})`);

    const stillSameSave = await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-action="label-save"]') === window.__pressedSave`);
    assert.equal(stillSameSave, c.expectSend, `${c.name}: Save element reuse must match whether outgoing payload stayed identical`);

    await page.mouse("mouseReleased", rect.x, rect.y, { buttons: 0 });
    if (c.expectSend) {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && recorded.slice(countBefore).filter((x) => x.action === "thread.label").length === 0) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const sent = recorded.slice(countBefore).filter((x) => x.action === "thread.label");
      assert.equal(sent.length, 1, `${c.name}: unchanged payload must send thread.label`);
      assert.equal(sent[0].payload.owner, "billing");
      assert.equal(sent[0].payload["work-type"], "building");
    } else {
      await page.evaluate(`new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)))`);
      const sent = recorded.slice(countBefore).filter((x) => x.action === "thread.label");
      assert.equal(sent.length, 0, `${c.name}: renewal changing Save's outgoing payload must send nothing`);
    }
  }

  // 3. Issue #31: saving Move this week’s use alone sends thread.label with whole-period: true and omits owner & work-type;
  // unchecking it with no label changes closes the form without calling Broam.
  seq += 1;
  currentView = makeThreadView({
    thread: { workspace: WS_BUILD, thread: `thread-r4-moveuse-${seq}` },
    state: "free",
    "held-run": null,
    blocked: null,
    used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
  });
  await page.evaluate(`window.__detailsTest.updateThread(${JSON.stringify(`thread-r4-moveuse-${seq}`)})`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');

  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-action=\\"label-save\\"]") !== null');
  const beforeMoveOnly = recorded.length;
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-action="label-save"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');
  const moveOnlyCalls = recorded.slice(beforeMoveOnly).filter((c) => c.action === "thread.label");
  assert.equal(moveOnlyCalls.length, 1, "Save with Move this week’s use checked and unchanged fields must send thread.label");
  assert.equal(moveOnlyCalls[0].payload["whole-period"], true);
  assert.equal(Object.hasOwn(moveOnlyCalls[0].payload, "owner"), false);
  assert.equal(Object.hasOwn(moveOnlyCalls[0].payload, "work-type"), false);
  assert.deepEqual(moveOnlyCalls[0].payload.saw, currentView.label);

  // Reopen, uncheck Move this week’s use, leave Budget and Type of work unchanged -> Save is disabled (#35) and sends nothing.
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-whole\\"]") !== null');
  const beforeNoop = recorded.length;
  const noopSaveDisabled = await page.evaluate(`(() => {
    const r = window.__detailsTest.getRoot();
    const cb = r.querySelector('[data-focus="details-label-whole"]');
    cb.checked = false;
    cb.dispatchEvent(new Event("change", { bubbles: true }));
    const saveBtn = r.querySelector('[data-action="label-save"]');
    saveBtn.click();
    return saveBtn.disabled;
  })()`);
  assert.equal(noopSaveDisabled, true, "Save must be disabled when Move this week’s use is unchecked and no field changed");
  assert.equal(recorded.slice(beforeNoop).filter((c) => c.action === "thread.label").length, 0, "unchecked Move this week’s use with no label changes sends nothing");
  await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-cancel"]').click()`);
  await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus=\\"details-label-btn\\"]") !== null');
});

test("Chromium fuzz: renewing details (including provider/model and held-run changes) across split presses sends only what was under the finger", async (t) => {
  // Deterministic seeded PRNG so CI runs are reproducible.
  let seed = 20261229;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  let seq = 0;
  let currentView = makeThreadView({ "held-run": "run-fuzz-0" });
  const recorded = [];

  const harness = await startDetailsHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "thread") {
      return { result: { result: currentView } };
    }
    if (action === "threads") {
      return {
        result: {
          result: {
            caller: currentView.caller,
            threads: [],
            budgets: [{ id: "storefront/checkout-epic", name: "Checkout" }, { id: "billing", name: "Billing" }],
            "work-types": ["review", "building"],
          },
        },
      };
    }
    return { result: { result: { "undo-until": null } } };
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

  const scenarios = ["override", "another", "move", "ask", "withdraw", "label"];
  const renewalModes = ["same-meaning", "provider-change", "held-run-change"];
  for (const renewalMode of renewalModes) {
    for (const kind of scenarios) {
      seq += 1;
      // Distinct thread per iteration so prior iteration's settling press in broamStore can never disable this press.
      const threadId = `thread-fuzz-${seq}`;
      const runId = `run-fuzz-${seq}`;
      const nextRunId = `run-fuzz-next-${seq}`;
      const ovId = `ov-fuzz-${seq}`;
      const moveModelA = `gemini-3.8-flash-${seq}`;
      const moveModelB = `gpt-6.2-newer-${seq}`;
      const renewedUsed = 20 + seq;

      currentView = makeThreadView({
        thread: { workspace: WS_BUILD, thread: threadId },
        state: kind === "withdraw" || kind === "label" ? "free" : "held",
        "held-run": kind === "withdraw" || kind === "label" ? null : runId,
        model: { "provider-instance": "claudeAgent", model: "claude-opus-5-6" },
        used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.4, budget: { used: 42.2, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:58:00Z" }],
        blocked:
          kind === "withdraw" || kind === "label"
            ? null
            : {
                ...makeThreadView().blocked,
                "another-provider": { ...makeThreadView().blocked["another-provider"], model: moveModelA, "model-name": `Model ${seq}`, left: 25 },
                override: { ...makeThreadView().blocked.override, amounts: [1, 3, 5] },
              },
        overrides:
          kind === "withdraw"
            ? [{ id: ovId, thread: { workspace: WS_BUILD, thread: threadId }, title: "Address", budget: { id: "storefront/checkout-epic", name: "Checkout" }, by: "Ana Lee", at: "2027-03-07T09:50:00Z", amount: 3, state: "open", pools: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, used: 0, until: "2027-03-10T09:00:00Z" }] }]
            : [],
      });

      await page.evaluate(`window.__detailsTest.updateThread(${JSON.stringify(threadId)})`);
      const selector =
        kind === "override"
          ? `[data-focus^="details-override:"][data-amount="3"]`
          : kind === "another"
            ? `[data-focus^="details-another-btn:"]`
            : kind === "move"
              ? `[data-focus^="details-move:"]`
              : kind === "ask"
                ? `[data-focus^="details-ask:"]`
                : kind === "withdraw"
                  ? `[data-focus^="details-withdraw:"][data-override-id="${ovId}"]`
                  : `[data-focus="details-label-btn"]`;
      await waitFor(page, `window.__detailsTest.getRoot().querySelector(${JSON.stringify(selector)}) !== null && window.__detailsTest.getRoot().textContent.includes("42.2 of 40%")`);

      if (kind === "label") {
        await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus="details-label-btn"]').click()`);
        await waitFor(page, 'window.__detailsTest.getRoot().querySelector("#broam-lf-budget option[value=\\"billing\\"]") !== null');
        await page.evaluate(`(() => {
          const r = window.__detailsTest.getRoot();
          const b = r.querySelector('[data-focus="details-label-budget"]');
          b.value = "billing";
          b.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
      } else if (kind === "another") {
        await page.evaluate(`window.__detailsTest.getRoot().querySelector('[data-focus^="details-another-btn:"]').click()`);
        await waitFor(page, 'window.__detailsTest.getRoot().querySelector("[data-focus^=\\"details-another-submit:\\"]") !== null');
      }

      const clickSelector =
        kind === "label"
          ? '[data-action="label-save"]'
          : kind === "another"
            ? '[data-focus^="details-another-submit:"]'
            : selector;
      const rect = await page.evaluate(`(() => {
        const el = window.__detailsTest.getRoot().querySelector(${JSON.stringify(clickSelector)});
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await page.mouse("mouseMoved", rect.x, rect.y, { buttons: 0 });

      const countBefore = recorded.length;
      const changesControlMeaning =
        (renewalMode === "provider-change" && (kind === "override" || kind === "another" || kind === "move" || kind === "ask")) ||
        (renewalMode === "held-run-change" && (kind === "override" || kind === "another" || kind === "move" || kind === "ask"));

      // Mutate server view according to renewalMode: same-meaning reorder/usage update, provider/model switch, or held-run advance.
      if (renewalMode === "provider-change") {
        currentView = {
          ...currentView,
          model: { "provider-instance": "codexAgent", model: "gpt-6.2" },
          used: [{ pool: { id: "codex/7d", provider: "codex", name: "Codex" }, thread: 1.4, budget: { used: renewedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: currentView.blocked
            ? {
                ...currentView.blocked,
                "another-provider": { ...currentView.blocked["another-provider"], "provider-instance": "codex/alt", model: moveModelB, "model-name": "Newer Model" },
                override: { ...currentView.blocked.override, amounts: [2, 1, 3, 5] },
              }
            : null,
        };
      } else if (renewalMode === "held-run-change") {
        currentView = {
          ...currentView,
          "held-run": currentView["held-run"] ? nextRunId : null,
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.6, budget: { used: renewedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: currentView.blocked
            ? {
                ...currentView.blocked,
                override: { ...currentView.blocked.override, amounts: [2, 1, 3, 5] },
              }
            : null,
        };
      } else {
        currentView = {
          ...currentView,
          used: [{ pool: { id: "claude/7d", provider: "claude", name: "Claude" }, thread: 1.5, budget: { used: renewedUsed, share: 40 }, cap: null, estimated: false, "read-at": "2027-03-07T09:59:00Z" }],
          blocked: currentView.blocked
            ? {
                ...currentView.blocked,
                "another-provider": { ...currentView.blocked["another-provider"], left: 22 },
                override: { ...currentView.blocked.override, amounts: [2, 1, 3, 5] },
              }
            : null,
        };
      }

      // Split press over a renewal: press down, trigger renewal, wait for renewal to draw (or overlap at random timing), then release.
      const deterministicSplit = renewalMode !== "same-meaning" || rand() < 0.7;
      if (deterministicSplit) {
        await page.mouse("mousePressed", rect.x, rect.y, { buttons: 1 });
        await page.evaluate(`window.__detailsTest.refresh()`);
        await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${renewedUsed} of 40%`)})`);
        await page.mouse("mouseReleased", rect.x, rect.y, { buttons: 0 });
      } else {
        const delayBeforeRenew = Math.floor(rand() * 15);
        const renewPromise = (async () => {
          await new Promise((r) => setTimeout(r, delayBeforeRenew));
          await page.evaluate(`window.__detailsTest.refresh()`);
        })();
        await page.mouse("mousePressed", rect.x, rect.y, { buttons: 1 });
        await new Promise((r) => setTimeout(r, Math.floor(rand() * 15)));
        await page.mouse("mouseReleased", rect.x, rect.y, { buttons: 0 });
        await renewPromise;
        await waitFor(page, `window.__detailsTest.getRoot().textContent.includes(${JSON.stringify(`${renewedUsed} of 40%`)})`);
      }

      // Wait on actual events rather than fixed wall-clock sleeps:
      // if meaning stayed the same, wait for the action call to arrive; if meaning changed during the split, drain a frame and assert zero calls.
      if (!changesControlMeaning) {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && recorded.slice(countBefore).filter((c) => c.action !== "thread" && c.action !== "threads").length === 0) {
          await new Promise((r) => setTimeout(r, 15));
        }
      } else {
        await page.evaluate(`new Promise((r) => requestAnimationFrame(() => setTimeout(r, 25)))`);
      }

      const sent = recorded.slice(countBefore).filter((c) => c.action !== "thread" && c.action !== "threads");
      for (const call of sent) {
        if (kind === "override") {
          assert.equal(call.action, "override.grant");
          assert.equal(call.payload.amount, 3, `${renewalMode}: must only send 3% that was under the finger`);
          assert.equal(call.payload.model, "claude-opus-5-6", `${renewalMode}: must never grant on replacement model`);
          assert.equal(call.payload["held-run"], runId, `${renewalMode}: must never grant on newer held-run`);
        } else if (kind === "another") {
          assert.equal(call.action, "override.grant");
          assert.equal(call.payload.amount, 8, `${renewalMode}: custom form must send drawn 8%`);
          assert.equal(call.payload.model, "claude-opus-5-6", `${renewalMode}: custom form must send drawn model`);
          assert.equal(call.payload["held-run"], runId, `${renewalMode}: custom form must send drawn held-run`);
        } else if (kind === "move") {
          assert.equal(call.action, "thread.move");
          assert.equal(call.payload.model, moveModelA, `${renewalMode}: must never silently move to newer moveModelB`);
          assert.equal(call.payload["held-run"], runId, `${renewalMode}: must never move on newer held-run`);
        } else if (kind === "ask") {
          assert.equal(call.action, "need.ask");
          assert.equal(call.payload.model, "claude-opus-5-6", `${renewalMode}: must ask on drawn model`);
          assert.equal(call.payload["held-run"], runId, `${renewalMode}: must ask on drawn held-run`);
        } else if (kind === "withdraw") {
          assert.equal(call.action, "override.withdraw");
          assert.equal(call.payload.override, ovId);
        } else if (kind === "label") {
          assert.equal(call.action, "thread.label");
          assert.equal(call.payload.owner, "billing");
          assert.equal(call.payload["whole-period"], true);
        }
      }
      if (changesControlMeaning && deterministicSplit) {
        assert.equal(sent.length, 0, `${renewalMode}/${kind}: changed meaning between down and up must send nothing`);
      } else if (!changesControlMeaning) {
        assert.equal(sent.length, 1, `${renewalMode}/${kind}: same-meaning press across renewal must always deliver its drawn press`);
      }
    }
  }
});

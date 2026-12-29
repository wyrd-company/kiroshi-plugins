// Real Chromium browser tests for Budget page payload-derived control identities (Rule 2),
// in-place DOM patching across renewals (Rule 3), and saved press ID identity in Try again (#33).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import { launchBrowser } from "./cdp.mjs";
import { createBackendCallOperation, makeOverview, makeThreadView, WS_BUILD, WS_DOCS } from "./fixtures.mjs";

const FRONTEND_SOURCE = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");

const HOST_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broam Budget Controls Browser Test</title>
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
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; background: var(--background); color: var(--foreground); font: 14px/20px system-ui, -apple-system, sans-serif; }
    h1 { font-size: 18px; font-weight: 600; margin: 0 0 8px; line-height: 28px; }
    .card { width: 262px; max-width: 100%; border: 1px solid var(--border); border-radius: 12px; background: var(--card); padding: 6px 0 8px; margin-block-start: 16px; }
  </style>
</head>
<body>
  <main>
    <h1>Budget</h1>
    <div id="mount" style="display: contents"></div>
    <aside class="card" id="details-card" style="display:none"><div id="details-mount"></div></aside>
  </main>
  <script type="module">
    import plugin from "/frontend.mjs";
    const settings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });
    const settled = { overview: 0 };
    const host = {
      getSettings: () => settings,
      onSettingsChange: () => () => {},
      openThread: () => {},
      openSettings: () => {},
      openPage: () => {},
      navigate: () => {},
      reportError: () => {},
      async callOperation(operation, options) {
        const actionName = options?.input?.action;
        try {
          const res = await fetch("/api/call", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ operation, target: options.target, input: options.input }),
            signal: options.signal,
          });
          const body = await res.json();
          if (!res.ok) throw Object.assign(new Error(body.message || "Call failed"), { code: body.code || "backend_failed" });
          return body;
        } finally {
          if (actionName && actionName in settled) {
            Promise.resolve().then(() => {
              settled[actionName] += 1;
            });
          }
        }
      },
    };
    const pageContrib = plugin.contributions.find((c) => c.point === "sidebar-page");
    const detailsContrib = plugin.contributions.find((c) => c.point === "thread-details-widget");
    const ac = new AbortController();
    const mountEl = document.getElementById("mount");
    const pageInst = pageContrib.mount({ element: mountEl, scope: { location: { path: "", search: {} } }, signal: ac.signal, host });
    let detailsAc = null;
    let detailsInst = null;
    window.__broamTest = {
      settled,
      getRoot: () => mountEl.shadowRoot,
      getDetailsRoot: () => document.getElementById("details-mount").shadowRoot,
      triggerRenewal: () => document.dispatchEvent(new Event("visibilitychange")),
      mountDetails: (environmentId, threadId) => {
        detailsAc?.abort();
        detailsInst?.dispose();
        const card = document.getElementById("details-card");
        card.style.display = "block";
        const hostEl = document.getElementById("details-mount");
        const fresh = document.createElement("div");
        fresh.id = "details-mount";
        hostEl.replaceWith(fresh);
        detailsAc = new AbortController();
        detailsInst = detailsContrib.mount({
          element: fresh,
          scope: { thread: { environmentId, threadId }, isServerThread: true },
          signal: detailsAc.signal,
          host,
        });
      },
      dispose: () => {
        ac.abort();
        pageInst.dispose();
        detailsAc?.abort();
        detailsInst?.dispose();
      },
    };
  </script>
</body>
</html>`;

async function startHarness(onAction) {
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
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(HOST_HTML);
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

async function waitFor(page, expr, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(expr);
    if (ok) return ok;
    await new Promise((r) => setTimeout(r, 30));
  }
  const text = await page.evaluate("window.__broamTest.getRoot()?.textContent ?? ''");
  throw new Error(`Timed out waiting for: ${expr}\nText: ${text.slice(0, 300)}`);
}

async function centerOf(page, selector, rootExpr = "window.__broamTest.getRoot()") {
  return page.evaluate(`(() => {
    const el = ${rootExpr}.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, key: el.dataset?.focus ?? null };
  })()`);
}

function makeRichOverview() {
  const ov = makeOverview();
  ov.division.revision = 4;
  ov.overrides = [
    {
      id: "ov-alpha",
      by: "Alex",
      amount: 3,
      state: "open",
      title: "Alpha override thread",
      budget: { id: "billing", name: "Billing" },
      at: "2027-03-07T09:10:00Z",
      pools: [{ pool: { id: "claude/7d", name: "Claude" }, used: 0.4 }],
    },
    {
      id: "ov-beta",
      by: "Sam",
      amount: 5,
      state: "open",
      title: "Beta override thread",
      budget: { id: "storefront", name: "Storefront" },
      at: "2027-03-07T09:20:00Z",
      pools: [{ pool: { id: "claude/7d", name: "Claude" }, used: 0 }],
    },
  ];
  return ov;
}

test("Chromium Rule 2 & 3: split press (same meaning sends, changed meaning sends nothing) for direct controls: lends, workspace hold/remove, override withdraw, toast undo, and retry-press", async (t) => {
  const serverOverview = makeRichOverview();
  const recorded = [];
  let overviewCount = 0;
  let holdTimeoutsLeft = 0;
  let holdDelayMs = 0;
  let failUndoCount = 0;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "lending.save") {
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) b.lends = payload.lends;
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.hold") {
      if (holdDelayMs > 0) {
        const ms = holdDelayMs;
        holdDelayMs = 0;
        await new Promise((r) => setTimeout(r, ms));
      }
      if (holdTimeoutsLeft > 0) {
        holdTimeoutsLeft -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      const ws = serverOverview.workspaces.find((w) => w.id === payload.workspace);
      if (ws) ws.held = payload.held;
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.remove") {
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "override.withdraw") {
      const ov = serverOverview.overrides.find((o) => o.id === payload.override);
      if (ov) ov.state = "withdrawn";
      return { result: { result: { "undo-until": null } } };
    }
    if (action === "change.undo") {
      if (failUndoCount > 0) {
        failUndoCount -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { undone: payload.undo } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  const waitForOverviewAfter = async (beforeCount) => {
    await waitFor(page, `window.__broamTest.settled.overview > ${beforeCount}`);
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  };

  const renewAndWait = async () => {
    const before = await page.evaluate("window.__broamTest.settled.overview");
    await page.evaluate("window.__broamTest.triggerRenewal()");
    await waitForOverviewAfter(before);
  };

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // --- 1. lending.save ---
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\') !== null');

  // 1a. Same meaning across renewal (only overview.at / used changes): stays same element & sends!
  let pos = await centerOf(page, '[data-action="lends"][data-budget-id="billing"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:56:00Z";
  serverOverview.division.pools[0].used = 46;
  await renewAndWait();
  assert.equal(
    await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\')'),
    true,
    "lends switch with same meaning must stay exact same element across renewal",
  );
  const ovBeforeLend = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="toast-undo"]\') !== null');
  await waitForOverviewAfter(ovBeforeLend);
  assert.equal(recorded.filter((r) => r.action === "lending.save").length, 1);

  // 1b. Changed meaning across renewal (revision bumps): new element & nothing sent!
  pos = await centerOf(page, '[data-action="lends"][data-budget-id="billing"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await renewAndWait();
  assert.equal(
    await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\')'),
    false,
    "lends switch with bumped revision must become a new element",
  );
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "lending.save").length, 1, "split press across changed revision must not send lending.save");

  // --- 2. workspace.hold ---
  const holdSel = `[data-action="ws-hold"][data-workspace-id="${WS_BUILD}"]`;
  pos = await centerOf(page, holdSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:57:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})`), true);
  const ovBeforeHold = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="toast-undo-more"]\') !== null');
  await waitForOverviewAfter(ovBeforeHold);
  assert.equal(recorded.filter((r) => r.action === "workspace.hold").length, 1);

  // Changed meaning (revision bumps while held) -> nothing sent!
  pos = await centerOf(page, holdSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})`), false);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "workspace.hold").length, 1);

  // --- 3. workspace.remove ---
  const rmSel = `[data-action="ws-rm"][data-workspace-id="${WS_DOCS}"]`;
  pos = await centerOf(page, rmSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(rmSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(rmSel)})`), false);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "workspace.remove").length, 0);

  // Same meaning -> sends!
  pos = await centerOf(page, rmSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(rmSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:58:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(rmSel)})`), true);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("docs-box removed")');
  assert.equal(recorded.filter((r) => r.action === "workspace.remove").length, 1);

  // --- 4. override.withdraw ---
  // 4a. Changed meaning: ov-alpha removed while mouse held on first Withdraw -> ov-beta slides into same slot -> nothing sent!
  const firstWithdrawSel = '#overrides [data-action="withdraw-override"]';
  pos = await centerOf(page, firstWithdrawSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(firstWithdrawSel)})`);
  assert.equal(await page.evaluate('window.__savedEl.dataset.overrideId'), "ov-alpha");
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.overrides = [serverOverview.overrides[1]]; // ov-alpha gone; ov-beta now in row 1!
  await renewAndWait();
  assert.equal(
    await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(firstWithdrawSel)})`),
    false,
    "ov-beta sliding into ov-alpha's slot must be a different button element",
  );
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "override.withdraw").length, 0, "must not withdraw ov-beta when mouse went down on ov-alpha");

  // 4b. Same meaning: ov-beta stays open across renewal (even when used changes) -> sends!
  pos = await centerOf(page, firstWithdrawSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(firstWithdrawSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.overrides[0].pools[0].used = 1.2;
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(firstWithdrawSel)})`), true);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Override for Beta override thread withdrawn")');
  assert.equal(recorded.filter((r) => r.action === "override.withdraw").length, 1);
  assert.equal(recorded.filter((r) => r.action === "override.withdraw")[0].payload.override, "ov-beta");

  // --- 5. Toast Undo (change.undo) ---
  // 5a. Same meaning across renewal -> sends!
  const undoSel = '[data-action="toast-undo"]';
  const newestId1 = await page.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)}).dataset.changeId`);
  pos = await centerOf(page, undoSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:59:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)})`), true);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Undone.")');
  const undoCalls1 = recorded.filter((r) => r.action === "change.undo");
  assert.equal(undoCalls1.length, 1);
  assert.equal(undoCalls1[0].payload.undo, newestId1);

  // 5b. Changed meaning: another Undo entry becomes newest while mouse is held down on current Undo -> nothing sent!
  const newestId2 = await page.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)}).dataset.changeId`);
  assert.notEqual(newestId2, newestId1);
  pos = await centerOf(page, undoSel);
  await page.evaluate(`window.__savedEl = window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  // Trigger another change (lending.save) programmatically so a brand-new Undo replaces newestId2 in the top toast slot!
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="billing"]\').click()');
  await waitFor(page, `window.__broamTest.getRoot().querySelector('[data-action="toast-undo"]')?.dataset?.changeId !== ${JSON.stringify(newestId2)}`);
  assert.equal(await page.evaluate(`window.__savedEl === window.__broamTest.getRoot().querySelector(${JSON.stringify(undoSel)})`), false);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "change.undo").length, 1, "split press on replaced Undo toast must send nothing");

  // --- 6. Open-press Try again (retry-press) & Issue #33 saved press.id ---
  // Wait for any Undo toasts or clear by starting a fresh page for clean top-banner coordinates.
  await page.evaluate("window.__broamTest.dispose()");
  const pageRetry = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await pageRetry.close();
  });
  await pageRetry.goto(harness.url);
  await waitFor(pageRetry, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  const renewRetryAndWait = async () => {
    const before = overviewCount;
    await pageRetry.evaluate("window.__broamTest.triggerRenewal()");
    const deadline = Date.now() + 3000;
    while (overviewCount <= before && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await new Promise((r) => setTimeout(r, 60));
  };

  holdTimeoutsLeft = 2;
  await pageRetry.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)}).click()`);
  await waitFor(pageRetry, 'window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\') !== null');
  const firstPressId = recorded.filter((r) => r.action === "workspace.hold").at(-1).payload["change-id"];
  const retryKey1 = await pageRetry.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\').dataset.focus');
  assert.ok(retryKey1.includes(firstPressId), `Try again control key must contain press.id (${firstPressId}), got: ${retryKey1}`);

  // 6a. Same meaning across renewal -> stays same element & sends retry with exact same press.id!
  // Delay the manual retry by 150 ms so Try again vanishes while workspace actions are still disabled (#36).
  holdTimeoutsLeft = 0;
  holdDelayMs = 150;
  pos = await centerOf(pageRetry, '[data-action="retry-press"]');
  await pageRetry.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\')');
  await pageRetry.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await pageRetry.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T10:00:00Z";
  await renewRetryAndWait();
  assert.equal(await pageRetry.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\')'), true);
  await pageRetry.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(
    pageRetry,
    `window.__broamTest.getRoot().querySelector('[data-action="retry-press"]') === null && window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})?.disabled === false`,
  );
  const retrySent = recorded.filter((r) => r.action === "workspace.hold").at(-1);
  assert.equal(retrySent.payload["change-id"], firstPressId);

  // 6b. Two otherwise identical saved presses with different IDs have different retry control identities (#33)!
  holdTimeoutsLeft = 2;
  await pageRetry.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)}).click()`);
  await waitFor(pageRetry, 'window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\') !== null');
  const pressIdA = recorded.filter((r) => r.action === "workspace.hold").at(-1).payload["change-id"];
  const keyA = await pageRetry.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\').dataset.focus');
  assert.ok(keyA.includes(pressIdA));

  // Hold mouse on Try again for pressIdA, then dismiss and recreate an identical open press with a NEW pressIdB!
  pos = await centerOf(pageRetry, '[data-action="retry-press"]');
  await pageRetry.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\')');
  await pageRetry.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await pageRetry.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  holdTimeoutsLeft = 2;
  await pageRetry.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="dismiss-press"]\').click()');
  await waitFor(
    pageRetry,
    `window.__broamTest.getRoot().querySelector('[data-action="retry-press"]') === null && window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)})?.disabled === false`,
  );
  await pageRetry.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(holdSel)}).click()`);
  await waitFor(pageRetry, 'window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\') !== null');
  const pressIdB = recorded.filter((r) => r.action === "workspace.hold").at(-1).payload["change-id"];
  const keyB = await pageRetry.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\').dataset.focus');
  assert.notEqual(pressIdA, pressIdB);
  assert.notEqual(keyA, keyB, "two identical saved presses with different IDs must have different Try again control keys");
  assert.ok(keyB.includes(pressIdB));
  assert.equal(await pageRetry.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\')'), false);
  const callsBeforeRelease = recorded.filter((r) => r.action === "workspace.hold").length;
  holdTimeoutsLeft = 0;
  await pageRetry.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "workspace.hold").length, callsBeforeRelease, "split press across different press.id must send nothing");
});

test("Chromium Issue #33: thread details Try again control key includes press.id for two identical 3% overrides", async (t) => {
  const threadView = makeThreadView({ state: "held", "held-run": "run-33" });
  const recorded = [];
  let overrideFails = 2;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: makeOverview() } };
    if (action === "thread") return { result: { result: structuredClone(threadView) } };
    if (action === "override.grant") {
      if (overrideFails > 0) {
        overrideFails -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { override: { id: "ov-33", by: "Alex", amount: 3, state: "open", at: "2027-03-07T09:56:00Z", pools: [] } } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  await page.goto(harness.url);
  await page.evaluate(`window.__broamTest.mountDetails(${JSON.stringify(WS_BUILD)}, "thread-33")`);
  await waitFor(page, 'window.__broamTest.getDetailsRoot()?.querySelector(\'[data-amount="3"]\') !== null');

  // First 3% override times out twice -> Try again appears with saved press.id in data-focus.
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-amount="3"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\') !== null');
  const id1 = recorded.filter((r) => r.action === "override.grant").at(-1).payload["change-id"];
  const key1 = await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\').dataset.focus');
  assert.ok(key1.includes(id1), `details Try again key must include saved press.id (${id1}), got ${key1}`);

  // Dismiss and trigger an identical 3% override that times out twice -> new saved press.id -> distinct Try again key!
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-dismiss-press:"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\') === null');
  overrideFails = 2;
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-amount="3"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\') !== null');
  const id2 = recorded.filter((r) => r.action === "override.grant").at(-1).payload["change-id"];
  const key2 = await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\').dataset.focus');
  assert.notEqual(id1, id2);
  assert.ok(key2.includes(id2), `second details Try again key must include second press.id (${id2}), got ${key2}`);
  assert.notEqual(key1, key2, "two otherwise identical saved presses with different IDs must have different retry control identities");

  // Resume replies and press Try again -> sends exact saved id2 and settles!
  overrideFails = 0;
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus^="details-retry-press:"]\') === null');
  const retryCall = recorded.filter((r) => r.action === "override.grant").at(-1);
  assert.equal(retryCall.payload["change-id"], id2);
});

test("Chromium Rule 2 & 3: split press (same meaning & changed meaning) for form controls: save-shares, add-budget, edit-budget save & remove, and cap-save", async (t) => {
  const serverOverview = makeOverview();
  serverOverview.division.revision = 4;
  const recorded = [];
  let overviewCount = 0;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "shares.preview") {
      const next = structuredClone(serverOverview.division);
      for (const ch of payload.changes) {
        if (ch.target.kind === "budget") {
          const b = next.budgets.find((x) => x.id === ch.target.budget);
          if (b && ch.share !== null) b.share = ch.share;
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
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } })),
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
      serverOverview.division.revision += 1;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "budget.preview") {
      return {
        result: {
          result: {
            division: structuredClone(serverOverview.division),
            budget: typeof payload.budget === "string" ? payload.budget : "new-b",
            changes: [{ target: { kind: "budget", budget: "new-b" }, pool: null, from: null, to: payload.budget?.share ?? 10, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } }],
            notes: [],
            opens: [],
            closes: [],
            covers: [],
            offers: [],
          },
        },
      };
    }
    if (action === "budget.add") {
      serverOverview.division.revision += 1;
      return { result: { result: { budget: "new-b", "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "budget.edit") {
      serverOverview.division.revision += 1;
      const b = serverOverview.division.budgets.find((x) => x.id === payload.budget);
      if (b) b.name = payload.name;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "budget.remove") {
      serverOverview.division.revision += 1;
      return { result: { result: { "counts-in": { id: "unassigned", name: "Unassigned" }, "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  const waitForOverviewAfter = async (beforeCount) => {
    await waitFor(page, `window.__broamTest.settled.overview > ${beforeCount}`);
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  };

  const renewAndWait = async () => {
    const before = await page.evaluate("window.__broamTest.settled.overview");
    await page.evaluate("window.__broamTest.triggerRenewal()");
    await waitForOverviewAfter(before);
  };

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // --- 1. save-shares ---
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing-input"]\') !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "18";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false');

  // 1a. Changed meaning (payload changes from 18 to 20 while mouse held on Save -> new enabled Save button -> release sends nothing!)
  let pos = await centerOf(page, '[data-action="save-shares"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "20";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') !== window.__savedEl');
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, 0, "split press on Save shares across changed meaning sends nothing");

  // 1b. Same meaning across renewal -> stays same element & sends!
  pos = await centerOf(page, '[data-action="save-shares"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:56:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')'), true);
  const ovBeforeShareSave = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');
  await waitForOverviewAfter(ovBeforeShareSave);
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, 1);

  // --- 2. budget.add (add-budget-submit) ---
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-budget-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#af-name") !== null');
  await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const n = root.querySelector("#af-name");
    n.value = "Docs";
    n.dispatchEvent(new Event("input", { bubbles: true }));
    const s = root.querySelector("#af-share");
    s.value = "10";
    s.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector('[data-focus="add-cov-chk-pr:${WS_DOCS}/project-docs"]').click();
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\')?.disabled === false');

  // 2a. Changed meaning (server revision + preview change while mouse held -> new enabled submit button -> release sends nothing!)
  pos = await centerOf(page, '[data-action="add-budget-submit"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await page.evaluate(`(() => {
    const s = window.__broamTest.getRoot().querySelector("#af-share");
    s.value = "12";
    s.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\') !== window.__savedEl');
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "budget.add").length, 0);

  // 2b. Same meaning across renewal -> stays same element & sends!
  pos = await centerOf(page, '[data-action="add-budget-submit"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:57:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="add-budget-submit"]\')'), true);
  const ovBeforeAdd = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-place") === null');
  await waitForOverviewAfter(ovBeforeAdd);
  assert.equal(recorded.filter((r) => r.action === "budget.add").length, 1);

  // --- 3. budget.edit (edit-budget-submit) & budget.remove (edit-budget-remove) ---
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="edit-btn-billing"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edit-btn-billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="ef-name-billing"]\') !== null');
  await page.evaluate(`(() => {
    const n = window.__broamTest.getRoot().querySelector('[data-focus="ef-name-billing"]');
    n.value = "Billing Core";
    n.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')?.disabled === false');

  // 3a. Edit Save changed meaning (name/revision changes while held) -> sends nothing!
  pos = await centerOf(page, '[data-action="edit-budget-submit"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await page.evaluate(`(() => {
    const n = window.__broamTest.getRoot().querySelector('[data-focus="ef-name-billing"]');
    n.value = "Billing Ops";
    n.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\') !== window.__savedEl');
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "budget.edit").length, 0);

  // 3b. Edit Remove changed meaning (revision rebases while mouse held on Remove budget!) -> sends nothing!
  pos = await centerOf(page, '[data-action="edit-budget-remove"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-remove"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.division.revision += 1;
  await page.evaluate(`(() => {
    const n = window.__broamTest.getRoot().querySelector('[data-focus="ef-name-billing"]');
    n.value = "Billing Ops 2";
    n.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-remove"]\') !== window.__savedEl');
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "budget.remove").length, 0);

  // 3c. Edit Save same meaning across renewal -> stays same element & sends!
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')?.disabled === false');
  pos = await centerOf(page, '[data-action="edit-budget-submit"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:58:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-submit"]\')'), true);
  const ovBeforeEdit = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-detail") === null');
  await waitForOverviewAfter(ovBeforeEdit);
  assert.equal(recorded.filter((r) => r.action === "budget.edit").length, 1);

  // 3d. Edit Remove same meaning across renewal -> stays same element & sends!
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edit-btn-billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-remove"]\') !== null');
  await waitFor(page, '!window.__broamTest.getRoot().querySelector("form.b-detail")?.textContent.includes("Checking…")');
  pos = await centerOf(page, '[data-action="edit-budget-remove"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-remove"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:59:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="edit-budget-remove"]\')'), true);
  const ovBeforeRemove = overviewCount;
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-detail") === null');
  await waitForOverviewAfter(ovBeforeRemove);
  assert.equal(recorded.filter((r) => r.action === "budget.remove").length, 1);

  // --- 4. Work-type limit Save (cap-save) ---
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cap-share-dependency-updates"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-input-dependency-updates-all"]\') !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="cap-input-dependency-updates-all"]');
    inp.value = "7";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')?.disabled === false');

  // 4a. Changed meaning (limit changes 7 -> 9 while mouse held) -> sends nothing!
  const capSavesBefore = recorded.filter((r) => r.action === "shares.save").length;
  pos = await centerOf(page, '[data-action="cap-save"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="cap-input-dependency-updates-all"]');
    inp.value = "9";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\') !== window.__savedEl');
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, capSavesBefore);

  // 4b. Same meaning across renewal -> stays same element & sends!
  pos = await centerOf(page, '[data-action="cap-save"]');
  await page.evaluate('window.__savedEl = window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')');
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T10:00:00Z";
  await renewAndWait();
  assert.equal(await page.evaluate('window.__savedEl === window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')'), true);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\') === null');
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, capSavesBefore + 1);
});

test("Chromium Rule 3: renewal during share drag, during typing in fields, and during Covers scroll + search preserves elements, drag, caret, and scrollTop", async (t) => {
  const serverOverview = makeOverview();
  // Add 24 projects so Covers list genuinely overflows and scrolls.
  for (let i = 1; i <= 24; i += 1) {
    serverOverview.workspaces[0].projects.push({
      id: `project-extra-${i}`,
      name: `Service ${String(i).padStart(2, "0")}`,
      "covered-by": null,
      used: [],
    });
  }
  const recorded = [];
  let overviewCount = 0;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "shares.preview") {
      return {
        result: {
          result: {
            division: structuredClone(serverOverview.division),
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 40, to: c.share, left: { budget: { id: "storefront", name: "Storefront" }, share: 10 } })),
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
      return {
        result: {
          result: {
            division: structuredClone(serverOverview.division),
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
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  const renewAndWait = async () => {
    const before = await page.evaluate("window.__broamTest.settled.overview");
    await page.evaluate("window.__broamTest.triggerRenewal()");
    await waitFor(page, `window.__broamTest.settled.overview > ${before}`);
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  };

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // 1. Renewal WHILE DRAGGING a share edge!
  const previewsBefore = recorded.filter((r) => r.action === "shares.preview").length;
  const edgeSel = '[data-focus="edge-budget:storefront/checkout-epic"]';
  const edgePos = await centerOf(page, edgeSel);
  await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    window.__dragBar = root.querySelector(".d-bar");
    window.__dragEdge = root.querySelector(${JSON.stringify(edgeSel)});
  })()`);
  await page.mouse("mouseMoved", edgePos.x, edgePos.y, { buttons: 0 });
  await page.mouse("mousePressed", edgePos.x, edgePos.y, { buttons: 1 });
  await page.mouse("mouseMoved", edgePos.x + 40, edgePos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T09:56:00Z";
  serverOverview.division.pools[0].used = 47;
  await renewAndWait();
  const dragCheck = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    return {
      sameBar: root.querySelector(".d-bar") === window.__dragBar,
      sameEdge: root.querySelector(${JSON.stringify(edgeSel)}) === window.__dragEdge,
      edgeConnected: window.__dragEdge.isConnected,
    };
  })()`);
  assert.deepEqual(dragCheck, { sameBar: true, sameEdge: true, edgeConnected: true }, "renewal during drag must keep bar and edge handle mounted");
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBefore, "no preview while still dragging");
  await page.mouse("mouseMoved", edgePos.x + 80, edgePos.y, { buttons: 1 });
  await page.mouse("mouseReleased", edgePos.x + 80, edgePos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') !== null');
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBefore + 1, "drag must commit cleanly after mid-drag renewal");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');

  // 2. Renewal WHILE TYPING a number in bar share, row share, cell share, and cap input (including unsent composition/caret)!
  const checkTypingAcrossRenewal = async (openSelector, inputSelector, typedValue, rawPreeditValue) => {
    await page.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(openSelector)}).click()`);
    await waitFor(page, `window.__broamTest.getRoot().querySelector(${JSON.stringify(inputSelector)}) !== null`);
    await page.evaluate(`(() => {
      const root = window.__broamTest.getRoot();
      const inp = root.querySelector(${JSON.stringify(inputSelector)});
      window.__typedInput = inp;
      inp.focus();
      inp.value = ${JSON.stringify(typedValue)};
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      // Simulate unsynced IME preedit/mid-keystroke state & caret in the middle:
      inp.value = ${JSON.stringify(rawPreeditValue)};
      inp.setSelectionRange(1, 1);
    })()`);
    serverOverview.at = `2027-03-07T09:${57 + Math.floor(Math.random() * 2)}:00Z`;
    serverOverview.division.pools[0].used += 0.5;
    await renewAndWait();
    const state = await page.evaluate(`(() => {
      const root = window.__broamTest.getRoot();
      const cur = root.querySelector(${JSON.stringify(inputSelector)});
      return {
        sameEl: cur === window.__typedInput,
        focused: root.activeElement === cur,
        value: cur?.value,
        selStart: cur?.selectionStart,
        selEnd: cur?.selectionEnd,
      };
    })()`);
    assert.deepEqual(
      state,
      { sameEl: true, focused: true, value: rawPreeditValue, selStart: 1, selEnd: 1 },
      `renewal while typing in ${inputSelector} must not replace or overwrite the active field`,
    );
  };

  await checkTypingAcrossRenewal('[data-focus="bar-share-budget:billing"]', '[data-focus="bar-share-budget:billing-input"]', "18", "18.");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');

  await checkTypingAcrossRenewal('[data-focus="row-share-budget:billing"]', '[data-focus="row-share-budget:billing-input"]', "19", "19.");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');

  await checkTypingAcrossRenewal('[data-focus="cell-budget:billing-claude/7d"]', '[data-focus="cell-share-budget:billing-claude/7d-input"]', "14", "14.");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');

  await checkTypingAcrossRenewal('[data-focus="cap-share-dependency-updates"]', '[data-focus="cap-input-dependency-updates-all"]', "8", "8.");
  await page.evaluate('window.__broamTest.getRoot().querySelector("#limits .b-acts button.b-ghost").click()');

  // 3. Renewal WHILE Covers list is scrolled AND searched in Add budget!
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-budget-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="add-cov-search"]\') !== null');
  await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const search = root.querySelector('[data-focus="add-cov-search"]');
    const list = root.querySelector("form.b-place .v-list");
    window.__covSearch = search;
    window.__covList = list;
    search.focus();
    search.value = "Service";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    list.scrollTop = 120;
  })()`);
  const beforeScroll = await page.evaluate('({ scrollTop: window.__covList.scrollTop, scrollHeight: window.__covList.scrollHeight, clientHeight: window.__covList.clientHeight })');
  assert.ok(beforeScroll.scrollHeight > beforeScroll.clientHeight, "Covers list must overflow vertically for scroll test");
  assert.ok(beforeScroll.scrollTop > 0, "Covers list must have non-zero scrollTop before renewal");

  serverOverview.at = "2027-03-07T09:59:30Z";
  serverOverview.division.pools[0].used = 49;
  await renewAndWait();

  const afterCovers = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const search = root.querySelector('[data-focus="add-cov-search"]');
    const list = root.querySelector("form.b-place .v-list");
    return {
      sameSearch: search === window.__covSearch,
      sameList: list === window.__covList,
      focused: root.activeElement === search,
      query: search?.value,
      scrollTop: list?.scrollTop,
    };
  })()`);
  assert.deepEqual(
    afterCovers,
    {
      sameSearch: true,
      sameList: true,
      focused: true,
      query: "Service",
      scrollTop: beforeScroll.scrollTop,
    },
    "renewal while Covers is scrolled and searched must keep search element, focus, query, list element, and scrollTop",
  );
});

// Real Chromium browser tests for PR #34 Round 1 findings:
// - Rule 1 (r5091613234): every <select> keeps its displayed value aligned with form state even while focused, and drops gone choices with the conflict sentence.
// - Rule 2 (r5091613391, r5091613534): pointer drag registers at pointerdown and one validator ends drags/key moves on session change, missing budget/pool, or peer share change.
// - Rule 3 (r5091613717): no element holding a control (wrappers and rows too) is drawn anew across identical renewals — proved via renderFirstRun repro and a full state-walk DOM-stability check.
// - Rule 4 (r5091613882): moveBefore keeps focus and a held Space press across row reorders.
// - Rule 5 (r5091614047): control keys name place meaning (row + direction) so adjacent controls never collide, and createNodeCache throws on duplicate keys in one draw.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import { createNodeCache } from "../src/frontend/dom.mjs";
import { reconcileChoiceField } from "../src/frontend/format.mjs";
import { launchBrowser } from "./cdp.mjs";
import { createBackendCallOperation, makeOverview, makeThreadView, WS_BUILD, WS_DOCS } from "./fixtures.mjs";

function makeFirstRunOverview({ joined = true } = {}) {
  const ov = makeOverview();
  ov["limits-set"] = false;
  ov.division.budgets = ov.division.budgets.filter((b) => b.id === "unassigned");
  ov.division.caps = [];
  ov["held-threads"] = [];
  ov.overrides = [];
  ov.planned = [];
  if (!joined) {
    ov.workspaces = [];
  } else {
    for (const ws of ov.workspaces) {
      ws.held = false;
      ws["covered-by"] = null;
      for (const p of ws.projects ?? []) p["covered-by"] = null;
    }
  }
  return ov;
}

const FRONTEND_SOURCE = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");

function makeHostHtml(features = {}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broam Round 1 Browser Test</title>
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
    const settled = { overview: 0, threads: 0, thread: 0 };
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
    const mountEl = document.getElementById("mount");
    let pageAc = null;
    let pageInst = null;
    let detailsAc = null;
    let detailsInst = null;
    const mountPage = (feats = ${JSON.stringify(features)}) => {
      pageAc?.abort();
      pageInst?.dispose();
      const fresh = document.createElement("div");
      fresh.id = "mount";
      fresh.style.display = "contents";
      document.getElementById("mount").replaceWith(fresh);
      pageAc = new AbortController();
      pageInst = pageContrib.mount({
        element: fresh,
        scope: { location: { path: "", search: {} } },
        signal: pageAc.signal,
        host,
        features: feats,
      });
    };
    mountPage();
    window.__broamTest = {
      settled,
      getRoot: () => document.getElementById("mount").shadowRoot,
      getDetailsRoot: () => document.getElementById("details-mount").shadowRoot,
      triggerRenewal: () => document.dispatchEvent(new Event("visibilitychange")),
      remountPage: (feats) => mountPage(feats),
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
        pageAc?.abort();
        pageInst?.dispose();
        detailsAc?.abort();
        detailsInst?.dispose();
      },
    };
  </script>
</body>
</html>`;
}

async function startHarness(onAction, { features = {} } = {}) {
  const callOperation = createBackendCallOperation(onAction);
  const html = makeHostHtml(features);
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
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitFor(page, expr, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate(`Boolean(${expr})`)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${expr}`);
}

async function renewAndWaitOn(page, { action = "overview", domReadyExpr = null } = {}) {
  const before = await page.evaluate(`window.__broamTest.settled[${JSON.stringify(action)}]`);
  await page.evaluate("window.__broamTest.triggerRenewal()");
  await waitFor(page, `window.__broamTest.settled[${JSON.stringify(action)}] > ${before}`);
  await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
  if (domReadyExpr) await waitFor(page, domReadyExpr);
}

async function centerOf(page, selector, rootExpr = "window.__broamTest.getRoot()") {
  const rect = await page.evaluate(`(() => {
    const el = ${rootExpr}.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
  })()`);
  assert.ok(rect && rect.width > 0 && rect.height > 0, `expected visible rect for ${selector}`);
  return rect;
}

test("Rule 5 unit: createNodeCache throws in test mode when one draw requests the same key twice", () => {
  const fakeShell = { contains: () => true };
  const cache = createNodeCache(fakeShell);
  cache.beginDraw();
  const a = cache.reuseNode("same-key", () => ({ id: 1 }));
  assert.throws(() => cache.reuseNode("same-key", () => ({ id: 2 })), /Duplicate reuseNode key in one draw: same-key/u);
  // Across separate draws the same key is valid and returns the cached node.
  cache.beginDraw();
  const b = cache.reuseNode("same-key", () => ({ id: 3 }));
  assert.equal(a, b);
});

test("Round 3 Rule 2 unit: reconcileChoiceField returns empty string (never a gone value) when no saved value and no other choice remain", () => {
  // No saved value, last choice gone -> returns "" with conflict
  assert.deepEqual(
    reconcileChoiceField({ current: "owner:billing", saved: "owner:billing", validValues: [], allowEmpty: false }),
    { value: "", conflict: true },
  );
  // Already empty with empty choices -> stays "" with no repeated conflict
  assert.deepEqual(
    reconcileChoiceField({ current: "", saved: "owner:billing", validValues: [], allowEmpty: false }),
    { value: "", conflict: false },
  );
  // Saved value still valid on existing-item form even when validValues is empty -> falls back to saved
  assert.deepEqual(
    reconcileChoiceField({ current: "release-prep", saved: "building", validValues: [], allowEmpty: true, savedAlwaysValid: true }),
    { value: "building", conflict: true },
  );
  // No saved value on optional field when validValues is empty -> falls back to ""
  assert.deepEqual(
    reconcileChoiceField({ current: "release-prep", saved: "", validValues: [], allowEmpty: true, savedAlwaysValid: true }),
    { value: "", conflict: true },
  );
});

test("Chromium Rule 1 (r5091613234): focused <select> aligns value after option rebuild and drops gone choices on page and details", async (t) => {
  const serverOverview = makeOverview();
  serverOverview["work-types"] = [
    { "work-type": "building", used: [] },
    { "work-type": "review", used: [] },
    { "work-type": "orchestration", used: [] },
  ];
  const serverThread = makeThreadView({
    state: "open",
    blocked: null,
    "held-run": null,
    label: {
      owner: { value: "storefront", from: "thread" },
      "work-type": { value: "building", from: "thread" },
    },
  });
  let overviewCount = 0;
  let threadsCount = 0;
  const recorded = [];

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "thread") {
      return { result: { result: structuredClone(serverThread) } };
    }
    if (action === "threads") {
      threadsCount += 1;
      return {
        result: {
          result: {
            caller: serverOverview.caller,
            threads: [],
            budgets: serverOverview.division.budgets.filter((b) => b.id !== "unassigned").map((b) => ({ id: b.id, name: b.name, product: b.product })),
            "work-types": (serverOverview["work-types"] ?? []).map((w) => w["work-type"]),
          },
        },
      };
    }
    if (action === "thread.label") {
      return { result: { result: structuredClone(serverThread) } };
    }
    if (action === "shares.preview") {
      return {
        result: {
          result: {
            division: structuredClone(serverOverview.division),
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: null, to: c.share, left: null })),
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
      return { result: { result: { division: structuredClone(serverOverview.division), change: "ch-cap-1", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
    }
    if (action === "budget.preview") {
      return {
        result: {
          result: {
            division: structuredClone(serverOverview.division),
            budget: "new",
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

  const renewAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "overview", domReadyExpr });

  const renewDetailsChoicesAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "threads", domReadyExpr });

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="add-limit-btn"]\') !== null');

  // 1a. Exact Add limit reproduction: select Review, type 19, focus back on select, renew with Auditing prepended.
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-limit-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\') !== null');
  await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="cap-type-select"]');
    sel.value = "review";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    const inp = root.querySelector('[data-focus="cap-input-new"]');
    inp.value = "19";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    sel.focus();
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\')?.disabled === false');

  serverOverview["work-types"] = [
    { "work-type": "auditing", used: [] },
    ...serverOverview["work-types"],
  ];
  await renewAndWait('[...window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\').options].some((o) => o.value === "auditing")');

  const afterPrepend = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="cap-type-select"]');
    const inp = root.querySelector('[data-focus="cap-input-new"]');
    return {
      focused: root.activeElement === sel,
      value: sel.value,
      displayedText: sel.selectedOptions[0]?.textContent ?? null,
      inputLabel: inp.getAttribute("aria-label"),
    };
  })()`);
  assert.deepEqual(afterPrepend, {
    focused: true,
    value: "review",
    displayedText: "Review",
    inputLabel: "Limit for Review, in percent",
  });

  // Saving now sends `review`, matching what the select displays.
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="cap-save"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\') === null');
  const capSave = recorded.find((r) => r.action === "shares.save");
  assert.equal(capSave.payload.changes[0].target["work-type"], "review");

  // 1b. Gone choice in Add limit: select Review, then peer adds a cap for Review -> Review disappears with conflict sentence.
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-limit-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\') !== null');
  await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="cap-type-select"]');
    sel.value = "review";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    sel.focus();
  })()`);
  serverOverview.division.revision += 1;
  serverOverview.division.caps.push({
    "work-type": "review",
    share: 15,
    least: 0,
    most: 100,
    pools: serverOverview.division.pools.map((p) => ({ pool: p.id, share: 15, used: 0, differs: false, state: "open", "reopens-at": null })),
  });
  await renewAndWait('![...window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\').options].some((o) => o.value === "review")');
  const afterGoneCap = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="cap-type-select"]');
    return {
      value: sel.value,
      hasReviewOption: [...sel.options].some((o) => o.value === "review"),
      hasConflict: root.querySelector(".b-new-limit").textContent.includes("The division of the week changed since you saw it."),
    };
  })()`);
  assert.equal(afterGoneCap.hasReviewOption, false);
  assert.notEqual(afterGoneCap.value, "review");
  assert.equal(afterGoneCap.hasConflict, true);
  await page.evaluate('window.__broamTest.getRoot().querySelector(".b-new-limit .b-ghost").click()');

  // 1c. Add budget Part of (<select id="af-in">): prepend product while focused, then remove chosen product.
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-budget-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="af-in"]\') !== null');
  await page.evaluate(`(() => {
    const sel = window.__broamTest.getRoot().querySelector('[data-focus="af-in"]');
    sel.value = "storefront";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    sel.focus();
  })()`);
  const alphaBudget = structuredClone(serverOverview.division.budgets.find((b) => b.id === "billing"));
  alphaBudget.id = "alpha";
  alphaBudget.name = "Alpha";
  serverOverview.division.budgets.unshift(alphaBudget);
  await renewAndWait('[...window.__broamTest.getRoot().querySelector(\'[data-focus="af-in"]\').options].some((o) => o.value === "alpha")');
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="af-in"]\').value'), "storefront");

  // Remove Storefront -> af-in drops back to "" (None) with conflict sentence.
  serverOverview.division.revision += 1;
  serverOverview.division.budgets = serverOverview.division.budgets.filter((b) => b.id !== "storefront" && b.product !== "storefront");
  await renewAndWait('![...window.__broamTest.getRoot().querySelector(\'[data-focus="af-in"]\').options].some((o) => o.value === "storefront")');
  const afterGoneProd = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="af-in"]');
    return {
      value: sel.value,
      hasConflict: root.querySelector("#af-says").textContent.includes("The division of the week changed since you saw it."),
    };
  })()`);
  assert.deepEqual(afterGoneProd, { value: "", hasConflict: true });

  // 1d. Thread details <select>s (`details-label-budget` and `details-label-type`) while focused.
  await page.evaluate(`window.__broamTest.mountDetails(${JSON.stringify(WS_BUILD)}, "thr-select")`);
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-btn"]\') !== null');
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-budget"]\') !== null');
  await waitFor(page, '[...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-budget"]\').options].some((o) => o.value === "billing")');
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const bSel = dr.querySelector('[data-focus="details-label-budget"]');
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    bSel.value = "billing";
    bSel.dispatchEvent(new Event("change", { bubbles: true }));
    tSel.value = "review";
    tSel.dispatchEvent(new Event("change", { bubbles: true }));
    bSel.focus();
  })()`);
  // Prepend another budget & work-type while details-label-budget is focused.
  const aaBudget = structuredClone(alphaBudget);
  aaBudget.id = "aardvark";
  aaBudget.name = "Aardvark";
  serverOverview.division.budgets.unshift(aaBudget);
  serverOverview["work-types"].unshift({ "work-type": "analysis", used: [] });
  await renewDetailsChoicesAndWait('[...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-budget"]\').options].some((o) => o.value === "aardvark")');
  const detailsSelectState = await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    return {
      budgetVal: dr.querySelector('[data-focus="details-label-budget"]').value,
      typeVal: dr.querySelector('[data-focus="details-label-type"]').value,
    };
  })()`);
  assert.deepEqual(detailsSelectState, { budgetVal: "billing", typeVal: "review" });

  // Remove Billing from choices -> details-label-budget falls back to saved budget (Storefront) with conflict notice.
  serverOverview.division.budgets = serverOverview.division.budgets.filter((b) => b.id !== "billing");
  await renewDetailsChoicesAndWait('![...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-budget"]\').options].some((o) => o.value === "billing")');
  const detailsAfterGone = await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const bSel = dr.querySelector('[data-focus="details-label-budget"]');
    return {
      budgetVal: bSel.value,
      hasBilling: [...bSel.options].some((o) => o.value === "billing"),
      hasNotice: dr.querySelector(".w-form").textContent.includes("The thread's budget changed since you saw it."),
    };
  })()`);
  assert.equal(detailsAfterGone.hasBilling, false);
  assert.equal(detailsAfterGone.budgetVal, "storefront/checkout-epic");
  assert.equal(detailsAfterGone.hasNotice, true);

  // 1e. Round 2 Rule 1 (r5091873415): disappearing temporary work-type choice falls back to saved "building", NOT None,
  // and Save does not clear the saved work-type label.
  serverOverview["work-types"].push({ "work-type": "release-prep", used: [] });
  await renewDetailsChoicesAndWait('[...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    tSel.value = "release-prep";
    tSel.dispatchEvent(new Event("change", { bubbles: true }));
    tSel.focus();
  })()`);
  serverOverview["work-types"] = serverOverview["work-types"].filter((w) => w["work-type"] !== "release-prep");
  await renewDetailsChoicesAndWait('![...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  const afterGoneType = await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    return {
      typeVal: tSel.value,
      displayedText: tSel.selectedOptions[0]?.textContent ?? null,
      hasTemp: [...tSel.options].some((o) => o.value === "release-prep"),
      hasNotice: dr.querySelector(".w-form").textContent.includes("The thread's type of work changed since you saw it."),
    };
  })()`);
  assert.deepEqual(afterGoneType, {
    typeVal: "building",
    displayedText: "Building",
    hasTemp: false,
    hasNotice: true,
  });
  // Uncheck "Move this week's use" -> Save is disabled (#35) and sends ZERO thread.label requests.
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const chk = dr.querySelector('[data-focus="details-label-whole"]');
    if (chk.checked) chk.click();
  })()`);
  assert.equal(await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-action="label-save"]\').disabled'), true, "Save must be disabled when nothing remains to save (#35)");
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-cancel"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector("form.w-form") === null');
  assert.equal(recorded.filter((r) => r.action === "thread.label").length, 0, "gone work-type fallback must never clear the saved label");

  // 1f. Round 3 Rule 2 (r5092038767) + Issue #35: last choice gone with work-types: [] BOTH with a saved value and without a saved value.
  // Case A: WITH saved "building", select "release-prep", then peer empties work-types -> [] -> restores "building", Save is disabled.
  serverOverview["work-types"] = [{ "work-type": "release-prep", used: [] }];
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-btn"]\').click()');
  await waitFor(page, '[...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    tSel.value = "release-prep";
    tSel.dispatchEvent(new Event("change", { bubbles: true }));
    const chk = dr.querySelector('[data-focus="details-label-whole"]');
    if (chk.checked) chk.click();
  })()`);
  assert.equal(await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-action="label-save"]\').disabled'), false);
  serverOverview["work-types"] = [];
  await renewDetailsChoicesAndWait('![...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  const emptyWithSaved = await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    return {
      typeVal: tSel.value,
      saveDisabled: dr.querySelector('[data-action="label-save"]').disabled,
      hasNotice: dr.querySelector(".w-form").textContent.includes("The thread's type of work changed since you saw it."),
    };
  })()`);
  assert.deepEqual(emptyWithSaved, { typeVal: "building", saveDisabled: true, hasNotice: true });
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-cancel"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector("form.w-form") === null');
  assert.equal(recorded.filter((r) => r.action === "thread.label").length, 0);

  // Case B: WITHOUT saved work type (work-type: null), select "release-prep", uncheck Move this week's use,
  // peer empties work-types -> [] -> falls back to "" (None) with notice, Save is disabled (#35),
  // and making another change re-enables Save.
  serverThread.label["work-type"] = { value: null, from: null };
  serverOverview["work-types"] = [{ "work-type": "release-prep", used: [] }];
  await page.evaluate(`window.__broamTest.mountDetails(${JSON.stringify(WS_BUILD)}, "thr-no-saved-type")`);
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-btn"]\') !== null');
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-btn"]\').click()');
  await waitFor(page, '[...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    tSel.value = "release-prep";
    tSel.dispatchEvent(new Event("change", { bubbles: true }));
    const chk = dr.querySelector('[data-focus="details-label-whole"]');
    if (chk.checked) chk.click();
  })()`);
  assert.equal(await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-action="label-save"]\').disabled'), false);
  serverOverview["work-types"] = [];
  await renewDetailsChoicesAndWait('![...window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-type"]\').options].some((o) => o.value === "release-prep")');
  const emptyWithoutSaved = await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const tSel = dr.querySelector('[data-focus="details-label-type"]');
    return {
      typeVal: tSel.value,
      displayedText: tSel.selectedOptions[0]?.textContent ?? null,
      hasReleasePrep: [...tSel.options].some((o) => o.value === "release-prep"),
      saveDisabled: dr.querySelector('[data-action="label-save"]').disabled,
      hasNotice: dr.querySelector(".w-form").textContent.includes("The thread's type of work changed since you saw it."),
    };
  })()`);
  assert.deepEqual(emptyWithoutSaved, {
    typeVal: "",
    displayedText: "None",
    hasReleasePrep: false,
    saveDisabled: true,
    hasNotice: true,
  });
  // Changing another field (budget -> aardvark) re-enables Save!
  await page.evaluate(`(() => {
    const dr = window.__broamTest.getDetailsRoot();
    const bSel = dr.querySelector('[data-focus="details-label-budget"]');
    bSel.value = "aardvark";
    bSel.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  assert.equal(await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-action="label-save"]\').disabled'), false, "changing another field must re-enable Save");
  await page.evaluate('window.__broamTest.getDetailsRoot().querySelector(\'[data-focus="details-label-cancel"]\').click()');
  await waitFor(page, 'window.__broamTest.getDetailsRoot().querySelector("form.w-form") === null');
  assert.equal(recorded.filter((r) => r.action === "thread.label").length, 0, "empty work-types response must clear gone unsaved choice and send no thread.label");
});

test("Chromium Rule 2 (r5091613391, r5091613534): pointer drag & keyboard move validate session, budget existence, and starting share", async (t) => {
  const makeForCaller = (caller, billingShare) => {
    const ov = makeOverview();
    ov.caller = caller;
    const billing = ov.division.budgets.find((b) => b.id === "billing");
    const unassigned = ov.division.budgets.find((b) => b.id === "unassigned");
    const delta = billingShare - billing.share;
    billing.share = billingShare;
    billing["share-beside-epics"] = billingShare;
    for (const bp of billing.pools) {
      bp.share = billingShare;
      bp.own.share = billingShare;
    }
    unassigned.share = Math.max(0, unassigned.share - delta);
    unassigned["share-beside-epics"] = unassigned.share;
    for (const bp of unassigned.pools) {
      bp.share = unassigned.share;
      bp.own.share = unassigned.share;
    }
    return ov;
  };

  let serverOverview = makeForCaller("alice", 15);
  let overviewCount = 0;
  const recorded = [];

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "shares.preview") {
      const div = structuredClone(serverOverview.division);
      for (const c of payload.changes) {
        if (c.target?.kind === "budget") {
          const b = div.budgets.find((x) => x.id === c.target.budget);
          if (b && c.share !== null) {
            b.share = c.share;
            b["share-beside-epics"] = c.share;
            for (const bp of b.pools) {
              bp.share = c.share;
              bp.own.share = c.share;
            }
          }
        }
      }
      return {
        result: {
          result: {
            division: div,
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 15 } })),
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
      return { result: { result: { division: structuredClone(serverOverview.division), change: "ch-share-save", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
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

  const renewAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "overview", domReadyExpr });

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\') !== null');

  // 2a. Caller change BEFORE any pointermove: pointerdown registers drag, caller switch cancels it immediately.
  const billingEdgeSel = '[data-focus="edge-budget:billing"]';
  let pos = await centerOf(page, billingEdgeSel);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  // Switch caller to bob (Billing 31%) BEFORE moving the pointer!
  serverOverview = makeForCaller("bob", 31);
  await renewAndWait();
  // Wait for Bob's second overview fetch (session reset triggers loadOverview).
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "31%"');
  // Now move pointer and release: must NOT drag Bob's bar or send shares.preview!
  await page.mouse("mouseMoved", pos.x + 120, pos.y, { buttons: 1 });
  await page.mouse("mouseReleased", pos.x + 120, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, 0, "stale pointer drag must not preview on new caller");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent'), "31%");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')'), null);

  // Reset to Bob with Billing 15% (Unassigned 20%) for peer-edit & removal tests.
  serverOverview = makeForCaller("bob", 15);
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "15%"');

  // 2b. Peer changes Billing 15% -> 10% mid-drag: drag ends at once, shows 10% + conflict sentence, release sends nothing.
  pos = await centerOf(page, billingEdgeSel);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  await page.mouse("mouseMoved", pos.x + 70, pos.y, { buttons: 1 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent !== "15%"');

  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 1;
  await renewAndWait();
  const afterPeerEdit = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    return {
      billingText: root.querySelector('[data-focus="bar-share-budget:billing"]').textContent,
      hasConflict: root.querySelector(".d-says").textContent.includes("The division of the week changed since you saw it."),
      hasSave: Boolean(root.querySelector('[data-action="save-shares"]')),
    };
  })()`);
  assert.deepEqual(afterPeerEdit, { billingText: "10%", hasConflict: true, hasSave: false });
  await page.mouse("mouseReleased", pos.x + 70, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, 0, "canceled peer-changed drag must not preview on release");

  // 2c. Unrelated change (Billing still 10%) mid-drag: drag survives and commits cleanly on release!
  pos = await centerOf(page, billingEdgeSel);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  await page.mouse("mouseMoved", pos.x + 70, pos.y, { buttons: 1 });
  serverOverview.at = "2027-03-07T10:15:00Z";
  serverOverview.division.pools[0].used = 48;
  await renewAndWait();
  await page.mouse("mouseReleased", pos.x + 70, pos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') !== null');
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, 1);
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');

  // 2d. Budget removed mid-drag: drag ends at once, Unassigned shows overview's real share (not stale drag delta), release sends nothing.
  pos = await centerOf(page, billingEdgeSel);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  await page.mouse("mouseMoved", pos.x + 80, pos.y, { buttons: 1 });

  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 2;
  serverOverview.division.budgets = serverOverview.division.budgets.filter((b) => b.id !== "billing");
  const un = serverOverview.division.budgets.find((b) => b.id === "unassigned");
  un.share = 20;
  un["share-beside-epics"] = 20;
  for (const bp of un.pools) {
    bp.share = 20;
    bp.own.share = 20;
  }
  await renewAndWait();
  const afterRemove = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    return {
      hasBillingEdge: Boolean(root.querySelector('[data-focus="edge-budget:billing"]')),
      unassignedText: root.querySelector('.d-leaf.d-un .d-num').textContent,
      hasSave: Boolean(root.querySelector('[data-action="save-shares"]')),
    };
  })()`);
  assert.deepEqual(afterRemove, { hasBillingEdge: false, unassignedText: "20%", hasSave: false });
  await page.mouse("mouseReleased", pos.x + 80, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, 1, "removed-budget drag must not preview on release");

  // 2e. Keyboard share move: survives unrelated change, ends with peer value + conflict on peer share change, ends cleanly on removal.
  serverOverview = makeForCaller("bob", 15);
  serverOverview.division.revision += 3;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') !== null');
  // Unrelated change -> keyboard move draft survives.
  serverOverview.at = "2027-03-07T10:16:00Z";
  await renewAndWait();
  assert.ok(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') !== null'));
  // Peer changes Billing 15% -> 11% -> keyboard move ends at once, shows 11% + conflict sentence, no draft.
  serverOverview = makeForCaller("bob", 11);
  serverOverview.division.revision += 4;
  await renewAndWait();
  const afterKeyPeer = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    return {
      billingText: root.querySelector('[data-focus="bar-share-budget:billing"]').textContent,
      hasConflict: root.querySelector(".d-says").textContent.includes("The division of the week changed since you saw it."),
      hasSave: Boolean(root.querySelector('[data-action="save-shares"]')),
    };
  })()`);
  assert.deepEqual(afterKeyPeer, { billingText: "11%", hasConflict: true, hasSave: false });

  // 2f. Round 2 Rule 2 (r5091873606): peer edit to Billing keeps unrelated pending keyboard edit on Checkout,
  // rebases Checkout onto the new division, re-previews ONLY Checkout, and lets Save commit Checkout.
  serverOverview = makeForCaller("bob", 15);
  serverOverview.division.revision += 5;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "15%"');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:storefront/checkout-epic"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false');

  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "16%"');

  const bothPreview = [...recorded].reverse().find((r) => r.action === "shares.preview");
  assert.equal(bothPreview.payload.changes.length, 2, "preview must hold both Checkout and Billing pending edits");

  const previewsBeforePeerBilling = recorded.filter((r) => r.action === "shares.preview").length;
  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 6;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "10%"');

  const survivingCheck = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    return {
      billingText: root.querySelector('[data-focus="bar-share-budget:billing"]').textContent,
      checkoutText: root.querySelector('[data-focus="bar-share-budget:storefront/checkout-epic"]').textContent,
      hasConflict: root.querySelector(".d-says").textContent.includes("The division of the week changed since you saw it."),
      saveEnabled: root.querySelector('[data-action="save-shares"]')?.disabled === false,
    };
  })()`);
  assert.deepEqual(survivingCheck, {
    billingText: "10%",
    checkoutText: "41%",
    hasConflict: true,
    saveEnabled: true,
  });
  const afterPreviews = recorded.filter((r) => r.action === "shares.preview").slice(previewsBeforePeerBilling);
  assert.ok(afterPreviews.length >= 1, "surviving Checkout edit must be re-previewed on the new division");
  assert.deepEqual(
    afterPreviews.at(-1).payload.changes.map((c) => c.target),
    [{ kind: "budget", budget: "storefront/checkout-epic" }],
    "re-preview must contain ONLY the surviving Checkout edit",
  );
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');
  const shareSave = recorded.find((r) => r.action === "shares.save");
  assert.deepEqual(
    shareSave.payload.changes.map((c) => c.target),
    [{ kind: "budget", budget: "storefront/checkout-epic" }],
    "Save must send ONLY Checkout's surviving edit",
  );

  // 2g. Round 2 Rule 3 (r5091873757): auto-repeats of a held key whose gesture ended do nothing until keyup and a fresh press.
  serverOverview = makeForCaller("bob", 15);
  serverOverview.division.revision += 7;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "15%"');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  // Hold ArrowRight down WITHOUT keyUp.
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: false, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false');

  // Peer changes Billing 15% -> 10% and renews while ArrowRight stays held.
  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 8;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "10%" && window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');

  // Deliver two auto-repeats of the same held ArrowRight BEFORE keyUp -> must do NOTHING!
  const previewsBeforeRepeats = recorded.filter((r) => r.action === "shares.preview").length;
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: true, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: true, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBeforeRepeats, "auto-repeats of a canceled held key must not preview");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent'), "10%");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')'), null);

  // Release ArrowRight, then press anew -> fresh press moves 10% -> 11% and previews cleanly!
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: false, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false && window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "11%"');
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBeforeRepeats + 1, "fresh press after keyup must start a new edit");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');

  // 2h. Round 3 Rule 1 (r5092039232): first press begins a gesture even when clamped at ceiling or zero,
  // and a repeat belongs only to the gesture of that very key (Right held while Left is pressed anew).
  // Case A: Clamped at ceiling (Billing share === most === 15%).
  serverOverview = makeForCaller("bob", 15);
  serverOverview.division.revision += 9;
  const billingAtMax = serverOverview.division.budgets.find((b) => b.id === "billing");
  billingAtMax.most = 15;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\')?.getAttribute("aria-valuemax") === "15"');
  const previewsBeforeCeil = recorded.filter((r) => r.action === "shares.preview").length;
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: false, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  // Clamped: sends nothing yet, but gesture IS registered with startShare=15, key=ArrowRight!
  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 10;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "10%"');
  // Auto-repeat of clamped ArrowRight must do nothing!
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: true, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBeforeCeil, "repeat of ceiling-clamped Right after peer edit must do nothing");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent'), "10%");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')'), null);
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });

  // Case B: Clamped at zero (Billing share === least === 0%).
  serverOverview = makeForCaller("bob", 0);
  serverOverview.division.revision += 11;
  const billingAtZero = serverOverview.division.budgets.find((b) => b.id === "billing");
  billingAtZero.least = 0;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\')?.getAttribute("aria-valuenow") === "0"');
  const previewsBeforeZero = recorded.filter((r) => r.action === "shares.preview").length;
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowLeft", code: "ArrowLeft", autoRepeat: false, windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 12;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "10%"');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowLeft", code: "ArrowLeft", autoRepeat: true, windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBeforeZero, "repeat of zero-clamped Left after peer edit must do nothing");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent'), "10%");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')'), null);
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });

  // Case C: Right held, peer cancels Right (15% -> 10%), then Left is pressed anew (10% -> 9%) while Right is still held
  // and delivers an old Right repeat -> old Right repeat must do nothing; Left draft stays 9%!
  serverOverview = makeForCaller("bob", 15);
  serverOverview.division.revision += 13;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "15%"');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edge-budget:billing"]\').focus()');
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: false, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "16%"');
  serverOverview = makeForCaller("bob", 10);
  serverOverview.division.revision += 14;
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "10%" && window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\') === null');
  // Press Left anew while Right is still held -> moves 10% -> 9%!
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowLeft", code: "ArrowLeft", autoRepeat: false, windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\')?.textContent === "9%"');
  const previewsAfterLeft = recorded.filter((r) => r.action === "shares.preview").length;
  // Old Right repeat arrives while Left gesture is active -> must be ignored!
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", autoRepeat: true, windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsAfterLeft, "old Right repeat must not leak through an active Left gesture");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').textContent'), "9%");
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, nativeVirtualKeyCode: 37 });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
});

test("Chromium Rule 3 (r5091613717): renderFirstRun repro + full state-walk DOM-stability test across two identical renewals", async (t) => {
  let mode = "first-unjoined";
  let overviewCount = 0;
  const recorded = [];
  let previewMode = "ok";

  const makeRichActiveOverview = () => {
    const ov = makeOverview();
    ov["xolotl-silent-since"] = "2027-03-07T08:40:00Z";
    ov["accounts-left-out"] = [{ provider: { id: "claude", name: "Claude" }, accounts: 2 }];
    ov.planned = [
      {
        owner: "storefront/mobile-epic",
        name: "Mobile epic",
        estimate: { "offers-share": 12, pools: [{ pool: "claude/7d", estimated: 12, needs: 14 }] },
      },
    ];
    ov.workspaces[0]["coding-agents"] = [
      { "provider-instance": "claude-1", provider: "claude", name: "Claude", state: "not-asking", "turns-without-asking": 3, since: "2027-03-07T09:10:00Z" },
    ];
    ov.unjoined = [{ "client-id": "cli-unjoined-1", used: [{ pool: "claude/7d", used: 1.4 }] }];
    ov.division["other-windows"] = [{ name: "Monthly token window", used: 12, "resets-at": "2027-04-01T00:00:00Z" }];
    ov.resets = [{ count: 1, provider: { id: "codex", name: "Codex" }, "expires-at": "2027-03-14T00:00:00Z", "claim-by": "2027-03-08T14:00:00Z", because: "runs-out", pool: "codex/7d" }];
    ov.overrides = [
      {
        id: "ov-1",
        by: "Ada",
        title: "Investigate retry loop",
        budget: { id: "billing", name: "Billing" },
        amount: 5,
        state: "open",
        at: "2027-03-07T09:00:00Z",
        pools: [{ pool: { id: "claude/7d", name: "Claude" }, used: 1.2 }],
      },
    ];
    ov.ready = [
      { id: "r-billing", name: "Billing", item: { kind: "owner", owner: "billing" }, providers: [{ id: "claude", name: "Claude" }], state: "next" },
      { id: "r-storefront", name: "Storefront", item: { kind: "owner", owner: "storefront" }, providers: [{ id: "codex", name: "Codex" }], state: "released", release: { pool: "codex/7d", at: "2027-03-07T09:00:00Z", used: 1, amount: 5 } },
    ];
    ov.workflows = [{ workspace: { id: WS_BUILD, name: "Build" }, workflow: "nightly-sync" }];
    return ov;
  };

  let activeOverview = makeRichActiveOverview();
  let firstRunJoined = makeFirstRunOverview({ joined: true });
  let firstRunUnjoined = makeFirstRunOverview({ joined: false });

  const harness = await startHarness(
    async ({ action, payload }) => {
      recorded.push({ action, payload: structuredClone(payload) });
      if (action === "overview") {
        overviewCount += 1;
        if (mode === "denied") throw Object.assign(new Error("Broam is not connected."), { code: "not_configured" });
        if (mode === "unauthenticated") return { result: { refused: { code: "unauthenticated", message: "Sign in again." } } };
        if (mode === "refused") return { result: { refused: { code: "forbidden", message: "Access denied." } } };
        if (mode === "unreachable") throw Object.assign(new Error("ECONNREFUSED"), { code: "connection_failed" });
        if (mode === "first-unjoined") return { result: { result: structuredClone(firstRunUnjoined) } };
        if (mode === "first-joined") return { result: { result: structuredClone(firstRunJoined) } };
        return { result: { result: structuredClone(activeOverview) } };
      }
      if (action === "workspace.hold") {
        const ws = firstRunJoined.workspaces.find((w) => w.id === payload.workspace);
        if (ws) ws.held = payload.held;
        return { result: { result: { workspace: ws ?? { id: payload.workspace, held: payload.held }, change: "ch-hold-1", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
      }
      if (action === "lending.save") {
        if (mode === "open-press-drop") throw Object.assign(new Error("network drop"), { code: "connection_failed" });
        return { result: { result: { division: structuredClone(activeOverview.division), change: `ch-lends-${recorded.length}`, "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
      }
      if (action === "budget.preview") {
        if (previewMode === "error") throw Object.assign(new Error("Broam can't be reached."), { code: "connection_failed" });
        if (previewMode === "refusal") {
          return { result: { refused: { code: "over-limit", message: "Share exceeds available room.", limit: { target: { kind: "budget", budget: "new" }, pool: null, share: 10 } } } };
        }
        return {
          result: {
            result: {
              division: structuredClone(mode === "first-joined" ? firstRunJoined.division : activeOverview.division),
              budget: typeof payload.budget === "string" ? payload.budget : "new",
              changes: [{ target: { kind: "budget", budget: "new" }, pool: null, from: null, to: payload.share ?? 10, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 10 } }],
              notes: [],
              opens: [],
              closes: [],
              covers: [],
              offers: previewMode === "offer" ? [{ pool: "claude/7d", share: 18 }] : [],
            },
          },
        };
      }
      if (action === "shares.preview") {
        return {
          result: {
            result: {
              division: structuredClone(activeOverview.division),
              budget: null,
              changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 14 } })),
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
    },
    { features: { "ready-work": false, promotions: false } },
  );

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  const renewAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "overview", domReadyExpr });

  const assertAllElementsStableAcrossTwoRenewals = async (stateLabel) => {
    await page.evaluate("window.__domSnap = [...window.__broamTest.getRoot().querySelectorAll('*')]");
    await renewAndWait();
    await renewAndWait();
    const diff = await page.evaluate(`(() => {
      const before = window.__domSnap;
      const after = [...window.__broamTest.getRoot().querySelectorAll('*')];
      const bad = [];
      for (let i = 0; i < before.length; i += 1) {
        const el = before[i];
        if (!el.isConnected || after[i] !== el) {
          bad.push({
            index: i,
            tag: el.tagName,
            cls: el.className && typeof el.className === "string" ? el.className : "",
            focus: el.dataset?.focus ?? null,
            connected: el.isConnected,
            afterTag: after[i]?.tagName ?? null,
          });
          if (bad.length >= 8) break;
        }
      }
      return { beforeLen: before.length, afterLen: after.length, bad };
    })()`);
    assert.deepEqual(
      diff.bad,
      [],
      `state "${stateLabel}": every element must stay the exact same connected DOM node across two identical renewals (before=${diff.beforeLen}, after=${diff.afterLen}, mismatches=${JSON.stringify(diff.bad)})`,
    );
    assert.equal(diff.beforeLen, diff.afterLen, `state "${stateLabel}": element count must stay equal`);
  };

  // State 1: first-run unjoined
  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".b-first") !== null');
  await assertAllElementsStableAcrossTwoRenewals("first-run-unjoined");

  // State 2: first-run joined + exact PR #34 reproduction (split press on Hold to budgets + zero blur in first-budget form!)
  mode = "first-joined";
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="ws-hold"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("first-run-joined");

  // Exact split press on Hold to budgets in renderFirstRun!
  const holdPos = await centerOf(page, '[data-action="ws-hold"]');
  await page.evaluate(`(() => {
    const r = window.__broamTest.getRoot();
    window.__firstWrap = r.querySelector(".b-first");
    window.__holdBtn = r.querySelector('[data-action="ws-hold"]');
  })()`);
  await page.mouse("mouseMoved", holdPos.x, holdPos.y, { buttons: 0 });
  await page.mouse("mousePressed", holdPos.x, holdPos.y, { buttons: 1 });
  await renewAndWait();
  const sameFirstRun = await page.evaluate(`(() => {
    const r = window.__broamTest.getRoot();
    return r.querySelector(".b-first") === window.__firstWrap && r.querySelector('[data-action="ws-hold"]') === window.__holdBtn;
  })()`);
  assert.equal(sameFirstRun, true, ".b-first wrapper and Hold to budgets button must stay identical across renewal");
  await page.mouse("mouseReleased", holdPos.x, holdPos.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="ws-hold"]\')?.textContent === "Only measure"');
  assert.equal(recorded.filter((r) => r.action === "workspace.hold").length, 1);

  // Exact first-budget form blur check in renderFirstRun!
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-budget-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="af-name"]\') !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="af-name"]');
    window.__blurCount = 0;
    inp.addEventListener("blur", () => { window.__blurCount += 1; });
    inp.focus();
  })()`);
  await assertAllElementsStableAcrossTwoRenewals("first-run-add-budget-form");
  assert.equal(await page.evaluate("window.__blurCount"), 0, "focused first-budget Name input must never blur across renewals");

  // State 3: active desktop (with held, resets, overrides, people, environments + not-asking repair + unjoined, models, other-windows, accounts-left-out, xolotl-silent, planned, ready-work, promotions)
  mode = "active";
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#budgets-list, .b-table") !== null');
  await assertAllElementsStableAcrossTwoRenewals("active-desktop-full");

  // State 4: expanded budget detail (epic course + lending switch + held list)
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-storefront/checkout-epic"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".b-course") !== null');
  await assertAllElementsStableAcrossTwoRenewals("expanded-epic-course");

  // State 5: edit budget form
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="edit-btn-storefront/checkout-epic"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-detail") !== null');
  await waitFor(page, '!window.__broamTest.getRoot().querySelector("form.b-detail").textContent.includes("Checking…")');
  await assertAllElementsStableAcrossTwoRenewals("edit-budget-form");
  await page.evaluate('window.__broamTest.getRoot().querySelector("form.b-detail .b-ghost").click()');

  // State 6: expanded unassigned loose projects
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-unassigned"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".b-loose") !== null');
  await assertAllElementsStableAcrossTwoRenewals("expanded-unassigned");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-unassigned"]\').click()');

  // State 7: Add budget form with offer, refusal, and preview error
  previewMode = "offer";
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-budget-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="af-share"]\') !== null');
  await page.evaluate(`(() => {
    const sh = window.__broamTest.getRoot().querySelector('[data-focus="af-share"]');
    sh.value = "12";
    sh.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#af-says").textContent.includes("To keep open on")');
  await assertAllElementsStableAcrossTwoRenewals("add-budget-offer");

  previewMode = "refusal";
  await page.evaluate(`(() => {
    const sh = window.__broamTest.getRoot().querySelector('[data-focus="af-share"]');
    sh.value = "90";
    sh.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#af-says").textContent.includes("Share exceeds available room.")');
  await assertAllElementsStableAcrossTwoRenewals("add-budget-refusal");

  previewMode = "error";
  await page.evaluate(`(() => {
    const sh = window.__broamTest.getRoot().querySelector('[data-focus="af-share"]');
    sh.value = "15";
    sh.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="retry-add-preview-btn"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("add-budget-preview-error");
  previewMode = "ok";
  await page.evaluate('window.__broamTest.getRoot().querySelector("form.b-place footer .b-ghost").click()');

  // State 8: Bar share typing + says, row/cell share typing + says
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="bar-share-budget:billing-input"]\') !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "17";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="save-shares"]\')?.disabled === false');
  await assertAllElementsStableAcrossTwoRenewals("bar-share-typing");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');

  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cell-budget:billing-claude/7d"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cell-share-budget:billing-claude/7d-input"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("cell-share-typing");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cancel-shares-btn"]\').click()');

  // State 9: Limits add form & edit form
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-limit-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-type-select"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("limits-add-form");
  await page.evaluate('window.__broamTest.getRoot().querySelector(".b-new-limit .b-ghost").click()');

  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="cap-cell-dependency-updates-claude/7d"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="cap-input-dependency-updates-claude/7d"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("limits-edit-cell");
  await page.evaluate('window.__broamTest.getRoot().querySelector("#limits .b-ghost").click()');

  // State 10: Ready work form + Promotion form
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-ready-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="ready-select"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("ready-form");
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="promo-btn-claude/7d"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="promo-factor-claude/7d"]\') !== null');
  await assertAllElementsStableAcrossTwoRenewals("promo-form");

  // State 11: Toasts + expanded Undo stack (trigger 2 lending saves)
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-billing"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="lends"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="lends"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="toast-undo"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="twist-storefront"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="storefront"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="storefront"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="toast-undo-more"]\') !== null');
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="toast-undo-more"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#b-undo-more") !== null');
  await assertAllElementsStableAcrossTwoRenewals("toasts-expanded-undo");

  // State 12: Active phone width (390px)
  await page.setViewport(390, 900);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("#budgets-list") !== null');
  await assertAllElementsStableAcrossTwoRenewals("active-phone");
  await page.setViewport(1280, 900);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".b-table") !== null');

  // State 13: Standalone open press + unreachable with open press
  mode = "open-press-drop";
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="lends"][data-budget-id="storefront"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-action="retry-press"]\') !== null');
  mode = "active";
  await assertAllElementsStableAcrossTwoRenewals("open-press-standalone");

  mode = "unreachable";
  await renewAndWait();
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Broam can’t be reached.")');
  await assertAllElementsStableAcrossTwoRenewals("unreachable-with-open-press");

  // State 14: Denied, unauthenticated, refused transport banners (remount clean so no cached overview)
  for (const transportMode of ["denied", "unauthenticated", "refused"]) {
    mode = transportMode;
    await page.evaluate('window.__broamTest.remountPage({ "ready-work": false, promotions: false })');
    await waitFor(page, 'window.__broamTest.getRoot().querySelector(".b-alert") !== null');
    await assertAllElementsStableAcrossTwoRenewals(`transport-${transportMode}`);
  }
});

test("Chromium Rule 4 (r5091613882): moveBefore keeps focus and a held Space press across row reorder", async (t) => {
  const serverOverview = makeOverview();
  serverOverview.workspaces = [
    { id: WS_BUILD, name: "Build", address: "https://build.example", held: false, "client-ids": ["k1"], "unreachable-since": null, "coding-agents": [], projects: [] },
    { id: WS_DOCS, name: "Docs", address: "https://docs.example", held: false, "client-ids": ["k2"], "unreachable-since": null, "coding-agents": [], projects: [] },
  ];
  let overviewCount = 0;
  const recorded = [];

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      overviewCount += 1;
      return { result: { result: structuredClone(serverOverview) } };
    }
    if (action === "workspace.hold") {
      const ws = serverOverview.workspaces.find((w) => w.id === payload.workspace);
      if (ws) ws.held = payload.held;
      return { result: { result: { workspace: ws, change: "ch-movebefore", "undo-until": new Date(Date.now() + 60_000).toISOString() } } };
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

  const renewAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "overview", domReadyExpr });

  const renewDetailsChoicesAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "threads", domReadyExpr });

  await page.goto(harness.url);
  const docsBtnSel = `[data-action="ws-hold"][data-workspace-id="${WS_DOCS}"]`;
  await waitFor(page, `window.__broamTest.getRoot().querySelector(${JSON.stringify(docsBtnSel)}) !== null`);
  assert.equal(await page.evaluate('typeof Element.prototype.moveBefore === "function"'), true, "Chromium test browser must support moveBefore");

  // Focus Docs's Hold to budgets button (2nd row) and hold Space down.
  await page.evaluate(`(() => {
    const btn = window.__broamTest.getRoot().querySelector(${JSON.stringify(docsBtnSel)});
    window.__docsBtn = btn;
    window.__blurCount = 0;
    btn.addEventListener("blur", () => { window.__blurCount += 1; });
    btn.focus();
  })()`);
  await page.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });

  // Reorder workspaces so Docs moves to 1st row while Space is held!
  serverOverview.workspaces = [serverOverview.workspaces[1], serverOverview.workspaces[0]];
  await renewAndWait();

  const midCheck = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const firstRowId = root.querySelector(".b-envs > li")?.id ?? null;
    const btn = root.querySelector(${JSON.stringify(docsBtnSel)});
    return {
      firstRowId,
      sameButton: btn === window.__docsBtn,
      stillFocused: root.activeElement === btn,
      blurCount: window.__blurCount,
    };
  })()`);
  assert.deepEqual(midCheck, {
    firstRowId: `env-${WS_DOCS}`,
    sameButton: true,
    stillFocused: true,
    blurCount: 0,
  });

  // Release Space -> must fire workspace.hold for Docs!
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await waitFor(page, `window.__broamTest.getRoot().querySelector(${JSON.stringify(docsBtnSel)})?.textContent === "Only measure"`);
  const holdCalls = recorded.filter((r) => r.action === "workspace.hold");
  assert.equal(holdCalls.length, 1);
  assert.equal(holdCalls[0].payload.workspace, WS_DOCS);
  assert.equal(holdCalls[0].payload.held, true);
});

test("Chromium Rule 5 (r5091614047): adjacent Ready work arrows get distinct elements and honor row + direction identity", async (t) => {
  const serverOverview = makeOverview();
  serverOverview.ready = [
    { id: "r-billing", name: "Billing", item: { kind: "owner", owner: "billing" }, providers: [{ id: "claude", name: "Claude" }], state: "next" },
    { id: "r-storefront", name: "Storefront", item: { kind: "owner", owner: "storefront" }, providers: [{ id: "codex", name: "Codex" }], state: "next" },
  ];
  let overviewCount = 0;
  const recorded = [];

  const harness = await startHarness(
    async ({ action, payload }) => {
      recorded.push({ action, payload: structuredClone(payload) });
      if (action === "overview") {
        overviewCount += 1;
        return { result: { result: structuredClone(serverOverview) } };
      }
      if (action === "ready.order") {
        const byId = new Map(serverOverview.ready.map((r) => [r.id, r]));
        serverOverview.ready = payload.items.map((id) => byId.get(id)).filter(Boolean);
        return { result: { result: { ready: structuredClone(serverOverview.ready) } } };
      }
      return { result: { refused: { code: "invalid-call", message: action } } };
    },
    { features: { "ready-work": false, promotions: false } },
  );

  const browser = await launchBrowser();
  const page = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    await page.close();
    await browser.close();
    await harness.close();
  });

  const renewAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "overview", domReadyExpr });

  const renewDetailsChoicesAndWait = (domReadyExpr = null) => renewAndWaitOn(page, { action: "threads", domReadyExpr });

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().querySelectorAll(".b-ready > li").length === 2');

  const arrowCheck = await page.evaluate(`(() => {
    const rows = [...window.__broamTest.getRoot().querySelectorAll(".b-ready > li")];
    const row1Btns = [...rows[0].querySelectorAll('[data-action="ready-order"]')];
    const row2Btns = [...rows[1].querySelectorAll('[data-action="ready-order"]')];
    return {
      row1Count: row1Btns.length,
      row1Dirs: row1Btns.map((b) => [b.dataset.dir, b.disabled]),
      row2Count: row2Btns.length,
      row2Dirs: row2Btns.map((b) => [b.dataset.dir, b.disabled]),
      distinctAdjacent: row1Btns[1] !== row2Btns[0],
    };
  })()`);
  assert.deepEqual(arrowCheck, {
    row1Count: 2,
    row1Dirs: [["up", true], ["down", false]],
    row2Count: 2,
    row2Dirs: [["up", false], ["down", true]],
    distinctAdjacent: true,
  });

  // Split press on Billing's Down arrow across changed meaning (third item inserted -> outgoing order changes) sends nothing!
  const downSel = '[data-action="ready-order"][data-ready-id="r-billing"][data-dir="down"]';
  const pos = await centerOf(page, downSel);
  await page.evaluate(`window.__savedDown = window.__broamTest.getRoot().querySelector(${JSON.stringify(downSel)})`);
  await page.mouse("mouseMoved", pos.x, pos.y, { buttons: 0 });
  await page.mouse("mousePressed", pos.x, pos.y, { buttons: 1 });
  serverOverview.ready.push({ id: "r-third", name: "Checkout", item: { kind: "owner", owner: "storefront/checkout-epic" }, providers: [], state: "next" });
  await renewAndWait();
  assert.equal(await page.evaluate(`window.__savedDown !== window.__broamTest.getRoot().querySelector(${JSON.stringify(downSel)})`), true);
  await page.mouse("mouseReleased", pos.x, pos.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(recorded.filter((r) => r.action === "ready.order").length, 0);

  // Clicking Billing's Down arrow now sends the exact current order.
  await page.evaluate(`window.__broamTest.getRoot().querySelector(${JSON.stringify(downSel)}).click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelectorAll(".b-ready > li")[0].textContent.includes("Storefront")');
  const orderCalls = recorded.filter((r) => r.action === "ready.order");
  assert.equal(orderCalls.length, 1);
  assert.deepEqual(orderCalls[0].payload.items, ["r-storefront", "r-billing", "r-third"]);

  // Round 3 Rule 2 on Ready work: when the last candidate disappears while Add work form is open,
  // ready-select becomes empty ("") with conflict message and Add button is disabled.
  serverOverview.ready = serverOverview.ready.filter((r) => r.id !== "r-third");
  serverOverview.workflows = [];
  await renewAndWait();
  await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-focus="add-ready-btn"]\').click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(\'[data-focus="ready-select"]\') !== null');
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector(\'[data-action="ready-add"]\').disabled'), false);
  // Peer adds the last remaining candidate ("storefront/checkout-epic") -> candidates becomes [].
  serverOverview.ready.push({ id: "r-third", name: "Checkout", item: { kind: "owner", owner: "storefront/checkout-epic" }, providers: [], state: "next" });
  await renewAndWait();
  const readyEmptyState = await page.evaluate(`(() => {
    const root = window.__broamTest.getRoot();
    const sel = root.querySelector('[data-focus="ready-select"]');
    return {
      value: sel.value,
      optionCount: sel.options.length,
      addDisabled: root.querySelector('[data-action="ready-add"]').disabled,
      hasConflict: root.querySelector("#ready").textContent.includes("The division of the week changed since you saw it."),
    };
  })()`);
  assert.deepEqual(readyEmptyState, {
    value: "",
    optionCount: 0,
    addDisabled: true,
    hasConflict: true,
  });
});

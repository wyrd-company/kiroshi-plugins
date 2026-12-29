// Real Chromium browser tests exercising the built `src/frontend.mjs` bundle and `src/backend.mjs`
// inside a plain page with T3 Code's light/dark theme variables.
// Covers: changing a share (dragging + typing + keyboard), a refused share, a lost answer with
// same change-id retry, keyboard/focus, and desktop + phone layout without horizontal overflow.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";

import { launchBrowser } from "./cdp.mjs";
import { createBackendCallOperation, makeOverview } from "./fixtures.mjs";

const FRONTEND_SOURCE = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");

const HOST_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broam Plugin Browser Test</title>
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
    h1 { font-size: 18px; font-weight: 600; margin: 0 0 8px; line-height: 28px; }
  </style>
</head>
<body>
  <main>
    <h1>Budget</h1>
    <input id="outside-host-input" type="text" aria-label="Outside plugin input" />
    <div id="mount" style="display: contents"></div>
  </main>
  <script type="module">
    import plugin from "/frontend.mjs";
    const openedThreads = [];
    let currentSettings = Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } });
    const settingsListeners = new Set();
    const host = {
      getSettings: () => currentSettings,
      onSettingsChange: (fn) => {
        settingsListeners.add(fn);
        return () => settingsListeners.delete(fn);
      },
      openThread: (ref) => openedThreads.push(ref),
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
    const pageContrib = plugin.contributions.find((c) => c.point === "sidebar-page");
    const mount = () => {
      const ac = new AbortController();
      let live = true;
      const parent = document.querySelector("main");
      let el = document.getElementById("mount");
      if (el) el.remove();
      el = document.createElement("div");
      el.id = "mount";
      el.style.display = "contents";
      parent.append(el);
      // Matches Kiroshi 0.6.0 lifecycle.ts guardedHost: disposed views return null settings and cancel calls.
      const guardedHost = Object.freeze({
        ...host,
        getSettings: () => (live ? host.getSettings() : null),
        onSettingsChange: (fn) => {
          if (!live) return () => {};
          const stop = host.onSettingsChange((next) => {
            if (live) fn(next);
          });
          ac.signal.addEventListener("abort", stop, { once: true });
          return stop;
        },
        callOperation: (operation, options = {}) => {
          if (!live) return Promise.reject(Object.assign(new Error("The contribution is no longer active."), { code: "cancelled" }));
          const combined = options.signal ? AbortSignal.any([ac.signal, options.signal]) : ac.signal;
          return host.callOperation(operation, { ...options, signal: combined });
        },
      });
      const instance = pageContrib.mount({ element: el, scope: { location: { path: "", search: {} } }, signal: ac.signal, host: guardedHost });
      window.__broamTest = {
        plugin,
        el,
        instance,
        ac,
        openedThreads,
        getRoot: () => el.shadowRoot,
        setSettings: (next, notify = false) => {
          currentSettings = next;
          if (notify) {
            for (const fn of [...settingsListeners]) fn(next);
          }
        },
        signOut: () => {
          currentSettings = null;
          for (const fn of [...settingsListeners]) fn(null);
          live = false;
          ac.abort();
          instance.dispose();
        },
        remount: () => {
          live = false;
          ac.abort();
          instance.dispose();
          return mount();
        },
      };
      return window.__broamTest;
    };
    mount();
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

const waitFor = async (page, fnExpr, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await page.evaluate(fnExpr);
    if (ok) return ok;
    await new Promise((r) => setTimeout(r, 40));
  }
  const text = await page.evaluate("window.__broamTest.getRoot().textContent");
  throw new Error(`Timed out waiting for condition: ${fnExpr}\nText was: ${text.slice(0, 400)}`);
};

test("Chromium browser test: drag share, refused share with limit recovery, lost answer retry with same change-id, and responsive phone layout", async (t) => {
  let overview = makeOverview();
  const recorded = [];
  let dropFirstSave = false;
  const appliedIds = new Map();

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload });
    if (action === "overview") return { result: { result: overview } };

    if (action === "shares.preview") {
      const [ch] = payload.changes;
      if (ch.target.kind === "budget" && ch.target.budget === "storefront/checkout-epic" && ch.share > 55) {
        return {
          result: {
            refused: {
              code: "share-too-large",
              message: "At most 55%: Storefront has 55%.",
              limit: { target: ch.target, pool: ch.pool, share: 55 },
            },
          },
        };
      }
      const next = structuredClone(overview.division);
      const b = next.budgets.find((x) => x.id === ch.target.budget);
      const from = b.share;
      b.share = ch.share;
      if (b.product) {
        const parent = next.budgets.find((x) => x.id === b.product);
        parent["share-beside-epics"] = Math.max(0, parent.share - ch.share);
      }
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: [
              {
                target: ch.target,
                pool: ch.pool,
                from,
                to: ch.share,
                left: { budget: { id: "storefront", name: "Storefront" }, share: Math.max(0, 55 - ch.share) },
              },
            ],
            notes: [],
            opens: [{ target: ch.target, pool: "claude/7d", until: null }],
            closes: [],
            offers: [],
          },
        },
      };
    }

    if (action === "shares.save") {
      const id = payload["change-id"];
      if (!appliedIds.has(id)) {
        const [ch] = payload.changes;
        const b = overview.division.budgets.find((x) => x.id === ch.target.budget);
        b.share = ch.share;
        const parent = overview.division.budgets.find((x) => x.id === b.product);
        if (parent) parent["share-beside-epics"] = Math.max(0, parent.share - ch.share);
        appliedIds.set(id, { "undo-until": "2099-03-07T10:10:00Z" });
      }
      if (dropFirstSave) {
        dropFirstSave = false;
        return { error: { code: "timeout", message: "The invocation deadline has passed." } };
      }
      return { result: { result: appliedIds.get(id) } };
    }

    if (action === "change.undo") {
      overview = makeOverview();
      return { result: { result: { "undo-until": null } } };
    }

    return { result: { refused: { code: "invalid-call", message: `Unsupported ${action}` } } };
  });
  let browser = null;
  let page = null;
  t.after(async () => {
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });

  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // 1. Drag Checkout's edge in the week bar -> shares.preview fires on pointerup (not during move).
  const previewsBeforeDrag = recorded.filter((r) => r.action === "shares.preview").length;
  const edgeRect = await page.evaluate(`(() => {
    const r = window.__broamTest.getRoot().querySelector('[data-focus="edge-budget:storefront/checkout-epic"]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await page.mouse("mouseMoved", edgeRect.x, edgeRect.y, { buttons: 0 });
  await page.mouse("mousePressed", edgeRect.x, edgeRect.y, { buttons: 1 });
  await page.mouse("mouseMoved", edgeRect.x + 40, edgeRect.y, { buttons: 1 });
  await page.mouse("mouseMoved", edgeRect.x + 80, edgeRect.y, { buttons: 1 });
  const previewsMidDrag = recorded.filter((r) => r.action === "shares.preview").length;
  assert.equal(previewsMidDrag, previewsBeforeDrag, "no shares.preview during active drag");

  await page.mouse("mouseReleased", edgeRect.x + 80, edgeRect.y, { buttons: 0 });
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Opens on Claude.")');
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBeforeDrag + 1);

  // Save the dragged share and verify toast + Undo.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="save-shares"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  assert.equal(appliedIds.size, 1);

  // Undo it back to 40% and wait for the follow-up overview to land before opening the next draft.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="toast-undo"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Undone.")');
  await waitFor(
    page,
    'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:storefront/checkout-epic\\"]")?.textContent.trim() === "40%"',
  );

  // 2. Refused share by typing 60% -> shows Broam's refusal and "Use 55%".
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:storefront/checkout-epic"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:storefront/checkout-epic-input\\"]") !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:storefront/checkout-epic-input"]');
    inp.value = "60";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("At most 55%: Storefront has 55%.")');

  // Click "Use 55%" to recover.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="use-limit-btn"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("0% left in Storefront.")');

  // 3. Lost answer on Save: first answer times out, plugin retries with exact same change-id!
  dropFirstSave = true;
  const saveCountBefore = recorded.filter((r) => r.action === "shares.save").length;
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="save-shares"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');

  const newSaves = recorded.filter((r) => r.action === "shares.save").slice(saveCountBefore);
  assert.equal(newSaves.length, 2, "must retry once after lost answer");
  assert.equal(newSaves[0].payload["change-id"], newSaves[1].payload["change-id"], "retry must reuse the exact same change-id");
  assert.equal(appliedIds.size, 2, "Broam applies the lost-answer save once, never twice");

  // 4. Keyboard slider adjustment and accessible names.
  const sliderMeta = await page.evaluate(`(() => {
    const el = window.__broamTest.getRoot().querySelector('[data-focus="edge-budget:storefront/checkout-epic"]');
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    return { role: el.getAttribute("role"), label: el.getAttribute("aria-label"), min: el.getAttribute("aria-valuemin"), max: el.getAttribute("aria-valuemax") };
  })()`);
  assert.equal(sliderMeta.role, "slider");
  assert.match(sliderMeta.label, /Checkout/u);
  assert.equal(sliderMeta.min, "0");
  assert.equal(sliderMeta.max, "55");
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"cancel-shares-btn\\"]") !== null');
  // Cancel restores saved state cleanly.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="cancel-shares-btn"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"cancel-shares-btn\\"]") === null');

  // 5. Verify zero horizontal overflow on desktop and phone widths (and card layout on phone).
  const desktopOverflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
  assert.equal(desktopOverflow, false, "no horizontal scroll on desktop");

  await page.setViewport(390, 844);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".c-rows") !== null');
  const phoneOverflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
  assert.equal(phoneOverflow, false, "no horizontal scroll on phone");
  const isVerticalBar = await page.evaluate('window.__broamTest.getRoot().querySelector(".d-bar.d-tall") !== null');
  assert.equal(isVerticalBar, true, "division bar switches to vertical on phone");
});

test("Chromium browser test: rules A (remount retry), C (status + unreachable), E (drag cancel + fractional bounds), and F (keyboard focus)", async (t) => {
  const overview = makeOverview();
  overview.division.budgets[0].most = 55.6;
  overview.division.budgets[0].share = 55;
  const recorded = [];
  let failSavesRemaining = 0;
  let overviewUnreachable = false;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload });
    if (action === "overview") {
      if (overviewUnreachable) return { error: { code: "unavailable", message: "Connection refused." } };
      return { result: { result: overview } };
    }
    if (action === "shares.preview") {
      return {
        result: {
          result: {
            division: overview.division,
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 17 } })),
            notes: [],
            opens: [],
            closes: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (failSavesRemaining > 0) {
        failSavesRemaining -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "change.undo") {
      return { result: { result: { undone: payload.undo } } };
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
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // Rule E: Escape mid-drag cancels without calling shares.preview, and fractional most=55.6 never rounds to 56.
  const previewsBefore = recorded.filter((r) => r.action === "shares.preview").length;
  const edgeRect = await page.evaluate(`(() => {
    const r = window.__broamTest.getRoot().querySelector('[data-focus="edge-budget:storefront"]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await page.mouse("mouseMoved", edgeRect.x, edgeRect.y, { buttons: 0 });
  await page.mouse("mousePressed", edgeRect.x, edgeRect.y, { buttons: 1 });
  await page.mouse("mouseMoved", edgeRect.x - 60, edgeRect.y, { buttons: 1 });
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await page.mouse("mouseReleased", edgeRect.x - 60, edgeRect.y, { buttons: 0 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(recorded.filter((r) => r.action === "shares.preview").length, previewsBefore, "Escape mid-drag must cancel without preview");

  await page.evaluate(`(() => {
    const el = window.__broamTest.getRoot().querySelector('[data-focus="edge-budget:storefront"]');
    el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]") !== null');
  assert.equal(recorded.filter((r) => r.action === "shares.preview").at(-1).payload.changes[0].share, 55.6);
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="cancel-shares-btn"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"cancel-shares-btn\\"]") === null');

  // Rule F: full keyboard path in Chromium (open share -> Escape returns to button -> reopen -> Enter saves -> focus on Undo -> Undo returns inside plugin).
  await page.evaluate(`(() => {
    const btn = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]');
    btn.focus();
    btn.click();
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().activeElement?.dataset?.focus === "bar-share-budget:billing-input"');
  await page.evaluate(`window.__broamTest.getRoot().activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await waitFor(page, 'window.__broamTest.getRoot().activeElement?.dataset?.focus === "bar-share-budget:billing"');

  await page.evaluate(`window.__broamTest.getRoot().activeElement.click()`);
  await waitFor(page, 'window.__broamTest.getRoot().activeElement?.dataset?.focus === "bar-share-budget:billing-input"');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().activeElement;
    inp.value = "18";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === false');
  await page.evaluate(`window.__broamTest.getRoot().activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
  await waitFor(page, 'window.__broamTest.getRoot().activeElement?.dataset?.action === "toast-undo"');
  await page.evaluate(`window.__broamTest.getRoot().activeElement.click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Undone.")');
  const activeAfterUndo = await page.evaluate('window.__broamTest.getRoot().activeElement?.dataset?.focus ?? null');
  assert.ok(activeAfterUndo, "focus must stay inside the plugin after Undo");

  // Rule A: two save timeouts -> leave page (remount) -> open press survives and retries with exact same change-id.
  failSavesRemaining = 2;
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "19";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === false');
  const savesBeforeA = recorded.filter((r) => r.action === "shares.save").length;
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="save-shares"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"retry-press\\"][data-scope-key=\\"shares\\"]") !== null');
  const firstTwo = recorded.filter((r) => r.action === "shares.save").slice(savesBeforeA);
  assert.equal(firstTwo.length, 2);
  assert.equal(firstTwo[0].payload["change-id"], firstTwo[1].payload["change-id"]);

  // Remount page (leaving and returning) -> open press still shown and retries exact same change-id!
  await page.evaluate(`window.__broamTest.remount()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"retry-press\\"][data-scope-key=\\"shares\\"]") !== null');
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="shares"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  const afterRetry = recorded.filter((r) => r.action === "shares.save").slice(savesBeforeA);
  assert.equal(afterRetry.length, 3);
  assert.equal(afterRetry[2].payload["change-id"], firstTwo[0].payload["change-id"]);
  assert.equal(afterRetry[2].payload.changes[0].share, 19);

  // Rule C: Xolotl silent aligns visible + spoken text; unreachable says "Budgets may not be applied." (no 15s) and mutes states.
  overview["xolotl-silent-since"] = "2027-03-07T09:42:00Z";
  await page.evaluate(`window.__broamTest.remount()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Xolotl isn’t answering.")');
  const silentAria = await page.evaluate('window.__broamTest.getRoot().querySelector("[data-focus=\\"cell-budget:storefront/checkout-epic-claude/7d\\"]").getAttribute("aria-label")');
  assert.match(silentAria, /not applied/i);
  assert.doesNotMatch(silentAria, /closed until/i);

  overview["xolotl-silent-since"] = null;
  overviewUnreachable = true;
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Broam can’t be reached.")');
  const unreachText = await page.evaluate('window.__broamTest.getRoot().textContent');
  assert.match(unreachText, /Budgets may not be applied\./u);
  assert.doesNotMatch(unreachText, /15 seconds/u);
});

test("Chromium browser test: round 2 rules (settings refresh, unreachable guard + preview isolation, non-stealing async focus, independent Undo stack)", async (t) => {
  const overview = makeOverview();
  const recorded = [];
  let overviewDown = false;
  let holdFails = 0;
  let releaseDelayedSave = null;
  let holdChangeId = null;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      if (overviewDown) return { error: { code: "unavailable", message: "Unreachable." } };
      return { result: { result: overview } };
    }
    if (action === "shares.preview") {
      return {
        result: {
          result: {
            division: overview.division,
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 17 } })),
            notes: [],
            opens: [],
            closes: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (releaseDelayedSave === "hold") {
        await new Promise((resolve) => {
          releaseDelayedSave = resolve;
        });
      }
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.hold") {
      if (holdFails > 0) {
        holdFails -= 1;
        return { error: { code: "timeout", message: "Timed out." } };
      }
      holdChangeId = payload["change-id"];
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.remove") {
      return { result: { refused: { code: "still-running", message: "Workspace has active threads." } } };
    }
    if (action === "lending.save") {
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "change.undo") {
      return { result: { result: { undone: payload.undo } } };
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
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  const ws1 = overview.workspaces[0].id;
  const ws2 = overview.workspaces[1].id;

  // 1. Rule 1 in real Chromium: settings snapshot replacement keeps open press and same change-id.
  holdFails = 2;
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="ws-hold"][data-workspace-id="${ws1}"]').click()`);
  await waitFor(page, `window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="ws-hold-${ws1}"]') !== null`);
  const holdCalls1 = recorded.filter((r) => r.action === "workspace.hold");
  assert.equal(holdCalls1.length, 2);
  const firstHoldId = holdCalls1[0].payload["change-id"];

  await page.evaluate(`(() => {
    window.__broamTest.setSettings(Object.freeze({ effective: {}, revisions: { baseRevision: 1, personalRevision: 1 } }), false);
    document.dispatchEvent(new Event("visibilitychange"));
  })()`);
  await new Promise((r) => setTimeout(r, 120));
  const retryStillThere = await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="ws-hold-${ws1}"]') !== null`);
  assert.equal(retryStillThere, true, "open press retry must survive settings snapshot replacement in Chromium");

  holdFails = 0;
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="ws-hold-${ws1}"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  const holdCalls2 = recorded.filter((r) => r.action === "workspace.hold");
  assert.equal(holdCalls2.length, 3);
  assert.equal(holdCalls2[2].payload["change-id"], firstHoldId);
  assert.equal(holdChangeId, firstHoldId);

  // 2. Rule 4 in real Chromium: refusal of another action keeps workspace hold Undo, and a second Undo stacks with +1 more.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="ws-rm"][data-workspace-id="${ws2}"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Workspace has active threads.")');
  const firstUndoSurvived = await page.evaluate('window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  assert.equal(firstUndoSurvived, true, "first Undo survives refusal of a second action");

  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="twist-billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"lends\\"][data-budget-id=\\"billing\\"]") !== null');
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="lends"][data-budget-id="billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"toast-undo-more\\"]") !== null');
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="toast-undo-more"]').click()`);
  await waitFor(page, `window.__broamTest.getRoot().querySelector('[data-action="toast-undo"][data-change-id="${holdChangeId}"]') !== null`);
  const stackOverflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth");
  assert.equal(stackOverflow, false, "expanded Undo stack causes no horizontal overflow");

  // 3. Rule 3 in real Chromium: delayed save reply never steals focus from outside input!
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "18";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === false');
  releaseDelayedSave = "hold";
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.focus();
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === true');
  await page.evaluate(`document.getElementById("outside-host-input").focus()`);
  assert.equal(await page.evaluate("document.activeElement?.id"), "outside-host-input");
  assert.equal(typeof releaseDelayedSave, "function");
  releaseDelayedSave();
  releaseDelayedSave = null;
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") === null');
  assert.equal(await page.evaluate("document.activeElement?.id"), "outside-host-input", "delayed save reply must not steal focus from outside the plugin in Chromium");

  // 4. Rule 2 in real Chromium: Enter on open share input while unreachable does not save, and preview does not clear unreachable.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "17";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === false');

  overviewDown = true;
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Broam can’t be reached.")');
  const savesBefore = recorded.filter((r) => r.action === "shares.save").length;
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.focus();
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, savesBefore, "Enter must not save while unreachable in Chromium");

  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "16";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 200));
  const stillUnreachable = await page.evaluate('window.__broamTest.getRoot().textContent.includes("Broam can’t be reached.")');
  assert.equal(stillUnreachable, true, "preview finishing while unreachable must not clear unreachable banner in Chromium");
});

test("Chromium browser test: round 3 (confirmed save settles immediately before slow follow-up overview and survives remount)", async (t) => {
  const overview = makeOverview();
  const recorded = [];
  let holdNextOverview = false;
  let releaseOverview = null;

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") {
      if (holdNextOverview) {
        holdNextOverview = false;
        await new Promise((resolve) => {
          releaseOverview = resolve;
        });
      }
      return { result: { result: overview } };
    }
    if (action === "shares.preview") {
      return {
        result: {
          result: {
            division: overview.division,
            budget: null,
            changes: payload.changes.map((c) => ({ target: c.target, pool: c.pool, from: 15, to: c.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 17 } })),
            notes: [],
            opens: [],
            closes: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });

  let browser;
  let page;
  t.after(async () => {
    releaseOverview?.();
    await page?.close();
    await browser?.close();
    await harness.close();
  });

  browser = await launchBrowser();
  page = await browser.newPage({ width: 1280, height: 900 });
  await page.goto(harness.url);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // Open share input, preview 18%, hold follow-up overview, press Save.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") !== null');
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.value = "18";
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]")?.disabled === false');

  holdNextOverview = true;
  await page.evaluate(`(() => {
    const inp = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    inp.focus();
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  })()`);

  // Draft retires and Undo appears immediately while follow-up overview is STILL held!
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  for (let i = 0; i < 80 && !releaseOverview; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(Boolean(releaseOverview), true, "follow-up overview must still be pending");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().querySelector("[data-action=\\"save-shares\\"]") === null'), true, "Save button must already be gone");
  assert.equal(await page.evaluate('window.__broamTest.getRoot().activeElement?.dataset?.action'), "toast-undo");

  // Leave and reopen the page while the follow-up overview is still held -> Undo and figures must survive Kiroshi's guarded disposal!
  await page.evaluate(`window.__broamTest.remount()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  const figuresIntact = await page.evaluate('window.__broamTest.getRoot().textContent.includes("Storefront")');
  assert.equal(figuresIntact, true, "figures must survive leaving during cancelled overview");
  releaseOverview?.();
  releaseOverview = null;
  assert.equal(recorded.filter((r) => r.action === "shares.save").length, 1);

  // Leave DURING an unanswered workspace hold -> coming back automatically re-checks with the exact same change-id!
  let holdSaveOnce = true;
  let releaseWsSave = null;
  const wsId = overview.workspaces[0].id;
  // Use a second harness page where workspace.hold is held on the first attempt and succeeds on auto-recheck.
  const harness2 = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload) });
    if (action === "overview") return { result: { result: overview } };
    if (action === "workspace.hold") {
      if (holdSaveOnce) {
        holdSaveOnce = false;
        await new Promise((resolve) => {
          releaseWsSave = resolve;
        });
      }
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    return { result: { refused: { code: "invalid-call", message: action } } };
  });
  const page2 = await browser.newPage({ width: 1280, height: 900 });
  t.after(async () => {
    releaseWsSave?.();
    await page2.close();
    await harness2.close();
  });
  await page2.goto(harness2.url);
  await waitFor(page2, 'window.__broamTest.getRoot().textContent.includes("Storefront")');
  await page2.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="ws-hold"][data-workspace-id="${wsId}"]').click()`);
  await new Promise((r) => setTimeout(r, 80));
  const wsCallsBeforeLeave = recorded.filter((r) => r.action === "workspace.hold");
  assert.equal(wsCallsBeforeLeave.length, 1);
  const wsChangeId = wsCallsBeforeLeave[0].payload["change-id"];

  // Leave mid-save (Kiroshi guarded disposal cancels call and returns null settings) -> coming back sends NOTHING automatically; Try again sends the exact same change-id once; Dismiss drops without sending.
  await page2.evaluate(`window.__broamTest.remount()`);
  releaseWsSave?.();
  await waitFor(page2, `window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]') !== null`);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(
    recorded.filter((r) => r.action === "workspace.hold" && r.payload["change-id"] === wsChangeId).length,
    1,
    "returning after leaving mid-save must NOT auto-send without a press in Chromium",
  );
  assert.equal(
    await page2.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="dismiss-press"][data-scope-key="ws-hold-${wsId}"]') !== null`),
    true,
    "Dismiss button is shown next to Try again",
  );

  // Pressing Try again sends the exact same change-id once and settles Undo.
  await page2.evaluate(`window.__broamTest.getRoot().querySelector('[data-action="retry-press"][data-scope-key="ws-hold-${wsId}"]').click()`);
  await waitFor(page2, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  const wsCallsAfterRetry = recorded.filter((r) => r.action === "workspace.hold" && r.payload["change-id"] === wsChangeId);
  assert.equal(wsCallsAfterRetry.length, 2, "Try again must send the exact same change-id once in Chromium");
});

test("Chromium browser test: edit preview with environment fallback, stale-revision conflict without auto-resend, and caller switch", async (t) => {
  const WS = "3e1f0a52-7c4b-4d19-8a26-5b9d0c7e4f11";
  let serverOverview = makeOverview({ caller: "caller-ana-chromium-1" });
  serverOverview.division.revision = 4;
  serverOverview.workspaces[0]["covered-by"] = "billing";
  const recorded = [];
  let activeCaller = "caller-ana-chromium-1";

  const harness = await startHarness(async ({ action, payload }) => {
    recorded.push({ action, payload: structuredClone(payload), caller: activeCaller });
    if (action === "overview") {
      const ov = structuredClone(serverOverview);
      ov.caller = activeCaller;
      return { result: { result: ov } };
    }
    if (action === "budget.preview") {
      const next = structuredClone(serverOverview.division);
      const b = next.budgets.find((x) => x.id === payload.budget);
      const covers = [];
      if (b) {
        const hasStore = payload.covers.some((s) => s.kind === "project" && s.project === "project-store");
        if (!hasStore && b.covers.some((s) => s.kind === "project" && s.project === "project-store")) {
          covers.push({
            source: { kind: "project", workspace: WS, project: "project-store" },
            routes: [{ from: { id: "storefront", name: "Storefront" }, to: { id: "billing", name: "Billing" }, used: [{ pool: "claude/7d", used: 8.4 }] }],
          });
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
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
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
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Storefront")');

  // Open Edit Budget on Storefront, untick project-store -> preview shows "Moves to Billing · 8.4% of Claude" (environment fallback, not Unassigned).
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="twist-storefront"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"edit-btn-storefront\\"]") !== null');
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="edit-btn-storefront"]').click()`);
  await waitFor(page, `window.__broamTest.getRoot().querySelector('[data-focus="edit-storefront-chk-pr:${WS}/project-store"]') !== null`);
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="edit-storefront-chk-pr:${WS}/project-store"]').click()`);
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="edit-storefront-chk-pr:${WS}/project-deps"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Moves to Billing")');

  const coverText = await page.evaluate('window.__broamTest.getRoot().querySelector("form.b-detail").textContent');
  assert.match(coverText, /Moves to Billing · 8\.4% of Claude/);
  assert.match(coverText, /Moves 8\.4% of Claude this week\./);

  // Another person advances revision to 5 before Ana presses Save.
  serverOverview.division.revision = 5;
  await page.evaluate('window.__broamTest.getRoot().querySelector("form.b-detail button[type=\\"submit\\"]").click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-detail")?.textContent.includes("The division of the week changed since you saw it.")');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("form.b-detail button[type=\\"submit\\"]")?.disabled === false');

  assert.equal(recorded.filter((r) => r.action === "budget.edit").length, 1, "must not auto-resend budget.edit after refusal");
  assert.equal(recorded.filter((r) => r.action === "budget.edit")[0].payload.revision, 4);

  // Second explicit press saves with revision 5 and produces Undo.
  await page.evaluate('window.__broamTest.getRoot().querySelector("form.b-detail button[type=\\"submit\\"]").click()');
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") !== null');
  assert.equal(recorded.filter((r) => r.action === "budget.edit").length, 2);
  assert.equal(recorded.filter((r) => r.action === "budget.edit")[1].payload.revision, 5);

  // Verify .d-wrap:has(> .d-says) keeps comfortable vertical gap above the table below.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"bar-share-budget:billing-input\\"]") !== null');
  await page.evaluate(`
    const i = window.__broamTest.getRoot().querySelector('[data-focus="bar-share-budget:billing-input"]');
    i.value = "18";
    i.dispatchEvent(new Event("input", { bubbles: true }));
  `);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector(".d-wrap > .d-says") !== null');
  const gapPx = await page.evaluate(`(() => {
    const r = window.__broamTest.getRoot();
    const says = r.querySelector(".d-wrap > .d-says").getBoundingClientRect();
    const tbl = r.querySelector(".b-table").getBoundingClientRect();
    return Math.round(tbl.top - says.bottom);
  })()`);
  assert.ok(gapPx >= 12, `expected >= 12px gap between .d-says and table, got ${gapPx}px`);

  // Caller switches to Bob without Kiroshi sign-out signal -> Undo from Alice disappears!
  activeCaller = "caller-bob-chromium-2";
  await page.evaluate(`window.__broamTest.remount()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-action=\\"toast-undo\\"]") === null');
});

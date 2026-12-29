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
    <div id="mount" style="display: contents"></div>
  </main>
  <script type="module">
    import plugin from "/frontend.mjs";
    const ac = new AbortController();
    const openedThreads = [];
    const settings = Object.freeze({});
    const host = {
      getSettings: () => settings,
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
    const el = document.getElementById("mount");
    const instance = pageContrib.mount({ element: el, scope: { location: { path: "", search: {} } }, signal: ac.signal, host });
    window.__broamTest = { plugin, el, instance, openedThreads, getRoot: () => el.shadowRoot };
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
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="save-shares-btn"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"toast-undo\\"]") !== null');
  assert.equal(appliedIds.size, 1);

  // Undo it back to 40%.
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="toast-undo"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().textContent.includes("Undone.")');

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
  await page.evaluate(`window.__broamTest.getRoot().querySelector('[data-focus="save-shares-btn"]').click()`);
  await waitFor(page, 'window.__broamTest.getRoot().querySelector("[data-focus=\\"toast-undo\\"]") !== null');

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

import assert from "node:assert/strict";
import { test } from "node:test";

import { Window } from "happy-dom";

import { createBackendCallOperation, makeOverview, WS_BUILD, WS_DOCS } from "./fixtures.mjs";

const settle = async (ms = 20) => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, ms));
};

let loads = 0;
async function mountPage(t, handler, { width = 1280 } = {}) {
  loads += 1;
  const { default: definition } = await import(`../src/frontend.mjs?page=${loads}`);
  const win = new Window({ width, height: 900 });
  t.after(() => win.close());
  const { get } = Object.getOwnPropertyDescriptor(win.ShadowRoot.prototype, "activeElement");
  Object.defineProperty(win.ShadowRoot.prototype, "activeElement", {
    get() {
      try {
        return get.call(this);
      } catch {
        return null;
      }
    },
  });

  const element = win.document.createElement("div");
  element.getBoundingClientRect = () => ({ width, height: 900, top: 0, left: 0, right: width, bottom: 900 });
  win.document.body.append(element);

  const ac = new AbortController();
  t.after(() => ac.abort());

  const openedThreads = [];
  let openedSettings = 0;
  const settings = Object.freeze({});
  const callOperation = createBackendCallOperation(handler);
  const pageContrib = definition.contributions.find((c) => c.point === "sidebar-page");
  const instance = pageContrib.mount({
    element,
    scope: { location: { path: "", search: {} } },
    signal: ac.signal,
    host: {
      callOperation,
      getSettings: () => settings,
      openThread: (ref) => openedThreads.push(ref),
      openSettings: () => {
        openedSettings += 1;
      },
      openPage: () => {},
      navigate: () => {},
      reportError: () => {},
    },
  });

  const root = element.shadowRoot;
  const text = () => root.textContent.replaceAll(/\s+/gu, " ").trim();
  const findButton = (label) =>
    [...root.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === label || b.textContent.trim() === label);
  return { win, root, instance, text, findButton, openedThreads, getOpenedSettings: () => openedSettings, ac };
}

test("loading skeleton, active week overview, accounts-left-out, and held thread navigation", async (t) => {
  const overview = makeOverview({
    "accounts-left-out": [{ provider: { id: "codex", name: "Codex" }, accounts: 1 }],
  });
  let resolveOverview;
  const waitOverview = new Promise((resolve) => {
    resolveOverview = resolve;
  });

  const view = await mountPage(t, async ({ action }) => {
    assert.equal(action, "overview");
    await waitOverview;
    return { result: { result: overview } };
  });

  assert.ok(view.root.querySelector('[aria-busy="true"]'), "shows loading skeleton before first answer");

  resolveOverview();
  await settle();

  const content = view.text();
  assert.match(content, /Other accounts not measured/u);
  assert.match(content, /1 more Codex account was used this week and is not in these figures\./u);
  assert.doesNotMatch(content, /Add promotion/u, "promotions stay hidden until task 22");
  assert.doesNotMatch(content, /Add work/u, "ready work stays hidden until task 22");
  assert.match(content, /Storefront/u);
  assert.match(content, /Checkout/u);
  assert.match(content, /Everything else/u);
  assert.match(content, /Dependency updates/u);
  assert.match(content, /Address form validation/u);
  assert.match(content, /Needs 1–2%/u);
  assert.match(content, /Until about/u);
  assert.match(content, /Waiting for a person to continue/u);
  assert.match(content, /Needs a person/u);

  const heldBtn = [...view.root.querySelectorAll("button.b-line-btn")].find((b) => b.textContent.includes("Address form validation"));
  assert.ok(heldBtn);
  heldBtn.click();
  assert.deepEqual(view.openedThreads, [{ environmentId: WS_BUILD, threadId: "thread-address" }]);
});

test("typing a share previews via Broam, recovers from refusal with limit, and retries lost answer with same change-id", async (t) => {
  let overview = makeOverview();
  const calls = [];
  let failSaveOnce = true;

  const view = await mountPage(t, async ({ action, payload }) => {
    calls.push({ action, payload });
    if (action === "overview") return { result: { result: overview } };
    if (action === "shares.preview") {
      const [ch] = payload.changes;
      if (ch.share > 55) {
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
      next.budgets.find((b) => b.id === "storefront/checkout-epic").share = ch.share;
      return {
        result: {
          result: {
            division: next,
            budget: null,
            changes: [{ target: ch.target, pool: ch.pool, from: 40, to: ch.share, left: { budget: { id: "storefront", name: "Storefront" }, share: 55 - ch.share } }],
            notes: [],
            opens: [{ target: ch.target, pool: "claude/7d", until: null }],
            closes: [],
            offers: [],
          },
        },
      };
    }
    if (action === "shares.save") {
      if (failSaveOnce) {
        failSaveOnce = false;
        return { error: { code: "timeout", message: "The invocation deadline has passed." } };
      }
      overview = makeOverview();
      overview.division.budgets.find((b) => b.id === "storefront/checkout-epic").share = payload.changes[0].share;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "change.undo") {
      overview = makeOverview();
      return { result: { result: { "undo-until": null } } };
    }
    throw new Error(`Unexpected action ${action}`);
  });

  await settle();

  // Click Checkout's share in the table row.
  const shareBtn = view.root.querySelector('[data-focus="row-share-budget:storefront/checkout-epic"]');
  assert.ok(shareBtn);
  shareBtn.click();
  await settle();

  const input = view.root.querySelector('[data-focus="row-share-budget:storefront/checkout-epic-input"]');
  assert.ok(input);
  input.value = "60";
  input.dispatchEvent(new view.win.Event("input", { bubbles: true }));
  await settle(160);

  // Refused by Broam with Use 55% button.
  assert.match(view.text(), /At most 55%: Storefront has 55%\./u);
  const useBtn = view.findButton("Use 55%");
  assert.ok(useBtn);
  useBtn.click();
  await settle(60);

  assert.match(view.text(), /Opens on Claude\./u);
  assert.match(view.text(), /0% left in Storefront\./u);

  const saveBtn = view.findButton("Save");
  assert.ok(saveBtn && !saveBtn.disabled);
  saveBtn.click();
  await settle(60);

  // Lost answer retried automatically with the exact same change-id!
  const saveCalls = calls.filter((c) => c.action === "shares.save");
  assert.equal(saveCalls.length, 2);
  assert.equal(saveCalls[0].payload["change-id"], saveCalls[1].payload["change-id"]);
  assert.equal(saveCalls[0].payload.changes[0].share, 55);

  // Toast with Undo appeared because undo-until is in the future.
  const undoBtn = view.findButton("Undo");
  assert.ok(undoBtn);
  undoBtn.click();
  await settle(60);

  const undoCalls = calls.filter((c) => c.action === "change.undo");
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].payload.undo, saveCalls[0].payload["change-id"]);
});

test("Covers list, AddBudget, lending switch, loan without parts, and workspace hold/remove", async (t) => {
  const overview = makeOverview();
  // Remove loan.from on Checkout to prove no "from" text is printed when loan has no parts.
  overview.division.budgets.find((b) => b.id === "storefront/checkout-epic").pools[0].own.loan = {
    borrowed: 1.5,
    from: [],
    "open-now": 0.4,
    "by-the-reset": 4,
  };
  // Mark Codex on docs-box as not-asking while docs-box is held.
  overview.workspaces[1].held = true;
  overview.workspaces[1]["coding-agents"][0] = {
    "provider-instance": "codex",
    name: "Codex",
    provider: "codex",
    state: "not-asking",
    "turns-without-asking": 3,
    since: "2027-03-07T07:05:00Z",
  };

  const calls = [];
  const view = await mountPage(t, async ({ action, payload }) => {
    calls.push({ action, payload });
    if (action === "overview") return { result: { result: overview } };
    if (action === "budget.preview") {
      const covers = (payload.budget.covers ?? []).map((source) => {
        if (source.kind === "project" && source.project === "project-store") {
          return {
            source,
            routes: [{ from: { id: "storefront", name: "Storefront" }, to: { id: "docs-and-tools", name: "Docs and tools" }, used: [{ pool: "claude/7d", used: 50.6 }] }],
          };
        }
        return {
          source,
          routes: [{ from: { id: "unassigned", name: "Unassigned" }, to: { id: "docs-and-tools", name: "Docs and tools" }, used: [] }],
        };
      });
      return {
        result: {
          result: {
            division: overview.division,
            budget: "docs-and-tools",
            changes: [{ target: { kind: "budget", budget: "docs-and-tools" }, pool: null, from: null, to: payload.budget.share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 5 } }],
            notes: [],
            opens: [],
            closes: [],
            covers,
            offers: [{ pool: "antigravity/gemini-weekly", share: 35 }],
          },
        },
      };
    }
    if (action === "budget.add") return { result: { result: { "undo-until": "2099-03-07T10:10:00Z", budget: "docs-and-tools" } } };
    if (action === "lending.save") {
      overview.division.budgets.find((b) => b.id === payload.budget).lends = payload.lends;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.hold") {
      overview.workspaces.find((w) => w.id === payload.workspace).held = payload.held;
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    if (action === "workspace.remove") {
      overview.workspaces = overview.workspaces.filter((w) => w.id !== payload.workspace);
      return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
    }
    throw new Error(`Unexpected action ${action}`);
  });

  await settle();

  // Not-asking banner + Codex /hooks reminder in Environments.
  assert.match(view.text(), /Codex on docs-box isn’t held/u);
  assert.match(view.text(), /In Codex, approve the hook with \/hooks/u);

  // Open Checkout detail: verify loan without parts has no colon/from, and switch calls lending.save.
  view.root.querySelector('[data-focus="twist-storefront/checkout-epic"]').click();
  await settle();
  assert.match(view.text(), /Borrowed 1\.5%/u);
  assert.doesNotMatch(view.text(), /Borrowed 1\.5%:/u);
  assert.match(view.text(), /0\.4% open now, about 4%/u);

  view.root.querySelector('[data-action="lends"][data-budget-id="storefront/checkout-epic"]').click();
  await settle();
  assert.equal(calls.find((c) => c.action === "lending.save").payload.lends, false);

  // Workspace hold & remove.
  view.root.querySelector(`[data-action="ws-hold"][data-workspace-id="${WS_BUILD}"]`).click();
  await settle();
  assert.deepEqual(
    { workspace: calls.find((c) => c.action === "workspace.hold").payload.workspace, held: calls.find((c) => c.action === "workspace.hold").payload.held },
    { workspace: WS_BUILD, held: false },
  );

  view.root.querySelector(`[data-action="ws-rm"][data-workspace-id="${WS_DOCS}"]`).click();
  await settle();
  assert.equal(calls.find((c) => c.action === "workspace.remove").payload.workspace, WS_DOCS);

  // Open Add budget form: no explanatory copy before anything is ticked.
  view.root.querySelector('[data-focus="add-budget-btn"]').click();
  await settle();
  assert.doesNotMatch(view.text(), /This week’s use moves with it\./u);

  const nameInput = view.root.querySelector("#af-name");
  nameInput.value = "Docs and tools";
  nameInput.dispatchEvent(new view.win.Event("input", { bubbles: true }));

  const shareInput = view.root.querySelector("#af-share");
  shareInput.value = "15";
  shareInput.dispatchEvent(new view.win.Event("input", { bubbles: true }));

  // Tick a project owned by Storefront -> shows Moves from Storefront and moved usage from Broam's preview.
  view.root.querySelector(`[data-focus="add-cov-chk-pr:${WS_BUILD}/project-store"]`).click();
  await settle(200);
  assert.match(view.text(), /Moves from Storefront/u);
  assert.match(view.text(), /Moves 50\.6% of Claude this week\./u);
  // Untick Storefront and tick uncovered project + thread group instead.
  view.root.querySelector(`[data-focus="add-cov-chk-pr:${WS_BUILD}/project-store"]`).click();
  view.root.querySelector(`[data-focus="add-cov-chk-pr:${WS_BUILD}/project-deps"]`).click();
  view.root.querySelector('[data-focus="add-cov-chk-tg:g-search"]').click();
  await settle(200);

  // Offer link from budget.preview appears.
  const offerBtn = view.findButton("35% on Gemini");
  assert.ok(offerBtn);
  offerBtn.click();
  await settle(60);

  view.root.querySelector("form.b-place").dispatchEvent(new view.win.Event("submit", { bubbles: true, cancelable: true }));
  await settle(60);

  const addCall = calls.find((c) => c.action === "budget.add");
  assert.ok(addCall);
  assert.equal(addCall.payload.budget.name, "Docs and tools");
  assert.equal(addCall.payload.budget.share, 15);
  assert.deepEqual(addCall.payload.budget.exceptions, [{ pool: "antigravity/gemini-weekly", share: 35 }]);
  assert.equal(addCall.payload.budget.covers.length, 2);
});

test("unreachable state keeps last figures with age and disables changes; denied offers Open settings", async (t) => {
  let down = false;
  const overview = makeOverview();
  const view = await mountPage(t, async ({ action }) => {
    if (down) return { error: { code: "backend_failed", message: "Connection refused." } };
    if (action === "overview") return { result: { result: overview } };
    throw new Error(`Unexpected ${action}`);
  });
  await settle();
  assert.match(view.text(), /Storefront/u);

  down = true;
  // Trigger an overview refresh via visibilitychange: only overview changes enforcement state.
  view.win.document.dispatchEvent(new view.win.Event("visibilitychange"));
  await settle(60);

  assert.match(view.text(), /Broam can’t be reached\./u);
  assert.match(view.text(), /Budgets may not be applied\./u);
  assert.doesNotMatch(view.text(), /15 seconds/u);
  assert.equal((view.text().match(/Figures from/gu) ?? []).length, 1, "age is shown once");
  assert.equal(view.root.querySelectorAll(".b-alert").length, 1, "single alert box when unreachable");
  assert.equal(view.root.querySelector("#environments").querySelectorAll(".b-success").length, 0, "coding agents are muted when Broam is unreachable");
  assert.ok(view.root.querySelector("#environments").querySelector(".b-muted"), "last known agent states show muted");
  assert.equal(view.root.querySelector('[data-focus="add-budget-btn"]').disabled, true);

  // Xolotl silent also never claims a hold on coding agents.
  const silentOverview = makeOverview({ "xolotl-silent-since": "2027-03-07T09:10:00Z" });
  const silentView = await mountPage(t, async () => ({ result: { result: silentOverview } }));
  await settle();
  assert.match(silentView.text(), /Xolotl isn’t answering\./u);
  assert.doesNotMatch(silentView.text(), /Held to budgets/u, "nothing claims a hold while Xolotl is silent");

  // Denied state on first load offers Open settings.
  const deniedView = await mountPage(t, async () => ({
    error: { code: "denied", message: "No address is configured for wyrd.broam.service." },
  }));
  await settle();
  assert.match(deniedView.text(), /Broam is not connected\./u);
  const openBtn = deniedView.findButton("Open settings");
  assert.ok(openBtn);
  openBtn.click();
  assert.equal(deniedView.getOpenedSettings(), 1);
});

test("first run without workspaces shows pools and join command; with workspaces shows projects and before-measuring line", async (t) => {
  const noWs = makeOverview({
    "limits-set": false,
    workspaces: [],
    "held-threads": [],
    ready: [],
    overrides: [],
    division: {
      ...makeOverview().division,
      budgets: [makeOverview().division.budgets.find((b) => b.id === "unassigned")],
      caps: [],
    },
  });
  const v1 = await mountPage(t, async () => ({ result: { result: noWs } }));
  await settle();
  assert.match(v1.text(), /No budgets/u);
  assert.match(v1.text(), /No environment has joined/u);
  assert.match(v1.text(), /npx @wyrd-company\/broam-hook setup/u);

  const withWs = makeOverview({
    "limits-set": false,
    "held-threads": [],
    ready: [],
    overrides: [],
    division: {
      ...makeOverview().division,
      pools: makeOverview().division.pools.map((p, i) => (i === 2 ? { ...p, "before-measuring": 45 } : p)),
      budgets: [makeOverview().division.budgets.find((b) => b.id === "unassigned")],
      caps: [],
    },
  });
  const v2 = await mountPage(t, async () => ({ result: { result: withWs } }));
  await settle();
  assert.match(v2.text(), /This week so far/u);
  assert.match(v2.text(), /Before measuring/u);
  assert.doesNotMatch(v2.text(), /Before Broam began measuring/u, "no explanatory second line under Before measuring");
  assert.doesNotMatch(v2.text(), /Outside your environments and threads/u, "no explanatory second line under Used elsewhere");
  assert.match(v2.text(), /Storefront/u);
});

test("slow budget.preview keeps bar and table on base division until preview arrives, then updates both together", async (t) => {
  const overview = makeOverview();
  let resolvePreview;
  const previewGate = new Promise((resolve) => {
    resolvePreview = resolve;
  });

  const view = await mountPage(t, async ({ action, payload }) => {
    if (action === "overview") return { result: { result: overview } };
    if (action === "budget.preview") {
      await previewGate;
      const next = structuredClone(overview.division);
      const share = payload.budget.share;
      const un = next.budgets.find((b) => b.id === "unassigned");
      un.share = 20 - share;
      un["share-beside-epics"] = 20 - share;
      for (const bp of un.pools) {
        bp.share = bp.differs ? Math.max(0, bp.share - share) : 20 - share;
        bp.own.share = bp.share;
      }
      next.budgets.splice(next.budgets.length - 1, 0, {
        id: "docs-refresh",
        name: payload.budget.name,
        product: null,
        share,
        least: 0,
        most: 20,
        "share-beside-epics": share,
        lends: true,
        covers: payload.budget.covers,
        estimate: null,
        pools: next.pools.map((p, idx) => ({
          pool: p.id,
          share,
          differs: false,
          least: 0,
          most: 20,
          used: idx === 0 ? 4.2 : 0,
          forecast: null,
          own: { used: idx === 0 ? 4.2 : 0, share, line: 0, forecast: null, "runs-out-at": null, "reaches-share-at": null, state: "open", loan: null, lent: 0, "back-from-reserve": 0, reasons: [], reopens: null, leaves: null },
        })),
      });
      return {
        result: {
          result: {
            division: next,
            budget: "docs-refresh",
            changes: [{ target: { kind: "budget", budget: "docs-refresh" }, pool: null, from: 0, to: share, left: { budget: { id: "unassigned", name: "Unassigned" }, share: 20 - share } }],
            notes: [],
            opens: [],
            closes: [],
            covers: [
              {
                source: { kind: "project", workspace: WS_BUILD, project: "project-deps" },
                routes: [
                  {
                    from: { id: "unassigned", name: "Unassigned" },
                    to: { id: "docs-refresh", name: "Docs refresh" },
                    used: [{ pool: "claude/7d", used: 4.2 }],
                  },
                ],
              },
            ],
            offers: [],
          },
        },
      };
    }
    throw new Error(`Unexpected ${action}`);
  });

  await settle();
  view.root.querySelector('[data-focus="add-budget-btn"]').click();
  await settle();

  const nameInput = view.root.querySelector("#af-name");
  nameInput.value = "Docs refresh";
  nameInput.dispatchEvent(new view.win.Event("input", { bubbles: true }));
  const shareInput = view.root.querySelector("#af-share");
  shareInput.value = "12";
  shareInput.dispatchEvent(new view.win.Event("input", { bubbles: true }));
  view.root.querySelector(`[data-focus="add-cov-chk-pr:${WS_BUILD}/project-deps"]`).click();
  await settle(200);

  // While budget.preview is still in flight, both bar and table stay on the base division (Unassigned 20%).
  const barWhileWaiting = view.root.querySelector(".d-bar").textContent;
  const rowWhileWaiting = view.root.querySelector("#row-unassigned").textContent;
  assert.match(barWhileWaiting, /Unassigned\s*20%/u);
  assert.match(rowWhileWaiting, /20%/u);
  assert.doesNotMatch(barWhileWaiting, /Docs refresh/u);

  // Once preview arrives, both bar and table show Unassigned 8% with consistent pool shares and moved-use text.
  resolvePreview();
  await settle(80);
  const barAfter = view.root.querySelector(".d-bar").textContent;
  const rowAfter = view.root.querySelector("#row-unassigned").textContent;
  assert.match(barAfter, /Docs refresh\s*12%/u);
  assert.match(barAfter, /Unassigned\s*8%/u);
  assert.match(rowAfter, /8%/u);
  assert.doesNotMatch(rowAfter, /of 20%/u, "table pool cells match previewed Unassigned 8%");
  assert.match(view.text(), /Moves 4\.2% of Claude this week\./u);
});

test("deferred features (ready work and promotions) stay tested when enabled, and resets/overrides hide when empty", async (t) => {
  const { mountBudgetPage } = await import("../src/frontend/page.mjs");
  const { Window } = await import("happy-dom");
  const overview = makeOverview({ resets: [], overrides: [] });
  const win = new Window({ url: "http://localhost/" });
  t.after(() => win.close());
  const element = win.document.createElement("div");
  win.document.body.append(element);
  const ac = new AbortController();
  t.after(() => ac.abort());
  const callOperation = createBackendCallOperation(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    return { result: { result: { "undo-until": "2099-03-07T10:10:00Z" } } };
  });
  const host = { getSettings: () => ({}), openThread: () => {}, openSettings: () => {}, openPage: () => {}, navigate: () => {}, reportError: () => {}, callOperation };

  mountBudgetPage({ element, host, signal: ac.signal, features: { "ready-work": false, promotions: false } });
  await settle();

  const text = element.shadowRoot.textContent;
  assert.match(text, /Ready work/u);
  assert.match(text, /Add work/u);
  assert.match(text, /Add promotion/u);
  assert.doesNotMatch(text, /Resets to claim/u, "resets section hides when empty");
  assert.doesNotMatch(text, /Overrides this week/u, "overrides section hides when empty");
});

test("page words avoid internal window IDs, raw thread IDs, and raw pool IDs", async (t) => {
  const { mountBudgetPage } = await import("../src/frontend/page.mjs");
  const { poolNameById } = await import("../src/frontend/format.mjs");
  const { Window } = await import("happy-dom");
  const overview = makeOverview();
  overview.division.pools[0]["has-models"] = false;
  overview.division.pools[0].window = "7d";
  overview["held-threads"] = [
    {
      ...overview["held-threads"][0],
      thread: { workspace: overview.workspaces[0].id, thread: "thread-uuid-internal-999" },
      title: "",
    },
  ];

  const win = new Window({ url: "http://localhost/" });
  t.after(() => win.close());
  const element = win.document.createElement("div");
  win.document.body.append(element);
  const ac = new AbortController();
  t.after(() => ac.abort());
  const callOperation = createBackendCallOperation(async ({ action }) => {
    if (action === "overview") return { result: { result: overview } };
    return { result: { refused: { code: "x", message: "x" } } };
  });
  const host = { getSettings: () => ({}), openThread: () => {}, openSettings: () => {}, openPage: () => {}, navigate: () => {}, reportError: () => {}, callOperation };

  mountBudgetPage({ element, host, signal: ac.signal });
  await settle();

  const text = element.shadowRoot.textContent;
  assert.match(text, /No model used lately counts toward this limit\./u);
  assert.doesNotMatch(text, /None of your models use this limit/u);
  assert.doesNotMatch(text, /No models match/u);
  assert.doesNotMatch(text, /\b7d\b/u);
  assert.doesNotMatch(text, /thread-uuid-internal-999/u);
  const heldBtn = element.shadowRoot.querySelector("#held .b-line-btn");
  assert.ok(heldBtn);
  assert.match(heldBtn.textContent, /Thread/u);
  assert.doesNotMatch(heldBtn.getAttribute("aria-label") ?? "", /thread-uuid-internal-999/u);
  assert.equal(poolNameById(overview.division, "unknown/7d"), "provider");
});

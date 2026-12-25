import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Window } from "happy-dom";

import { findPrompts, parsePromptForm } from "../src/frontend.mjs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).kiroshi;
const uuid = (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`;
const REVIEW = { id: uuid("1"), title: "Review this", text: "Review the change.\nBe strict." };
const TESTS = { id: uuid("2"), title: "Write tests", text: "Cover the change with tests." };
const PLAN = { id: uuid("3"), title: "Plan first", text: "Plan before the review.", revision: 4, updatedAt: "2026-01-02T12:00:00.000Z", updatedBy: { name: "Ben" } };

const settle = async () => {
  for (let i = 0; i < 80; i += 1) await Promise.resolve();
};

let loads = 0;
/** A window with its own copy of the module, as Desktop has, and a Controller that keeps `mine` and `team`. */
async function openDesktop(t, { mine = [], team = [] } = {}) {
  loads += 1;
  const { default: definition } = await import(`../src/frontend.mjs?window=${loads}`);
  const window = new Window();
  t.after(() => window.close());
  // happy-dom throws here while another shadow root has the focus. Browsers answer `null`.
  const { get } = Object.getOwnPropertyDescriptor(window.ShadowRoot.prototype, "activeElement");
  Object.defineProperty(window.ShadowRoot.prototype, "activeElement", {
    get() {
      try {
        return get.call(this);
      } catch {
        return null;
      }
    },
  });
  const desktop = {
    stored: { mine: [...mine], team: [...team] },
    calls: [],
    failure: null,
    /** Kiroshi replaces this object at each sign-in. */
    settings: Object.freeze({}),
    insertResult: { ok: true },
    inserted: [],
    message: { ok: true, text: "" },
    readFor: null,
    opened: 0,
  };
  const put = (scope, id, prompt) => {
    desktop.stored[scope] = [...desktop.stored[scope].filter((each) => each.id !== id), ...(prompt ? [prompt] : [])];
  };
  const operations = {
    // One prompt a page, so every read has to follow `next`.
    list({ scope, after = "0" }) {
      const all = desktop.stored[scope];
      const index = Number(after);
      return { prompts: all.slice(index, index + 1), next: index + 1 < all.length ? String(index + 1) : null };
    },
    save({ scope, id, title, text, revision }) {
      const current = desktop.stored[scope].find((each) => each.id === id) ?? null;
      if (scope === "team" && (current?.revision ?? null) !== revision) return { saved: false, current };
      const prompt = scope === "mine" ? { id, title, text } : { id, title, text, revision: (current?.revision ?? 10) + 1, updatedAt: "2026-02-03T12:00:00.000Z", updatedBy: { name: "Ana" } };
      put(scope, id, prompt);
      return { saved: true, prompt };
    },
    delete({ scope, id, revision }) {
      const current = desktop.stored[scope].find((each) => each.id === id) ?? null;
      if (scope === "team" && current?.revision !== revision) return { deleted: false, current };
      put(scope, id, null);
      return { deleted: true };
    },
  };
  desktop.mount = (point, scope = { thread: { environmentId: "env", threadId: "t1" } }) => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const element = window.document.createElement("div");
    window.document.body.append(element);
    let closed = false;
    const instance = definition.contributions.find((contribution) => contribution.point === point).mount({
      element,
      scope,
      signal: controller.signal,
      host: {
        getSettings: () => desktop.settings,
        openSettings: () => (desktop.opened += 1),
        close: () => (closed = true),
        insertComposerText: (text, options) => (desktop.inserted.push({ text, ...options }), desktop.insertResult),
        readComposerText: ({ thread }) => ((desktop.readFor = thread.threadId), desktop.message),
        async callOperation(operation, { target, input }) {
          const name = operation.slice("wyrd.quick-prompts/v1/".length);
          assert.deepEqual(target, { kind: "controller" });
          desktop.calls.push({ name, input });
          await Promise.resolve();
          if (desktop.failure) throw desktop.failure;
          return { callId: "c", result: structuredClone(operations[name](input)) };
        },
      },
    });
    const root = element.shadowRoot;
    const visible = (node) => !node.closest("[hidden]");
    const buttons = () => [...root.querySelectorAll("button")].filter(visible);
    const nameOf = (button) => button.getAttribute("aria-label") ?? button.textContent;
    const view = {
      root,
      ...instance,
      isClosed: () => closed,
      close: () => controller.abort(),
      text: () => [...root.querySelectorAll("p, h4, .heading, .text > span, .option > span, legend, label")].filter(visible).map((node) => node.textContent).join(" | "),
      buttons: () => buttons().map(nameOf),
      focused: () => root.activeElement,
      titles: () => [...root.querySelectorAll('[role="option"], [role="listitem"]')].filter(visible).map((row) => row.querySelector(".strong").textContent),
      selected: () => root.querySelector('[aria-selected="true"] .strong')?.textContent,
      async click(name) {
        const button = buttons().find((candidate) => nameOf(candidate) === name);
        assert.ok(button, `no ${name} button among: ${view.buttons()}`);
        assert.equal(button.getAttribute("aria-disabled"), null, `${name} is busy`);
        button.click();
        await settle();
      },
      type(id, value) {
        const input = root.querySelector(id);
        input.value = value;
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      },
      key: (key, init = {}) => root.querySelector("[role=combobox]").dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })),
      async submit() {
        root.querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        await settle();
      },
      pointer: (selector, type) => root.querySelector(selector).dispatchEvent(new window.Event(type)),
    };
    return view;
  };
  desktop.open = async (point) => {
    const view = desktop.mount(point);
    await settle();
    return view;
  };
  return desktop;
}

test("the definition is self-contained and agrees with the manifest", async () => {
  const source = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(|\brequire\(/mu);
  assert.doesNotMatch(source, /(?:window|document)\.addEventListener/u);
  const { default: definition } = await import("../src/frontend.mjs");
  assert.equal(definition.pluginId, manifest.pluginId);
  assert.equal(manifest.frontend.module, "src/frontend.mjs");
  const { title, text } = manifest.backend.operations.find(({ name }) => name.endsWith("/save")).input.properties;
  const longest = { title: "t".repeat(title.maxLength), text: "x".repeat(text.maxLength) };
  assert.deepEqual(parsePromptForm(longest).errors, {});
  assert.deepEqual(Object.keys(parsePromptForm({ title: `${longest.title}t`, text: `${longest.text}x` }).errors), ["title", "text"]);
  assert.deepEqual(Object.keys(parsePromptForm({ title: " ", text: "\n" }).errors), ["title", "text"]);
});

test("a search matches every word in the title or text, titles first", () => {
  const prompts = [PLAN, TESTS, REVIEW];
  assert.deepEqual(findPrompts(prompts, "").map(({ title }) => title), ["Plan first", "Review this", "Write tests"]);
  assert.deepEqual(findPrompts(prompts, " REVIEW").map(({ title }) => title), ["Review this", "Plan first"]);
  assert.deepEqual(findPrompts(prompts, "tests change").map(({ title }) => title), ["Write tests"]);
  assert.deepEqual(findPrompts(prompts, "nothing"), []);
});

test("the popup finds a prompt by keyboard and inserts it for the thread on screen", async (t) => {
  const desktop = await openDesktop(t, { mine: [TESTS, REVIEW], team: [PLAN] });
  const popup = desktop.mount("composer-button");
  popup.focus();
  assert.equal(popup.focused().getAttribute("role"), "combobox");
  assert.match(popup.text(), /Loading prompts/u);
  await settle();
  assert.deepEqual(popup.titles(), ["Review this", "Write tests", "Plan first"]);
  assert.match(popup.text(), /Mine \| Review this \| Review the change\. Be strict\. .* Team \| Plan first \| .* \| Ben · /u);

  popup.key("ArrowUp");
  assert.equal(popup.selected(), "Plan first");
  popup.key("ArrowDown");
  popup.key("ArrowDown");
  assert.equal(popup.selected(), "Write tests");
  assert.equal(popup.focused().getAttribute("aria-activedescendant"), popup.root.querySelector('[aria-selected="true"]').id);

  popup.type("[role=combobox]", "review");
  assert.deepEqual([popup.titles(), popup.selected()], [["Review this", "Plan first"], "Review this"]);
  popup.key("Enter", { isComposing: true });
  assert.deepEqual(desktop.inserted, []);
  popup.update({ thread: { environmentId: "env", threadId: "t2" } });
  popup.key("Enter");
  assert.deepEqual(desktop.inserted, [{ text: REVIEW.text, thread: { environmentId: "env", threadId: "t2" } }]);
  assert.ok(popup.isClosed());

  assert.equal(popup.root.querySelector("label[for=search]").textContent, "Search prompts");
  assert.equal(popup.focused().getAttribute("aria-expanded"), "true");
  popup.type("[role=combobox]", "nothing");
  assert.match(popup.text(), /No prompt matches your search/u);
  assert.equal(popup.focused().getAttribute("aria-expanded"), "false");
  popup.key("Enter");
  assert.equal(desktop.inserted.length, 1);
});

test("a refused insert keeps the popup open and says why", async (t) => {
  const desktop = await openDesktop(t, { mine: [REVIEW] });
  desktop.insertResult = { ok: false, reason: "no-composer" };
  const popup = await desktop.open("composer-button");
  popup.pointer("[role=option]", "click");
  assert.match(popup.text(), /The message box is not available right now/u);
  assert.equal(popup.isClosed(), false);
});

test("the popup reopens with the last list, and rows under the pointer stay until it leaves", async (t) => {
  const desktop = await openDesktop(t, { team: [PLAN] });
  (await desktop.open("composer-button")).close();

  desktop.stored.team = [{ ...PLAN, text: "Changed.", revision: 5 }, { ...PLAN, id: uuid("4"), title: "Another" }];
  const popup = desktop.mount("composer-button");
  assert.deepEqual(popup.titles(), ["Plan first"]);
  popup.pointer("[role=listbox]", "pointerenter");
  await settle();
  assert.deepEqual(popup.titles(), ["Plan first"]);
  popup.pointer("[role=option]", "click");
  assert.equal(desktop.inserted[0].text, PLAN.text);
  popup.pointer("[role=listbox]", "pointerleave");
  assert.deepEqual([popup.titles(), popup.selected()], [["Another", "Plan first"], "Plan first"]);
});

test("a user who signs in to the same window never sees the previous user's prompts", async (t) => {
  const desktop = await openDesktop(t, { mine: [REVIEW] });
  (await desktop.open("composer-button")).close();

  desktop.settings = Object.freeze({});
  desktop.stored.mine = [TESTS];
  const popup = desktop.mount("composer-button");
  assert.deepEqual(popup.titles(), []);
  await settle();
  assert.deepEqual(popup.titles(), ["Write tests"]);
  popup.close();

  desktop.settings = null;
  assert.deepEqual(desktop.mount("composer-button").titles(), []);
});

test("without prompts, the popup offers to add one and then lists it", async (t) => {
  const desktop = await openDesktop(t);
  const popup = desktop.mount("composer-button");
  popup.focus();
  await settle();
  assert.equal(popup.focused().textContent, "Add a prompt");
  await popup.click("Add a prompt");
  await popup.submit();
  assert.match(popup.text(), /Enter a title of up to 100 characters.*Enter the text to insert/u);
  assert.equal(popup.focused().id, "title");
  popup.type("#title", "  Greet ");
  popup.type("#text", "Hello\n");
  popup.root.querySelector("[name=scope][value=team]").checked = true;
  popup.root.querySelector("[name=scope][value=mine]").checked = false;
  await popup.submit();
  const { input } = desktop.calls.find(({ name }) => name === "save");
  assert.match(input.id, new RegExp(manifest.backend.operations[1].input.properties.id.pattern, "u"));
  assert.deepEqual({ ...input, id: null }, { scope: "team", id: null, title: "Greet", text: "Hello\n", revision: null });
  assert.deepEqual(popup.titles(), ["Greet"]);
  assert.equal(popup.focused().getAttribute("role"), "combobox");

  await popup.click("Manage prompts");
  assert.deepEqual([desktop.opened, popup.isClosed()], [1, true]);
});

test("the popup saves the unsent message as a prompt", async (t) => {
  const desktop = await openDesktop(t, { mine: [REVIEW] });
  const popup = await desktop.open("composer-button");
  assert.equal(desktop.readFor, null);
  await popup.click("Save message as prompt");
  assert.match(popup.text(), /The message box is empty/u);
  desktop.message = { ok: false, reason: "no-composer" };
  await popup.click("Save message as prompt");
  assert.match(popup.text(), /The message box is not available right now/u);

  desktop.message = { ok: true, text: "Explain this\nstep by step" };
  await popup.click("Save message as prompt");
  assert.equal(desktop.readFor, "t1");
  popup.type("#title", "Explain");
  await popup.submit();
  assert.deepEqual(desktop.stored.mine.map(({ title, text }) => ({ title, text })).at(-1), { title: "Explain", text: "Explain this\nstep by step" });
  assert.deepEqual([popup.titles(), popup.selected(), popup.isClosed()], [["Explain", "Review this"], "Explain", false]);
});

test("the panel adds, edits, deletes and restores, and an open popup follows", async (t) => {
  const desktop = await openDesktop(t, { mine: [REVIEW], team: [PLAN] });
  const panel = await desktop.open("settings-section");
  const popup = await desktop.open("composer-button");
  assert.match(panel.text(), /Mine \| Only you.*Team \| Everyone.*Last changed by Ben on /u);

  await panel.click("Edit “Review this”");
  panel.type("#title", "Review again");
  await panel.submit();
  assert.match(panel.text(), /Saved “Review again”\./u);
  assert.equal(panel.focused().getAttribute("aria-label"), "Edit “Review again”");
  assert.deepEqual(popup.titles(), ["Review again", "Plan first"]);

  await panel.click("Delete “Plan first”");
  assert.match(panel.text(), /Delete “Plan first” for everyone\?/u);
  assert.equal(panel.focused().textContent, "Keep");
  await panel.click("Keep");
  assert.equal(desktop.stored.team.length, 1);
  await panel.click("Delete “Plan first”");
  await panel.click("Delete");
  assert.deepEqual([desktop.stored.team, popup.titles()], [[], ["Review again"]]);
  assert.equal(panel.focused().textContent, "Undo");
  await panel.click("Undo");
  assert.deepEqual(desktop.stored.team.map(({ id, title, text }) => ({ id, title, text })), [{ id: PLAN.id, title: PLAN.title, text: PLAN.text }]);
  assert.match(panel.text(), /Restored “Plan first”\./u);
  assert.ok(!panel.buttons().includes("Undo"));
});

test("an edit or delete that someone else overtook changes nothing until the user decides", async (t) => {
  const desktop = await openDesktop(t, { team: [PLAN] });
  const panel = await desktop.open("settings-section");
  const theirs = { ...PLAN, text: "Ben's newer text.", revision: 5 };

  desktop.stored.team = [theirs];
  await panel.click("Delete “Plan first”");
  await panel.click("Delete");
  assert.match(panel.text(), /Ben changed this prompt in the meantime, so it is not deleted.*Ben's newer text.*Delete “Plan first” for everyone\?/u);
  assert.equal(panel.focused().textContent, "Keep");
  assert.deepEqual(desktop.stored.team, [theirs]);
  await panel.click("Keep");
  assert.doesNotMatch(panel.text(), /in the meantime/u);

  await panel.click("Edit “Plan first”");
  panel.type("#text", "My text.");
  desktop.stored.team = [{ ...theirs, revision: 6, text: "Newest." }];
  await panel.submit();
  assert.match(panel.text(), /Ben changed this prompt while you were editing.*Newest\./u);
  assert.equal(panel.root.querySelector("#text").value, "My text.");
  assert.equal(desktop.stored.team[0].text, "Newest.");
  await panel.submit();
  assert.equal(desktop.stored.team[0].text, "My text.");

  await panel.click("Edit “Plan first”");
  desktop.stored.team = [];
  await panel.submit();
  assert.match(panel.text(), /Someone deleted this prompt while you were editing/u);
  assert.deepEqual(panel.buttons(), ["Save mine as new", "Discard mine"]);
  await panel.click("Discard mine");
  assert.deepEqual([desktop.stored.team, panel.titles()], [[], []]);
});

test("a refresh never changes which version a delete confirmation is about", async (t) => {
  const desktop = await openDesktop(t, { team: [PLAN] });
  (await desktop.open("settings-section")).close();
  const change = "x".repeat(300) + " The change is far past the preview.";
  const theirs = { ...PLAN, text: change, revision: 5 };
  desktop.stored.team = [theirs];

  // The panel shows the list it remembers, and the newer one arrives while the user is being asked.
  const panel = desktop.mount("settings-section");
  panel.root.querySelector('[aria-label="Delete “Plan first”"]').click();
  await settle();
  await panel.click("Delete");
  assert.equal(desktop.calls.at(-1).input.revision, PLAN.revision);
  assert.deepEqual(desktop.stored.team, [theirs]);
  assert.match(panel.text(), /The change is far past the preview/u);

  // Now that they have seen it, the user can delete it. A later change still stops them.
  const latest = { ...theirs, text: "Changed again.", revision: 6 };
  desktop.stored.team = [latest];
  await panel.click("Delete");
  assert.deepEqual(desktop.stored.team, [latest]);
  assert.match(panel.text(), /Changed again\./u);
  await panel.click("Delete");
  assert.deepEqual(desktop.stored.team, []);

  await panel.click("Undo");
  await panel.click("Delete “Plan first”");
  desktop.stored.team = [];
  await desktop.open("composer-button");
  assert.match(panel.text(), /Someone else already deleted “Plan first”/u);
  assert.deepEqual(panel.titles(), []);
});

test("a failure explains itself, keeps what the user has, and can be retried", async (t) => {
  const desktop = await openDesktop(t, { mine: [REVIEW] });
  desktop.failure = Object.assign(new Error("Kiroshi could not reach your prompts. Try again."), { code: "wyrd.quick-prompts/storage_unavailable" });
  const panel = await desktop.open("settings-section");
  const popup = await desktop.open("composer-button");
  for (const view of [panel, popup]) assert.match(view.text(), /could not reach your prompts/u);
  desktop.failure = null;
  await popup.click("Retry");
  assert.deepEqual(popup.titles(), ["Review this"]);

  await panel.click("Edit “Review this”");
  panel.type("#text", "Longer text");
  desktop.failure = new Error("There is no room for this prompt.");
  await panel.submit();
  assert.match(panel.text(), /There is no room for this prompt/u);
  assert.equal(panel.root.querySelector("#text").value, "Longer text");
  desktop.failure = null;
  await panel.submit();
  assert.equal(desktop.stored.mine[0].text, "Longer text");
});

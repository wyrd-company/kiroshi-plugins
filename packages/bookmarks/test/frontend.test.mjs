import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import { Window } from "happy-dom";

import { frontendExtensions } from "../../../scripts/kiroshi-contracts.mjs";
import plugin, { linksIn } from "../src/frontend.mjs";
import { createThread } from "./support.mjs";

const { createRegistry, hostView } = frontendExtensions;
const REF = { environmentId: "env-a", threadId: "one" };
const BOARD = { url: "https://github.com/orgs/acme/projects/4", title: "Release board" };
const BRIEF = { url: "https://example.com/brief", title: "Design brief" };

mock.timers.enable({ apis: ["setTimeout"] });
const windows = [];
after(() => Promise.all(windows.map((window) => window.happyDOM.close())));

/** What Kiroshi registers when somebody signs in, with the signal of that sign-in. */
const signIn = () => createRegistry([{ source: "test", definition: plugin, signInSignal: new AbortController().signal }]);

/** happy-dom keeps `ariaLabel` apart from the attribute. */
const nameOf = (node) => node.ariaLabel || node.getAttribute("aria-label") || node.textContent;

/** One person's T3 Code window on `thread`, with Kiroshi's own view host. Parts are plain elements with the same names. */
function openWindow(thread) {
  const window = new Window({ url: "https://kiroshi.example/" });
  windows.push(window);
  const { document } = window;
  const person = { window, opened: [], copied: [], notes: [], calls: 0, registry: signIn(), mount, focused };
  /** The name of what has the focus. A failed check must not hold an element, because printing one prints the whole window. */
  function focused() {
    return nameOf(document.activeElement);
  }
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (url) => void person.copied.push(url) } });

  const button = (name, press) => {
    const node = document.createElement("button");
    node.ariaLabel = name;
    node.addEventListener("click", press);
    return node;
  };
  const createParts = () => ({
    row({ label, href }) {
      const row = document.createElement("a");
      Object.assign(row, { href, textContent: label });
      return row;
    },
    button({ label, activate }) {
      const node = button(label, activate ?? (() => {}));
      node.type = activate ? "button" : "submit";
      return node;
    },
    textField({ label, value = "" }) {
      const [element, input, error] = ["div", "input", "p"].map((tag) => document.createElement(tag));
      Object.assign(input, { ariaLabel: label, value });
      element.append(input, error);
      return { element, input, setError: (message) => void (error.textContent = message) };
    },
    iconButton: (title, _icon, press) => button(title, press),
    menu(_anchor, items) {
      person.menu = Object.fromEntries(items.map(({ title, run }) => [title, run]));
    },
  });

  function mount(point, scope = {}) {
    const element = document.createElement("div");
    document.body.append(element);
    const host = {
      notify: (note) => void person.notes.push(note),
      reportError() {},
      openLink: (url) => void person.opened.push(url),
      onDataChange({ owner, thread: watched }, listener) {
        assert.deepEqual([owner, watched], ["thread", REF]);
        thread.listeners.add(listener);
        return () => void thread.listeners.delete(listener);
      },
      async callOperation(operation, { target, thread: called, input }) {
        person.calls += 1;
        assert.deepEqual([target, called], [{ kind: "controller" }, REF]);
        await settle();
        return { result: structuredClone(thread.call(operation.split("/").at(-1), input)) };
      },
    };
    const [contribution] = person.registry.contributions(point);
    const view = hostView(contribution, { createParts, element, scope: { thread: REF, ...scope }, host, onStateChange() {} });
    const find = (name) => [...element.querySelectorAll("a, button, input")].find((node) => nameOf(node) === name);
    return {
      element,
      view,
      find,
      async press(name) {
        assert.ok(find(name), `${name} is not there`);
        find(name).click();
        await wait();
      },
      async type(name, value) {
        find(name).value = value;
        find(name).dispatchEvent(new window.Event("input", { bubbles: true }));
      },
      lines: () => [...element.querySelectorAll("h2, a, form")].map((node) => (node.tagName === "FORM" ? "form" : node.textContent)),
    };
  }
  return person;
}

/** Lets calls and their answers through, and then `ms` of time pass. */
async function wait(ms = 0) {
  for (let turn = 0; turn < 6; turn += 1) await settle();
  mock.timers.tick(ms);
  for (let turn = 0; turn < 6; turn += 1) await settle();
}

const answer = (text, role = "assistant") => ({ message: { messageId: "m", role, text } });

test("Kiroshi accepts every place of the plugin", () => {
  const registry = signIn();
  assert.deepEqual(registry.diagnostics, []);
  const [surface] = registry.contributions("right-panel-tab");
  assert.deepEqual([surface.title, surface.letter], ["Bookmarks", "K"]);
});

test("a person adds, renames, pins, copies and removes a link in the side panel", async () => {
  const thread = createThread();
  const ana = openWindow(thread);
  const panel = ana.mount("right-panel-tab");
  await wait();
  assert.deepEqual(panel.lines(), []);

  await panel.press("Add a link");
  assert.equal(ana.focused(), "Address");
  await panel.type("Address", "example.com/brief");
  await panel.press("Save");
  assert.match(panel.element.textContent, /An address starts with https:\/\/ or http:\/\/\./u);
  await panel.type("Address", BRIEF.url);
  assert.doesNotMatch(panel.element.textContent, /An address starts/u);
  await panel.press("Save");
  assert.deepEqual(panel.lines(), ["example.com/brief"]);

  await panel.press("More for example.com/brief");
  ana.menu.Edit();
  await panel.type("Name", BRIEF.title);
  await panel.press("Save");
  await panel.press("Pin Design brief to the thread details");
  assert.equal(ana.focused(), "More for Design brief");
  thread.add(BOARD);
  await wait();
  assert.deepEqual(panel.lines(), ["Pinned", "Design brief", "Others", "Release board"]);
  await panel.press("Release board");
  assert.deepEqual(ana.opened, [BOARD.url]);

  await panel.press("More for Release board");
  await ana.menu["Copy link"]();
  assert.deepEqual(ana.copied, [BOARD.url]);
  ana.menu.Remove();
  await wait();
  assert.deepEqual(panel.lines(), ["Pinned", "Design brief"]);
});

test("everybody in the thread sees a change without a reload, and it does not disturb what they type", async () => {
  const thread = createThread();
  thread.add(BRIEF);
  const [ana, ben] = [openWindow(thread), openWindow(thread)];
  const [panel, details] = [ana.mount("right-panel-tab"), ana.mount("thread-details-widget")];
  await wait();
  await panel.press("Add a link");
  await panel.type("Address", "https://exam");
  const field = panel.find("Address");

  const bens = ben.mount("right-panel-tab");
  await wait();
  await bens.press("Pin Design brief to the thread details");
  await wait();
  assert.equal(details.element.textContent, "Design brief");
  assert.deepEqual(panel.lines(), ["Pinned", "Design brief", "form"]);
  assert.equal(ana.focused(), "Address");
  assert.equal(field.value, "https://exam");
});

test("the thread details hold the pinned links and nothing else", async () => {
  const thread = createThread();
  thread.add(BRIEF, BOARD);
  const ana = openWindow(thread);
  const details = ana.mount("thread-details-widget");
  await wait();
  assert.equal(details.element.textContent, "");
  await thread.tool("pin", { url: BOARD.url, pinned: true });
  await wait();
  assert.equal(details.element.textContent, "Release board");
  assert.equal(details.find("Release board").getAttribute("href"), BOARD.url);
});

test("the button under an answer adds the links that are not there yet, says so and goes away", async () => {
  const thread = createThread();
  thread.add(BRIEF);
  const ana = openWindow(thread);
  const button = ana.mount("message-action", answer(`See [the brief](${BRIEF.url}), [the board](${BOARD.url}) and https://example.com/test.`));
  await wait();
  await button.press("Bookmark 2 links");
  assert.ok(button.find("Bookmarked"));
  await wait(2_000);
  assert.equal(button.element.querySelectorAll("button").length, 0);
  assert.deepEqual(thread.call("list").bookmarks.map(({ title }) => title), ["Design brief", "the board", "example.com/test"]);
  // The link is removed again, so the button has something to do again.
  thread.call("remove", { url: BOARD.url });
  await wait();
  assert.ok(button.find("Bookmark the board"));
});

test("the button adds what is missing when it is pressed, also when its name stayed the same", async () => {
  const thread = createThread();
  const [one, two, three] = [1, 2, 3].map((n) => `https://example.com/${n}`);
  thread.add({ url: one, title: "One" });
  const button = openWindow(thread).mount("message-action", answer(`[one](${one}) [two](${two}) [three](${three})`));
  await wait();
  assert.ok(button.find("Bookmark 2 links"));
  thread.call("remove", { url: one });
  thread.add({ url: two, title: "The name that somebody gave" });
  await wait();
  await button.press("Bookmark 2 links");
  assert.deepEqual(thread.call("list").bookmarks.map(({ title }) => title), ["The name that somebody gave", "one", "three"]);
});

test("an answer with very many links is saved whole", async () => {
  const thread = createThread();
  const button = openWindow(thread).mount("message-action", answer(Array.from({ length: 230 }, (_, n) => `https://example.com/${n}`).join("\n")));
  await wait();
  await button.press("Bookmark 230 links");
  assert.equal(thread.call("list").bookmarks.length, 230);
  assert.ok(button.find("Bookmarked"));
});

test("no button stands under a person's message or an answer without links, and an answer that grows gets one", async () => {
  const thread = createThread();
  const ana = openWindow(thread);
  const mine = ana.mount("message-action", answer(BRIEF.url, "user"));
  const growing = ana.mount("message-action", answer("Here is "));
  await wait();
  assert.equal(ana.calls, 0);
  growing.view.update({ thread: REF, ...answer(`Here is [the brief](${BRIEF.url})`) });
  await wait();
  assert.ok(growing.find("Bookmark the brief"));
  assert.equal(mine.element.querySelectorAll("button").length, 0);
});

test("the places of a window share one read of the thread, and read it again only when it changes", async () => {
  const thread = createThread();
  const ana = openWindow(thread);
  const views = [ana.mount("right-panel-tab"), ana.mount("thread-details-widget"), ana.mount("message-action", answer(BRIEF.url))];
  await wait();
  assert.equal(ana.calls, 1);
  await wait(60_000);
  assert.equal(ana.calls, 1);
  thread.add(BOARD);
  await wait();
  assert.equal(ana.calls, 2);
  // What changes while it reads is read once more, and not once each.
  thread.add({ url: "https://example.com/1" });
  await Promise.resolve();
  for (const url of ["https://example.com/2", "https://example.com/3"]) thread.add({ url });
  await wait();
  assert.equal(ana.calls, 4);
  assert.deepEqual(views[0].lines(), ["Release board", "example.com/1", "example.com/2", "example.com/3"]);
  for (const { view } of views) view.dispose();
  thread.add(BRIEF);
  await wait();
  assert.equal(ana.calls, 4);
});

test("the next person to sign in to the same window sees nothing from before", async () => {
  const thread = createThread();
  thread.add({ ...BRIEF });
  thread.call("pin", { url: BRIEF.url, pinned: true });
  const ana = openWindow(thread);
  const before = ana.mount("thread-details-widget");
  await wait();
  before.view.dispose();
  // The same sign-in shows what it knows at once, before any answer.
  assert.equal(ana.mount("thread-details-widget").element.textContent, "Design brief");
  ana.registry = signIn();
  assert.equal(ana.mount("thread-details-widget").element.textContent, "");
});

test("the focus stays in the list when the row that has it is removed", async () => {
  const thread = createThread();
  thread.add(BRIEF, BOARD);
  const ana = openWindow(thread);
  const panel = ana.mount("right-panel-tab");
  await wait();
  for (const [title, next] of [["Design brief", "More for Release board"], ["Release board", "Add a link"]]) {
    panel.find(`More for ${title}`).focus();
    await panel.press(`More for ${title}`);
    ana.menu.Remove();
    await wait();
    assert.equal(ana.focused(), next);
  }
});

test("an address that is too long is refused at the field, and not cut", async () => {
  const thread = createThread();
  const ana = openWindow(thread);
  const panel = ana.mount("right-panel-tab");
  await wait();
  await panel.press("Add a link");
  const long = `https://example.com/${"x".repeat(4_000)}`;
  await panel.type("Address", long);
  await panel.press("Save");
  assert.match(panel.element.textContent, /An address has up to 4,000 characters\./u);
  assert.equal(panel.find("Address").value, long);
  assert.deepEqual(ana.notes, []);
});

test("a change that fails says so, and the form keeps what was typed", async () => {
  const thread = createThread();
  thread.add(BRIEF);
  const ana = openWindow(thread);
  const panel = ana.mount("right-panel-tab");
  await wait();
  await panel.press("Add a link");
  await panel.type("Address", BOARD.url);
  thread.offline = true;
  await panel.press("Save");
  assert.deepEqual(ana.notes, [{ type: "error", title: "The bookmarks were not changed.", description: "The bookmarks could not be reached. Try again." }]);
  assert.equal(panel.find("Address").value, BOARD.url);
  // A read that fails leaves the list as it is.
  await wait();
  assert.deepEqual(panel.lines(), ["Design brief", "form"]);
  assert.equal(ana.notes.length, 1);

  const late = openWindow(thread).mount("right-panel-tab");
  await wait();
  assert.equal(late.view.state.status, "failed");
});

test("a bookmark that somebody removes while it is edited can still be saved", async () => {
  const thread = createThread();
  thread.add(BRIEF);
  const ana = openWindow(thread);
  const panel = ana.mount("right-panel-tab");
  await wait();
  await panel.press("More for Design brief");
  ana.menu.Edit();
  await panel.type("Name", "Brief, second version");
  thread.call("remove", { url: BRIEF.url });
  await wait();
  assert.equal(panel.find("Name").value, "Brief, second version");
  await panel.press("Save");
  assert.deepEqual(panel.lines(), ["Brief, second version"]);
});

test("the links of an answer are those that a reader sees as links", () => {
  const cases = {
    "[Design **brief**](https://example.com/brief \"The brief\")": [BRIEF],
    "Twice: https://example.com/brief and [Design brief](https://example.com/brief)": [BRIEF],
    "(see https://example.com/brief).": [{ url: BRIEF.url }],
    "https://example.com/a_(b), **https://example.com/c**": [{ url: "https://example.com/a_(b)" }, { url: "https://example.com/c" }],
    "[`main.js` and [more]](https://example.com/x_(y))": [{ url: "https://example.com/x_(y)", title: "main.js and [more]" }],
    "[![Build](https://ci.example.com/b.svg)](https://ci.example.com/run)": [{ url: "https://ci.example.com/run", title: "Build" }],
    "![A picture](https://example.com/a.png)": [],
    "`curl https://example.com/api`": [],
    "```sh\ncurl https://example.com/api\n```\nhttps://example.com/brief": [{ url: BRIEF.url }],
    "~~~\nhttps://example.com/unfinished": [],
    "[a file](src/main.js) and [mail](mailto:ana@example.com)": [],
    "<https://example.com/brief>": [{ url: BRIEF.url }],
    "[https://example.com/brief](https://example.com/brief)": [{ url: BRIEF.url, title: "https://example.com/brief" }],
    "[see https://example.com/a](https://example.com/b)": [{ url: "https://example.com/b", title: "see https://example.com/a" }],
    "[see https://example.com/a] and list[0": [{ url: "https://example.com/a" }],
    "[1]: https://example.com/brief": [{ url: BRIEF.url }],
    "\\[Design brief\\](https://example.com/brief)": [{ url: BRIEF.url }],
    "``a ` https://example.com/a`` https://example.com/brief": [{ url: BRIEF.url }],
    "An open ` tick and https://example.com/brief": [{ url: BRIEF.url }],
    "~~~\nhttps://example.com/a\n~~~~\nhttps://example.com/brief": [{ url: BRIEF.url }],
    [`https://example.com/${"x".repeat(4_000)} https://example.com/brief`]: [{ url: BRIEF.url }],
  };
  for (const [markdown, links] of Object.entries(cases)) assert.deepEqual(linksIn(markdown), links, markdown);
});

test("a longer answer takes longer to read in proportion, whatever stands in it", () => {
  const texts = {
    "an open bracket before images": (n) => `[${"![a]".repeat(n)}`,
    "brackets": (n) => "[".repeat(n),
    "closed brackets": (n) => `${"[".repeat(n)}${"]".repeat(n)}`,
    "open images": (n) => "![".repeat(n),
    "backticks": (n) => "`".repeat(n),
    "backticks in the text": (n) => `a ${"`".repeat(n)} b`,
    "single backticks": (n) => "`a ``".repeat(n),
    "tildes": (n) => "~".repeat(n),
    "links that do not end": (n) => "[a](https://example.com/ (".repeat(n),
    "links with an open title": (n) => "[a](https://example.com/ \"b".repeat(n),
    "closing parentheses": (n) => `https://example.com/${")".repeat(n)}`,
    "opening parentheses": (n) => `https://example.com/${"(".repeat(n)}`,
    "points in an address": (n) => `https://example.com/${".".repeat(n)}a`,
    "one long link text": (n) => `[${"[a".repeat(n)}${"]".repeat(n)}](https://example.com/)`,
    "backslashes": (n) => "\\".repeat(n),
  };
  for (const [name, text] of Object.entries(texts)) {
    const started = performance.now();
    linksIn(text(50_000));
    assert.ok(performance.now() - started < 500, `${name}: ${Math.round(performance.now() - started)} ms`);
  }
});

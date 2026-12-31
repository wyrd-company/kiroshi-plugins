import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import { Window } from "happy-dom";

import { frontendExtensions } from "../../../scripts/kiroshi-contracts.mjs";
import plugin, { findPrompts, parsePromptForm, titleOf, wordsOf } from "../src/frontend.mjs";
import { createTeam, listAll, manifest } from "./support.mjs";

const { createRegistry, hostView } = frontendExtensions;
const REF = { environmentId: "env-a", threadId: "one" };
const uuid = (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`;
const REVIEW = { id: uuid("1"), title: "Review this", text: "Review the change.\nBe strict." };
const TESTS = { id: uuid("2"), title: "Write tests", text: "Cover the change with tests." };
const PLAN = { id: uuid("3"), title: "Plan first", text: "Plan before the review." };

mock.timers.enable({ apis: ["setTimeout"] });
const windows = [];
after(() => Promise.all(windows.map((window) => window.happyDOM.close())));

/** What Kiroshi registers when somebody signs in, with the signal of that sign-in. */
const signIn = () => createRegistry([{ source: "test", definition: plugin, signInSignal: new AbortController().signal }]);

/** happy-dom keeps `ariaLabel` apart from the attribute. */
const nameOf = (node) => node.ariaLabel || node.getAttribute("aria-label") || node.textContent;

/** Lets calls and their answers through, and then `ms` of time pass. */
async function wait(ms = 0) {
  for (let turn = 0; turn < 12; turn += 1) await settle();
  mock.timers.tick(ms);
  for (let turn = 0; turn < 12; turn += 1) await settle();
}

function createTeamWith({ mine = [], team: shared = [] }) {
  const team = createTeam();
  for (const prompt of mine) team.as("Ana")("save", { scope: "mine", ...prompt, revision: null });
  for (const prompt of shared) team.as("Ben")("save", { scope: "team", ...prompt, revision: null });
  return team;
}

/** One person's T3 Code window, with Kiroshi's own view host. Parts are plain elements with the same names. */
function openWindow(team, name = "Ana") {
  const window = new Window({ url: "https://kiroshi.example/" });
  windows.push(window);
  const { document } = window;
  const call = team.as(name);
  const person = {
    registry: signIn(),
    failure: null,
    reads: 0,
    notes: [],
    inserted: [],
    settingsOpened: 0,
    insertResult: { ok: true },
    message: { ok: true, text: "" },
    stored: (scope) => listAll(call, scope),
    /** The name of what has the focus. A failed check must not hold an element, because printing one prints the whole window. */
    focused: () => nameOf(document.activeElement),
    mount,
  };

  const button = (label, press) => {
    const node = document.createElement("button");
    node.ariaLabel = label;
    node.addEventListener("click", press);
    return node;
  };
  const createParts = () => ({
    button({ label, activate }) {
      const node = document.createElement("button");
      node.textContent = label;
      node.type = activate ? "button" : "submit";
      if (activate) node.addEventListener("click", activate);
      return node;
    },
    textField({ label, value = "" }) {
      const [element, input, error] = ["div", "input", "p"].map((tag) => document.createElement(tag));
      Object.assign(input, { ariaLabel: label, value });
      element.append(input, error);
      return { element, input, setError: (message) => void (error.textContent = message) };
    },
    iconButton: (title, _icon, press) => button(title, press),
  });

  function mount(point, scope = { thread: REF }) {
    const element = document.createElement("div");
    document.body.append(element);
    let isClosed = false;
    const host = {
      notify: (note) => void person.notes.push(note),
      reportError() {},
      openSettings: () => void (person.settingsOpened += 1),
      close: () => void (isClosed = true),
      insertComposerText(text, { thread }) {
        person.inserted.push({ text, threadId: thread.threadId });
        return person.insertResult;
      },
      readComposerText: () => person.message,
      async callOperation(operation, { target, input }) {
        assert.deepEqual(target, { kind: "controller" });
        const operationName = operation.split("/").at(-1);
        if (operationName === "list" && !input.after && input.scope === "mine") person.reads += 1;
        await settle();
        if (person.failure) throw person.failure;
        return { result: structuredClone(call(operationName, input)) };
      },
    };
    const [contribution] = person.registry.contributions(point);
    const view = hostView(contribution, { createParts, element, scope, host, onStateChange() {} });
    const seen = (node) => !node.closest("[hidden]") && node.tagName !== "STYLE";
    const all = (selector) => [...element.querySelectorAll(selector)].filter(seen);
    const find = (label) => all("button, input, textarea").find((node) => nameOf(node) === label || node.labels?.[0]?.textContent === label);
    return {
      view,
      find,
      isClosed: () => isClosed,
      text: () => all("p, h4, .line, .small").map((node) => node.textContent).filter(Boolean).join(" | "),
      buttons: () => all("button").map(nameOf),
      titles: () => all(".option .line, .prompt .line:first-child").map((node) => node.textContent),
      selected: () => all('[aria-selected="true"] .line').map((node) => node.textContent).join(),
      value: (label) => find(label).value,
      attribute: (label, attribute) => find(label).getAttribute(attribute),
      idOfSelected: () => all('[aria-selected="true"]')[0].id,
      async press(label) {
        assert.ok(find(label), `${label} is not among: ${all("button").map(nameOf)}`);
        find(label).click();
        await wait();
      },
      type(label, value) {
        find(label).value = value;
        find(label).dispatchEvent(new window.Event("input", { bubbles: true }));
      },
      key: (key, init = {}) => find("Search prompts").dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })),
      pointer: (selector, type) => all(selector)[0].dispatchEvent(new window.Event(type, { bubbles: true })),
      async submit() {
        all("form")[0].dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        await wait();
      },
    };
  }
  person.open = async (point) => {
    const opened = mount(point);
    await wait();
    return opened;
  };
  return person;
}

const said = (text, role = "user") => ({ thread: REF, message: { messageId: "m", role, text } });

test("Kiroshi accepts every place, and the form takes what the backend takes", () => {
  const registry = signIn();
  assert.deepEqual(registry.diagnostics, []);
  const { title, text } = manifest.kiroshi.backend.operations.find(({ name }) => name.endsWith("/save")).input.properties;
  const longest = { title: "t".repeat(title.maxLength), text: "x".repeat(text.maxLength) };
  assert.deepEqual(parsePromptForm(longest).errors, {});
  assert.deepEqual(Object.keys(parsePromptForm({ title: `${longest.title}t`, text: `${longest.text}x` }).errors), ["title", "text"]);
  assert.deepEqual(Object.keys(parsePromptForm({ title: " ", text: "\n" }).errors), ["title", "text"]);
});

test("a search matches every word in the title or text, titles first", () => {
  const titles = (query) => findPrompts([PLAN, TESTS, REVIEW], query).map(({ title }) => title);
  assert.deepEqual(titles(""), ["Plan first", "Review this", "Write tests"]);
  assert.deepEqual(titles(" REVIEW"), ["Review this", "Plan first"]);
  assert.deepEqual(titles("tests change"), ["Write tests"]);
  assert.deepEqual(titles("nothing"), []);
});

test("a message gives its first sentence as the title, and the names of what was attached", () => {
  assert.equal(titleOf("\n  Fix v1.2 of the form. Then test it.\nMore"), "Fix v1.2 of the form");
  assert.equal(titleOf("Find out why some payments fail, and keep the links."), "Find out why some payments fail");
  assert.equal(titleOf("Hi, please look at the form."), "Hi, please look at the form");
  assert.equal(titleOf("..."), "...");
  assert.equal(titleOf(`${"word ".repeat(40)}`), "word ".repeat(20).trim());
  assert.equal(titleOf("👩".repeat(80)), "👩".repeat(50));
  assert.equal(titleOf(`x${"👩".repeat(80)}`), `x${"👩".repeat(49)}`);
  assert.equal(wordsOf("Look at ![Screenshot](t3-context://v1/image/a1) and [this](https://example.com)"), "Look at Screenshot and [this](https://example.com)");
  assert.equal(wordsOf(" ![Screenshot](t3-context://v1/image/a1)\n"), "");
  const quote = "[Assistant quote](t3-citation://v1/env/thread/message%3A1?text=The+form&start=0&end=8";
  assert.equal(wordsOf(`${quote}&comment=Is+this+%28still%29+right%3F) Check it.`), "Is this (still) right? Check it.");
  assert.equal(wordsOf(`${quote}) Check it.`), "Check it.");
  assert.equal(wordsOf(`${quote})`), "");
  const start = performance.now();
  for (const text of ["[", "![", "[a](t3-context:", "[a](t3-citation:x", " \n", ".!", "\n"]) titleOf(wordsOf(text.repeat(100_000)));
  assert.ok(performance.now() - start < 2_000);
});

for (const point of ["composer-button", "cite-button"]) {
  test(`${point}: a person finds a prompt by keyboard and inserts it for the thread on screen`, async () => {
    const ana = openWindow(createTeamWith({ mine: [TESTS, REVIEW], team: [PLAN] }));
    const popup = ana.mount(point);
    await wait();
    popup.view.focus?.();
    popup.find("Search prompts").focus();
    // Only the entry that Enter inserts shows its text, and nothing says who wrote a prompt.
    assert.equal(popup.text(), "Mine | Review this | Review the change. Be strict. | Write tests | Team | Plan first");
    popup.key("ArrowUp");
    assert.equal(popup.selected(), "Plan first");
    popup.key("ArrowDown");
    popup.key("ArrowDown");
    assert.equal(popup.selected(), "Write tests");
    assert.equal(popup.text(), "Mine | Review this | Write tests | Cover the change with tests. | Team | Plan first");
    assert.equal(popup.attribute("Search prompts", "aria-activedescendant"), popup.idOfSelected());

    popup.type("Search prompts", "review");
    assert.deepEqual([popup.titles(), popup.selected()], [["Review this", "Plan first"], "Review this"]);
    popup.key("Enter", { isComposing: true });
    assert.deepEqual(ana.inserted, []);
    popup.key("Enter");
    assert.deepEqual(ana.inserted, [{ text: REVIEW.text, threadId: "one" }]);
    assert.equal(popup.isClosed(), true);

    popup.type("Search prompts", "nothing");
    assert.equal(popup.text(), "No prompt has these words.");
    assert.equal(popup.attribute("Search prompts", "aria-expanded"), "false");
    popup.key("Enter");
    assert.equal(ana.inserted.length, 1);
  });
}

test("a refused insert keeps the popup open and says why", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  ana.insertResult = { ok: false, reason: "no-composer" };
  const popup = await ana.open("composer-button");
  popup.pointer(".option", "click");
  assert.match(popup.text(), /Your message is not in reach right now/u);
  assert.equal(popup.isClosed(), false);
});

test("the popup opens with the last list, and entries under the pointer stay until it leaves", async () => {
  const team = createTeamWith({ team: [PLAN] });
  const ana = openWindow(team);
  (await ana.open("composer-button")).view.dispose();

  const [{ revision }] = ana.stored("team");
  team.as("Ben")("save", { scope: "team", ...PLAN, text: "Changed.", revision });
  team.as("Ben")("save", { scope: "team", ...PLAN, id: uuid("4"), title: "Another", revision: null });
  const popup = ana.mount("composer-button");
  assert.deepEqual(popup.titles(), ["Plan first"]);
  popup.pointer(".results", "pointerenter");
  await wait();
  assert.deepEqual(popup.titles(), ["Plan first"]);
  popup.pointer(".option", "click");
  assert.equal(ana.inserted[0].text, PLAN.text);
  popup.pointer(".results", "pointerleave");
  assert.deepEqual([popup.titles(), popup.selected()], [["Another", "Plan first"], "Plan first"]);
});

test("a person who signs in to the same window never sees the previous person's prompts", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  assert.deepEqual((await ana.open("composer-button")).titles(), ["Review this"]);
  ana.registry = signIn();
  assert.deepEqual(ana.mount("composer-button").titles(), []);
});

test("without prompts, the popup offers to add one and then lists it", async () => {
  const ana = openWindow(createTeam());
  const popup = ana.mount("composer-button");
  popup.find("Search prompts").focus();
  await wait();
  assert.deepEqual([popup.text(), ana.focused()], ["No prompts yet.", "Add a prompt"]);
  await popup.press("Add a prompt");
  await popup.submit();
  assert.match(popup.text(), /Enter a title of up to 100 characters.*Enter the text to insert/u);
  assert.equal(ana.focused(), "Title");
  popup.type("Title", "  Greet ");
  popup.type("Text", "Hello\n");
  assert.doesNotMatch(popup.text(), /Enter/u);
  popup.find("Share with my team").checked = true;
  await popup.submit();
  const [prompt] = ana.stored("team");
  assert.deepEqual([prompt.title, prompt.text], ["Greet", "Hello\n"]);
  assert.match(prompt.id, new RegExp(manifest.kiroshi.backend.operations[1].input.properties.id.pattern, "u"));
  assert.deepEqual([popup.titles(), ana.focused()], [["Greet"], "Search prompts"]);

  await popup.press("Manage prompts");
  assert.deepEqual([ana.settingsOpened, popup.isClosed()], [1, true]);
});

test("the popup saves the unsent message or comment as a prompt", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  const comment = await ana.open("cite-button");
  await comment.press("Save this comment as a prompt");
  assert.match(comment.text(), /Your comment is empty/u);

  const popup = await ana.open("composer-button");
  ana.message = { ok: false, reason: "no-composer" };
  await popup.press("Save this message as a prompt");
  assert.match(popup.text(), /Your message is not in reach right now/u);

  ana.message = { ok: true, text: "Explain this\nstep by step" };
  await popup.press("Save this message as a prompt");
  assert.deepEqual([popup.value("Title"), popup.value("Text")], ["Explain this", "Explain this\nstep by step"]);
  await popup.submit();
  assert.deepEqual(ana.stored("mine").map(({ title }) => title).sort(), ["Explain this", "Review this"]);
  assert.deepEqual([popup.titles(), popup.selected(), popup.isClosed()], [["Explain this", "Review this"], "Explain this", false]);
});

test("the button under a message saves it once, and shows only where it would do something", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  const message = ana.mount("message-action", said("Find the cause. Then fix it."));
  const others = [REVIEW.text, "x".repeat(20_001), "![Screenshot](t3-context://v1/image/a1)", "  "].map((text) => ana.mount("message-action", said(text)));
  const answer = ana.mount("message-action", said("An answer", "assistant"));
  await wait();
  assert.equal(ana.reads, 1);
  for (const each of [...others, answer]) assert.deepEqual(each.buttons(), []);

  const popup = await ana.open("composer-button");
  message.find("Save as a prompt").click();
  await message.press("Save as a prompt");
  assert.deepEqual(message.buttons(), ["Saved as a prompt"]);
  assert.deepEqual(ana.stored("mine").map(({ title, text }) => `${title}: ${text}`).sort(), ["Find the cause: Find the cause. Then fix it.", `Review this: ${REVIEW.text}`]);
  assert.deepEqual(popup.titles(), ["Find the cause", "Review this"]);
  await wait(2_000);
  assert.deepEqual(message.buttons(), []);
});

test("a message that could not be saved keeps its button and says why", async () => {
  const ana = openWindow(createTeam());
  const message = ana.mount("message-action", said("Find the cause"));
  await wait();
  ana.failure = new Error("There is no room for this prompt.");
  await message.press("Save as a prompt");
  assert.equal(ana.notes[0].description, "There is no room for this prompt.");
  assert.deepEqual(message.buttons(), ["Save as a prompt"]);
});

test("the settings add, edit, delete and restore, and an open popup follows", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW], team: [PLAN] }));
  const panel = await ana.open("settings-section");
  const popup = await ana.open("composer-button");
  assert.match(panel.text(), /^Mine \| Review this \| .* \| Team \| Plan first \| Plan before the review\. \| Ben changed it on /u);

  await panel.press("Edit “Review this”");
  panel.type("Title", "Review again");
  await panel.submit();
  assert.equal(ana.focused(), "Edit “Review again”");
  assert.deepEqual(popup.titles(), ["Review again", "Plan first"]);

  await panel.press("Delete “Plan first”");
  assert.match(panel.text(), /Delete it for everyone\?/u);
  assert.equal(ana.focused(), "Keep");
  await panel.press("Keep");
  assert.equal(ana.focused(), "Delete “Plan first”");
  await panel.press("Delete “Plan first”");
  await panel.press("Delete");
  assert.deepEqual([ana.stored("team"), popup.titles(), ana.focused()], [[], ["Review again"], "Undo"]);
  await panel.press("Undo");
  assert.deepEqual(ana.stored("team").map(({ id, title, text }) => ({ id, title, text })), [PLAN]);
  assert.equal(ana.focused(), "Edit “Plan first”");
  assert.equal(panel.buttons().includes("Undo"), false);
});

test("a change by somebody else meanwhile changes nothing until the person decides", async () => {
  const team = createTeamWith({ team: [PLAN] });
  const ana = openWindow(team);
  const panel = await ana.open("settings-section");
  const bens = (text) => team.as("Ben")("save", { scope: "team", ...PLAN, text, revision: ana.stored("team")[0]?.revision ?? null });

  bens(`${"x".repeat(300)} Far past the preview.`);
  await panel.press("Delete “Plan first”");
  await panel.press("Delete");
  assert.match(panel.text(), /Ben changed this prompt in the meantime, so it is not deleted.*Far past the preview\..*Delete it for everyone\?/u);
  assert.equal(ana.focused(), "Keep");
  await panel.press("Keep");
  assert.doesNotMatch(panel.text(), /in the meantime/u);

  await panel.press("Edit “Plan first”");
  panel.type("Text", "My text.");
  bens("Newest.");
  await panel.submit();
  assert.match(panel.text(), /Ben changed this prompt while you were editing.*Newest\./u);
  assert.deepEqual([panel.value("Text"), ana.stored("team")[0].text], ["My text.", "Newest."]);
  await panel.submit();
  assert.equal(ana.stored("team")[0].text, "My text.");

  await panel.press("Edit “Plan first”");
  team.as("Ben")("delete", { scope: "team", id: PLAN.id, revision: ana.stored("team")[0].revision });
  await panel.submit();
  assert.match(panel.text(), /Someone deleted this prompt while you were editing/u);
  assert.deepEqual(panel.buttons(), ["Discard mine", "Save mine as new"]);
  await panel.press("Discard mine");
  assert.deepEqual([ana.stored("team"), panel.titles()], [[], []]);
});

test("a read leaves the open form alone, and never changes which version a question is about", async () => {
  const team = createTeamWith({ mine: [REVIEW], team: [PLAN] });
  const ana = openWindow(team);
  (await ana.open("settings-section")).view.dispose();
  const [{ revision }] = ana.stored("team");
  team.as("Ben")("save", { scope: "team", ...PLAN, text: "Newer.", revision });
  // The settings show the list this window knows, and the newer one arrives while the person is asked.
  const panel = ana.mount("settings-section");
  panel.find("Delete “Plan first”").click();
  await panel.press("Delete");
  assert.equal(ana.stored("team")[0].text, "Newer.");

  await panel.press("Edit “Review this”");
  panel.type("Text", "Half a sen");
  panel.find("Text").focus();
  const field = panel.find("Text");
  await ana.open("composer-button");
  assert.equal(panel.find("Text") === field && field.ownerDocument.activeElement === field, true);
  assert.equal(panel.value("Text"), "Half a sen");
});

test("a failure explains itself, keeps what was typed, and can be tried again", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  ana.failure = new Error("Kiroshi could not reach your prompts. Try again.");
  const panel = await ana.open("settings-section");
  const popup = await ana.open("composer-button");
  for (const each of [panel, popup]) assert.match(each.text(), /could not reach your prompts/u);
  ana.failure = null;
  await popup.press("Try again");
  assert.deepEqual(popup.titles(), ["Review this"]);
  assert.doesNotMatch(panel.text(), /could not reach/u);

  await panel.press("Edit “Review this”");
  panel.type("Text", "Longer text");
  ana.failure = new Error("There is no room for this prompt.");
  await panel.submit();
  assert.match(panel.text(), /There is no room for this prompt/u);
  ana.failure = null;
  await panel.submit();
  assert.equal(ana.stored("mine")[0].text, "Longer text");
});

test("a view that closes while it reads leaves the reading to the next one", async () => {
  const ana = openWindow(createTeamWith({ mine: [REVIEW] }));
  ana.mount("composer-button").view.dispose();
  const popup = await ana.open("composer-button");
  assert.deepEqual(popup.titles(), ["Review this"]);
});

import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";

import { Window } from "happy-dom";

import { frontendExtensions } from "../../../scripts/kiroshi-contracts.mjs";
import { invoke, resume } from "../src/backend.mjs";
import plugin from "../src/frontend.mjs";
import { createThreadStore } from "../src/thread-store.mjs";
import { ANA, BEN as BENS_NAMES, KEY, manifest, scratchDirectory, THREADS } from "./support.mjs";

const { createRegistry, hostView, hostThreadField, fieldDisplayText } = frontendExtensions;
const SERVER = { kind: "agent", agentId: "agent-1", environmentId: "env-a" };
const BEN = { ...BENS_NAMES, sshPublicKey: KEY };
const CAROL = { name: "Carol Diaz", defaultEmail: "carol@example.com", sshPublicKey: "ssh-ed25519 AAAACarol" };
const refTo = (threadId) => ({ environmentId: SERVER.environmentId, threadId });
const failure = (code, reason) => Object.assign(new Error("The request does not match the declared API version's schema."), { code, reason });

const windows = [];
after(() => Promise.all(windows.map((window) => window.happyDOM.close())));
const warnings = [];
console.warn = (...words) => void warnings.push(words.join(" "));

/** Lets calls and their answers through. */
async function wait() {
  for (let turn = 0; turn < 12; turn += 1) await settle();
}

/** A T3 Code server with the plugin's own backend and the records that it writes. */
function createServer(t) {
  const state = join(scratchDirectory(t), "state");
  process.env.KIROSHI_GIT_IDENTITY_STATE_DIR = state;
  const server = {
    calls: [],
    /** What the owner set, as Kiroshi gives it to the backend. No window sees it. */
    owner: {},
    /** Called with each call before it is answered. It can throw what Kiroshi answers, or wait. */
    before: async () => {},
    /** Called with each answer before it arrives. */
    after: async () => {},
    names: () => server.calls.map(({ name }) => name),
    bind: (threadId, settings) => run("bind-thread-identity", { threadId, settings, input: { replace: true } }),
    ownerOf: (threadId) => run("get-thread-identity", { threadId, settings: {} }).identity?.name ?? null,
    run,
  };
  function run(name, { threadId, settings, input = {} }) {
    let reply = invoke({ operation: `wyrd.git-identity/v1/${name}`, input, target: SERVER, ...(threadId === undefined ? {} : { thread: refTo(threadId) }) });
    // T3 Code has no parent for these threads.
    while (reply[0] === 1) reply = resume({ result: reply[1].operation === "thread.read" ? { thread: {} } : { settings, owner: server.owner } });
    assert.equal(reply[0], 0);
    return structuredClone(reply[1]);
  }
  return server;
}

/** One person's T3 Code window, with Kiroshi's own view host. Parts are plain elements with the names of T3 Code's. */
function openWindow(server, settings) {
  const window = new Window({ url: "https://kiroshi.example/" });
  windows.push(window);
  const { document } = window;
  const listeners = { settings: new Set(), targets: new Set() };
  const person = { settings, notes: [], opened: 0, signIn, mount, open, menu, send, field, saveSettings, changeServers, focused: () => document.activeElement.ariaLabel || document.activeElement.textContent };
  signIn();

  function signIn() {
    person.signOut?.abort();
    person.signOut = new AbortController();
    person.registry = createRegistry([{ source: "test", definition: plugin, signInSignal: person.signOut.signal, granted: manifest.kiroshi.uses }]);
  }
  const tell = (kind) => [...listeners[kind]].forEach((listener) => listener());
  function saveSettings(next) {
    person.settings = next;
    tell("settings");
  }
  function changeServers() {
    tell("targets");
  }
  const subscribe = (kind) => (listener) => (listeners[kind].add(listener), () => void listeners[kind].delete(listener));

  const host = {
    notify: (note) => void person.notes.push(note),
    reportError: assert.fail,
    openSettings: () => void (person.opened += 1),
    getSettings: () => person.settings && { effective: person.settings },
    onSettingsChange: subscribe("settings"),
    activeTargets: () => [SERVER],
    onActiveTargetsChange: subscribe("targets"),
    // Kiroshi's host for a view and a check has the signal of the sign-in, and its host for a menu does not.
    async callOperation(operation, { target, thread, input, signal }) {
      const name = operation.split("/").at(-1);
      // As Kiroshi's API takes it.
      assert.deepEqual(target, { kind: "server", environmentId: SERVER.environmentId });
      const declared = manifest.kiroshi.backend.operations.find((each) => each.name === operation);
      assert.equal(thread !== undefined, declared.thread === "required", name);
      assert.ok(JSON.stringify({ operation, target, thread, input }).length < 60 * 1024, "Kiroshi takes 64 KB");
      const call = { name, threadId: thread?.threadId, input };
      server.calls.push(call);
      await settle();
      await server.before(call);
      if (signal?.aborted) throw failure("cancelled");
      const result = server.run(name, { ...call, settings: person.settings ?? {} });
      await server.after(call);
      return { callId: "c", result };
    },
  };

  const button = (name, press) => {
    const node = document.createElement("button");
    node.ariaLabel = name;
    node.addEventListener("click", press);
    return node;
  };
  const createParts = () => ({
    iconButton: (title, _icon, press) => button(title, press),
    row({ label, title, tone, value, details, expanded, action, activate }) {
      const row = document.createElement("div");
      row.dataset.row = "";
      const main = document.createElement(details || activate ? "button" : "span");
      if (activate) main.addEventListener("click", activate);
      main.textContent = label;
      main.title = title ?? label;
      row.append(main);
      if (tone) row.dataset.tone = tone;
      if (action) row.append(action);
      if (value) row.dataset.value = value;
      if (details) {
        // happy-dom keeps `ariaExpanded` apart from the attribute, and a browser does not.
        const show = (open) => {
          details.hidden = !open;
          main.ariaExpanded = String(open);
          main.setAttribute("aria-expanded", String(open));
        };
        show(expanded ?? false);
        main.addEventListener("click", () => show(details.hidden));
        row.append(details);
      }
      return row;
    },
  });

  function mount(point, threadId, isServerThread = true) {
    const element = document.createElement("div");
    document.body.append(element);
    const scope = (id, started) => ({ thread: refTo(id), project: null, isServerThread: started, ...(point === "message-check" ? { limitReached: false, message: null } : {}) });
    const [contribution] = person.registry.contributions(point);
    const view = hostView(contribution, { createParts, element, scope: scope(threadId, isServerThread), host, onStateChange: ({ status, message }) => assert.notEqual(status, "failed", message) });
    const buttons = () => [...element.querySelectorAll("button")];
    const place = {
      element,
      close: () => view.dispose(),
      go: (id, started = true) => view.update(scope(id, started)),
      /** What a reader sees: the row, its actions and what an open row shows. */
      get text() {
        const row = element.querySelector("[data-row]");
        if (!row) return element.textContent;
        const words = [row.querySelector("button, span").textContent, ...buttons().filter(({ ariaLabel }) => ariaLabel).map(({ ariaLabel }) => `[${ariaLabel}]`)];
        if (row.dataset.value) words.push(`(${row.dataset.value})`);
        const list = row.querySelector("dl");
        if (list && !list.hidden) words.push([...list.children].map(({ textContent }) => textContent).join(" "));
        return `${row.dataset.tone ? "! " : ""}${words.join(" ")}`;
      },
      get tooltip() {
        return element.querySelector("[title]")?.title ?? null;
      },
      button: (name) => buttons().find((node) => (node.ariaLabel || node.textContent) === name),
      async press(name) {
        assert.ok(place.button(name), `${name} is not there: ${place.text}`);
        place.button(name).focus();
        place.button(name).click();
        await wait();
      },
    };
    return place;
  }

  /** Opens a thread as T3 Code does. The thread details can be closed, and the message box is always there. */
  async function open(threadId, { isServerThread = true, details = true } = {}) {
    const composer = mount("message-check", threadId, isServerThread);
    const row = details ? mount("thread-details-widget", threadId, isServerThread) : null;
    await wait();
    return { row, composer, close: () => [composer, row].forEach((place) => place?.close()) };
  }

  function menu(threadId) {
    const opened = new AbortController();
    const [{ contribution }] = person.registry.contributions("thread-menu");
    const items = contribution.items({ scope: { thread: refTo(threadId), project: null, isServerThread: true }, host, signal: opened.signal });
    // Kiroshi ends the signal of a menu once the chosen entry has run.
    return Object.fromEntries(items.map(({ title, run }) => [title, async () => {
      try {
        await run();
      } finally {
        opened.abort();
      }
    }]));
  }

  async function send(threadId, signal = new AbortController().signal) {
    const [{ contribution }] = person.registry.contributions("message-check");
    return contribution.check({ messageId: "m", thread: refTo(threadId), project: refTo("p"), isServerThread: false, providerInstanceId: "codex", model: "m", delivery: "new-turn" }, { ...host, signInSignal: person.signOut.signal, signal });
  }

  function field(threadIds) {
    const [contribution] = person.registry.contributions("thread-field");
    const hosted = hostThreadField(contribution, { ...host, threads: threadIds.map(refTo) });
    return { hosted, values: () => [...hosted.values.values()].map((value) => fieldDisplayText(hosted.current, value)) };
  }
  return person;
}

test("Kiroshi accepts every place, and only the row in the thread details and the menus show at first", () => {
  const registry = createRegistry([{ source: "test", definition: plugin, signInSignal: new AbortController().signal, granted: manifest.kiroshi.uses }]);
  assert.deepEqual(registry.diagnostics, []);
  assert.deepEqual(plugin.contributions.map(({ point, startsHidden = false }) => [point, startsHidden]), [
    ["thread-details-widget", false], ["composer-below", true], ["thread-menu", false], ["message-check", false], ["thread-field", false],
  ]);
  assert.deepEqual(registry.contributions("thread-field")[0].capabilities, ["group", "filter"]);
  const source = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(/mu);
});

for (const [kind, threadId] of Object.entries(THREADS)) {
  test(`opening a thread gives it one identity, and nobody is asked again: ${kind}`, async (t) => {
    const server = createServer(t);
    const ben = openWindow(server, BEN);
    const { row } = await ben.open(threadId);
    assert.equal(row.text, "Ben Ito");
    assert.equal(row.tooltip, "Commits as Ben Ito");
    assert.equal(server.ownerOf(threadId), "Ben Ito");
    assert.deepEqual(server.names(), ["bind-thread-identity"]);

    // Somebody else in the thread sees whose it is, and it stays that.
    const ana = openWindow(server, ANA);
    const there = await ana.open(threadId);
    assert.equal(there.row.text, "Ben Ito [Use my identity]");
    assert.equal(server.ownerOf(threadId), "Ben Ito");
    await there.row.press("Use my identity");
    assert.equal(there.row.text, ANA.name);
    assert.equal(server.ownerOf(threadId), ANA.name);
  });
}

test("a thread that is opened gets its identity also while the thread details are closed", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  await ben.open("one", { details: false });
  assert.equal(server.ownerOf("one"), "Ben Ito");
  assert.equal((await ben.open("two", { details: false })).composer.element.textContent, "");
});

test("a place that closes does not take the question of another one down with it", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  const composer = ben.mount("message-check", "one");
  const row = ben.mount("thread-details-widget", "one");
  server.before = async () => composer.close();
  await wait();
  assert.equal(row.text, "Ben Ito");
  assert.equal(server.ownerOf("one"), "Ben Ito");
});

test("the row opens to the email and the key, and stays open while the thread's answer changes", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  const { row } = await carol.open("one");
  await row.press("Ben Ito");
  assert.equal(row.text, "Ben Ito [Use my identity] Email ben@example.com SSH key Set");
  await row.press("Use my identity");
  assert.equal(row.text, "Carol Diaz Email carol@example.com SSH key Set");
  assert.equal(carol.focused(), "Carol Diaz");
  row.go("two");
  await wait();
  assert.equal(row.text, "Carol Diaz");
});

test("a new thread shows the name it will use, and has it before its first message leaves", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  const { row, composer } = await ben.open("draft", { isServerThread: false });
  assert.equal(row.text, "Ben Ito");
  assert.equal(server.calls.length, 0);
  assert.deepEqual(await ben.send("draft"), { action: "send" });
  assert.equal(server.ownerOf("draft"), "Ben Ito");
  assert.deepEqual(await ben.send("draft"), { action: "send" });
  assert.deepEqual(server.names(), ["bind-thread-identity"]);
  composer.go("draft");
  row.go("draft");
  await wait();
  assert.equal(row.text, "Ben Ito");
});

test("a message is never kept back, whatever becomes of the identity", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  const { row, composer } = await ben.open("draft", { isServerThread: false });
  server.before = async () => { throw failure("unavailable", "no_agent"); };
  assert.deepEqual(await ben.send("draft"), { action: "send" });
  assert.equal(row.text, "! Git identity not saved [Try again]");

  // Kiroshi sends it after two seconds without an answer, and ends the call. The thread then asks for itself.
  const late = new AbortController();
  server.before = () => new Promise((answer) => late.signal.addEventListener("abort", answer));
  const sent = ben.send("draft", late.signal);
  await wait();
  late.abort();
  server.before = async () => {};
  assert.deepEqual(await sent, { action: "send" });
  composer.go("draft");
  await wait();
  assert.equal(row.text, "Ben Ito");
});

test("a failure says in a person's words what failed and why, and one press tries again", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  const reasons = {
    invalid_input: [["malformed_request"], /Something went wrong in Kiroshi\. Try again/u],
    unavailable: [["incompatible"], /too old for Git Identity\. A service owner has to update it/u],
    timeout: [[], /did not answer\. Try again/u],
    denied: [["no_pairing"], /not connected to this server for you/u],
    "wyrd.git-identity/folder_unavailable": [[], /cannot use its folder on this server\. Tell whoever runs the server/u],
    "wyrd.git-identity/server_unavailable": [[], /busy or away\. Try again in a moment/u],
    "wyrd.git-identity/settings_unavailable": [[], /Your name and email could not be read/u],
  };
  warnings.length = 0;
  for (const [code, [[reason], words]] of Object.entries(reasons)) {
    server.before = async () => { throw failure(code, reason); };
    const { row, close } = await ben.open(`thread of ${code}`);
    assert.equal(row.text, "! Git identity not saved [Try again]");
    assert.match(row.tooltip, words, code);
    assert.doesNotMatch(`${row.text} ${row.tooltip}`, /schema|API|undefined/u);
    assert.match(warnings.pop(), new RegExp(`${code}.*does not match the declared API version's schema`, "u"));

    // It fails once more, and the button says meanwhile that it is at work.
    row.button("Try again").click();
    assert.equal(row.button("Try again").ariaDisabled, "true");
    await wait();
    assert.notEqual(row.button("Try again").ariaDisabled, "true");
    server.before = async () => {};
    await row.press("Try again");
    assert.equal(row.text, "Ben Ito");
    assert.equal(ben.focused(), "Ben Ito");
    close();
  }
});

test("a server that comes back is asked again by itself, and what is known stays meanwhile", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, BEN);
  const { row } = await ben.open("one");
  server.before = async () => { throw failure("unavailable", "agent_disconnected"); };
  ben.changeServers();
  await wait();
  assert.equal(row.text, "Ben Ito");
  row.go("two");
  await wait();
  assert.equal(row.text, "! Git identity not saved [Try again]");
  server.before = async () => {};
  ben.changeServers();
  await wait();
  assert.equal(row.text, "Ben Ito");
});

test("a switch that fails says so, and trying again finishes it", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  const { row } = await carol.open("one");
  server.before = async () => { throw failure("interrupted"); };
  await row.press("Use my identity");
  assert.equal(row.text, "! Git identity not saved [Try again]");
  server.before = async () => {};
  await row.press("Try again");
  assert.equal(row.text, "Carol Diaz");
  assert.equal(server.ownerOf("one"), "Carol Diaz");
});

/** Gives a thread Ben's identity as `kiroshi-git-identity register` does, from what the server knows of Ben. */
function giveToken(threadId, until) {
  const store = createThreadStore(process.env);
  store.writePeople({ ben: BEN });
  store.writeToken(threadId, "kynes.ben.secret", store.readPeople().ben, "ben", until);
}

test("the row says that an identity came with a token, and what its end is", async (t) => {
  const server = createServer(t);
  const until = new Date(Date.now() + 3_600_000);
  const far = new Date(Date.now() + 400 * 24 * 3_600_000);
  giveToken("one", until.toISOString());
  const ben = openWindow(server, BEN);
  const { row } = await ben.open("one");
  assert.equal(row.text, "Ben Ito (Token)");
  assert.match(row.tooltip, /^Commits as Ben Ito with a Kynes token until [A-Z][a-z]+ \d+, \d+:\d+.*\. Then as whoever opens it next\.$/u);
  await row.press("Ben Ito");
  assert.match(row.text, new RegExp(`Kynes token Until [A-Z][a-z]+ ${until.getDate()}, \\d+:\\d+.* After the token Whoever opens it next$`, "u"));
  for (const [threadId, end, words] of [["far", far.toISOString(), new RegExp(`Until [A-Z][a-z]+ ${far.getDate()}, ${far.getFullYear()} After`, "u")], ["open", null, /Until it is revoked After/u]]) {
    giveToken(threadId, end);
    const other = await ben.open(threadId);
    await other.row.press("Ben Ito");
    assert.match(other.row.text, words);
  }

  // For somebody else, what they can do stands there instead. It does not look as if it had taken effect: the
  // token decides until it ends, and the row opens to say who comes after it.
  const carol = openWindow(server, CAROL);
  const there = await carol.open("one");
  assert.equal(there.row.text, "Ben Ito [Use my identity after the token]");
  await there.row.press("Use my identity after the token");
  assert.match(there.row.text, /^Ben Ito \(Token\) Email ben@example\.com SSH key Set Kynes token Until .* After the token You$/u);
  assert.match(there.row.tooltip, /\. Then as you\.$/u);
  assert.equal(server.ownerOf("one"), "Ben Ito");
  // Others read who that is.
  const dan = await openWindow(server, { ...CAROL, name: "Dan Kim", defaultEmail: "dan@example.com" }).open("one");
  await dan.row.press("Ben Ito");
  assert.match(dan.row.text, /^Ben Ito \[Use my identity after the token\] .* After the token Carol Diaz$/u);
});

test("the row changes by itself when the token ends, to the person who chose the thread", async (t) => {
  const server = createServer(t);
  server.bind("one", CAROL);
  giveToken("one", new Date(Date.now() + 1_000).toISOString());
  const carol = openWindow(server, CAROL);
  const { row } = await carol.open("one");
  assert.equal(row.text, "Ben Ito (Token)");
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  await wait();
  assert.equal(row.text, "Carol Diaz");
});

test("the menu of a thread with a token says that the choice waits for it", async (t) => {
  const server = createServer(t);
  giveToken("one", null);
  const carol = openWindow(server, CAROL);
  (await carol.open("one")).close();
  await carol.menu("one")["Use my Git identity after the token"]();
  assert.deepEqual(carol.notes.map(({ type, title }) => [type, title]), [["info", "The Kynes token comes first"]]);
  assert.match(carol.notes[0].description, /^This thread commits as Ben Ito until it is revoked\. Then it commits as you\.$/u);
  assert.equal(server.ownerOf("one"), "Ben Ito");
});

test("a token that ended while the thread is open makes way for the person who chose it, or who sends the next message", async (t) => {
  const server = createServer(t);
  giveToken("one", null);
  const carol = openWindow(server, CAROL);
  const { row } = await carol.open("one");
  assert.deepEqual(await carol.send("one"), { action: "send" });
  assert.equal(row.text, "Ben Ito [Use my identity after the token]");
  // The helper deletes a token that was revoked.
  rmSync(join(process.env.KIROSHI_GIT_IDENTITY_STATE_DIR, "tokens", "one"));
  assert.deepEqual(await carol.send("one"), { action: "send" });
  assert.equal(row.text, "Carol Diaz");

  server.bind("two", { ...CAROL, name: "Dan Kim" });
  giveToken("two", null);
  const other = await carol.open("two");
  rmSync(join(process.env.KIROSHI_GIT_IDENTITY_STATE_DIR, "tokens", "two"));
  await carol.send("two");
  assert.equal(other.row.text, "Dan Kim [Use my identity]");
});

test("trying again works after the place or the menu that failed is gone", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  const first = await carol.open("one");
  server.before = async () => { throw failure("timeout"); };
  await carol.menu("one")["Use my Git identity"]();
  assert.equal(first.row.text, "! Git identity not saved [Try again]");
  assert.equal(carol.notes.length, 0);
  server.before = async () => {};
  await first.row.press("Try again");
  assert.equal(first.row.text, "Carol Diaz");

  server.bind("two", BEN);
  const second = await carol.open("two");
  server.before = async () => { throw failure("timeout"); };
  await second.row.press("Use my identity");
  second.row.close();
  // The thread details close and open again.
  const again = carol.mount("thread-details-widget", "two");
  await wait();
  assert.equal(again.text, "! Git identity not saved [Try again]");
  await again.press("Try again");
  assert.equal(again.text, "! Git identity not saved [Try again]");
  server.before = async () => {};
  await again.press("Try again");
  assert.equal(again.text, "Carol Diaz");
});

test("one press switches once, and an answer from before it never brings the previous name back", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  const { row } = await carol.open("one");
  const gates = [];
  // The server has its answer at once, and it is under way for a while.
  server.after = () => new Promise((arrive) => gates.push(arrive));
  server.calls.length = 0;
  carol.changeServers();
  await wait();
  row.button("Use my identity").click();
  row.button("Use my identity").click();
  carol.changeServers();
  for (let turn = 0; turn < 4; turn += 1) {
    await wait();
    // The last call that was made arrives first.
    gates.pop()?.();
  }
  await wait();
  assert.equal(row.text, "Carol Diaz");
  assert.equal(server.calls.filter(({ input }) => input.replace).length, 1);
});

test("who sets threads by hand gets the button, and nothing happens by itself", async (t) => {
  const server = createServer(t);
  const ben = openWindow(server, { ...BEN, autoApplyMode: "manual" });
  const draft = await ben.open("draft", { isServerThread: false });
  assert.equal(draft.row.text, "");
  assert.deepEqual(await ben.send("draft"), { action: "send" });
  const { row } = await ben.open("one");
  assert.equal(row.text, "No Git identity [Use my identity]");
  assert.deepEqual([server.ownerOf("draft"), server.ownerOf("one")], [null, null]);
  await row.press("Use my identity");
  assert.equal(row.text, "Ben Ito");
});

test("who chose binding at creation in an earlier version gets it when a thread is opened", async (t) => {
  const server = createServer(t);
  process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER = "1";
  t.after(() => delete process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER);
  const ben = openWindow(server, { ...BEN, autoApplyMode: "on-thread-created" });
  assert.equal((await ben.open("one")).row.text, "Ben Ito");
});

test("the row says what a person still has to enter, and leads there", async (t) => {
  const server = createServer(t);
  server.bind("carols", CAROL);
  // Whoever 0.3.0 let go on without a key.
  const ben = openWindow(server, { ...BEN, sshPublicKey: "  " });
  const { row } = await ben.open("one");
  assert.equal(row.text, "! SSH key missing");
  assert.equal(row.tooltip, "Commits in this thread are refused until you enter your SSH public key. Press to do that in Settings.");
  assert.equal(server.ownerOf("one"), null);
  await row.press("SSH key missing");
  assert.equal(ben.opened, 1);
  // A new thread will want the same, and somebody else's thread is no business of theirs.
  assert.equal((await ben.open("draft", { isServerThread: false })).row.text, "! SSH key missing");
  assert.equal((await ben.open("carols")).row.text, "Carol Diaz");
  assert.deepEqual(Object.keys(ben.menu("carols")), []);

  // An owner lets people go on without one, or the person enters it.
  server.owner = { sshKeyOptional: true };
  ben.changeServers();
  await wait();
  assert.equal(row.text, "Ben Ito");
  assert.equal((await ben.open("draft-2", { isServerThread: false })).row.text, "Ben Ito");
  server.owner = {};
  const later = await ben.open("two");
  assert.equal(later.row.text, "! SSH key missing");
  ben.saveSettings(BEN);
  await wait();
  assert.equal(later.row.text, "Ben Ito");
});

test("without a person's details the row shows only what a thread has, and entering them is enough", async (t) => {
  const server = createServer(t);
  server.bind("bound", BEN);
  // The settings are not there yet when a window starts.
  const carol = openWindow(server, null);
  assert.equal((await carol.open("bound")).row.text, "Ben Ito");
  const { row } = await carol.open("one");
  carol.saveSettings({ name: "Carol Diaz" });
  await wait();
  assert.equal(row.text, "! Git identity not entered");
  carol.saveSettings(CAROL);
  await wait();
  assert.equal(row.text, "Carol Diaz");
  // A new key is a new identity, and threads keep theirs until their person says otherwise.
  carol.saveSettings({ ...CAROL, sshPublicKey: "ssh-ed25519 AAAANew" });
  await wait();
  assert.equal(row.text, "Carol Diaz [Use my identity]");
});

test("the next person to sign in to a window starts with nothing", async (t) => {
  const server = createServer(t);
  server.bind("one", ANA);
  const window = openWindow(server, BEN);
  (await window.open("one")).close();
  assert.deepEqual(Object.keys(window.menu("one")), ["Use my Git identity"]);
  window.signIn();
  window.settings = CAROL;
  // Before Carol has opened anything, and after.
  assert.deepEqual(Object.keys(window.menu("one")), []);
  (await window.open("two")).close();
  assert.deepEqual(Object.keys(window.menu("one")), []);
  assert.equal((await window.open("one")).row.text, `${ANA.name} [Use my identity]`);
  assert.deepEqual(Object.keys(window.menu("one")), ["Use my Git identity"]);
});

test("an answer that comes after its person has signed out changes nothing for the next one", async (t) => {
  const server = createServer(t);
  server.bind("one", ANA);
  const window = openWindow(server, BEN);
  let answer;
  server.after = () => new Promise((resolve) => { answer = resolve; });
  await window.open("one");
  server.after = async () => {};
  window.signIn();
  window.settings = CAROL;
  await window.open("one");
  assert.deepEqual(Object.keys(window.menu("one")), ["Use my Git identity"]);
  answer();
  await wait();
  assert.deepEqual(Object.keys(window.menu("one")), ["Use my Git identity"]);
});

test("below the message box stands the name of the thread's identity, and it leads to the settings", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  const below = carol.mount("composer-below", "new", false);
  assert.equal(below.element.textContent, "Carol Diaz");
  below.go("one");
  await wait();
  assert.equal(below.element.textContent, "Ben Ito");
  await below.press("Commits as Ben Ito");
  assert.equal(carol.opened, 1);
  server.before = async () => { throw failure("unavailable"); };
  below.go("two");
  await wait();
  assert.equal(below.element.textContent, "");
});

test("a thread's menu switches a thread that has somebody else's identity, and says when that fails", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  (await carol.open("mine")).close();
  (await carol.open("one", { details: false })).close();
  assert.deepEqual([carol.menu("one"), carol.menu("mine"), carol.menu("unknown")].map((items) => Object.keys(items)), [["Use my Git identity"], [], []]);
  server.before = async () => { throw failure("timeout"); };
  await carol.menu("one")["Use my Git identity"]();
  assert.deepEqual(carol.notes.map(({ type, title }) => [type, title]), [["error", "Git identity not saved"]]);
  server.before = async () => {};
  await carol.menu("one")["Use my Git identity"]();
  assert.equal(server.ownerOf("one"), "Carol Diaz");
  assert.equal(carol.notes.length, 1);
});

test("the thread list is asked in parts that fit, about each thread once, and hears of changes here", async (t) => {
  const server = createServer(t);
  const ids = [...Object.values(THREADS), ...Array.from({ length: 600 }, (_, index) => `${THREADS.delegated}-${index}`)];
  server.bind(ids[1], BEN);
  const carol = openWindow(server, CAROL);
  const { hosted, values } = carol.field(ids);
  // The list changes while the first answer is under way.
  hosted.update(ids.map(refTo));
  await wait();
  const lists = server.calls.filter(({ name }) => name === "list-thread-identities");
  assert.ok(lists.length > 1);
  assert.deepEqual(lists.flatMap(({ input }) => input.threadIds), ids);
  assert.deepEqual(values().filter(Boolean), ["Ben Ito <ben@example.com>"]);

  hosted.update([...ids, "new"].map(refTo));
  await wait();
  assert.deepEqual(server.calls.at(-1).input, { threadIds: ["new"] });
  await carol.open("new");
  assert.deepEqual(values().filter(Boolean), ["Ben Ito <ben@example.com>", "Carol Diaz <carol@example.com>"]);
});

test("the thread list fills by itself once its server is back", async (t) => {
  const server = createServer(t);
  server.bind("one", BEN);
  const carol = openWindow(server, CAROL);
  server.before = async () => { throw failure("unavailable"); };
  const { hosted, values } = carol.field(["one", "two"]);
  await wait();
  assert.deepEqual([hosted.state.status, values()], ["mounted", []]);
  server.before = async () => {};
  carol.changeServers();
  await wait();
  assert.deepEqual(values(), ["Ben Ito <ben@example.com>", null]);
});

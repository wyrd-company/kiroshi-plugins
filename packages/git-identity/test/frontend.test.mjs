import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";

import { Window } from "happy-dom";

import { normalizeIdentity } from "../src/identity.mjs";
import { ANA, BEN } from "./support.mjs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).kiroshi;
const summary = ({ id, name, defaultEmail, sshPublicKey }) => ({ id, name, defaultEmail, emailOverrides: {}, hasSshKey: Boolean(sshPublicKey) });
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

let loads = 0;
/** A window with its own copy of the module, as Desktop has, and one Agent-backed server, `env`. */
async function openDesktop(t, { settings = {}, provenance = {}, threads = {}, createTriggerAllowed = false, catalog, online = true, targets } = {}) {
  loads += 1;
  const { default: definition } = await import(`../src/frontend.mjs?window=${loads}`);
  const window = new Window();
  t.after(() => window.close());
  const listeners = { settings: new Set(), targets: new Set() };
  const calls = [];
  const desktop = {
    calls,
    settings: { effective: settings, provenance: { enabled: null, settings: provenance }, conflicts: [], revisions: { baseRevision: 1, personalRevision: 1 } },
    targets: targets ?? [{ kind: "controller" }, ...(online ? [{ kind: "agent", agentId: "a", environmentId: "env" }] : [])],
    threads,
    failures: {},
    saves: [],
    saveResult: { ok: true },
    opened: 0,
    count: (name) => calls.filter((call) => call.name === name).length,
    changeSettings(effective, nextProvenance = desktop.settings.provenance.settings) {
      desktop.settings = { ...desktop.settings, effective, provenance: { enabled: null, settings: nextProvenance } };
      for (const listener of listeners.settings) listener(desktop.settings);
    },
    changeTargets(next) {
      desktop.targets = next;
      for (const listener of listeners.targets) listener(next);
    },
  };
  const operations = {
    "list-identities": () => catalog ?? { source: "config", identities: (desktop.settings.effective.identities ?? []).map(normalizeIdentity).filter(Boolean) },
    "get-thread-identity": ({ thread }) => {
      const identity = desktop.threads[thread.threadId] ?? null;
      return { bound: identity !== null, threadId: thread.threadId, identity, createTriggerAllowed };
    },
    "bind-thread-identity": ({ thread, input }) => {
      const before = desktop.threads[thread.threadId];
      if (before && !input.replace) return { status: "unchanged", threadId: thread.threadId, identity: before };
      const identity = summary([ANA, BEN].find(({ id }) => id === desktop.settings.effective.identity));
      desktop.threads[thread.threadId] = identity;
      return { status: "bound", threadId: thread.threadId, identity };
    },
    "list-thread-identities": ({ input, target }) => {
      if (desktop.failures[target.environmentId]) throw desktop.failures[target.environmentId];
      return { entries: Object.fromEntries(input.threadIds.map((id) => [id, desktop.threads[id] ?? null])) };
    },
  };
  const host = {
    getSettings: () => desktop.settings,
    onSettingsChange: (listener) => (listeners.settings.add(listener), () => listeners.settings.delete(listener)),
    activeTargets: () => desktop.targets,
    onActiveTargetsChange: (listener) => (listeners.targets.add(listener), () => listeners.targets.delete(listener)),
    openSettings: () => (desktop.opened += 1),
    async callOperation(operation, options) {
      const name = operation.slice("wyrd.git-identity/v1/".length);
      calls.push({ name, ...options });
      await settle();
      if (desktop.failures[name]) throw desktop.failures[name];
      return { callId: "c", result: operations[name](options) };
    },
    async updateSettings(patch) {
      desktop.saves.push(patch);
      return desktop.saveResult;
    },
    async resetSetting(key) {
      desktop.saves.push({ reset: key });
      return desktop.saveResult;
    },
  };
  desktop.find = (id) => definition.contributions.find((contribution) => contribution.id === id);
  desktop.mount = (id, scope) => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const element = window.document.createElement("div");
    window.document.body.append(element);
    const instance = desktop.find(id).mount({ element, scope, host, signal: controller.signal });
    const root = element.shadowRoot;
    const buttons = () => [...root.querySelectorAll("button")];
    return {
      root,
      update: instance.update,
      close: () => controller.abort(),
      text: () => root.textContent.replaceAll(/\s+/gu, " "),
      buttons: () => buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent),
      async click(name) {
        const button = buttons().find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name);
        assert.ok(button, `no ${name} button among: ${buttons().map((candidate) => candidate.textContent)}`);
        assert.equal(button.getAttribute("aria-disabled"), null, `${name} is busy`);
        button.click();
        await settle();
        await settle();
      },
    };
  };
  desktop.openThread = (threadId, isServerThread = true) => ({ thread: { environmentId: "env", threadId }, project: null, isServerThread });
  desktop.host = host;
  return desktop;
}

const settled = async () => {
  await settle();
  await settle();
  await settle();
};

test("the definition is self-contained and agrees with the manifest", async (t) => {
  const source = readFileSync(new URL("../src/frontend.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b|\bimport\s*\(|\brequire\(/mu);
  assert.doesNotMatch(source, /(?:window|document)\.addEventListener/u);
  const { default: definition } = await import("../src/frontend.mjs");
  assert.equal(definition.pluginId, manifest.pluginId);
  assert.equal(definition.contractVersion, "1.1");
  assert.deepEqual(definition.contributions.map(({ point }) => point), ["settings-section", "thread-details-widget", "sidebar-widget", "thread-field"]);
  for (const key of definition.contributions[0].manages) assert.ok(manifest.configuration.settings[key], key);
  for (const { operation } of manifest.backend.triggers) assert.ok(manifest.backend.operations.some(({ name }) => name === operation));
  await openDesktop(t);
});

test("opening a thread binds it once and tells every surface", async (t) => {
  const desktop = await openDesktop(t, { settings: { identity: "ana" } });
  const entries = [];
  const field = desktop.find("git-identity");
  const signal = AbortSignal.any([]);
  field.observe({ ...desktop.host, threads: [desktop.openThread("t1").thread], signal, sink: { set: (next) => entries.push(...next), fail: assert.fail } });
  await settled();
  assert.deepEqual(entries.map(({ value }) => value), [null]);

  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  const strip = desktop.mount("identity-status", { activeThread: desktop.openThread("t1").thread, activeProject: null });
  await settled();
  assert.deepEqual([desktop.count("get-thread-identity"), desktop.count("bind-thread-identity")], [1, 1]);
  assert.deepEqual(desktop.calls.find(({ name }) => name === "bind-thread-identity").input, { replace: false });
  assert.match(card.text(), /Ana .* <ana@example\.com>SSH key/u);
  assert.match(strip.text(), /<ana@example\.com>/u);
  assert.match(entries.at(-1).value, /<ana@example\.com>$/u);

  desktop.settings.effective = { identity: "ben" };
  card.update(desktop.openThread("t1"));
  await card.click("Refresh");
  assert.match(card.text(), /ana@example\.com/u);
  await card.click("Switch to mine");
  assert.equal(desktop.calls.at(-1).input.replace, true);
  assert.match(card.text(), /Ben Ito <ben@example\.com>/u);
  assert.match(strip.text(), /ben@example\.com/u);
  assert.equal(entries.at(-1).value, "Ben Ito <ben@example.com>");
});

test("a surface that closes does not take a shared request down with it", async (t) => {
  const desktop = await openDesktop(t, { settings: { identity: "ana" } });
  const real = desktop.host.callOperation;
  let first = true;
  desktop.host.callOperation = async (...args) => {
    if (!first) return real(...args);
    first = false;
    await settle();
    throw Object.assign(new Error("closed"), { code: "cancelled" });
  };
  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  const strip = desktop.mount("identity-status", { activeThread: desktop.openThread("t1").thread, activeProject: null });
  card.close();
  await settled();
  await settled();
  assert.match(strip.text(), /ana@example\.com/u);
});

test("nothing binds in manual mode, without an identity, in a draft or offline", async (t) => {
  const manual = await openDesktop(t, { settings: { identity: "ana", autoApplyMode: "manual" } });
  const card = manual.mount("thread-identity", manual.openThread("t1"));
  await settled();
  assert.equal(manual.count("bind-thread-identity"), 0);
  assert.match(card.text(), /Unassigned/u);
  await card.click("Use my identity");
  assert.match(card.text(), /ana@example\.com/u);

  const unset = await openDesktop(t);
  const unsetCard = unset.mount("thread-identity", unset.openThread("t1"));
  const unsetStrip = unset.mount("identity-status", { activeThread: null, activeProject: null });
  await settled();
  assert.equal(unset.count("bind-thread-identity"), 0);
  assert.match(unsetCard.text(), /Git identity not set/u);
  await unsetCard.click("Settings");
  await unsetStrip.click("Configure Git Identity");
  assert.equal(unset.opened, 2);
  unset.changeSettings({ identity: "ana" });
  await settled();
  assert.match(unsetCard.text(), /ana@example\.com/u);

  const draft = await openDesktop(t, { settings: { identity: "ana" } });
  const draftCard = draft.mount("thread-identity", draft.openThread("t1", false));
  await settled();
  assert.match(draftCard.text(), /Identity binds once thread starts/u);
  assert.equal(draft.calls.length, 0);
  draftCard.update(draft.openThread("t1"));
  await settled();
  assert.match(draftCard.text(), /ana@example\.com/u);

  const offline = await openDesktop(t, { settings: { identity: "ana" }, online: false });
  const offlineCard = offline.mount("thread-identity", offline.openThread("t1"));
  await settled();
  assert.match(offlineCard.text(), /Server offline/u);
  assert.equal(offline.calls.length, 0);
  offline.changeTargets([{ kind: "agent", agentId: "a", environmentId: "env" }]);
  await settled();
  assert.match(offlineCard.text(), /ana@example\.com/u);
});

test("creation-time binding falls back to opening, or waits for a server that does it itself", async (t) => {
  const settings = { identity: "ana", autoApplyMode: "on-thread-created" };
  const shared = await openDesktop(t, { settings });
  shared.mount("thread-identity", shared.openThread("t1"));
  await settled();
  assert.equal(shared.count("bind-thread-identity"), 1);

  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const own = await openDesktop(t, { settings, createTriggerAllowed: true });
  const card = own.mount("thread-identity", own.openThread("t1"));
  const strip = own.mount("identity-status", { activeThread: own.openThread("t1").thread, activeProject: null });
  await settled();
  mock.timers.tick(1000);
  await settled();
  assert.match(card.text(), /Unassigned/u);
  own.threads.t1 = summary(ANA);
  mock.timers.tick(1500);
  await settled();
  assert.match(card.text(), /ana@example\.com/u);
  assert.match(strip.text(), /ana@example\.com/u);
  assert.equal(own.count("bind-thread-identity"), 0);
  assert.equal(own.count("get-thread-identity"), 3);

  // The checks stop after three, and when the thread changes.
  card.update(own.openThread("t2"));
  strip.close();
  await settled();
  for (let i = 0; i < 5; i += 1) {
    mock.timers.tick(5000);
    await settled();
  }
  assert.equal(own.count("get-thread-identity"), 7);
  card.update(own.openThread("t3"));
  await settled();
  card.update(own.openThread("t1"));
  mock.timers.tick(5000);
  await settled();
  assert.equal(own.count("get-thread-identity"), 9);
});

test("a late answer for the previous thread is dropped, and a failure offers a retry", async (t) => {
  const desktop = await openDesktop(t, { settings: { identity: "ana", autoApplyMode: "manual" }, threads: { t1: summary(ANA), t2: summary(BEN) } });
  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  card.update(desktop.openThread("t2"));
  await settled();
  assert.match(card.text(), /ben@example\.com/u);
  assert.doesNotMatch(card.text(), /ana@/u);

  desktop.failures["get-thread-identity"] = Object.assign(new Error("x"), { code: "backend_failed" });
  await card.click("Refresh");
  assert.match(card.text(), /could not read or save/u);
  delete desktop.failures["get-thread-identity"];
  await card.click("Retry");
  assert.doesNotMatch(card.text(), /could not/u);
});

/** Holds back the answers to one operation. The answer itself is decided when the call is made. */
function holdAnswers(desktop, name) {
  const real = desktop.host.callOperation;
  const held = [];
  desktop.host.callOperation = async (operation, options) => {
    const answer = real(operation, options);
    await Promise.allSettled([answer]);
    if (operation.endsWith(`/${name}`)) await new Promise((resolve) => held.push(resolve));
    return answer;
  };
  return {
    async release() {
      desktop.host.callOperation = real;
      for (const resolve of held.splice(0)) resolve();
      await settled();
    },
  };
}

const observeField = (desktop, threadIds) => {
  const values = new Map();
  const observer = desktop.find("git-identity").observe({
    ...desktop.host,
    callOperation: (...args) => desktop.host.callOperation(...args),
    threads: threadIds.map((id) => desktop.openThread(id).thread),
    signal: new AbortController().signal,
    sink: { set: (entries) => entries.forEach(({ thread, value }) => values.set(thread.threadId, value)), fail: assert.fail },
  });
  return { values, observer };
};

test("a switch finishes on every surface, whatever refreshes meanwhile", async (t) => {
  const desktop = await openDesktop(t, { settings: { identity: "ben" }, threads: { t1: summary(ANA), t2: summary(ANA) } });
  const { values } = observeField(desktop, ["t1", "t2"]);
  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  const strip = desktop.mount("identity-status", { activeThread: desktop.openThread("t1").thread, activeProject: null });
  await settled();
  const switchWhile = async (change) => {
    const answers = holdAnswers(desktop, "bind-thread-identity");
    await card.click("Switch to mine");
    await change();
    await settled();
    await answers.release();
  };

  // Another server coming online refreshes every surface.
  await switchWhile(() => {
    assert.match(card.text(), /Setting Git identity/u);
    desktop.changeTargets([...desktop.targets, { kind: "agent", agentId: "b", environmentId: "env2" }]);
  });
  for (const surface of [card, strip]) assert.match(surface.text(), /ben@example\.com/u);
  assert.doesNotMatch(card.text(), /ana@|Setting Git/u);
  assert.match(values.get("t1"), /ben@/u);

  // The user can look at another thread before the switch ends.
  desktop.threads.t1 = summary(ANA);
  await card.click("Refresh");
  await switchWhile(() => card.update(desktop.openThread("t2")));
  assert.match(card.text(), /ana@example\.com/u);
  assert.match(values.get("t1"), /ben@/u);
  assert.match(values.get("t2"), /ana@/u);
  await switchWhile(async () => {
    card.update(desktop.openThread("t1"));
    await settled();
    card.update(desktop.openThread("t2"));
  });
  assert.match(card.text(), /ben@example\.com/u);

  // A server that goes offline during a switch shows as offline once the switch fails.
  desktop.threads.t2 = summary(ANA);
  await card.click("Refresh");
  desktop.failures["bind-thread-identity"] = new Error("offline");
  await switchWhile(() => desktop.changeTargets([{ kind: "controller" }]));
  assert.match(card.text(), /ana@example\.com.*Server offline/u);

  // So does every other surface, when the switch succeeds after all.
  desktop.changeTargets([{ kind: "agent", agentId: "a", environmentId: "env" }]);
  strip.update({ activeThread: desktop.openThread("t2").thread, activeProject: null });
  await settled();
  delete desktop.failures["bind-thread-identity"];
  await switchWhile(() => desktop.changeTargets([{ kind: "controller" }]));
  assert.match(desktop.threads.t2.defaultEmail, /ben@/u);
  assert.match(card.text(), /ben@example\.com.*Server offline/u);
  assert.equal(strip.text(), "Server offline");
});

test("an answer from before a switch does not bring the previous identity back", async (t) => {
  const desktop = await openDesktop(t, { settings: { identity: "ben" }, threads: { t1: summary(ANA), t2: summary(ANA) } });
  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  await settled();
  const lists = holdAnswers(desktop, "list-thread-identities");
  const { values } = observeField(desktop, ["t1", "t2"]);
  await settled();
  await card.click("Switch to mine");
  assert.match(values.get("t1"), /ben@/u);
  await lists.release();
  assert.match(values.get("t1"), /ben@/u);
  assert.match(values.get("t2"), /ana@/u);

  // The same holds for the read that the sidebar has under way.
  desktop.threads.t1 = summary(ANA);
  await card.click("Refresh");
  const reads = holdAnswers(desktop, "get-thread-identity");
  const strip = desktop.mount("identity-status", { activeThread: desktop.openThread("t1").thread, activeProject: null });
  await settled();
  await card.click("Switch to mine");
  await reads.release();
  for (const surface of [card, strip]) assert.match(surface.text(), /ben@example\.com/u);

  // Another Desktop changed the thread, so the card's refresh corrects the list.
  desktop.threads.t1 = summary(ANA);
  await card.click("Refresh");
  assert.match(values.get("t1"), /ana@/u);
});

test("the thread field asks each online server and fails only when all of them do", async (t) => {
  const targets = [{ kind: "controller" }, { kind: "agent", agentId: "a", environmentId: "env" }, { kind: "agent", agentId: "b", environmentId: "env2" }];
  const desktop = await openDesktop(t, { threads: { t1: summary(BEN) }, targets });
  const failures = [];
  let entries = [];
  const observe = (threads) =>
    desktop.find("git-identity").observe({ ...desktop.host, threads, signal: new AbortController().signal, sink: { set: (next) => entries.push(...next), fail: (message) => failures.push(message) } });
  const thread = (environmentId, threadId) => ({ environmentId, threadId });
  desktop.failures.env2 = new Error("env2 is down");
  const observer = observe([thread("env", "t1"), thread("env2", "t9"), thread("offline", "t8")]);
  await settled();
  assert.deepEqual(entries, [{ thread: thread("env", "t1"), value: "Ben Ito <ben@example.com>" }]);
  assert.deepEqual(failures, []);

  // A changed list asks only about threads without a known identity.
  entries = [];
  desktop.calls.length = 0;
  observer.update([thread("env", "t1"), thread("env", "t2")]);
  await settled();
  assert.deepEqual(desktop.calls.map(({ input }) => input.threadIds), [["t2"]]);
  assert.deepEqual(entries.map(({ value }) => value), ["Ben Ito <ben@example.com>", null]);

  desktop.failures.env = new Error("env is down");
  observe([thread("env", "t1"), thread("env2", "t9")]);
  await settled();
  assert.deepEqual(failures, ["env is down"]);
});

test("the thread field empties while a server is offline and fills again when it returns", async (t) => {
  const agent = (environmentId) => ({ kind: "agent", agentId: environmentId, environmentId });
  const desktop = await openDesktop(t, { settings: { identity: "ben" }, threads: { t1: summary(ANA), t2: summary(ANA) }, targets: [agent("env"), agent("env2")] });
  const other = { environmentId: "env2", threadId: "t2" };
  const values = new Map();
  const threads = [desktop.openThread("t1").thread, other];
  const observer = desktop.find("git-identity").observe({ ...desktop.host, threads, signal: new AbortController().signal, sink: { set: (entries) => entries.forEach(({ thread, value }) => values.set(thread.threadId, value)), fail: assert.fail } });
  const card = desktop.mount("thread-identity", desktop.openThread("t1"));
  await settled();
  assert.match(values.get("t1"), /ana@/u);

  // The other server keeps its values, even while this one's switch ends after it went offline.
  const answers = holdAnswers(desktop, "bind-thread-identity");
  await card.click("Switch to mine");
  desktop.changeTargets([agent("env2")]);
  assert.equal(values.get("t1"), null);
  await answers.release();
  assert.equal(values.get("t1"), null);
  assert.match(values.get("t2"), /ana@/u);
  observer.update([other]);
  observer.update(threads);
  await settled();
  assert.equal(values.get("t1"), null);

  desktop.changeTargets([agent("env"), agent("env2")]);
  await settled();
  assert.match(values.get("t1"), /ben@/u);

  desktop.changeTargets([]);
  assert.deepEqual([...values.values()], [null, null]);
});

const sectionScope = (desktop) => ({ pluginId: "wyrd.git-identity", settings: desktop.settings, targets: [{ target: { kind: "controller" }, status: "active" }] });
const layer = (layerKind) => ({ layerId: "l", layerName: "L", layerKind, revision: 1 });

test("the picker lists identities and saves the one chosen", async (t) => {
  const desktop = await openDesktop(t, { catalog: { source: "openbao", identities: [ANA, BEN] }, online: false });
  const picker = desktop.mount("identity-picker", sectionScope(desktop));
  assert.match(picker.text(), /Loading identities/u);
  await settled();
  assert.deepEqual(desktop.calls[0].target, { kind: "controller" });
  assert.match(picker.text(), /No identity is selected yet/u);
  assert.match(picker.text(), /ana@example\.com · 2 email overrides · SSH key ed25519 ana@laptop/u);
  assert.deepEqual(picker.buttons(), []);
  const ben = picker.root.querySelector("input[value=ben]");
  ben.focus();
  ben.click();
  await settled();
  assert.equal(picker.root.activeElement?.value, "ben");
  assert.deepEqual(desktop.saves, [{ identity: "ben" }]);

  desktop.settings = { ...desktop.settings, effective: { identity: "ben" }, provenance: { enabled: null, settings: { identity: layer("personal") } } };
  picker.update(sectionScope(desktop));
  assert.equal(picker.root.querySelector("input[value=ben]").checked, true);
  assert.equal(desktop.count("list-identities"), 1);
  desktop.saveResult = { ok: false, code: "revision_conflict", message: "Another window saved first." };
  await picker.click("Reset selection");
  assert.deepEqual(desktop.saves.at(-1), { reset: "identity" });
  assert.match(picker.text(), /Another window saved first/u);
});

test("an empty or failing catalog says why", async (t) => {
  const empty = await openDesktop(t, { catalog: { source: "openbao", identities: [] } });
  const emptyPicker = empty.mount("identity-picker", sectionScope(empty));
  await settled();
  assert.match(emptyPicker.text(), /OpenBao returned no identities/u);
  assert.deepEqual(emptyPicker.buttons(), []);

  const failing = await openDesktop(t, { catalog: { source: "openbao", identities: [BEN] } });
  failing.failures["list-identities"] = new Error("The Controller could not read the identity catalog.");
  const failingPicker = failing.mount("identity-picker", sectionScope(failing));
  await settled();
  assert.match(failingPicker.text(), /could not read the identity catalog/u);
  delete failing.failures["list-identities"];
  await failingPicker.click("Retry");
  assert.match(failingPicker.text(), /Ben Ito/u);
});

test("a team catalog is read-only", async (t) => {
  const desktop = await openDesktop(t, { settings: { identities: [ANA], identity: "zed" }, provenance: { identities: layer("base"), identity: layer("base") } });
  const picker = desktop.mount("identity-picker", sectionScope(desktop));
  await settled();
  assert.match(picker.text(), /Your team maintains this catalog.*\/controller/u);
  assert.match(picker.text(), /“zed” is not in the catalog/u);
  assert.deepEqual(picker.buttons(), []);
});

test("a personal catalog can be added to, edited, removed and restored", async (t) => {
  const broken = { id: "old", name: "Old" };
  const desktop = await openDesktop(t, { settings: { identities: [ANA, broken] }, provenance: { identities: layer("personal") } });
  const picker = desktop.mount("identity-picker", sectionScope(desktop));
  await settled();
  assert.match(picker.text(), /Old.*This entry is incomplete/u);
  assert.deepEqual(picker.buttons(), [`Edit ${ANA.name} (${ANA.defaultEmail})`, `Remove ${ANA.name} (${ANA.defaultEmail})`, "Edit Old", "Remove Old", "Add identity", "Remove personal catalog"]);

  const fill = (values) => {
    for (const [id, value] of Object.entries(values)) picker.root.querySelector(`#${id}`).value = value;
  };
  await picker.click("Add identity");
  assert.equal(picker.root.activeElement.id, "id");
  fill({ id: "ana", name: "", defaultEmail: "x", emailOverrides: "acme", sshPublicKey: "-----BEGIN OPENSSH PRIVATE KEY-----" });
  picker.root.querySelector("form").requestSubmit();
  await settled();
  assert.deepEqual(desktop.saves, []);
  assert.equal(picker.root.querySelectorAll("[aria-invalid=true]").length, 5);
  assert.match(picker.text(), /already has this ID.*That is a private key/u);
  // A change from elsewhere leaves the open form alone.
  picker.update(sectionScope(desktop));
  assert.equal(picker.root.querySelector("#defaultEmail").value, "x");
  fill({ id: "ben", name: "Ben Ito", defaultEmail: "ben@example.com", emailOverrides: "Acme = ben@acme.example\n", sshPublicKey: "" });
  picker.root.querySelector("form").requestSubmit();
  await settled();
  assert.deepEqual(desktop.saves.at(-1), { identities: [ANA, broken, { ...BEN, emailOverrides: { acme: "ben@acme.example" } }] });
  assert.ok(!picker.root.querySelector("form"));

  await picker.click(`Edit ${ANA.name} (${ANA.defaultEmail})`);
  assert.equal(picker.root.querySelector("#id").readOnly, true);
  fill({ name: "Ana" });
  picker.root.querySelector("form").requestSubmit();
  await settled();
  assert.deepEqual(desktop.saves.at(-1), { identities: [{ ...ANA, name: "Ana" }, broken] });

  await picker.click("Remove Old");
  assert.deepEqual(desktop.saves.at(-1), { identities: [ANA] });
  await picker.click("Undo");
  assert.deepEqual(desktop.saves.at(-1), { identities: [ANA, broken] });
  await picker.click("Remove personal catalog");
  assert.deepEqual(desktop.saves.at(-1), { reset: "identities" });
  await picker.click("Undo");
  assert.deepEqual(desktop.saves.at(-1), { identities: [ANA, broken] });
});

test("a removal can be undone only until something else changes the catalog", async (t) => {
  const personal = { identities: layer("personal") };
  const work = { ...BEN, id: "work" };
  for (const [button, removed, provenance] of [
    [`Remove ${BEN.name} (${BEN.defaultEmail})`, [ANA], personal],
    ["Remove personal catalog", undefined, {}],
  ]) {
    const desktop = await openDesktop(t, { settings: { identities: [ANA, BEN] }, provenance: personal });
    const picker = desktop.mount("identity-picker", sectionScope(desktop));
    const apply = async (identities, from) => {
      desktop.changeSettings({ identities }, from);
      picker.update(sectionScope(desktop));
      await settled();
    };
    await settled();
    await picker.click(button);
    // Kiroshi sends the saved catalog back, and may order its keys differently.
    await apply(removed?.map((entry) => Object.fromEntries(Object.entries(entry).reverse())), provenance);
    assert.ok(picker.buttons().includes("Undo"), button);

    // Another window saves an identity. Undo would write the catalog from before it.
    const saves = desktop.saves.length;
    await apply([...(removed ?? []), work], personal);
    assert.ok(!picker.buttons().includes("Undo"), button);
    assert.match(picker.text(), /can no longer be undone/u);
    assert.equal(desktop.saves.length, saves);
  }
});

test("an open form closes when its entry or its catalog is no longer the one it came from", async (t) => {
  const personal = { identities: layer("personal") };
  const desktop = await openDesktop(t, { settings: { identities: [ANA, BEN] }, provenance: personal });
  const picker = desktop.mount("identity-picker", sectionScope(desktop));
  const apply = async (identities, provenance) => {
    desktop.changeSettings({ identities }, provenance);
    picker.update(sectionScope(desktop));
    await settled();
  };
  const form = () => picker.root.querySelector("form");
  await settled();

  // Unrelated entries come and go without costing the user what they typed.
  await picker.click("Edit Ben Ito (ben@example.com)");
  picker.root.querySelector("#name").value = "Ben I.";
  await apply([ANA, BEN, { ...BEN, id: "ben2", name: "Ben Two" }], personal);
  assert.equal(picker.root.querySelector("#name").value, "Ben I.");
  form().requestSubmit();
  await settled();
  assert.deepEqual(desktop.saves.at(-1), { identities: [ANA, { ...BEN, name: "Ben I." }, { ...BEN, id: "ben2", name: "Ben Two" }] });

  await apply([ANA, BEN], personal);
  await picker.click("Edit Ben Ito (ben@example.com)");
  await apply([BEN], personal);
  assert.ok(!form());
  assert.match(picker.text(), /form was closed without saving/u);

  for (const open of ["Edit Ben Ito (ben@example.com)", "Add identity"]) {
    await apply([BEN], personal);
    await picker.click(open);
    await picker.click("Remove personal catalog");
    assert.ok(form());
    await apply([ANA], { identities: layer("base") });
    assert.ok(!form(), open);
    assert.match(picker.text(), /Removed your personal catalog.*Your team maintains this catalog/u);
  }
  assert.deepEqual(desktop.saves.at(-1), { reset: "identities" });
});

test("a form survives a failed save, and closes after one that Kiroshi has already sent back", async (t) => {
  const personal = { identities: layer("personal") };
  const desktop = await openDesktop(t, { settings: { identities: [BEN] }, provenance: personal });
  const picker = desktop.mount("identity-picker", sectionScope(desktop));
  await settled();
  await picker.click("Edit Ben Ito (ben@example.com)");
  picker.root.querySelector("#name").value = "Ben I.";
  desktop.saveResult = { ok: false, message: "Try again." };
  picker.root.querySelector("form").requestSubmit();
  await settled();
  assert.equal(picker.root.querySelector("#name").value, "Ben I.");
  desktop.host.updateSettings = async ({ identities }) => {
    desktop.changeSettings({ identities }, personal);
    picker.update(sectionScope(desktop));
    await settle();
    return { ok: true };
  };
  picker.root.querySelector("form").requestSubmit();
  await settled();
  assert.ok(!picker.root.querySelector("form"));
  assert.match(picker.text(), /Ben I\./u);
  assert.doesNotMatch(picker.text(), /without saving/u);
});

test("the form accepts what the backend accepts", async () => {
  const { parseIdentityForm } = await import("../src/frontend.mjs");
  const base = { id: "ana", name: "Ana", defaultEmail: "ana@example.com", emailOverrides: "", sshPublicKey: "" };
  const cases = [
    {},
    { id: "Ana" },
    { id: "../x" },
    { id: "a".repeat(64) },
    { id: "a".repeat(65) },
    { name: " " },
    { name: "a\tb" },
    { name: "a".repeat(201) },
    { defaultEmail: "ana" },
    { defaultEmail: "Ana <ana@example.com>" },
    { defaultEmail: '"a b"@example.com' },
    { emailOverrides: "Git.Example.org = a@b.c" },
    { emailOverrides: "a/b = a@b.c" },
    { sshPublicKey: ANA.sshPublicKey },
    { sshPublicKey: "sk-ssh-ed25519@openssh.com AAAA==" },
    { sshPublicKey: "ssh-rsa AAAA\nssh-rsa BBBB" },
    { sshPublicKey: "garbage" },
  ];
  for (const change of cases) {
    const form = { ...base, ...change };
    const { identity, errors } = parseIdentityForm(form);
    const accepted = Object.keys(errors).length === 0;
    if (accepted) assert.deepEqual(normalizeIdentity(identity), identity, JSON.stringify(change));
    else {
      const raw = { ...form, emailOverrides: Object.fromEntries(form.emailOverrides.split("\n").filter(Boolean).map((line) => line.split(" = "))) };
      assert.equal(normalizeIdentity(raw), null, JSON.stringify(change));
    }
  }
});

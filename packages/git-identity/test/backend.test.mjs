import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { serviceContract } from "../../../scripts/kiroshi-contracts.mjs";
import { checkSetup, invoke, resume } from "../src/backend.mjs";
import { createThreadStore, encodeThreadId } from "../src/thread-store.mjs";
import { ANA, BEN, manifest, scratchDirectory, THREADS } from "./support.mjs";

const AGENT = { kind: "agent", agentId: "agent-1", environmentId: "env-1", label: "Devbox" };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("KIROSHI_")) delete process.env[name];
});

/** T3 Code's record of a thread that came from the ones before it, the first of all last. */
const from = (...parents) => ({ lineage: { parentThreadId: parents[0], relationshipToParent: "fork", rootThreadId: parents.at(-1) } });

/** Runs one operation to its last step, answering as Kiroshi would. `thread` is what T3 Code has of the thread, if anything. */
function call(operation, { input = {}, threadId, settings = {}, thread, onRead } = {}) {
  let reply = invoke({
    operation: `wyrd.git-identity/v1/${operation}`,
    input,
    target: AGENT,
    ...(threadId ? { thread: { environmentId: "env-1", threadId } } : {}),
  });
  while (reply[0] === 1) {
    if (reply[1].operation === "thread.read") {
      assert.deepEqual(reply[1].input, { only: "thread" });
      onRead?.();
      reply = resume(thread ? { result: { thread } } : { error: { code: "backend_failed", message: "x" } });
      continue;
    }
    assert.deepEqual(reply[1], { operation: "config.read", input: {} });
    reply = resume({ result: { baseRevision: 1, personalRevision: 1, settings, owner: {} } });
  }
  assert.equal(reply[0], 0);
  return { result: reply[1] };
}

const bind = (settings, options) => call("bind-thread-identity", { threadId: "t", settings, ...options });

function useStore(t) {
  const root = join(scratchDirectory(t), "state");
  process.env.KIROSHI_GIT_IDENTITY_STATE_DIR = root;
  return { root, read: (id) => JSON.parse(readFileSync(join(root, "threads", `${id}.json`), "utf8")) };
}

const modes = (...paths) => paths.map((path) => statSync(path).mode & 0o777);

test("binding writes a record and key only this account can read", (t) => {
  const store = useStore(t);
  const { result } = bind(ANA, { threadId: "thread:1/a%b" });
  const { sshPublicKey, ...publicFields } = ANA;
  assert.deepEqual(result, { identity: { name: ANA.name, defaultEmail: ANA.defaultEmail, hasSshKey: true }, isMine: true });

  const { sshPublicKeyPath, boundAt, ...record } = store.read("thread%3A1%2Fa%25b");
  assert.deepEqual(record, { version: 2, ...publicFields, sourceTarget: { kind: "agent", agentId: "agent-1", environmentId: "env-1" } });
  assert.equal(new Date(boundAt).toISOString(), boundAt);
  assert.match(sshPublicKeyPath, /\/keys\/[0-9a-f]{64}\.pub$/u);
  assert.equal(readFileSync(sshPublicKeyPath, "utf8"), `${sshPublicKey}\n`);
  assert.deepEqual(modes(store.root, join(store.root, "threads"), join(store.root, "keys")), [0o700, 0o700, 0o700]);
  assert.deepEqual(modes(sshPublicKeyPath, join(store.root, "threads", "thread%3A1%2Fa%25b.json")), [0o600, 0o600]);
  assert.equal(readdirSync(join(store.root, "threads")).length, 1);
});

test("the group of a shared store reads it, and writes only into the helper's folder, whatever the umask, and also after it was private", (t) => {
  const store = useStore(t);
  const umask = process.umask(0o077);
  t.after(() => process.umask(umask));
  bind(ANA, { threadId: "t1" });
  process.env.KIROSHI_GIT_IDENTITY_GROUP_READABLE = "1";
  bind(ANA, { threadId: "t2" });
  assert.deepEqual(modes(store.root, join(store.root, "threads"), join(store.root, "keys")), [0o750, 0o750, 0o750]);
  assert.deepEqual(modes(store.read("t2").sshPublicKeyPath, join(store.root, "threads", "t2.json")), [0o640, 0o640]);
  chmodSync(store.root, 0o770);
  call("left-to-do");
  assert.deepEqual(modes(store.root, join(store.root, "helper")), [0o750, 0o770]);
});

test("the Agent uses no folder for records that another account owns", (t) => {
  const store = useStore(t);
  bind(ANA);
  const own = process.getuid();
  t.mock.method(process, "getuid", () => own + 1);
  for (const [operation, input] of [["bind-thread-identity", { replace: true }], ["bind-thread-identity", {}], ["get-thread-identity", {}], ["left-to-do", {}]]) {
    let reply = invoke({ operation: `wyrd.git-identity/v1/${operation}`, input, target: AGENT, thread: { environmentId: "env-1", threadId: "t" } });
    while (reply[0] === 1) reply = resume({ result: { settings: BEN } });
    assert.deepEqual(reply, [2, { code: "wyrd.git-identity/folder_unavailable", message: "Git Identity cannot use its folder on this server." }], operation);
  }
  assert.equal(store.read("t").name, ANA.name);
});

test("what people type is saved as the shim compares and reads it", (t) => {
  const store = useStore(t);
  bind({ ...BEN, name: " Ben\tIto ", emailOverrides: { " GitHub.com ": "ben@code.example", Acme: "ben@acme.example" } });
  const { name, emailOverrides } = store.read("t");
  assert.deepEqual([name, emailOverrides], ["Ben Ito", { "github.com": "ben@code.example", acme: "ben@acme.example" }]);
  bind({ ...BEN, emailOverrides: {} }, { input: { replace: true } });
  assert.equal("emailOverrides" in store.read("t"), false);
});

test("a thread gets no identity before its user has a name and an email", (t) => {
  const store = useStore(t);
  // Settings of earlier versions can still be there.
  const earlier = { identity: "ana", identities: [{ id: "ana", ...ANA }] };
  for (const settings of [earlier, { name: "Ana" }, { defaultEmail: "ana@example.com" }, { ...ANA, name: " " }]) {
    assert.deepEqual(bind(settings).result, { identity: null, isMine: false });
  }
  assert.throws(() => statSync(store.root), { code: "ENOENT" });
  assert.equal(bind({ ...earlier, ...BEN }).result.identity.name, BEN.name);
});

test("settings that cannot be read are an error the user can act on", (t) => {
  useStore(t);
  assert.equal(invoke({ operation: "wyrd.git-identity/v1/bind-thread-identity", input: {}, target: AGENT, thread: { threadId: "t" } })[1].operation, "config.read");
  const [tag, { code, message }] = resume({ error: { code: "unavailable", message: "x" } });
  assert.deepEqual([tag, code], [2, "wyrd.git-identity/settings_unavailable"]);
  assert.match(message, /Try again/u);
});

test("a bound thread keeps its identity until it is replaced, and says whose it is", (t) => {
  const store = useStore(t);
  assert.deepEqual([bind(ANA).result.identity.name, bind(ANA).result.isMine], [ANA.name, true]);
  const again = bind(BEN).result;
  assert.deepEqual([again.identity.name, again.isMine], [ANA.name, false]);
  const replaced = bind(BEN, { input: { replace: true } }).result;
  assert.deepEqual([replaced.identity.name, replaced.isMine], [BEN.name, true]);
  assert.equal(store.read("t").name, BEN.name);
});

test("an identity is somebody's own only while it says all that their settings say", (t) => {
  useStore(t);
  bind(ANA);
  const isMine = (settings) => call("get-thread-identity", { threadId: "t", settings }).result.isMine;
  assert.equal(isMine({ ...ANA, name: ` ${ANA.name} `, emailOverrides: { "git.example.org": "ana@org.example", ACME: "ana@acme.example" } }), true);
  for (const change of [{ sshPublicKey: "ssh-ed25519 AAAAOther" }, { sshPublicKey: undefined }, { emailOverrides: {} }, { defaultEmail: "ana@new.example" }, { name: "" }]) {
    assert.equal(isMine({ ...ANA, ...change }), false, JSON.stringify(change));
  }
});

test("a first bind never overwrites one that another person finished at the same time", (t) => {
  const store = useStore(t);
  const { result } = bind(ANA, {
    onRead() {
      mkdirSync(join(store.root, "threads"), { recursive: true });
      writeFileSync(join(store.root, "threads", "t.json"), JSON.stringify({ version: 2, ...BEN }));
    },
  });
  assert.deepEqual([result.identity.name, result.isMine], [BEN.name, false]);
});

const created = (threadId, thread) => call("on-thread-created", { threadId, thread, input: { event: "thread.created" } }).result;

test("a new thread takes over the identity of the one it came from, before anybody opens it", (t) => {
  const store = useStore(t);
  bind(ANA, { threadId: THREADS.ordinary });
  for (const kind of ["delegated", "forked", "subagent", "delegated with a long name"]) {
    assert.deepEqual(created(THREADS[kind], from(THREADS.ordinary)), { isBound: true }, kind);
    // Whoever opens it later sees whose it is.
    const { identity, isMine } = bind(BEN, { threadId: THREADS[kind], thread: from(THREADS.ordinary) }).result;
    assert.deepEqual([identity.name, isMine], [ANA.name, false], kind);
  }
  assert.equal(readdirSync(join(store.root, "threads")).length, 5);
});

test("a chain of threads has one identity, and a thread in between that has none does not break it", (t) => {
  const store = useStore(t);
  bind(ANA, { threadId: "first" });
  created("second", from("first"));
  created("third", from("second", "first"));
  assert.equal(store.read("third").name, ANA.name);
  // Nobody told the server of the thread in between.
  created("fourth", from("unknown", "first"));
  assert.equal(store.read("fourth").name, ANA.name);
});

test("a thread keeps what it took, whatever becomes of its parent, and what a person chose is never touched", (t) => {
  const store = useStore(t);
  bind(ANA, { threadId: "parent" });
  created("child", from("parent"));
  const taken = store.read("child");
  bind(BEN, { threadId: "parent", input: { replace: true } });
  created("child", from("parent"));
  assert.deepEqual(store.read("child"), taken);
  rmSync(join(store.root, "threads", "parent.json"));
  assert.equal(call("get-thread-identity", { threadId: "child" }).result.identity.name, ANA.name);

  // Somebody chooses while the server looks for the parent.
  const chosen = call("on-thread-created", { threadId: "contested", thread: from("child"), onRead: () => createThreadStore(process.env).write("contested", BEN, { replace: false, sourceTarget: {} }) });
  assert.deepEqual([chosen.result.isBound, store.read("contested").name], [true, BEN.name]);

  bind(BEN, { threadId: "chosen" });
  created("chosen", from("child"));
  assert.equal(store.read("chosen").name, BEN.name);
});

test("a record that another program wrote is for its thread alone, and ends the search", (t) => {
  const store = useStore(t);
  bind(ANA, { threadId: "first" });
  // As a tool writes it for an agent that commits as itself.
  writeFileSync(join(store.root, "threads", "bot.json"), JSON.stringify({ version: 2, name: "agent[bot]", defaultEmail: "agent@example.com", boundAt: "2026-12-31T10:00:00Z" }));
  assert.deepEqual(created("child", from("bot", "first")), { isBound: false });
  assert.equal(call("get-thread-identity", { threadId: "bot" }).result.identity.name, "agent[bot]");
  // Who opens the child gives it theirs.
  assert.equal(bind(BEN, { threadId: "child", thread: from("bot", "first") }).result.identity.name, BEN.name);
});

test("a thread from nowhere, from another server or from one without an identity waits for a person", (t) => {
  useStore(t);
  const alone = { lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t" } };
  for (const thread of [alone, from("on another server"), undefined, {}]) {
    assert.deepEqual(created("t", thread), { isBound: false });
  }
  assert.equal(bind(BEN, { thread: from("on another server") }).result.identity.name, BEN.name);
});

test("who opens a fork first does not take it from its parent, and can by saying so", (t) => {
  useStore(t);
  bind(ANA, { threadId: "parent" });
  assert.equal(bind(BEN, { threadId: "fork", thread: from("parent") }).result.identity.name, ANA.name);
  assert.equal(bind(BEN, { threadId: "fork", thread: from("parent"), input: { replace: true } }).result.identity.name, BEN.name);
  // Also without details of their own.
  assert.equal(bind({}, { threadId: "fork-2", thread: from("parent") }).result.identity.name, ANA.name);
});

test("a damaged record reads as unbound and the next bind repairs it", (t) => {
  const store = useStore(t);
  mkdirSync(join(store.root, "threads"), { recursive: true });
  writeFileSync(join(store.root, "threads", "t.json"), "{");
  assert.equal(call("get-thread-identity", { threadId: "t" }).result.identity, null);
  assert.equal(bind(BEN).result.isMine, true);
  assert.equal(store.read("t").name, BEN.name);
});

test("reads report bound and unbound threads", (t) => {
  useStore(t);
  assert.deepEqual(call("get-thread-identity", { threadId: "t", settings: BEN }).result, { identity: null, isMine: false });
  bind(BEN);
  const identity = { ...BEN, hasSshKey: false };
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result, { identity, isMine: false });
  assert.deepEqual(call("list-thread-identities", { input: { threadIds: ["t", "u"] } }).result, { entries: { t: identity, u: null } });
});

test("a thread of any ID gets an identity of its own, however it was made", (t) => {
  const store = useStore(t);
  const people = Object.keys(THREADS).map((kind) => ({ ...BEN, name: `Ben of ${kind}` }));
  Object.values(THREADS).forEach((threadId, index) => bind(people[index], { threadId }));
  const { entries } = call("list-thread-identities", { input: { threadIds: Object.values(THREADS) } }).result;
  assert.deepEqual(Object.values(entries).map(({ name }) => name), people.map(({ name }) => name));
  assert.equal(readdirSync(join(store.root, "threads")).length, people.length);
});

test("a record of 0.3.0 is found under the name that 0.3.0 gave it", (t) => {
  const { root } = useStore(t);
  // The longest name that a copy by 0.3.0 could have.
  for (const threadId of [THREADS.delegated, `thread:${"x".repeat(233)}`]) {
    const name = threadId.replaceAll("%", "%25").replaceAll(":", "%3A");
    mkdirSync(join(root, "threads"), { recursive: true });
    const record = { version: 2, ...BEN, boundAt: "2026-12-29T10:00:00.000Z", sourceTarget: { kind: "agent", agentId: "agent-1", environmentId: "env-1" } };
    writeFileSync(join(root, "threads", `${name}.json`), `${JSON.stringify(record, null, 2)}\n`);
    const { result } = bind(ANA, { threadId });
    assert.deepEqual([result.identity.name, result.isMine], [BEN.name, false]);
  }
});

test("a thread ID cannot name a file outside the store", () => {
  for (const bad of ["", ".", "..", "a\0b"]) assert.throws(() => encodeThreadId(bad));
  assert.equal(encodeThreadId("../x"), "..%2Fx");
});

test("a person is ready with a name, an email and a public key", () => {
  const check = (settings, owner = {}) => checkSetup({ settings: { ...ANA, ...settings }, owner });
  assert.equal(check(), true);
  for (const sshPublicKey of ["ssh-rsa AAAA", "ecdsa-sha2-nistp256 AAAA ana@laptop", "sk-ssh-ed25519@openssh.com AAAA a comment", "  ssh-ed25519 AAAA\n"]) assert.equal(check({ sshPublicKey }), true, sshPublicKey);
  assert.deepEqual(checkSetup({ settings: {}, owner: {} }), {
    name: "Commits need a name.",
    defaultEmail: "This is not an email address.",
    sshPublicKey: "Your pushes need an SSH public key. Paste the line from the file whose name ends in .pub.",
  });
  assert.deepEqual(Object.keys(check({ name: " " })), ["name"]);
  assert.deepEqual(Object.keys(check({ defaultEmail: "ana" })), ["defaultEmail"]);
  for (const sshPublicKey of ["AAAAC3NzaC1lZDI1NTE5AAAA", "ssh-ed25519", "ssh-rsa AAAA\nssh-rsa BBBB", "~/.ssh/id_ed25519.pub"]) assert.match(check({ sshPublicKey }).sshPublicKey, /not an SSH public key/u, sshPublicKey);
});

test("a private key is refused in words, and the words do not repeat it", () => {
  // Made up: what stands around a key's bytes, and none of a key.
  const files = ["-----BEGIN OPENSSH PRIVATE KEY-----\nmade-up\n-----END OPENSSH PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", "PuTTY-User-Key-File-3: ssh-ed25519\nmade-up", "b3BlbnNzaC1rZXktmade-up"];
  for (const sshPublicKey of files) {
    for (const owner of [{}, { sshKeyOptional: true }]) {
      const { sshPublicKey: problem } = checkSetup({ settings: { ...ANA, sshPublicKey }, owner });
      assert.match(problem, /^This is your private key\. Keep it, and paste the line from the file whose name ends in \.pub\.$/u);
    }
  }
});

test("a team that pushes over HTTPS can let people go on without a key", () => {
  assert.equal(checkSetup({ settings: BEN, owner: { sshKeyOptional: true } }), true);
  assert.deepEqual(Object.keys(checkSetup({ settings: BEN, owner: { sshKeyOptional: false } })), ["sshPublicKey"]);
});

test("whoever 0.3.0 found ready with a key is ready, and their settings still count", () => {
  const { settings } = manifest.kiroshi.configuration;
  assert.deepEqual(settings.autoApplyMode.enum, ["on-thread-open", "on-thread-created", "manual"]);
  assert.deepEqual(Object.keys(settings).sort(), ["autoApplyMode", "defaultEmail", "emailOverrides", "name", "sshPublicKey"]);
  assert.equal(checkSetup({ settings: { ...ANA, defaultEmail: "ana@localhost", autoApplyMode: "on-thread-created" }, owner: {} }), true);
});

test("Kiroshi accepts the manifest, and runs the plugin on servers alone", () => {
  const checked = serviceContract.validatePluginManifest(manifest);
  assert.deepEqual(checked.issues ?? [], []);
  assert.deepEqual(checked.manifest.backend.triggers.map(({ event, target }) => [event, target]), [["thread.created", "thread-server"]]);
  assert.deepEqual(serviceContract.placeKinds(checked.manifest), ["server"]);
});

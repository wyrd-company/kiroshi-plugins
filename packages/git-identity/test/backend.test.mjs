import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { invoke, resume } from "../src/backend.mjs";
import { encodeThreadId } from "../src/thread-store.mjs";
import { ANA, BEN, scratchDirectory } from "./support.mjs";

const AGENT = { kind: "agent", agentId: "agent-1", environmentId: "env-1", label: "Devbox" };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("KIROSHI_")) delete process.env[name];
});

/** Runs one operation to its last step, answering `config.read` as Kiroshi would. */
function call(operation, { input = {}, threadId, settings = {}, onRead } = {}) {
  let reads = 0;
  let reply = invoke({
    operation: `wyrd.git-identity/v1/${operation}`,
    input,
    target: AGENT,
    ...(threadId ? { thread: { environmentId: "env-1", threadId } } : {}),
  });
  while (reply[0] === 1) {
    assert.deepEqual(reply[1], { operation: "config.read", input: {} });
    reads += 1;
    onRead?.();
    reply = resume({ result: { baseRevision: 1, personalRevision: 1, settings, owner: {} } });
  }
  assert.equal(reply[0], 0);
  return { result: reply[1], reads };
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
  assert.deepEqual(result, { status: "bound", threadId: "thread:1/a%b", identity: { name: ANA.name, defaultEmail: ANA.defaultEmail, hasSshKey: true } });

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
  for (const [operation, options] of [["bind-thread-identity", { settings: BEN, input: { replace: true } }], ["bind-thread-identity", { settings: BEN }], ["get-thread-identity", {}], ["left-to-do", {}]]) {
    assert.throws(() => call(operation, { threadId: "t", ...options }), /Another account owns/u, operation);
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
    assert.deepEqual(bind(settings).result, { status: "unconfigured", threadId: "t", identity: null });
  }
  assert.throws(() => statSync(store.root), { code: "ENOENT" });
  assert.equal(bind({ ...earlier, ...BEN }).result.identity.name, BEN.name);
});

test("settings that cannot be read are an error the user can act on", (t) => {
  useStore(t);
  assert.equal(invoke({ operation: "wyrd.git-identity/v1/bind-thread-identity", input: {}, target: AGENT, thread: { threadId: "t" } })[0], 1);
  const [tag, { code, message }] = resume({ error: { code: "unavailable", message: "x" } });
  assert.deepEqual([tag, code], [2, "wyrd.git-identity/settings_unavailable"]);
  assert.match(message, /Try again/u);
});

test("a bound thread keeps its identity until it is replaced", (t) => {
  const store = useStore(t);
  assert.equal(bind(ANA).result.status, "bound");
  const again = bind(BEN);
  assert.deepEqual([again.result.status, again.result.identity.name, again.reads], ["unchanged", ANA.name, 0]);
  assert.equal(bind(BEN, { input: { replace: true } }).result.identity.name, BEN.name);
  assert.equal(store.read("t").name, BEN.name);
});

test("a first bind never overwrites one that finished while it was reading the settings", (t) => {
  const store = useStore(t);
  const { result } = bind(ANA, {
    onRead() {
      mkdirSync(join(store.root, "threads"), { recursive: true });
      writeFileSync(join(store.root, "threads", "t.json"), JSON.stringify({ version: 2, ...BEN }));
    },
  });
  assert.deepEqual([result.status, result.identity.name], ["unchanged", BEN.name]);
});

test("a damaged record reads as unbound and the next bind repairs it", (t) => {
  const store = useStore(t);
  mkdirSync(join(store.root, "threads"), { recursive: true });
  writeFileSync(join(store.root, "threads", "t.json"), "{");
  assert.equal(call("get-thread-identity", { threadId: "t" }).result.bound, false);
  assert.equal(bind(BEN).result.status, "bound");
  assert.equal(store.read("t").name, BEN.name);
});

test("thread.created binds only where the host allows it and the user asked for it", (t) => {
  const store = useStore(t);
  const wanted = { ...ANA, autoApplyMode: "on-thread-created" };
  const created = (settings = wanted) => call("on-thread-created", { threadId: "t1", settings, input: { event: "thread.created", thread: { environmentId: "env-1", threadId: "other" } } });

  assert.deepEqual(created(), { result: { status: "skipped" }, reads: 0 });
  assert.throws(() => statSync(store.root), { code: "ENOENT" });
  assert.equal(call("get-thread-identity", { threadId: "t1" }).result.createTriggerAllowed, false);

  process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER = "1";
  assert.equal(call("get-thread-identity", { threadId: "t1" }).result.createTriggerAllowed, true);
  assert.equal(created(ANA).result.status, "skipped");
  assert.equal(created({ autoApplyMode: "on-thread-created" }).result.status, "skipped");
  assert.deepEqual(created().result, { status: "bound" });
  assert.deepEqual(created().result, { status: "unchanged" });
  assert.deepEqual(readdirSync(join(store.root, "threads")), ["t1.json"]);
});

test("reads report bound and unbound threads", (t) => {
  useStore(t);
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result, { bound: false, threadId: "t", identity: null, createTriggerAllowed: false });
  bind(BEN);
  const identity = { ...BEN, hasSshKey: false };
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result.identity, identity);
  assert.deepEqual(call("list-thread-identities", { input: { threadIds: ["t", "u"] } }).result, { entries: { t: identity, u: null } });
});

test("a thread ID cannot name a file outside the store", () => {
  for (const bad of ["", ".", "..", "a\0b"]) assert.throws(() => encodeThreadId(bad));
  assert.equal(encodeThreadId("../x"), "..%2Fx");
});

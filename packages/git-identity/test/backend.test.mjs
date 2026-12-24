import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { invoke, resume } from "../src/backend.mjs";
import { encodeThreadId } from "../src/thread-store.mjs";
import { ANA, BEN, scratchDirectory } from "./support.mjs";

const AGENT = { kind: "agent", agentId: "agent-1", environmentId: "env-1", label: "Devbox" };
const CONTROLLER = { kind: "controller" };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("KIROSHI_GIT_IDENTITY_")) delete process.env[name];
});

/** Runs one operation to its last step, answering host operations as Kiroshi would. */
function call(operation, { target = AGENT, input = {}, threadId, settings = {}, onInvoke } = {}) {
  const hostCalls = [];
  let reply = invoke({
    operation: `wyrd.git-identity/v1/${operation}`,
    input,
    target,
    ...(threadId ? { thread: { environmentId: "env-1", threadId } } : {}),
  });
  while (reply[0] === 1) {
    const request = reply[1];
    hostCalls.push(request.operation);
    if (request.operation === "config.read") {
      reply = resume({ result: { baseRevision: 1, personalRevision: 1, settings } });
    } else {
      onInvoke?.();
      const { operation: nested, input: nestedInput, target: nestedTarget } = request.input;
      assert.deepEqual([nested, nestedTarget], ["wyrd.git-identity/v1/resolve-identity", CONTROLLER]);
      const identity = [ANA, BEN].find(({ id }) => id === nestedInput.id);
      reply = resume(
        identity
          ? { result: { identity } }
          : { error: { code: "wyrd.git-identity/identity_not_found", message: "That Git identity is not in the catalog." } },
      );
    }
  }
  return { ...(reply[0] === 0 ? { result: reply[1] } : { error: reply[1] }), hostCalls };
}

function useStore(t) {
  const root = join(scratchDirectory(t), "state");
  process.env.KIROSHI_GIT_IDENTITY_STATE_DIR = root;
  return { root, read: (id) => JSON.parse(readFileSync(join(root, "threads", `${id}.json`), "utf8")) };
}

/** Installs a stand-in for the OpenBao CLI that answers as `script` says. */
function useBao(t, script) {
  const directory = scratchDirectory(t);
  const cli = join(directory, "fake bao");
  writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' "$*" >>'${directory}/calls'\n${script}\n`);
  chmodSync(cli, 0o755);
  process.env.KIROSHI_GIT_IDENTITY_BAO_CLI = cli;
  process.env.KIROSHI_GIT_IDENTITY_BAO_PATH = "/team/git/";
  return () => readFileSync(join(directory, "calls"), "utf8").trimEnd().split("\n");
}

const secret = (data) => `printf '%s' '${JSON.stringify({ data: { data, metadata: { version: 1 } } }).replaceAll("'", "'\\''")}'`;

test("each operation refuses the other target", () => {
  for (const operation of ["list-identities", "resolve-identity"]) {
    assert.equal(call(operation, { input: { id: "ana" } }).error.code, "wyrd.git-identity/wrong_target");
  }
  for (const operation of ["bind-thread-identity", "on-thread-created", "get-thread-identity", "list-thread-identities"]) {
    assert.equal(call(operation, { target: CONTROLLER, threadId: "t", input: { threadIds: [] } }).error.code, "wyrd.git-identity/wrong_target");
  }
});

test("the settings catalog lists well-formed identities and resolves one", () => {
  const settings = { identities: [ANA, { id: "Bad ID", name: "x", defaultEmail: "x@example.com" }, { ...BEN, defaultEmail: "nope" }, null] };
  assert.deepEqual(call("list-identities", { target: CONTROLLER, settings }).result, { source: "config", identities: [ANA] });
  assert.deepEqual(call("list-identities", { target: CONTROLLER }).result, { source: "config", identities: [] });
  assert.deepEqual(call("resolve-identity", { target: CONTROLLER, settings, input: { id: "ana" } }).result, { identity: ANA });
  assert.equal(call("resolve-identity", { target: CONTROLLER, settings, input: { id: "zed" } }).error.code, "wyrd.git-identity/identity_not_found");
  assert.equal(call("resolve-identity", { target: CONTROLLER, settings, input: { id: "../ana" } }).error.code, "wyrd.git-identity/invalid_identity_id");
  const malformed = call("resolve-identity", { target: CONTROLLER, settings, input: { id: "ben" } }).error;
  assert.equal(malformed.code, "wyrd.git-identity/catalog_unavailable");
  assert.match(malformed.message, /entry for ben/u);
});

test("a name or key that the shim could not parse is not a valid identity", () => {
  for (const bad of [{ name: "Ana\nLee" }, { name: "\ud800" }, { sshPublicKey: "ssh-ed25519 AAAA one\nssh-ed25519 AAAA two" }, { emailOverrides: { acme: "x" } }]) {
    assert.deepEqual(call("list-identities", { target: CONTROLLER, settings: { identities: [{ ...ANA, ...bad }] } }).result.identities, [], JSON.stringify(bad));
  }
});

test("OpenBao lists one secret per identity and never reads a path outside the prefix", (t) => {
  const { id: _id, ...ana } = ANA;
  const calls = useBao(
    t,
    `case "$*" in
      *list*) echo '["ana","broken","gone","nested/"]' ;;
      */ana) ${secret(ana)} ;;
      */broken) ${secret({ name: "Broken" })} ;;
      *) echo '{"data":{"data":null,"metadata":{"deletion_time":"2026-01-01T00:00:00Z"}}}' ;;
    esac`,
  );
  process.env.KIROSHI_GIT_IDENTITY_BAO_MOUNT = "kv";
  assert.deepEqual(call("list-identities", { target: CONTROLLER }).result, { source: "openbao", identities: [ANA] });
  assert.deepEqual(calls().slice(0, 2), ["kv list -mount=kv -format=json team/git", "kv get -mount=kv -format=json team/git/ana"]);
  assert.equal(calls().some((line) => line.includes("nested")), false);

  assert.deepEqual(call("resolve-identity", { target: CONTROLLER, input: { id: "ana" } }).result, { identity: ANA });
  assert.equal(call("resolve-identity", { target: CONTROLLER, input: { id: "gone" } }).error.code, "wyrd.git-identity/identity_not_found");
  assert.equal(call("resolve-identity", { target: CONTROLLER, input: { id: "broken" } }).error.code, "wyrd.git-identity/catalog_unavailable");
  const before = calls().length;
  assert.equal(call("resolve-identity", { target: CONTROLLER, input: { id: "../../secret" } }).error.code, "wyrd.git-identity/invalid_identity_id");
  assert.equal(calls().length, before);
});

test("OpenBao's empty and not-found answers differ from its failures", (t) => {
  const attempt = (script) => {
    useBao(t, script);
    return [call("list-identities", { target: CONTROLLER }), call("resolve-identity", { target: CONTROLLER, input: { id: "ana" } })];
  };
  for (const absent of ["echo '{}'; exit 2", "echo 'No value found at team/git' >&2; exit 2"]) {
    const [list, resolved] = attempt(absent);
    assert.deepEqual(list.result, { source: "openbao", identities: [] });
    assert.equal(resolved.error.code, "wyrd.git-identity/identity_not_found");
  }
  for (const failure of ["echo 'Code: 403. permission denied at https://vault.internal' >&2; exit 2", "exit 1", "echo not-json"]) {
    for (const { error } of attempt(failure)) {
      assert.equal(error.code, "wyrd.git-identity/catalog_unavailable");
      assert.doesNotMatch(error.message, /vault\.internal|team\/git/u);
    }
  }
  process.env.KIROSHI_GIT_IDENTITY_BAO_CLI = "/nonexistent/bao";
  assert.match(call("list-identities", { target: CONTROLLER }).error.message, /cannot find/u);
});

test("binding writes a record and key only this account can read", (t) => {
  const store = useStore(t);
  const { result, hostCalls } = call("bind-thread-identity", { threadId: "thread:1/a%b", settings: { identity: "ana" } });
  assert.deepEqual(hostCalls, ["config.read", "plugin.invoke"]);
  const { sshPublicKey, ...publicFields } = ANA;
  assert.deepEqual(result, {
    status: "bound",
    threadId: "thread:1/a%b",
    identity: { id: "ana", name: ANA.name, defaultEmail: ANA.defaultEmail, emailOverrides: ANA.emailOverrides, hasSshKey: true },
  });

  const { sshPublicKeyPath, boundAt, ...record } = store.read("thread%3A1%2Fa%25b");
  assert.deepEqual(record, { version: 1, ...publicFields, sourceTarget: { kind: "agent", agentId: "agent-1", environmentId: "env-1" } });
  assert.equal(new Date(boundAt).toISOString(), boundAt);
  assert.match(sshPublicKeyPath, /\/keys\/[0-9a-f]{64}\.pub$/u);
  assert.equal(readFileSync(sshPublicKeyPath, "utf8"), `${sshPublicKey}\n`);
  const mode = (path) => statSync(path).mode & 0o777;
  assert.deepEqual([store.root, join(store.root, "threads"), join(store.root, "keys")].map(mode), [0o700, 0o700, 0o700]);
  assert.deepEqual([sshPublicKeyPath, join(store.root, "threads", "thread%3A1%2Fa%25b.json")].map(mode), [0o600, 0o600]);
  assert.equal(readdirSync(join(store.root, "threads")).length, 1);
});

test("a shared store is readable by the group, whatever the umask, and also after it was private", (t) => {
  const store = useStore(t);
  const umask = process.umask(0o077);
  t.after(() => process.umask(umask));
  call("bind-thread-identity", { threadId: "t1", settings: { identity: "ana" } });
  process.env.KIROSHI_GIT_IDENTITY_GROUP_READABLE = "1";
  call("bind-thread-identity", { threadId: "t2", settings: { identity: "ana" } });
  const mode = (path) => statSync(path).mode & 0o777;
  assert.deepEqual([store.root, join(store.root, "threads"), join(store.root, "keys")].map(mode), [0o750, 0o750, 0o750]);
  assert.deepEqual([store.read("t2").sshPublicKeyPath, join(store.root, "threads", "t2.json")].map(mode), [0o640, 0o640]);
});

test("a bound thread keeps its identity until it is replaced", (t) => {
  const store = useStore(t);
  const bind = (input, settings = { identity: "ana" }) => call("bind-thread-identity", { threadId: "t", input, settings });
  assert.deepEqual(bind({}, {}).result, { status: "unconfigured", threadId: "t", identity: null });
  assert.equal(bind({}).result.status, "bound");
  const again = bind({}, { identity: "ben" });
  assert.deepEqual([again.result.status, again.result.identity.id, again.hostCalls], ["unchanged", "ana", []]);
  assert.equal(bind({ replace: true }, { identity: "ben" }).result.identity.id, "ben");
  assert.equal(bind({ replace: true, identityId: "ana" }, {}).result.identity.id, "ana");
  assert.equal(bind({ replace: true }, { identity: "zed" }).error.code, "wyrd.git-identity/identity_not_found");
  assert.equal(store.read("t").id, "ana");
});

test("a first bind never overwrites one that finished while it was looking up the identity", (t) => {
  const store = useStore(t);
  const { result } = call("bind-thread-identity", {
    threadId: "t",
    settings: { identity: "ana" },
    onInvoke() {
      mkdirSync(join(store.root, "threads"), { recursive: true });
      writeFileSync(join(store.root, "threads", "t.json"), JSON.stringify({ version: 1, ...BEN }));
    },
  });
  assert.deepEqual([result.status, result.identity.id], ["unchanged", "ben"]);
});

test("a damaged record reads as unbound and the next bind repairs it", (t) => {
  const store = useStore(t);
  mkdirSync(join(store.root, "threads"), { recursive: true });
  writeFileSync(join(store.root, "threads", "t.json"), "{");
  assert.equal(call("get-thread-identity", { threadId: "t" }).result.bound, false);
  assert.equal(call("bind-thread-identity", { threadId: "t", settings: { identity: "ben" } }).result.status, "bound");
  assert.equal(store.read("t").id, "ben");
});

test("thread.created binds only where the host allows it and the user asked for it", (t) => {
  const store = useStore(t);
  const settings = { identity: "ana", autoApplyMode: "on-thread-created" };
  const created = (threadId, overrides = settings) =>
    call("on-thread-created", { threadId, settings: overrides, input: { event: "thread.created", thread: { environmentId: "env-1", threadId: "other" } } });

  const refused = created("t1");
  assert.deepEqual([refused.result, refused.hostCalls], [{ status: "skipped" }, []]);
  assert.throws(() => statSync(store.root), { code: "ENOENT" });
  assert.equal(call("get-thread-identity", { threadId: "t1" }).result.createTriggerAllowed, false);

  process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER = "1";
  assert.equal(call("get-thread-identity", { threadId: "t1" }).result.createTriggerAllowed, true);
  assert.equal(created("t1", { identity: "ana" }).result.status, "skipped");
  assert.equal(created("t1", { autoApplyMode: "on-thread-created" }).result.status, "skipped");
  process.env.KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY = "ben";
  assert.equal(created("t1").result.status, "skipped");
  process.env.KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY = "ana";
  assert.deepEqual(created("t1").result, { status: "bound" });
  assert.deepEqual(created("t1").result, { status: "unchanged" });
  assert.deepEqual(readdirSync(join(store.root, "threads")), ["t1.json"]);
});

test("reads report bound and unbound threads", (t) => {
  useStore(t);
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result, { bound: false, threadId: "t", identity: null, createTriggerAllowed: false });
  call("bind-thread-identity", { threadId: "t", settings: { identity: "ben" } });
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result.identity, { ...BEN, emailOverrides: {}, hasSshKey: false });
  assert.deepEqual(call("list-thread-identities", { input: { threadIds: ["t", "u"] } }).result, { entries: { t: BEN, u: null } });
});

test("a thread ID cannot name a file outside the store", () => {
  for (const bad of ["", ".", "..", "a\0b"]) assert.throws(() => encodeThreadId(bad));
  assert.equal(encodeThreadId("../x"), "..%2Fx");
});

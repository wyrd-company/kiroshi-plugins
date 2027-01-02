import assert from "node:assert/strict";
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

import { serviceContract } from "../../../scripts/kiroshi-contracts.mjs";
import { checkSetup, invoke, resume } from "../src/backend.mjs";
import { createThreadStore, encodeThreadId } from "../src/thread-store.mjs";
import { ANA, BEN, CHAINS, KEY, manifest, scratchDirectory, THREADS, toText } from "./support.mjs";

const AGENT = { kind: "agent", agentId: "agent-1", environmentId: "env-1", label: "Devbox" };

beforeEach(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("KIROSHI_")) delete process.env[name];
});

/** T3 Code's record of a thread that came from the ones before it, the first of all last. */
const from = (...parents) => ({ lineage: { parentThreadId: parents[0], relationshipToParent: "fork", rootThreadId: parents.at(-1) } });

/** Runs one operation to its last step, answering as Kiroshi would. `thread` is what T3 Code has of the thread, if anything. */
function call(operation, { input = {}, threadId, settings = {}, thread, onRead, readError, meanwhile, owner = {}, email = null, team = { revision: null, value: null } } = {}) {
  // These tests are not about keys. Those that are say it.
  owner = { sshKeyOptional: true, ...owner };
  const answers = {
    "account.read": () => ({ result: { email } }),
    "state.read": () => {
      const result = structuredClone(team);
      meanwhile?.();
      return { result };
    },
    "state.write": ({ owner: whose, key, value, expectedRevision }) => {
      assert.deepEqual([whose, key], ["team", "people"]);
      if (expectedRevision !== team.revision) return { result: { written: false, current: structuredClone(team) } };
      Object.assign(team, { revision: (team.revision ?? 0) + 1, value: structuredClone(value) });
      return { result: { written: true, revision: team.revision } };
    },
  };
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
      reply = resume(thread ? { result: { thread } } : { error: { code: readError ?? "backend_failed", message: "x" } });
      continue;
    }
    if (answers[reply[1].operation]) {
      reply = resume(answers[reply[1].operation](reply[1].input));
      continue;
    }
    assert.deepEqual(reply[1], { operation: "config.read", input: {} });
    reply = resume({ result: { baseRevision: 1, personalRevision: 1, settings, owner } });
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
  assert.deepEqual(result, { identity: { name: ANA.name, defaultEmail: ANA.defaultEmail, hasSshKey: true }, isMine: true, missing: [] });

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
  assert.deepEqual(invoke({ operation: "wyrd.git-identity/v1/list-thread-identities", input: { threadIds: ["t"] }, target: AGENT }), [2, { code: "wyrd.git-identity/folder_unavailable", message: "Git Identity cannot use its folder on this server." }]);
  assert.throws(() => createThreadStore(process.env).readPeople(), /Another account owns/u);
  assert.equal(store.read("t").name, ANA.name);
});

test("a file that this account cannot read is not the same as none", { skip: process.getuid() === 0 && "root can read everything" }, (t) => {
  const { root } = useStore(t);
  const store = createThreadStore(process.env);
  bind(ANA);
  store.writePeople({ ben: BEN });
  store.wait("u", { parent: "t" });
  for (const path of [join(root, "threads", "t.json"), join(root, "people.json"), join(root, "waiting", "u.json")]) chmodSync(path, 0o000);
  for (const look of [() => store.read("t"), () => store.readPeople(), () => store.takeOver("v", "u")]) assert.throws(look, { code: "EACCES" });
  assert.equal(call("list-thread-identities", { input: { threadIds: ["nobody's"] } }).result.entries["nobody's"], null);
  writeFileSync(join(root, "threads", "damaged.json"), "{");
  assert.equal(store.read("damaged"), null);
});

test("what people type is saved as the shim compares and reads it", (t) => {
  const store = useStore(t);
  bind({ ...BEN, name: " Ben\tIto ", emailOverrides: { " GitHub.com ": "ben@code.example", Acme: "ben@acme.example" } });
  const { name, emailOverrides } = store.read("t");
  assert.deepEqual([name, emailOverrides], ["Ben Ito", { "github.com": "ben@code.example", acme: "ben@acme.example" }]);
  bind({ ...BEN, emailOverrides: {} }, { input: { replace: true } });
  assert.equal("emailOverrides" in store.read("t"), false);
});

test("a thread gets no identity before its person has entered what is required, and each says what is missing", (t) => {
  const store = useStore(t);
  // Settings of versions before 0.3.0 can still be there.
  const earlier = { identity: "ana", identities: [{ id: "ana", ...ANA }] };
  const everything = ["name", "defaultEmail", "sshPublicKey"];
  for (const [settings, owner, missing] of [
    [earlier, { sshKeyOptional: undefined }, everything],
    [{ name: "Ana", sshPublicKey: KEY }, { sshKeyOptional: undefined }, ["defaultEmail"]],
    [{ ...ANA, name: " " }, { sshKeyOptional: undefined }, ["name"]],
    // Whoever 0.3.0 let go on without a key, and an owner who took that back.
    [BEN, { sshKeyOptional: undefined }, ["sshPublicKey"]],
    [BEN, { sshKeyOptional: false }, ["sshPublicKey"]],
    [{ ...BEN, sshPublicKey: " \n " }, { sshKeyOptional: undefined }, ["sshPublicKey"]],
    [{ name: "Ben" }, { sshKeyOptional: true }, ["defaultEmail"]],
  ]) {
    assert.deepEqual(bind(settings, { owner }).result, { identity: null, isMine: false, missing }, JSON.stringify(settings));
    assert.deepEqual(JSON.parse(readFileSync(join(store.root, "waiting", "t.json"), "utf8")), { missing });
    assert.deepEqual(call("get-thread-identity", { threadId: "u", settings, owner }).result.missing, missing);
  }
  assert.equal(existsSync(join(store.root, "threads")), false);
  assert.equal(bind({ ...earlier, ...BEN }).result.identity.name, BEN.name);
  assert.equal(existsSync(join(store.root, "waiting", "t.json")), false);
});

test("what somebody has entered meanwhile is not named as missing any more", (t) => {
  const store = useStore(t);
  const waiting = () => JSON.parse(readFileSync(join(store.root, "waiting", "t.json"), "utf8")).missing;
  call("get-thread-identity", { threadId: "t", settings: BEN, owner: { sshKeyOptional: undefined } });
  assert.deepEqual(waiting(), ["sshPublicKey"]);
  // Who chooses by hand reads the thread, and gives it nothing yet.
  assert.equal(call("get-thread-identity", { threadId: "t", settings: { ...BEN, sshPublicKey: KEY }, owner: { sshKeyOptional: undefined } }).result.identity, null);
  assert.deepEqual(waiting(), []);
});

test("a key is saved without what surrounds it, and none is saved from white space", (t) => {
  const store = useStore(t);
  bind({ ...BEN, sshPublicKey: `  ${KEY}\n\n` });
  assert.equal(readFileSync(store.read("t").sshPublicKeyPath, "utf8"), `${KEY}\n`);
  const { result } = bind({ ...BEN, sshPublicKey: "   \n  " }, { threadId: "u" });
  assert.equal(result.identity.hasSshKey, false);
  assert.equal("sshPublicKeyPath" in store.read("u"), false);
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
  // Somebody deleted the key's file, and choosing the identity again writes it.
  const { sshPublicKeyPath } = createThreadStore(process.env).read("t");
  rmSync(sshPublicKeyPath);
  assert.equal(isMine(ANA), false);
  bind(ANA, { input: { replace: true } });
  assert.equal(isMine(ANA), true);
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

for (const [name, { records, from: origin }] of Object.entries(CHAINS)) {
  for (const way of ["a new thread", "opening it"]) {
    test(`where a thread came from, ${way}: ${name}`, (t) => {
      const store = useStore(t);
      // Kiroshi told the server of each one, when none of them had an identity.
      for (const [threadId, parent] of [["a", null], ["b", "a"], ["c", "b"]]) created(threadId, { lineage: { parentThreadId: parent, rootThreadId: "a" } });
      mkdirSync(join(store.root, "threads"), { recursive: true });
      for (const [threadId, record] of Object.entries(records)) writeFileSync(join(store.root, "threads", `${threadId}.json`), toText(record));
      const thread = { lineage: { parentThreadId: "c", rootThreadId: "a" } };
      if (way === "opening it") assert.equal(bind({}, { threadId: "d", thread }).result.identity?.name ?? null, origin);
      else assert.equal(created("d", thread).isBound, origin !== null);
      assert.equal(call("get-thread-identity", { threadId: "d" }).result.identity?.name ?? null, origin);
    });
  }
}

const LIST = { operators: { Ana: "Ana@Example.com ", ben: "ben@example.com" } };
const peopleOf = (store) => {
  try {
    return JSON.parse(readFileSync(join(store.root, "people.json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

test("each server learns whom a token can name, from the people that an owner named", (t) => {
  const store = useStore(t);
  const team = { revision: null, value: null };
  // Before an owner names anybody, nothing is asked and nothing is kept.
  bind(ANA, { email: "ana@example.com", team });
  assert.deepEqual([team.value, peopleOf(store)], [null, null]);

  // Somebody else on the list, and somebody who claims an address that is not the one of their sign-in.
  bind({ ...BEN, defaultEmail: "ana@example.com" }, { threadId: "u", email: "carol@example.com", owner: LIST, team });
  assert.deepEqual([team.value, peopleOf(store)], [null, { ana: null, ben: null }]);
  bind(ANA, { email: "ANA@example.com", owner: LIST, team });
  assert.deepEqual(Object.keys(team.value), ["ana"]);
  assert.deepEqual(peopleOf(store).ana.name, ANA.name);
  assert.equal(readFileSync(peopleOf(store).ana.sshPublicKeyPath, "utf8"), `${ANA.sshPublicKey}\n`);

  // Another server hears of it with its next new thread, without a person.
  const other = useStore(t);
  call("on-thread-created", { threadId: "new", owner: LIST, team });
  assert.deepEqual([peopleOf(other).ana.name, peopleOf(other).ben], [ANA.name, null]);

  // Two people at once: neither change is lost.
  const operators = { ...LIST.operators, carol: "carol@example.com" };
  const meanwhile = () => {
    if (!team.value.carol) Object.assign(team, { revision: team.revision + 1, value: { ...team.value, carol: { email: "carol@example.com", identity: { name: "Carol Diaz", defaultEmail: "carol@example.com" } } } });
  };
  call("get-thread-identity", { threadId: "t", settings: BEN, email: "ben@example.com", owner: { operators }, team, meanwhile });
  assert.deepEqual(Object.keys(team.value).sort(), ["ana", "ben", "carol"]);
});

test("who leaves the list, or gets another address there, leaves the team's data and the servers", (t) => {
  const store = useStore(t);
  const team = { revision: null, value: null };
  bind(ANA, { email: "ana@example.com", owner: LIST, team });
  created("a", undefined);
  call("on-thread-created", { threadId: "b", owner: { operators: { ana: "somebody@example.com" } }, team });
  assert.deepEqual([team.value, peopleOf(store)], [{}, { ana: null }]);
  bind(ANA, { email: "ana@example.com", owner: LIST, team });
  bind({}, { threadId: "c", email: "ana@example.com", owner: LIST, team });
  assert.deepEqual([team.value, peopleOf(store)], [{}, { ana: null, ben: null }]);
  call("on-thread-created", { threadId: "d", owner: {}, team });
  assert.equal(peopleOf(store), null);
});

test("a name that is on the list twice, in other letters, leads to nobody", (t) => {
  const store = useStore(t);
  const team = { revision: null, value: null };
  bind(BEN, { email: "ben@example.com", owner: LIST, team });
  const owner = { operators: { Ben: "ben@example.com", "ben ": "carol@example.com", ana: "ana@example.com" } };
  for (const [settings, email] of [[BEN, "ben@example.com"], [{ ...BEN, name: "Carol" }, "carol@example.com"], [BEN, "ben@example.com"], [ANA, "ana@example.com"]]) {
    call("get-thread-identity", { threadId: "t", settings, email, owner, team });
    assert.deepEqual([team.value.ben, peopleOf(store).ben], [undefined, null]);
  }
  assert.equal(peopleOf(store).ana.name, ANA.name);
});

test("an owner who clears the list clears the team's data, also through a server that never knew of it", (t) => {
  useStore(t);
  const team = { revision: null, value: null };
  bind(ANA, { email: "ana@example.com", owner: LIST, team });
  assert.deepEqual(Object.keys(team.value), ["ana"]);
  const other = useStore(t);
  call("on-thread-created", { threadId: "new", owner: { operators: {} }, team });
  assert.deepEqual([team.value, peopleOf(other)], [{}, null]);
});

test("a token comes before what a person chooses, whoever writes first or at the same moment, and the choice waits for its end", (t) => {
  const { root } = useStore(t);
  const store = createThreadStore(process.env);
  const sourceTarget = { kind: "agent" };
  const files = () => readdirSync(join(root, "tokens"));
  store.writeToken("t", "kynes.ben.secret", BEN, "ben", null);
  // Somebody opens the thread without knowing of the token yet, which changes nothing.
  store.write("t", ANA, { replace: false, sourceTarget });
  assert.deepEqual([store.read("t").name, store.readClaim("t"), files()], [BEN.name, null, ["t"]]);
  // Somebody chooses it: that waits for the token.
  store.write("t", ANA, { replace: true, sourceTarget });
  assert.deepEqual([store.read("t").name, store.readClaim("t").name, files()], [BEN.name, ANA.name, ["t"]]);

  // A thread that somebody chose before the token came: the choice waits too.
  store.write("u", ANA, { replace: true, sourceTarget });
  assert.equal(store.writeToken("u", "kynes.ben.secret", BEN, "ben", null), true);
  assert.deepEqual([store.read("u").name, store.readClaim("u").name], [BEN.name, ANA.name]);

  // Somebody chooses the thread while the token is checked: the token does not take the place of what it did not see.
  const held = store.textOf("w");
  store.write("w", ANA, { replace: true, sourceTarget });
  assert.equal(store.writeToken("w", "kynes.ben.newer", BEN, "ben", null, held), false);
  assert.deepEqual([store.read("w").name, store.readClaim("w"), existsSync(join(root, "tokens", "w"))], [ANA.name, null, false]);

  // A renewal that fails leaves what was there, the claim too.
  assert.throws(() => store.writeToken("u", "kynes.ben.newer", { ...BEN, emailOverrides: 1n }, "ben", null), TypeError);
  assert.deepEqual([store.read("u").name, store.readToken("u"), store.readClaim("u").name], [BEN.name, "kynes.ben.secret", ANA.name]);
  // The old one ended, but the thread has a newer one by now.
  store.dropToken("u", "kynes.ben.older");
  assert.equal(store.readToken("u"), "kynes.ben.secret");

  // Another operator's token takes the place of the one before, and the claim stays for after it.
  store.writeToken("u", "kynes.carol.secret", { name: "Carol", defaultEmail: "carol@example.com" }, "carol", null);
  assert.deepEqual([store.read("u").operator, store.readToken("u"), store.readClaim("u").name], ["carol", "kynes.carol.secret", ANA.name]);
});

test("once a token ends or was revoked, the thread commits as the person who chose it, or as nobody", (t) => {
  const { root } = useStore(t);
  const store = createThreadStore(process.env);
  bind(ANA, { threadId: "t" });
  store.writeToken("t", "kynes.ben.secret", BEN, "ben", new Date(Date.now() + 60_000).toISOString());
  const seen = (settings, threadId = "t") => call("get-thread-identity", { threadId, settings }).result;
  assert.deepEqual(seen(ANA).afterToken, { identity: { name: ANA.name, defaultEmail: ANA.defaultEmail, hasSshKey: true }, isMine: true });
  assert.equal(seen(ANA).isMine, false);
  // The list of threads says who the thread commits as now.
  assert.equal(call("list-thread-identities", { input: { threadIds: ["t"] } }).result.entries.t.name, BEN.name);

  // The helper deletes a token that was revoked.
  rmSync(join(root, "tokens", "t"));
  const back = seen(ANA);
  assert.deepEqual([back.identity.name, back.isMine, back.afterToken], [ANA.name, true, undefined]);
  assert.equal(existsSync(join(root, "claims", "t.json")), false);

  // The same once its time is over, also for a claim that came while the token counted.
  store.writeToken("t", "kynes.ben.secret", BEN, "ben", new Date(Date.now() + 60_000).toISOString());
  bind({ ...BEN, name: "Carol" }, { threadId: "t", input: { replace: true } });
  assert.equal(seen(BEN).identity.name, BEN.name);
  store.writeToken("t", "kynes.ben.secret", BEN, "ben", new Date(Date.now() - 1).toISOString());
  assert.deepEqual([seen(BEN).identity.name, existsSync(join(root, "tokens", "t"))], ["Carol", false]);

  // Without a claim, nobody: the next person who opens it.
  store.writeToken("u", "kynes.ben.secret", BEN, "ben", null);
  rmSync(join(root, "tokens", "u"));
  assert.equal(seen(BEN, "u").identity, null);
  assert.equal(bind(ANA, { threadId: "u" }).result.identity.name, ANA.name);
});

test("a fork or a delegate of a thread with a token and a claim takes over the claim, and of one with a token alone nothing", (t) => {
  const store = useStore(t);
  const own = createThreadStore(process.env);
  bind(ANA, { threadId: "first" });
  bind(BEN, { threadId: "parent" });
  own.writeToken("parent", "kynes.carol.secret", { name: "Carol", defaultEmail: "carol@example.com" }, "carol", null);
  assert.deepEqual(created("fork", from("parent", "first")), { isBound: true });
  assert.equal(store.read("fork").name, BEN.name);
  assert.equal(bind(ANA, { threadId: "delegate", thread: from("parent", "first") }).result.identity.name, BEN.name);
  own.writeToken("alone", "kynes.carol.secret", { name: "Carol", defaultEmail: "carol@example.com" }, "carol", null);
  assert.deepEqual(created("fork-2", from("alone", "first")), { isBound: false });
});

test("a token is private from its first byte, also where a group may read the records", (t) => {
  const { root } = useStore(t);
  process.env.KIROSHI_GIT_IDENTITY_GROUP_READABLE = "1";
  const store = createThreadStore(process.env);
  const { writeFileSync: original } = fs;
  const seen = [];
  t.mock.method(fs, "writeFileSync", (path, text, options) => {
    original(path, text, options);
    if (String(text).includes("secret")) seen.push(...modes(path));
  });
  syncBuiltinESMExports();
  store.writeToken("t", "kynes.ben.secret", BEN, "ben", null);
  t.mock.restoreAll();
  syncBuiltinESMExports();
  assert.deepEqual([seen, modes(join(root, "tokens", "t"))], [[0o600], [0o600]]);
});

test("an identity from a token is for its thread alone, says when it ends, and is over when it has", (t) => {
  const store = useStore(t);
  const own = createThreadStore(process.env);
  bind(BEN, { threadId: "first" });
  const until = new Date(Date.now() + 60_000).toISOString();
  own.writeToken("t", "kynes.ana.secret", { name: ANA.name, defaultEmail: ANA.defaultEmail }, "ana", until);
  assert.deepEqual(modes(join(store.root, "tokens"), join(store.root, "tokens", "t")), [0o700, 0o600]);
  assert.doesNotMatch(readFileSync(join(store.root, "threads", "t.json"), "utf8"), /secret/u);
  const seen = (settings) => call("get-thread-identity", { threadId: "t", settings }).result;
  assert.deepEqual(seen({ name: ANA.name, defaultEmail: ANA.defaultEmail }), { identity: { name: ANA.name, defaultEmail: ANA.defaultEmail, hasSshKey: false, token: { until } }, isMine: true, missing: [], afterToken: { identity: null, isMine: false } });
  assert.equal(seen(BEN).isMine, false);
  // Opening the thread leaves it, and a fork gets nothing of it, also not from further back.
  assert.equal(bind(BEN).result.identity.name, ANA.name);
  assert.deepEqual(created("fork", from("t", "first")), { isBound: false });

  // Once it ended, the thread is for whoever opens it, and not for where it came from.
  own.writeToken("t", "kynes.ana.secret", { name: ANA.name, defaultEmail: ANA.defaultEmail }, "ana", new Date(Date.now() - 1).toISOString());
  assert.equal(seen(BEN).identity, null);
  assert.equal(existsSync(join(store.root, "tokens", "t")), false);
  assert.deepEqual(created("t", from("first")), { isBound: false });
  const { identity } = bind({ ...BEN, name: "Carol" }, { thread: from("first") }).result;
  assert.equal(identity.name, "Carol");
  assert.throws(() => statSync(join(store.root, "tokens", "t")), { code: "ENOENT" });

  // One that was revoked has no token any more. A person's choice waits for the end of one that counts.
  own.writeToken("u", "kynes.ana.secret", BEN, "ana", null);
  rmSync(join(store.root, "tokens", "u"));
  assert.equal(call("get-thread-identity", { threadId: "u" }).result.identity, null);
  own.writeToken("v", "kynes.ana.secret", { name: ANA.name, defaultEmail: ANA.defaultEmail }, "ana", null);
  const chosen = bind(BEN, { threadId: "v", input: { replace: true } }).result;
  assert.deepEqual([chosen.identity.name, chosen.isMine, chosen.afterToken.identity.name, chosen.afterToken.isMine], [ANA.name, false, BEN.name, true]);
  assert.deepEqual(readdirSync(join(store.root, "tokens")), ["v"]);
});

test("a thread whose parent nobody told of does not guess, and one that T3 Code does not have yet has none", (t) => {
  useStore(t);
  bind(ANA, { threadId: "first" });
  assert.deepEqual(created("t", { lineage: { parentThreadId: "unknown", rootThreadId: "first" } }), { isBound: false });
  // While the server cannot say it, the thread waits instead of keeping a wrong one.
  for (const readError of ["unavailable", "timeout", "interrupted"]) {
    let reply = invoke({ operation: "wyrd.git-identity/v1/bind-thread-identity", input: {}, target: AGENT, thread: { threadId: "u" } });
    reply = resume({ result: { settings: ANA, owner: {} } });
    assert.equal(reply[1].operation, "thread.read");
    const [tag, { code, message }] = resume({ error: { code: readError, message: "x" } });
    assert.deepEqual([tag, code], [2, "wyrd.git-identity/server_unavailable"]);
    assert.match(message, /Try again/u);
  }
  assert.equal(bind(BEN, { threadId: "u" }).result.identity.name, BEN.name);
});

test("two threads never share a record, also when the ID of one is the name that another one gets", (t) => {
  const store = useStore(t);
  const long = THREADS["delegated with a long name"];
  const name = encodeThreadId(long);
  const twins = [long, name, name.replace(/^%/u, "")];
  twins.forEach((threadId, index) => bind({ ...BEN, name: `Ben ${index}` }, { threadId }));
  const { entries } = call("list-thread-identities", { input: { threadIds: twins } }).result;
  assert.deepEqual(Object.values(entries).map((each) => each.name), ["Ben 0", "Ben 1", "Ben 2"]);
  assert.equal(readdirSync(join(store.root, "threads")).length, 3);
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
  const { sourceTarget, ...whole } = { version: 2, ...ANA, sourceTarget: {} };
  for (const damaged of ["{", "null", { version: 2 }, { ...whole, defaultEmail: "" }, { ...whole, name: 7 }, { ...whole, sshPublicKeyPath: "" }, { ...whole, emailOverrides: { acme: "" } }, { ...whole, emailOverrides: null }, { ...whole, version: 1 }]) {
    writeFileSync(join(store.root, "threads", "t.json"), toText(damaged));
    assert.equal(call("get-thread-identity", { threadId: "t" }).result.identity, null, toText(damaged));
    assert.equal(bind(BEN).result.isMine, true, toText(damaged));
    assert.equal(store.read("t").name, BEN.name);
  }
});

test("reads report bound and unbound threads", (t) => {
  useStore(t);
  assert.deepEqual(call("get-thread-identity", { threadId: "t", settings: BEN }).result, { identity: null, isMine: false, missing: [] });
  bind(BEN);
  const identity = { ...BEN, hasSshKey: false };
  assert.deepEqual(call("get-thread-identity", { threadId: "t" }).result, { identity, isMine: false, missing: ["name", "defaultEmail"] });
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

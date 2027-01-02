import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createThreadStore } from "../src/thread-store.mjs";
import { ANA, BEN, REAL_GIT_DIR, SHIM_DIR, scratchDirectory, THREADS } from "./support.mjs";

const PERSON = { name: BEN.name, defaultEmail: BEN.defaultEmail, sshPublicKey: ANA.sshPublicKey };
const SECRET = "kynes.ben.made-up-token";
const VALID = { valid: true, reason: null, operator: "ben", "holder-checked": true, "revocation-checked": true, grants: [{ name: "operator", value: "ben", delegable: true }], directives: [], expires: "2099-01-01T00:00:00Z" };

/**
 * A server where Git Identity knows Ben, with a stand-in for `kynes` that answers what `kynes.json` says and writes
 * down how it was called. What a real token does is not for these tests.
 */
function setUp(t, { threadId = THREADS.delegated, people = { ben: PERSON, ana: null } } = {}) {
  const home = scratchDirectory(t);
  const state = join(home, "state");
  const commands = join(home, "commands");
  const repo = join(home, "repo");
  mkdirSync(commands);
  const answer = (said, status = said.valid ? 0 : 1, wait = 0) => writeFileSync(join(home, "kynes.json"), JSON.stringify({ said, status, wait }));
  answer(VALID);
  const script = (name, body) => {
    writeFileSync(join(commands, name), `#!${process.execPath}\n${body}`);
    chmodSync(join(commands, name), 0o755);
  };
  script("kynes", `const fs = require("node:fs");
const [, , ...words] = process.argv;
const file = words.includes("--token-file") ? words[words.indexOf("--token-file") + 1] : null;
const token = file ? fs.readFileSync(file, "utf8").trim() : process.env.KYNES_TOKEN;
fs.appendFileSync(${JSON.stringify(join(home, "asked"))}, JSON.stringify({ words, token }) + "\\n");
const { said, status, wait } = JSON.parse(fs.readFileSync(${JSON.stringify(join(home, "kynes.json"))}, "utf8"));
if (wait) fs.writeFileSync(${JSON.stringify(join(home, "hangs"))}, String(process.pid));
process.on("SIGTERM", () => {});
setTimeout(() => { if (status !== 3) console.log(typeof said === "string" ? said : JSON.stringify(said)); process.exit(status); }, wait);`);
  script("t3", 'console.log(JSON.stringify({ thread: { parentThreadId: require("./parents.json")[process.argv[4]] ?? null } }));');
  writeFileSync(join(commands, "parents.json"), "{}");
  const env = { HOME: home, PATH: `${SHIM_DIR}:${REAL_GIT_DIR}:/usr/bin:/bin:${commands}:${join(process.execPath, "..")}`, GIT_CONFIG_NOSYSTEM: "1", KIROSHI_GIT_IDENTITY_STATE_DIR: state, T3CODE_THREAD_ID: threadId };
  execFileSync(join(REAL_GIT_DIR, "git"), ["init", "-q", "-b", "main", repo], { env });
  const store = createThreadStore(env);
  if (people) store.writePeople(people);
  const run = (program, args, extra = {}) => {
    const { status, stdout, stderr } = spawnSync(program, args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
    return { status, said: stdout + stderr };
  };
  return {
    home, state, store, threadId, commands, env, answer,
    register: (extra = {}, ...args) => run("kiroshi-git-identity", ["register", ...args], { KYNES_TOKEN: SECRET, ...extra }),
    commit: (extra) => run("git", ["commit", "--allow-empty", "-qm", "x"], extra),
    git: (...args) => run("git", args),
    author: () => run("git", ["log", "-1", "--format=%an <%ae>"]).said.trim(),
    asked: () => (existsSync(join(home, "asked")) ? readFileSync(join(home, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    parents: (map) => writeFileSync(join(commands, "parents.json"), JSON.stringify(map)),
  };
}

const everythingBut = (folder, name) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.parentPath.endsWith(name)).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");

test("an agent registers its own thread with a token and commits as the operator, whom Kynes asks about each time", (t) => {
  for (const threadId of Object.values(THREADS)) {
    const here = setUp(t, { threadId });
    here.answer({ ...VALID, directives: [{ text: "Do not force-push.", by: "operator" }] });
    const { status, said } = here.register();
    assert.equal(status, 0, said);
    assert.match(said, /now commits and pushes as Ben Ito <ben@example\.com> until 2099-01-01T00:00:00Z, or until ben revokes the token/u);
    assert.match(said, /- Do not force-push\. \(operator\)/u);
    assert.equal(here.store.read(threadId).operator, "ben");

    assert.equal(here.commit().status, 0);
    assert.equal(here.author(), "Ben Ito <ben@example.com>");
    here.commit();
    const [first, ...later] = here.asked();
    assert.deepEqual(first, { words: ["verify", "--no-offline", "--json", "--as", `t3-thread:${threadId}`], token: SECRET });
    assert.equal(later.length, 2);
    for (const { words, token } of later) assert.deepEqual([words.slice(-3), words.includes("--no-offline"), token], [["--json", "--as", `t3-thread:${threadId}`], true, SECRET]);

    // Commands that need no identity do not ask, and the token is where only this account reads it.
    here.git("status");
    assert.equal(here.asked().length, 3);
    assert.equal(everythingBut(here.state, "tokens").includes(SECRET), false);
    assert.equal(said.includes(SECRET), false);
  }
});

test("a token from a file works too, and one as an argument is refused", (t) => {
  const here = setUp(t);
  writeFileSync(join(here.home, "token"), `${SECRET}\n`);
  assert.equal(here.register({ KYNES_TOKEN: "" }, "--token-file", join(here.home, "token")).status, 0);
  assert.equal(here.asked()[0].token, SECRET);
  assert.match(here.register({}, SECRET).said, /KYNES_TOKEN or with --token-file/u);
  assert.match(here.register({ KYNES_TOKEN: "" }, "--token-file", join(here.home, "none")).said, /cannot be read \(ENOENT\)/u);
  assert.match(here.register({ KYNES_TOKEN: "" }).said, /put the Kynes token in KYNES_TOKEN/u);
  assert.match(here.register({ T3CODE_THREAD_ID: "" }).said, /inside a T3 Code thread/u);
});

test("a token that does not count, or not for this, changes nothing and says why and what to do", (t) => {
  const cases = [
    [{ ...VALID, valid: false, reason: "expired" }, 1, /It has expired\..*Ask whoever gave you the token/su],
    [{ ...VALID, valid: false, reason: "revoked" }, 1, /Its operator revoked it/u],
    [{ ...VALID, valid: false, reason: "not-holder" }, 1, /given to another thread, and a token counts for its holder alone/u],
    [{ ...VALID, valid: false, reason: "bad-signature" }, 1, /Kynes says: bad-signature/u],
    [{ ...VALID, grants: [{ name: "merge", value: "ben" }] }, 0, /does not hold the grant operator=ben/u],
    // Ben cannot say that somebody works for Ana.
    [{ ...VALID, grants: [{ name: "operator", value: "ana" }] }, 0, /does not hold the grant operator=ben/u],
    [{ ...VALID, operator: "carol", grants: [{ name: "operator", value: "carol" }] }, 0, /carol is not on the list “People that a Kynes token can name”.*A service owner can add carol/su],
    [{ ...VALID, operator: "ana", grants: [{ name: "operator", value: "ana" }] }, 0, /does not know the details of ana yet/u],
    [{ ...VALID, operator: "__proto__", grants: [{ name: "operator", value: "__proto__" }] }, 0, /__proto__ is not on the list/u],
    [VALID, 3, /Kynes did not answer.*Try again in a moment\.\n.*Nothing was changed/u],
    [VALID, 2, /not set up right on this server.* kynes config validate --mode client/u],
  ];
  const here = setUp(t);
  for (const [said, status, words] of cases) {
    here.answer(said, status);
    const answer = here.register();
    assert.equal(answer.status, 1, JSON.stringify(said));
    assert.match(answer.said, words);
    assert.match(answer.said, /Nothing was changed/u);
    assert.equal(existsSync(join(here.state, "tokens")), false);
    assert.equal(here.store.isKnown(here.threadId), false);
  }
  assert.match(setUp(t, { people: null }).register().said, /has not told this server yet whom a token can name/u);
});

test("a person whom Kiroshi does not know yet: the agent reads each reason, and who can do something", (t) => {
  const here = setUp(t, { people: { ben: null } });
  const { status, said } = here.register();
  assert.equal(status, 1);
  assert.match(said, /ben has to enter them in T3 Code, in Settings → Plugins → Git Identity, and open a thread/u);
  assert.match(said, /ben signs out of Kiroshi and in again once/u);
  assert.match(said, /two accounts share it, or the list has ben twice, and a service owner has to look\. Nothing was changed\./u);
  assert.equal(here.store.isKnown(here.threadId), false);
});

test("other tools find the command by its name in the help", (t) => {
  const { stdout, status } = spawnSync("kiroshi-git-identity", ["--help"], { env: setUp(t).env, encoding: "utf8" });
  assert.equal(status, 0);
  assert.ok(stdout.includes("kiroshi-git-identity register"));
});

test("without Kynes on a server nothing speaks of it", (t) => {
  const here = setUp(t);
  const bare = { PATH: `${SHIM_DIR}:${REAL_GIT_DIR}:/usr/bin:/bin:${join(process.execPath, "..")}` };
  if (spawnSync("kynes", ["--version"], { env: bare }).error === undefined) return t.skip("this machine has kynes beside node");
  const usage = (env) => spawnSync("kiroshi-git-identity", ["--help"], { env: { HOME: here.home, ...env }, encoding: "utf8" }).stdout;
  assert.doesNotMatch(usage(bare) + here.commit(bare).said, /kynes|register/iu);
  assert.match(usage({ PATH: `${bare.PATH}:${here.commands}` }), /register \[--token-file/u);
  assert.match(here.commit().said, /kiroshi-git-identity register/u);
  assert.match(here.register(bare).said, /`kynes`, which checks the token, is not on the PATH/u);
});

test("an identity ends with its token, Git says so, and a new token of the same operator renews it", (t) => {
  const here = setUp(t);
  here.register();
  // Kynes is away: nothing is lost, and nothing is committed.
  here.answer(VALID, 3);
  assert.match(here.commit().said, /this thread commits as Ben Ito with a Kynes token\. Kynes did not answer, so the token could not be checked\. Try again/u);
  assert.equal(here.store.read(here.threadId).name, BEN.name);
  here.answer({ ...VALID, valid: false, reason: "unknown-operator" });
  assert.match(here.commit().said, /does not count any more\. Kynes does not know the operator who signed it/u);
  assert.equal(here.store.read(here.threadId).name, BEN.name);
  here.answer(VALID);
  assert.equal(here.commit().status, 0);

  here.answer({ ...VALID, valid: false, reason: "revoked" });
  const refused = here.commit();
  assert.equal(refused.status, 1);
  assert.match(refused.said, /does not count any more\. Its operator revoked it.*kiroshi-git-identity register/su);
  assert.deepEqual([here.store.read(here.threadId), here.store.isKnown(here.threadId)], [null, true]);
  assert.match(here.commit().said, /token that let this thread commit as Ben Ito has ended/u);

  here.answer({ ...VALID, expires: "2098-01-01T00:00:00Z" });
  assert.equal(here.register().status, 0);
  here.answer({ ...VALID, expires: "2099-06-01T00:00:00Z" });
  assert.equal(here.register({ KYNES_TOKEN: "kynes.ben.newer" }).status, 0);
  assert.equal(here.store.read(here.threadId).until, "2099-06-01T00:00:00Z");
  here.commit();
  assert.equal(here.asked().at(-1).token, "kynes.ben.newer");
});

test("an answer that does not say everything is as good as none, for registering and for each command", (t) => {
  const fresh = setUp(t);
  const registered = setUp(t);
  assert.equal(registered.register().status, 0);
  const before = readdirSync(fresh.state, { recursive: true }).sort();
  const without = (key) => Object.fromEntries(Object.entries(VALID).filter(([name]) => name !== key));
  const answers = [
    ...Object.keys(VALID).filter((key) => key !== "reason").map((key) => [without(key), 0]),
    ["", 0], ['{"valid":true,"operator":"ben"', 0], ["null", 0], ["[]", 0], ["", 1], [VALID, 1], [VALID, 4], [VALID, 101],
    [{ ...VALID, valid: "true" }, 0], [{ ...VALID, valid: false, reason: "revoked" }, 0], [{ valid: false }, 1],
    [{ ...VALID, "holder-checked": false }, 0], [{ ...VALID, "revocation-checked": false }, 0],
    [{ ...VALID, operator: null }, 0], [{ ...VALID, grants: "operator=ben" }, 0], [{ ...VALID, grants: [null] }, 0], [{ ...VALID, directives: [{ text: "Be kind." }] }, 0],
    [{ ...VALID, expires: "soon" }, 0], [{ ...VALID, expires: "tomorrow 1" }, 0], [{ ...VALID, expires: 4_070_908_800 }, 0],
  ];
  for (const [said, status] of answers) {
    const label = JSON.stringify([said, status]);
    for (const here of [fresh, registered]) here.answer(said, status);
    for (const refused of [fresh.register(), registered.register({ KYNES_TOKEN: "kynes.ben.newer" }), registered.commit()]) {
      assert.equal(refused.status, 1, label);
      assert.match(refused.said, /an answer that does not say whether the token counts, so it could not be checked/u, label);
      assert.doesNotMatch(refused.said, /Error|at .*\.mjs/u, label);
    }
    assert.deepEqual(readdirSync(fresh.state, { recursive: true }).sort(), before, label);
    assert.equal(registered.store.readToken(registered.threadId), SECRET, label);
  }
  // Somebody else signed that somebody works for Ben, or signed for themselves.
  for (const value of ["ben", "ana"]) {
    registered.answer({ ...VALID, operator: "ana", grants: [{ name: "operator", value }] });
    assert.equal(registered.commit().status, 1, value);
  }
  registered.answer(VALID);
  assert.equal(registered.commit().status, 0);
});

test("a push asks Kynes too, and one with a token that ended leaves the other side as it was", (t) => {
  const here = setUp(t);
  const remote = join(here.home, "remote.git");
  execFileSync(join(REAL_GIT_DIR, "git"), ["init", "-q", "--bare", remote], { env: here.env });
  const there = () => execFileSync(join(REAL_GIT_DIR, "git"), ["-C", remote, "for-each-ref", "--format=%(refname)"], { env: here.env, encoding: "utf8" }).trim();
  here.register();
  here.commit();
  const asked = here.asked().length;
  here.answer({ ...VALID, valid: false, reason: "expired" });
  const refused = here.git("push", "-q", remote, "main");
  assert.equal(refused.status, 1);
  assert.match(refused.said, /does not count any more\. It has expired\./u);
  assert.equal(there(), "");
  assert.equal(here.asked().length, asked + 1);
  assert.equal(here.store.readToken(here.threadId), null);

  here.answer(VALID);
  here.register();
  const pushed = here.git("push", "-q", remote, "main");
  assert.equal(pushed.status, 0, pushed.said);
  assert.equal(there(), "refs/heads/main");
});

test("a token that ends while it is in use stops the next command, without asking Kynes, and is deleted", async (t) => {
  const here = setUp(t);
  here.answer({ ...VALID, expires: new Date(Date.now() + 2_000).toISOString() });
  assert.equal(here.register().status, 0);
  assert.equal(here.commit().status, 0);
  const asked = here.asked().length;
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const refused = here.commit();
  assert.equal(refused.status, 1);
  assert.match(refused.said, /token that let this thread commit as Ben Ito has ended/u);
  assert.deepEqual([here.asked().length, readdirSync(join(here.state, "tokens"))], [asked, []]);
});

test("whoever an owner takes off the list, or whose name now leads to somebody else, is not named any more", (t) => {
  const here = setUp(t);
  here.register();
  const asked = here.asked().length;
  for (const [people, words] of [
    [{ ana: PERSON }, /The operator ben is not on the list “People that a Kynes token can name”/u],
    [{ ben: null }, /or has not entered everything/u],
    [{}, /not on the list/u],
    [{ ben: { ...PERSON, name: "Carol Diaz", defaultEmail: "carol@example.com" } }, /the operator ben has other details now.*kiroshi-git-identity register/u],
  ]) {
    here.store.writePeople(people);
    const refused = here.commit();
    assert.equal(refused.status, 1);
    assert.match(refused.said, words);
  }
  assert.equal(here.asked().length, asked);
  assert.equal(here.register().status, 0);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "Carol Diaz <carol@example.com>");
  here.store.writePeople({ ben: PERSON });
  here.register();
  assert.equal(here.commit().status, 0);
});

test("a command leaves nothing running", { skip: !existsSync("/proc/self/environ") && "only Linux says it" }, (t) => {
  const here = setUp(t);
  here.register();
  const mine = () => readdirSync("/proc").filter((pid) => /^\d+$/u.test(pid)).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").includes(`KIROSHI_GIT_IDENTITY_STATE_DIR=${here.state}`);
    } catch {
      return false;
    }
  });
  for (let commits = 0; commits < 3; commits += 1) assert.equal(here.commit().status, 0);
  assert.deepEqual(mine(), []);
});

test("the agent reads what is wrong with the folder, and that a token has ended also when its file stays", { skip: process.getuid() === 0 && "root can do everything" }, async (t) => {
  const here = setUp(t);
  here.answer({ ...VALID, expires: new Date(Date.now() + 2_000).toISOString() });
  here.register();
  const people = join(here.state, "people.json");
  chmodSync(people, 0o000);
  for (const { status, said } of [here.commit(), here.register()]) {
    assert.equal(status, 1);
    assert.match(said, /cannot use Git Identity's folder on this server \(EACCES\)/u);
  }
  chmodSync(people, 0o600);

  const tokens = join(here.state, "tokens");
  chmodSync(tokens, 0o500);
  try {
    for (const [reason, words] of [["revoked", /does not count any more\. Its operator revoked it/u], ["expired", /does not count any more\. It has expired/u]]) {
      here.answer({ ...VALID, valid: false, reason });
      assert.match(here.commit().said, words);
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.match(here.commit().said, /token that let this thread commit as Ben Ito has ended/u);
    assert.equal(readdirSync(tokens).length, 1);
  } finally {
    chmodSync(tokens, 0o700);
  }
});

test("Git waits ten seconds for Kynes and not longer, also for one that listens to nothing", (t) => {
  const here = setUp(t);
  here.register();
  here.answer(VALID, 0, 60_000);
  const started = Date.now();
  assert.match(here.commit().said, /Kynes did not answer/u);
  const seconds = (Date.now() - started) / 1000;
  assert.ok(seconds > 9 && seconds < 14, `${seconds} s`);
  assert.throws(() => process.kill(Number(readFileSync(join(here.home, "hangs"), "utf8")), 0), { code: "ESRCH" });
});

test("the file's name is not repeated, because it can be the token itself", (t) => {
  const { status, said } = setUp(t).register({}, "--token-file", SECRET);
  assert.equal(status, 1);
  assert.match(said, /the file that --token-file names cannot be read \(ENOENT\)/u);
  assert.equal(said.includes(SECRET), false);
});

test("an external command of Git gets nothing of the operator without Kynes, before the token ends and after", (t) => {
  const here = setUp(t);
  writeFileSync(join(here.commands, "git-look"), `#!/bin/sh
git var GIT_AUTHOR_IDENT; git var GIT_COMMITTER_IDENT; git config --get core.sshCommand; env | grep '^GIT_SSH\\|^GIT_COMMITTER\\|^GIT_AUTHOR'
git commit --allow-empty -qm external && git log -1 --format='by %an'
`);
  chmodSync(join(here.commands, "git-look"), 0o755);
  writeFileSync(join(here.home, ".gitconfig"), '[user]\n\tname = The server\n\temail = server@example.com\n[alias]\n\tpeek = look\n\tthrough = "!git look"\n');
  assert.equal(here.register().status, 0);
  const look = () => {
    const asked = here.asked().length;
    for (const command of ["look", "peek", "through"]) {
      const { said } = here.git(command);
      assert.match(said, /^The server <server@example\.com> [\d +]+\nThe server <server@example\.com> [\d +]+\nby The server\n$/u, command);
    }
    assert.equal(here.asked().length, asked);
  };
  look();
  rmSync(join(here.state, "tokens", readdirSync(join(here.state, "tokens"))[0]));
  look();
});

test("a fork or a delegate gets nothing of a token, and its agent reads how to get a narrower one", (t) => {
  const here = setUp(t, { threadId: "child:1" });
  here.register({ T3CODE_THREAD_ID: "parent" });
  here.store.write("first", ANA, { replace: false, sourceTarget: { kind: "agent" } });
  here.parents({ "child:1": "parent", parent: "first", grandchild: "child:1" });
  for (const T3CODE_THREAD_ID of ["child:1", "grandchild"]) {
    const { status, said } = here.commit({ T3CODE_THREAD_ID });
    assert.equal(status, 1);
    assert.match(said, /has its identity from a Kynes token, which counts for that thread alone/u);
    assert.ok(said.includes(`kynes attenuate --to 't3-thread:${T3CODE_THREAD_ID}' --keep operator=ben`), said);
    assert.match(said, /Ask it \(parent\).*kiroshi-git-identity register/su);
    assert.doesNotMatch(said, /open this thread/u);
  }
  const copied = spawnSync(join(SHIM_DIR, "kiroshi-git-identity"), ["copy", "--from", "parent"], { env: { HOME: here.home, PATH: process.env.PATH, KIROSHI_GIT_IDENTITY_STATE_DIR: here.state, T3CODE_THREAD_ID: "child:1" }, encoding: "utf8" });
  assert.equal(copied.status, 1);
  assert.match(copied.stderr, /Kynes token, which counts for that thread alone/u);
  // With a token of its own, it works.
  assert.equal(here.register().status, 0);
  assert.equal(here.commit().status, 0);
});

test("commands that one command starts ask Kynes once", (t) => {
  const here = setUp(t);
  here.register();
  for (const name of ["a", "b", "c"]) assert.equal(here.git("commit", "--allow-empty", "-qm", name).status, 0);
  const before = here.asked().length;
  const rebased = here.git("rebase", "-q", "--exec", "git commit --allow-empty -qm more", "HEAD~2");
  assert.equal(rebased.status, 0, rebased.said);
  assert.equal(here.asked().length, before + 1);
});

/** Gives the thread of `here` the identity that a person chose in T3 Code, as the Kiroshi Agent writes it. */
const choose = (here, person, threadId = here.threadId) => here.store.write(threadId, person, { replace: true, sourceTarget: { kind: "agent", agentId: "a", environmentId: "e" } });
const ANAS = { name: ANA.name, defaultEmail: ANA.defaultEmail };
const ANAS_TOKEN = { ...VALID, operator: "ana", grants: [{ name: "operator", value: "ana" }] };

test("a token comes before what a person chose, and once it ends or was revoked, the agent reads that the person's choice counts from the next command", (t) => {
  for (const ending of ["revoked", "expired", "over"]) {
    const here = setUp(t, { people: { ben: PERSON, ana: ANAS } });
    choose(here, ANAS);
    const expires = new Date(Date.now() + 4_000);
    here.answer(ending === "over" ? { ...VALID, expires: expires.toISOString() } : VALID);
    const { status, said } = here.register();
    assert.equal(status, 0, said);
    assert.match(said, /now commits and pushes as Ben Ito.*\nAfter that, it commits as Ana .* <ana@example\.com>, whom T3 Code gave this thread\./su);
    assert.equal(here.commit().status, 0);
    assert.equal(here.author(), "Ben Ito <ben@example.com>");

    // The person chooses the thread again while the token counts: it still commits as Ben.
    choose(here, ANAS);
    assert.equal(here.commit().status, 0);
    assert.equal(here.author(), "Ben Ito <ben@example.com>");

    if (ending === "over") {
      const before = here.asked().length;
      // Reading the store would bring back the claim, so this waits by the clock.
      while (expires > Date.now()) spawnSync("sleep", ["0.2"]);
      const stopped = here.commit();
      assert.equal(stopped.status, 1);
      assert.match(stopped.said, /token that let this thread commit as Ben Ito has ended\.\n.*From the next command on, this thread commits as Ana .* <ana@example\.com>.*Run the command again/su);
      assert.equal(here.asked().length, before);
    } else {
      here.answer({ ...VALID, valid: false, reason: ending });
      const stopped = here.commit();
      assert.equal(stopped.status, 1);
      assert.match(stopped.said, /does not count any more\. It.* (revoked|expired).*\n.*From the next command on, this thread commits as Ana/su);
    }
    // Nothing was committed as anybody while it stopped, and the next command is Ana's.
    assert.equal(here.author(), "Ben Ito <ben@example.com>");
    const asked = here.asked().length;
    assert.equal(here.commit().status, 0);
    assert.equal(here.author(), `${ANA.name} <ana@example.com>`);
    assert.equal(here.asked().length, asked);
    assert.deepEqual([existsSync(join(here.state, "claims", `${here.threadId}.json`)), here.store.readToken(here.threadId)], [false, null]);
  }
});

test("while Kynes does not answer or answers unclearly, a thread with a token and a claim commits as nobody", (t) => {
  const here = setUp(t, { people: { ben: PERSON, ana: ANAS } });
  choose(here, ANAS);
  here.register();
  for (const [said, status] of [[VALID, 3], [VALID, 2], ["", 0], [{ ...VALID, valid: false, reason: "unknown-operator" }, 1]]) {
    here.answer(said, status);
    const stopped = here.commit();
    assert.equal(stopped.status, 1, JSON.stringify(said));
    assert.doesNotMatch(stopped.said, /From the next command on/u);
    assert.equal(here.git("log", "-1").status, 128);
    assert.equal(here.store.read(here.threadId).operator, "ben");
    assert.equal(here.store.readClaim(here.threadId).name, ANA.name);
  }
  // Without node, the token cannot be checked either.
  const bare = { PATH: `${SHIM_DIR}:${REAL_GIT_DIR}:/usr/bin:/bin:${here.commands}` };
  if (spawnSync("node", ["--version"], { env: bare }).error !== undefined) {
    assert.match(here.commit(bare).said, /the command node, which checks it, is not on PATH/u);
  }
  here.answer(VALID);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "Ben Ito <ben@example.com>");
});

test("a token that grants no operator, or not the one who signed it, leaves what a person chose", (t) => {
  const here = setUp(t, { people: { ben: PERSON, ana: ANAS } });
  choose(here, ANAS);
  for (const grants of [[{ name: "merge", value: "ben" }], [{ name: "operator", value: "ana" }], []]) {
    here.answer({ ...VALID, grants });
    assert.match(here.register().said, /does not hold the grant operator=ben.*Nothing was changed/su);
    assert.deepEqual([here.store.read(here.threadId).version, here.store.readClaim(here.threadId)], [2, null]);
    assert.equal(here.commit().status, 0);
    assert.equal(here.author(), `${ANA.name} <ana@example.com>`);
  }
});

test("the newest token counts, also of another operator, and the person's choice stays for after it", (t) => {
  const here = setUp(t, { people: { ben: PERSON, ana: ANAS } });
  choose(here, { name: "Carol Diaz", defaultEmail: "carol@example.com" });
  here.register();
  here.answer(ANAS_TOKEN);
  const { status, said } = here.register({ KYNES_TOKEN: "kynes.ana.made-up-token" });
  assert.equal(status, 0, said);
  assert.match(said, /now commits and pushes as Ana .*\nThe token of ben does not count for this thread any more\.\nAfter that, it commits as Carol Diaz/su);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), `${ANA.name} <ana@example.com>`);
  assert.equal(here.asked().at(-1).token, "kynes.ana.made-up-token");
  // Ben's token has gone: once Ana's ends, the thread is Carol's, and not Ben's again.
  here.answer({ ...ANAS_TOKEN, valid: false, reason: "revoked" });
  assert.match(here.commit().said, /From the next command on, this thread commits as Carol Diaz/u);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "Carol Diaz <carol@example.com>");
});

test("a token takes the place of what another program wrote in one step, and that comes back after it", (t) => {
  const here = setUp(t, { threadId: "agent" });
  const file = join(here.state, "threads", "agent.json");
  const bot = { version: 2, name: "helper[bot]", defaultEmail: "helper[bot]@users.example.com", boundAt: "2026-12-31T00:00:00Z" };
  mkdirSync(join(here.state, "threads"), { recursive: true });
  writeFileSync(file, `${JSON.stringify(bot, null, 2)}\n`);
  const isUntouched = () => {
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), bot);
    assert.deepEqual([existsSync(join(here.state, "tokens", "agent")), existsSync(join(here.state, "claims", "agent.json"))], [false, false]);
  };
  assert.equal(here.commit().status, 0);

  // While Kynes is asked, the thread has the bot's record, and it keeps that when anything fails.
  here.answer({ ...VALID, valid: false, reason: "revoked" });
  assert.equal(here.register().status, 1);
  isUntouched();
  here.answer(VALID, 3);
  assert.equal(here.register().status, 1);
  isUntouched();
  here.answer(VALID);
  writeFileSync(join(here.state, "tokens"), "");
  assert.equal(here.register().status, 1);
  isUntouched();
  rmSync(join(here.state, "tokens"));
  writeFileSync(join(here.state, "claims"), "");
  assert.throws(() => here.store.writeToken("agent", SECRET, PERSON, "ben", null));
  rmSync(join(here.state, "claims"));
  isUntouched();

  assert.equal(here.register().status, 0);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "Ben Ito <ben@example.com>");
  rmSync(join(here.state, "tokens", "agent"));
  assert.match(here.commit().said, /From the next command on, this thread commits as helper\[bot\]/u);
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "helper[bot] <helper[bot]@users.example.com>");
});

test("a fork or a delegate of a thread with a token and a claim takes over the claim, also before Kiroshi has given it", (t) => {
  const here = setUp(t, { threadId: "child:1" });
  choose(here, ANAS, "parent");
  here.register({ T3CODE_THREAD_ID: "parent" });
  here.parents({ "child:1": "parent", grandchild: "child:1" });
  const { status, said } = here.commit();
  assert.equal(status, 0, said);
  assert.equal(here.author(), `${ANA.name} <ana@example.com>`);
  assert.equal(here.store.read("child:1").name, ANA.name);
  const copied = spawnSync(join(SHIM_DIR, "kiroshi-git-identity"), ["copy", "--from", "parent"], { env: { HOME: here.home, PATH: process.env.PATH, KIROSHI_GIT_IDENTITY_STATE_DIR: here.state, T3CODE_THREAD_ID: "other" }, encoding: "utf8" });
  assert.equal(copied.status, 0, copied.stderr);
  assert.equal(here.store.read("other").name, ANA.name);
  assert.equal(here.store.readToken("other"), null);
});

test("a command whose thread changes its identity meanwhile stops the commands that it starts, instead of going on as somebody else", (t) => {
  const here = setUp(t, { people: { ben: PERSON, ana: ANAS } });
  choose(here, ANAS);
  for (const name of ["a", "b"]) here.git("commit", "--allow-empty", "-qm", name);
  const switcher = join(here.home, "switch.mjs");
  writeFileSync(switcher, `import { createThreadStore } from ${JSON.stringify(new URL("../src/thread-store.mjs", import.meta.url).href)};\ncreateThreadStore(process.env).write(process.env.T3CODE_THREAD_ID, { name: "Carol Diaz", defaultEmail: "carol@example.com" }, { replace: true, sourceTarget: { kind: "agent" } });\n`);
  assert.ok(existsSync(switcher));
  const rebased = here.git("rebase", "-q", "--exec", `node ${switcher} && git commit --allow-empty -qm more`, "HEAD~1");
  assert.notEqual(rebased.status, 0);
  assert.match(rebased.said, /the Git identity of this thread changed while a command ran/u);
  assert.equal(here.git("log", "-1", "--format=%s").said.trim(), "b");
  here.git("rebase", "--abort");
  assert.equal(here.commit().status, 0);
  assert.equal(here.author(), "Carol Diaz <carol@example.com>");
});

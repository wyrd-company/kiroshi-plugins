// The helper's own installation, and what the plugin's check makes of it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { invoke } from "../src/backend.mjs";
import { REAL_GIT_DIR, SHIM_DIR, scratchDirectory } from "./support.mjs";

/** `ps` counts whole seconds, so what starts before or after an installation has to do so in another one. */
const anotherSecond = () => new Promise((done) => setTimeout(done, 2100));

/** A server whose Agent has the state folder `state`, and where npm has put the helper's command on PATH. */
function setUpServer(t, shell) {
  const home = scratchDirectory(t);
  const state = join(home, "it's state");
  const bin = join(home, "npm");
  mkdirSync(bin);
  symlinkSync(join(SHIM_DIR, "kiroshi-git-identity"), join(bin, "kiroshi-git-identity"));
  const env = { HOME: home, SHELL: shell, PATH: `${bin}:${REAL_GIT_DIR}:/usr/bin:/bin`, USER: "ana" };
  const check = (target = { kind: "agent" }) => {
    process.env.KIROSHI_GIT_IDENTITY_STATE_DIR = state;
    const [tag, answer] = invoke({ operation: "wyrd.git-identity/v1/left-to-do", input: {}, target });
    delete process.env.KIROSHI_GIT_IDENTITY_STATE_DIR;
    assert.equal(tag, 0);
    return answer;
  };
  const execute = (command) => spawnSync(shell, ["-c", command], { env, encoding: "utf8" });
  /** Where a T3 Code server that starts now finds git. */
  const findGit = () => spawnSync(shell, ["-ilc", "command -v git"], { env, encoding: "utf8" }).stdout.trim().split("\n").at(-1);
  // What T3 Code 0.1.18 adds to the environment of the Git commands that it runs itself.
  const asT3Code = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.bareRepository", GIT_CONFIG_VALUE_0: "explicit" };
  const callEnv = (extra) => ({ ...env, PATH: `${SHIM_DIR}:${env.PATH}`, KIROSHI_GIT_IDENTITY_STATE_DIR: state, ...extra });
  /** A Git command by the process of this test, which was there before anything was installed. */
  const callFromBefore = (extra) => assert.equal(spawnSync("git", ["--version"], { env: callEnv(extra) }).status, 0);
  /** A Git command by a process that starts now. */
  const callFromNew = (extra) => assert.equal(spawnSync(process.execPath, ["-e", 'process.exit(require("node:child_process").spawnSync("git", ["--version"]).status)'], { env: callEnv(extra) }).status, 0);
  return { asT3Code, callEnv, callFromBefore, callFromNew, check, execute, findGit, home, state };
}

for (const [shell, profile] of [["/bin/bash", ".profile"], ["/bin/zsh", ".zshrc"]]) {
  test(`the step on a server goes from the command to a restart to nothing, and back after a removal, with ${shell}`, { skip: !existsSync(shell) && "not installed" }, async (t) => {
    const { asT3Code, callFromBefore, callFromNew, check, execute, findGit, home } = setUpServer(t, shell);
    const original = "export PATH=/usr/local/bin:$PATH\n";
    writeFileSync(join(home, profile), original);
    await anotherSecond();

    const { state, title, command } = check();
    assert.deepEqual([state, title], ["action-needed", "Put the Git helper in front of git"]);
    const [install, setup] = command.split("\n");
    assert.match(install, /^npm install --global @wyrd-company\/kiroshi-plugin-git-identity@\d+\.\d+\.\d+$/u);
    callFromNew(asT3Code);
    assert.equal(check().title, title);
    assert.notEqual(findGit(), join(SHIM_DIR, "git"));

    const { status, stdout, stderr } = execute(setup);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /Restart T3 Code/u);
    assert.equal(findGit(), join(SHIM_DIR, "git"));
    const restart = () => {
      const step = check();
      assert.deepEqual([step.state, step.title, step.command], ["action-needed", "Restart T3 Code", "t3 service restart"]);
      assert.ok(step.text.endsWith(`: ${setup}`));
    };
    restart();
    // None of these is a T3 Code that has started since: the one from before, a terminal, and an agent in a thread.
    callFromBefore(asT3Code);
    callFromNew({});
    callFromNew({ ...asT3Code, T3CODE_THREAD_ID: "t" });
    restart();
    await anotherSecond();
    callFromNew(asT3Code);
    assert.deepEqual(check(), { state: "ready" });

    const installed = readFileSync(join(home, profile), "utf8");
    assert.match(execute(setup).stdout, /T3 Code uses it/u);
    assert.equal(readFileSync(join(home, profile), "utf8"), installed);
    assert.deepEqual(check(), { state: "ready" });

    // Somebody lost the line. The T3 Code that used the helper may have lost it too.
    writeFileSync(join(home, profile), original);
    assert.equal(execute(setup).status, 0);
    restart();

    assert.equal(execute(setup.replace(/install$/u, "uninstall")).status, 0);
    assert.equal(readFileSync(join(home, profile), "utf8"), original);
    assert.equal(check().title, title);
  });
}

test("another installation does not ask a T3 Code that has started since the first one to restart again", async (t) => {
  const { asT3Code, callEnv, check, execute } = setUpServer(t, "/bin/bash");
  const setup = check().command.split("\n")[1];
  execute(setup);
  await anotherSecond();
  const t3Code = spawn(process.execPath, ["-e", 'process.stdin.once("data", () => process.exit(require("node:child_process").spawnSync("git", ["--version"]).status))'], { env: callEnv(asT3Code), stdio: ["pipe", "ignore", "inherit"] });
  await once(t3Code, "spawn");
  await anotherSecond();
  execute(setup);
  t3Code.stdin.write("now");
  assert.deepEqual(await once(t3Code, "exit"), [0, null]);
  assert.deepEqual(check(), { state: "ready" });
});

test("a failed installation leaves the profile as it was, however often it is tried", (t) => {
  const { check, execute, home } = setUpServer(t, "/bin/bash");
  const { command, title } = check();
  const profile = join(home, ".bash_profile");
  const original = `export PATH="${REAL_GIT_DIR}:$PATH"\nreturn`;
  writeFileSync(profile, original);
  for (let tries = 0; tries < 2; tries += 1) {
    const { status, stderr } = execute(command.split("\n")[1]);
    assert.equal(status, 1);
    assert.match(stderr, /finds another git first.*That file is as it was/u);
    assert.equal(readFileSync(profile, "utf8"), original);
  }
  rmSync(profile);
  // A shell that reads no profile, and a home folder without one.
  writeFileSync(join(home, "bash"), '#!/bin/bash\nexec /bin/bash --noprofile --norc -c "$2"\n', { mode: 0o755 });
  assert.equal(execute(`SHELL=${join(home, "bash")}; export SHELL; ${command.split("\n")[1]}`).status, 1);
  assert.equal(existsSync(join(home, ".profile")), false);
  assert.equal(check().title, title);
});

test("an account that cannot reach the Agent's folder is told so, and the step stays", { skip: process.getuid() === 0 && "root can write everywhere" }, (t) => {
  const { check, execute, state } = setUpServer(t, "/bin/bash");
  const { command, title } = check();
  chmodSync(join(state, "helper"), 0o500);
  const { status, stderr } = execute(command.split("\n")[1]);
  assert.equal(status, 1);
  assert.match(stderr, /cannot write to .*helper.*as the account that runs T3 Code/su);
  assert.equal(check().title, title);
  assert.deepEqual(check({ kind: "controller" }), { state: "ready" });
});

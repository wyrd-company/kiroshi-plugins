// The helper's own installation, and what the plugin's check makes of it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { invoke } from "../src/backend.mjs";
import { REAL_GIT_DIR, SHIM_DIR, scratchDirectory } from "./support.mjs";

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
  return { check, execute, findGit, home, state };
}

for (const [shell, profile] of [["/bin/bash", ".profile"], ["/bin/zsh", ".zshrc"]]) {
  test(`the command puts the shim in front of git once, and a removal takes it out again, with ${shell}`, { skip: !existsSync(shell) && "not installed" }, (t) => {
    const { check, execute, findGit, home } = setUpServer(t, shell);
    const original = "export PATH=/usr/local/bin:$PATH\n";
    writeFileSync(join(home, profile), original);
    const setup = check().command.split("\n")[1];
    for (let runs = 0; runs < 2; runs += 1) assert.equal(execute(setup).status, 0);
    assert.equal(findGit(), join(SHIM_DIR, "git"));
    assert.equal(readFileSync(join(home, profile), "utf8").split(SHIM_DIR).length, 2);
    assert.deepEqual(check(), { state: "ready" });
    assert.equal(execute(setup.replace(/install$/u, "uninstall")).status, 0);
    assert.equal(readFileSync(join(home, profile), "utf8"), original);
    assert.equal(check().state, "action-needed");
  });
}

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

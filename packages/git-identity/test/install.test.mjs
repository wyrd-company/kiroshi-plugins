// The helper's own installation, and what the plugin's check makes of it.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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

    // Nobody needs the tokens of threads any more. The threads keep what people chose.
    for (const folder of ["tokens", "threads"]) {
      mkdirSync(join(home, "it's state", folder), { recursive: true });
      writeFileSync(join(home, "it's state", folder, "t"), "kynes.ben.secret");
    }
    assert.equal(execute(setup.replace(/install$/u, "uninstall")).status, 0);
    assert.deepEqual(["tokens", "threads"].map((folder) => existsSync(join(home, "it's state", folder))), [false, true]);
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
    assert.match(stderr, /finds another git first.*They are out again/u);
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

test("a removal gives back the profile that was there, byte for byte, with its mode and its link", (t) => {
  const { check, execute, home } = setUpServer(t, "/bin/bash");
  const setup = check().command.split("\n")[1];
  const removal = setup.replace(/install$/u, "uninstall");
  const profile = join(home, ".bash_profile");
  const file = join(home, "dotfiles");
  writeFileSync(join(home, ".profile"), "# Bash does not read this one while there is a .bash_profile.\n");
  symlinkSync("dotfiles", profile);
  for (const original of ["", "\n", "umask 022", "umask 022\n", "umask 022\n\n\n", 'x="caf\xe9 \\\\ $HOME `true` %s"\n']) {
    writeFileSync(file, original, "latin1");
    chmodSync(file, 0o640);
    assert.equal(execute(setup).status, 0, original);
    assert.ok(readFileSync(file, "latin1").startsWith(original));
    assert.ok(lstatSync(profile).isSymbolicLink());
    assert.equal(statSync(file).mode & 0o777, 0o640);
    assert.equal(execute(removal).status, 0, original);
    assert.equal(readFileSync(file, "latin1"), original);
    assert.ok(lstatSync(profile).isSymbolicLink());
    assert.equal(statSync(file).mode & 0o777, 0o640);
  }
  assert.deepEqual(readdirSync(home).filter((name) => /profile|dotfiles/u.test(name)).sort(), [".bash_profile", ".profile", "dotfiles"]);
});

test("a removal keeps what somebody wrote into the profile meanwhile, and deletes only a file that the installation made", (t) => {
  const { check, execute, home } = setUpServer(t, "/bin/bash");
  const setup = check().command.split("\n")[1];
  const removal = setup.replace(/install$/u, "uninstall");
  const profile = join(home, ".profile");
  assert.equal(execute(setup).status, 0);
  assert.equal(execute(removal).status, 0);
  assert.equal(existsSync(profile), false);

  // Without this one, Bash would go on to .profile.
  writeFileSync(join(home, ".bash_profile"), "");
  assert.equal(execute(setup).status, 0);
  assert.equal(execute(removal).status, 0);
  assert.equal(readFileSync(join(home, ".bash_profile"), "utf8"), "");
  rmSync(join(home, ".bash_profile"));

  assert.equal(execute(setup).status, 0);
  writeFileSync(profile, `${readFileSync(profile, "utf8")}umask 022\n`);
  assert.equal(execute(removal).status, 0);
  assert.equal(readFileSync(profile, "utf8"), "umask 022\n");

  writeFileSync(profile, "umask 022");
  assert.equal(execute(setup).status, 0);
  writeFileSync(profile, `${readFileSync(profile, "utf8")}umask 027\n`);
  assert.equal(execute(removal).status, 0);
  assert.equal(readFileSync(profile, "utf8"), "umask 022\numask 027\n");
});

test("a profile that cannot be read, is not this account's or cannot be understood is left alone", { skip: process.getuid() === 0 && "root can read and own everything" }, (t) => {
  const { check, execute, findGit, home } = setUpServer(t, "/bin/bash");
  const { command, title } = check();
  const setup = command.split("\n")[1];
  const profile = join(home, ".bash_profile");
  const refuses = (what, message) => {
    const { status, stderr } = execute(what);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.equal(check().title, title);
  };

  const original = "umask 022\n";
  writeFileSync(profile, original);
  chmodSync(profile, 0o200);
  refuses(setup, /cannot read and change .*\.bash_profile, so it is as it was/u);
  assert.equal(statSync(profile).mode & 0o777, 0o200);
  chmodSync(profile, 0o600);
  assert.equal(readFileSync(profile, "utf8"), original);

  writeFileSync(profile, "umask 022 # \0\n");
  refuses(setup, /as it was/u);
  assert.equal(readFileSync(profile, "utf8"), "umask 022 # \0\n");

  rmSync(profile);
  symlinkSync("/etc/profile", profile);
  refuses(setup, /as it was/u);
  assert.ok(lstatSync(profile).isSymbolicLink());

  rmSync(profile);
  writeFileSync(profile, original);
  assert.equal(execute(setup).status, 0);
  const broken = readFileSync(profile, "utf8").replace(/# <<<.*\n/u, "umask 027\n");
  writeFileSync(profile, broken);
  const { status, stderr } = execute(setup.replace(/install$/u, "uninstall"));
  assert.equal(status, 1);
  assert.match(stderr, /so it is as it was/u);
  assert.equal(readFileSync(profile, "utf8"), broken);
  assert.equal(findGit(), join(SHIM_DIR, "git"));
});

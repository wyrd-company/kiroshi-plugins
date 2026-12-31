import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createThreadStore } from "../src/thread-store.mjs";
import { ANA, BEN, CHAINS, REAL_GIT_DIR, SHIM_DIR, scratchDirectory, THREADS, toText } from "./support.mjs";

const THREAD = "thread:1/a%b";

function setUp(t, { identity = ANA, threadId = THREAD } = {}) {
  const home = scratchDirectory(t);
  const state = join(home, "it's state");
  const repo = join(home, "repo");
  const env = {
    HOME: home,
    PATH: `${SHIM_DIR}:${REAL_GIT_DIR}:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: "1",
    KIROSHI_GIT_IDENTITY_STATE_DIR: state,
    T3CODE_THREAD_ID: threadId,
  };
  const real = (...args) => execFileSync(join(REAL_GIT_DIR, "git"), ["-C", repo, ...args], { env: { ...env, T3CODE_THREAD_ID: "" }, encoding: "utf8" }).trim();
  execFileSync(join(REAL_GIT_DIR, "git"), ["init", "-q", "-b", "main", repo], { env });
  real("config", "user.name", "Host Account");
  real("config", "user.email", "host@example.com");
  if (identity) createThreadStore({ KIROSHI_GIT_IDENTITY_STATE_DIR: state }).write(threadId, identity, { replace: false, sourceTarget: { kind: "agent", agentId: "a", environmentId: "e" } });
  const run = (args, extra = {}) => spawnSync("git", args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8" });
  const git = (...args) => {
    const result = run(args);
    assert.equal(result.status, 0, `git ${args.join(" ")}\n${result.stderr}`);
    return result.stdout.trim();
  };
  const who = (ref = "HEAD") => real("log", "-1", "--format=%an <%ae> | %cn <%ce>", ref);
  return { env, git, home, real, repo, run, state, who };
}

const signature = (email, name = ANA.name) => `${name} <${email}>`;

test("a commit gets the thread's name and address, whatever the repository and environment say", (t) => {
  const { git, real, run, who } = setUp(t);
  real("config", "author.email", "repo-author@example.com");
  real("config", "committer.email", "repo-committer@example.com");
  const stale = { GIT_AUTHOR_NAME: "Stale", GIT_AUTHOR_EMAIL: "stale@example.com", GIT_COMMITTER_NAME: "Stale", GIT_COMMITTER_EMAIL: "stale@example.com" };
  assert.equal(run(["commit", "--allow-empty", "-m", "--dry-run"], stale).status, 0);
  const ana = signature("ana@example.com");
  assert.equal(who(), `${ana} | ${ana}`);
  git("commit", "--allow-empty", "-m", "by someone else", "--author=Cam <cam@example.com>");
  assert.equal(who(), `Cam <cam@example.com> | ${ana}`);
});

test("the address follows the remote a push would go to", (t) => {
  const { git, real, who } = setUp(t);
  const commitEmail = () => {
    git("commit", "--allow-empty", "-m", "x");
    return who().match(/\| .*<(.*)>/u)[1];
  };
  assert.equal(commitEmail(), "ana@example.com");
  real("remote", "add", "only", "https://user:pw@Git.Example.org:8443/Team/app.git");
  assert.equal(commitEmail(), "ana@org.example");
  real("remote", "add", "fork", "git@github.com:Acme/app.git");
  assert.equal(commitEmail(), "ana@example.com");
  real("remote", "add", "origin", "https://github.com/someone/app.git");
  assert.equal(commitEmail(), "ana@example.com");
  real("config", "branch.main.remote", "only");
  assert.equal(commitEmail(), "ana@org.example");
  real("config", "remote.pushDefault", "fork");
  assert.equal(commitEmail(), "ana@acme.example");
  real("config", "branch.main.pushRemote", "origin");
  assert.equal(commitEmail(), "ana@example.com");
  real("remote", "set-url", "--push", "origin", "ssh://git@github.com:22/acme/app.git");
  assert.equal(commitEmail(), "ana@acme.example");
  real("config", "branch.main.pushRemote", "only");
  real("tag", "main");
  assert.equal(commitEmail(), "ana@org.example");

  // Azure DevOps names a protocol version before the owner, or the owner in the host.
  for (const url of ["git@ssh.dev.azure.com:v3/acme/project/app", "ssh://git@ssh.dev.azure.com/v3/Acme/project/app", "team@vs-ssh.visualstudio.com:v3/acme/project/app", "https://acme@dev.azure.com/acme/project/_git/app", "https://acme.visualstudio.com/project/_git/app", "https://Acme.visualstudio.com/DefaultCollection/project/_git/app"]) {
    real("remote", "set-url", "only", url);
    assert.equal(commitEmail(), "ana@acme.example", url);
  }

  // A project there is not an owner, even when it is called like one.
  real("remote", "set-url", "only", "https://other.visualstudio.com/acme/_git/app");
  assert.equal(commitEmail(), "ana@example.com");

  // A branch that tracks a local one has this repository as its remote, and is published through another.
  real("config", "--unset", "remote.pushDefault");
  real("switch", "-q", "--track=direct", "-c", "topic", "refs/heads/main");
  assert.equal(real("config", "branch.topic.remote"), ".");
  assert.equal(commitEmail(), "ana@acme.example");
});

test("an identity without an SSH key connects as the server's own configuration says", (t) => {
  const { home, real, run, who } = setUp(t, { identity: BEN });
  const ben = signature(BEN.defaultEmail, BEN.name);
  const remote = join(home, "remote.git");
  const ssh = join(home, "server-ssh");
  writeFileSync(ssh, '#!/bin/sh\nfor command; do :; done\neval "$command"\n');
  chmodSync(ssh, 0o755);
  real("init", "-q", "--bare", remote);
  real("remote", "add", "origin", `git@git.example.org:${remote}`);
  const configured = { GIT_SSH: { GIT_SSH: ssh }, GIT_SSH_COMMAND: { GIT_SSH_COMMAND: ssh }, "core.sshCommand": {} };
  for (const [setting, extra] of Object.entries(configured)) {
    if (setting === "core.sshCommand") real("config", setting, ssh);
    const env = { GIT_SSH_VARIANT: "simple", ...extra };
    for (const args of [["commit", "--allow-empty", "-qm", setting], ["push", "--dry-run", "origin", "main"], ["push", "origin", "main"], ["pull", "origin", "main"]]) {
      const { status, stderr } = run(args, env);
      assert.equal(status, 0, `${setting}: git ${args.join(" ")}\n${stderr}`);
    }
    assert.equal(who(real("--git-dir", remote, "rev-parse", "main")), `${ben} | ${ben}`, setting);
  }
});

test("a rebase uses the address of the branch it rebases", (t) => {
  const { git, real, repo, run, who } = setUp(t);
  const change = (text) => {
    writeFileSync(join(repo, "file"), text);
    real("add", "file");
    real("commit", "-qm", text);
  };
  real("remote", "add", "origin", "git@github.com:someone/app.git");
  real("remote", "add", "fork", "git@github.com:acme/app.git");
  real("config", "branch.feature.pushRemote", "fork");
  change("base");
  real("checkout", "-qb", "feature");
  change("ours");
  const ours = real("rev-parse", "HEAD");
  real("checkout", "-q", "main");
  change("theirs");
  const expected = `Host Account <host@example.com> | ${signature("ana@acme.example")}`;

  for (const [backend, start] of [["--merge", ["main", "feature"]], ["--apply", ["main", "feature"]], ["--merge", ["main"]]]) {
    real("branch", "-f", "feature", ours);
    real("checkout", "-q", start.length === 1 ? "feature" : "main");
    assert.notEqual(run(["rebase", backend, ...start]).status, 0);
    writeFileSync(join(repo, "file"), "resolved");
    real("add", "file");
    git("-c", "core.editor=true", "rebase", "--continue");
    assert.equal(who("feature"), expected, `${backend} ${start}`);
    real("checkout", "-q", "main");
  }

  // Naming the branch switches to it, so its address applies from the start.
  real("branch", "-f", "feature", ours);
  git("rebase", "-X", "theirs", "main", "feature");
  assert.equal(who("feature"), expected);
  real("checkout", "-q", "main");
  real("branch", "-f", "feature", ours);
  git("rebase", "--force-rebase", "--root", "feature");
  assert.equal(who("feature"), expected);
});

test("replayed commits keep their author, and a revert is newly authored", (t) => {
  const { env, git, real, repo, who } = setUp(t);
  const file = join(repo, "file");
  const commit = (text) => {
    writeFileSync(file, text);
    real("add", "file");
    execFileSync(join(REAL_GIT_DIR, "git"), ["-C", repo, "commit", "-qm", text], { env });
  };
  commit("base\n");
  real("switch", "-qc", "topic");
  commit("topic\n");
  real("switch", "-q", "main");
  real("config", "author.email", "repo-author@example.com");
  const ana = signature("ana@example.com");
  const host = "Host Account <host@example.com>";
  git("cherry-pick", "topic");
  assert.equal(who(), `${host} | ${ana}`);
  git("revert", "--no-edit", "HEAD");
  assert.equal(who(), `${ana} | ${ana}`);
  git("rebase", "--force-rebase", "HEAD~1");
  assert.equal(who(), `${ana} | ${ana}`);
  const patch = join(repo, "..", "topic.patch");
  writeFileSync(patch, real("format-patch", "-1", "--stdout", "topic") + "\n");
  git("am", patch);
  assert.equal(who(), `${host} | ${ana}`);

  // A command that a rebase runs can author a commit.
  git("rebase", "--force-rebase", "--exec", "git commit --amend --no-edit --reset-author", "HEAD~1");
  assert.equal(who(), `${ana} | ${ana}`);
});

test("a commit that a rebase starts in another repository gets that repository's address", (t) => {
  const { env, git, home, real, repo, who } = setUp(t);
  const other = join(home, "other");
  const inOther = (...args) => execFileSync(join(REAL_GIT_DIR, "git"), ["-C", other, ...args], { env: { ...env, T3CODE_THREAD_ID: "" }, encoding: "utf8" }).trim();
  execFileSync(join(REAL_GIT_DIR, "git"), ["init", "-q", other], { env });
  inOther("remote", "add", "origin", "git@github.com:acme/other.git");
  real("remote", "add", "origin", "git@github.com:someone/app.git");
  real("remote", "add", "fork", "https://git.example.org/team/app.git");
  for (const name of ["base", "topic"]) {
    writeFileSync(join(repo, "file"), name);
    real("add", "file");
    real("commit", "-qm", name, "--author=Cam <cam@example.com>");
  }
  real("config", "branch.main.pushRemote", "fork");

  for (const backend of ["--merge", "--apply", "--rebase-merges"]) {
    git("rebase", backend, "--force-rebase", "HEAD~1");
    assert.equal(who(), `Cam <cam@example.com> | ${signature("ana@org.example")}`, backend);
  }
  // To reword a commit, the rebase runs `git commit` itself.
  git("-c", "core.editor=true", "-c", "sequence.editor=sed -i.bak -e 's/^pick/reword/'", "rebase", "-i", "--force-rebase", "--exec", `git -C '${other}' commit -q --allow-empty -m nested`, "HEAD~1");
  assert.equal(who(), `Cam <cam@example.com> | ${signature("ana@org.example")}`);
  const acme = signature("ana@acme.example");
  assert.equal(inOther("log", "-1", "--format=%an <%ae> | %cn <%ce>"), `${acme} | ${acme}`);
});

test("pushes use the thread's key and the address of the named remote", (t) => {
  const { home, real, run, state } = setUp(t);
  const bin = join(home, "bin");
  mkdirSync(bin);
  const path = (name) => join(home, name);
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$@" >'${path("arguments")}'\nprintf '%s' "$GIT_COMMITTER_EMAIL" >'${path("email")}'\nexit 1\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  real("commit", "--allow-empty", "-qm", "x");
  real("remote", "add", "origin", "git@github.com:someone/app.git");
  real("remote", "add", "work", "git@github.com:acme/app.git");
  const connect = (...args) => {
    rmSync(path("arguments"), { force: true });
    assert.notEqual(run(args, { PATH: `${SHIM_DIR}:${bin}:${REAL_GIT_DIR}:/usr/bin:/bin`, GIT_SSH: "/bin/false", GIT_SSH_VARIANT: "simple" }).status, 0);
    const [option, key, ...others] = readFileSync(path("arguments"), "utf8").split("\n");
    assert.equal(option, "-i");
    assert.match(key, /\/keys\/[0-9a-f]{64}\.pub$/u);
    assert.ok(key.startsWith(state), key);
    assert.equal(readFileSync(key, "utf8"), `${ANA.sshPublicKey}\n`);
    assert.deepEqual(others.slice(0, 2), ["-o", "IdentitiesOnly=yes"]);
    return readFileSync(path("email"), "utf8");
  };
  assert.equal(connect("push", "origin", "main"), "ana@example.com");
  assert.equal(connect("push", "-o", "ci.skip", "work", "main"), "ana@acme.example");
  assert.equal(connect("push", "--repo=work"), "ana@acme.example");
  assert.equal(connect("push", "ssh://git@github.com/ACME/other.git", "main"), "ana@acme.example");

  // The server's own SSH command may be a program with other options, which Git must not use for this one.
  assert.equal(connect("push", "ssh://git@github.com:2222/acme/app.git", "main"), "ana@acme.example");
  assert.match(readFileSync(path("arguments"), "utf8"), /^-p\n2222$/mu);

  // A dry run or a preview connects too.
  connect("push", "--dry-run", "origin", "main");
  connect("pull", "--dry-run", "origin", "main");
  connect("pull", "--no-rebase", "--no-commit", "origin", "main");
});

test("without an identity, writes stop and everything else runs", (t) => {
  const { env, real, run } = setUp(t, { identity: null });
  real("commit", "--allow-empty", "-qm", "x");
  const head = real("rev-parse", "HEAD");
  const refused = [
    ["commit", "--allow-empty", "-m", "--dry-run"],
    ["commit", "--allow-empty", "-m", "x", "--dry-run", "--no-dry-run"],
    ["commit-tree", "HEAD^{tree}", "-m", "x"],
    ["merge", "topic"],
    ["merge", "--no-commit", "--commit", "topic"],
    ["merge", "--no-commit", "--comm", "topic"],
    ["pull"],
    ["pull", "--no-commit"],
    ["pull", "--no-rebase"],
    ["pull", "--no-commit", "--no-rebase", "--rebase"],
    ["pull", "--no-commit", "--no-rebase", "-r"],
    ["pull", "--no-commit", "--rebase=false", "--rebase=merges"],
    ["pull", "--no-rebase", "--no-commit", "--commit"],
    ["pull", "-n"],
    ["pull", "--dry-run", "--no-dry-run"],
    ["push", "-n", "--no-dry-run", "origin"],
    ["push", "--dry-run", "--no-dry", "origin"],
    ["rebase", "main"],
    ["rebase", "--continue"],
    ["cherry-pick", "HEAD"],
    ["revert", "HEAD"],
    ["am", "x.patch"],
    ["push", "origin"],
    ["send-pack", "origin"],
    ["stash"],
    ["stash", "push", "-m", "list"],
    ["stash", "-m", "list"],
    ["stash", "-q", "--message", "drop"],
    // Git reads each of these words as the value before it, or as a message.
    ["stash", "-m", "--help"],
    ["stash", "push", "--message", "-h"],
    ["stash", "create", "-h"],
    ["pull", "--negotiation-tip", "--dry-run"],
    ["rebase", "--trailer", "--abort", "main"],
    ["commit", "--post-rewrite", "--allow-empty", "-m", "x"],
    ["commit", "--short", "--no-short", "--allow-empty", "-m", "x"],
    ["merge", "--squash", "--no-squash", "topic"],
    ["notes", "add", "-m", "list"],
    ["notes", "--ref", "list", "append", "-m", "x"],
    ["notes", "prune"],
    ["cherry-pick", "-n", "--commit", "HEAD"],
    ["replace", "--graft", "HEAD"],
    ["hash-object", "-w", "-t", "commit", "--stdin"],
    ["fast-import"],
    ["filter-branch"],
    ["filter-repo"],
    ["replay", "--onto", "main", "topic"],
    ["-c", "color.ui=never", "-C", ".", "commit", "--allow-empty", "-m", "x"],
  ];
  for (const args of refused) {
    const { status, stderr } = run(args);
    assert.equal(status, 1, args.join(" "));
    assert.match(stderr, /needs a Git identity.*thread:1\/a%b/u, args.join(" "));
  }
  assert.match(run(["commit"]).stderr, /open this thread in T3 Code[\s\S]*Settings → Plugins/u);
  assert.doesNotMatch(run(["commit"]).stderr, /kiroshi-git-identity copy/u);

  const passed = [
    ["status"],
    ["log", "--oneline"],
    ["fetch"],
    ["commit", "--dry-run", "--allow-empty"],
    ["commit", "-h"],
    ["pull", "--dry-run"],
    ["pull", "--no-dry-run", "--dry-run"],
    ["pull", "--no-rebase", "--no-commit"],
    ["pull", "--rebase", "--rebase=false", "--squash"],
    ["commit", "--no-dry-run", "--dry-run", "--allow-empty"],
    ["push", "--no-dry-run", "-n", "origin"],
    ["merge", "--commit", "--no-commit", "topic"],
    ["history", "reword", "--dry-run", "HEAD"],
    ["notes", "prune", "-n"],
    ["notes", "prune", "--dry-run"],
    ["push", "--dry-run", "origin"],
    ["push", "-n", "origin"],
    ["merge", "--abort"],
    ["merge", "--squash", "topic"],
    ...["--short", "--porcelain", "--long", "-z", "--null", "--por", "--l"].map((format) => ["commit", format, "--no-dry-run", "--allow-empty", "-m", "x"]),
    ["am", "--show-current-patch"],
    ["am", "--show-current-patch=diff"],
    ["rebase", "--show-current-patch"],
    ["rebase", "--edit-todo"],
    ...["--help", "-h", "--version", "-v", "--exec-path", "--html-path"].map((option) => [option, "commit"]),
    ["rebase", "--quit"],
    ["cherry-pick", "--abort"],
    ["cherry-pick", "-n", "HEAD"],
    ["revert", "--no-commit", "HEAD"],
    ["am", "--abort"],
    ["stash", "list"],
    ["notes", "list"],
    ["replace", "-l"],
    ["submodule", "status"],
    ["hash-object", "-w", "-t", "blob", "--stdin"],
    ["--version"],
  ];
  for (const args of passed) assert.doesNotMatch(run(args).stderr, /needs a Git identity/u, args.join(" "));
  assert.equal(real("rev-parse", "HEAD"), head);

  // Outside a thread the shim adds nothing.
  assert.equal(run(["commit", "--allow-empty", "-m", "x"], { T3CODE_THREAD_ID: "" }).status, 0);
  assert.equal(real("log", "-1", "--format=%an <%ae>"), "Host Account <host@example.com>");
  assert.equal(env.T3CODE_THREAD_ID, THREAD);
});

test("a merge can be previewed without an identity", (t) => {
  const { real, repo, run } = setUp(t, { identity: null });
  const change = (file, text) => {
    writeFileSync(join(repo, file), text);
    real("add", file);
  };
  change("file", "base");
  real("commit", "-qm", "base");
  real("branch", "topic");
  real("commit", "-q", "--allow-empty", "-m", "ours");
  real("switch", "-q", "topic");
  change("new", "theirs");
  real("commit", "-qm", "theirs");
  real("switch", "-q", "main");
  const head = real("rev-parse", "HEAD");

  for (const command of [["merge", "--no-commit", "topic"], ["pull", "--no-rebase", "--no-commit", ".", "topic"]]) {
    const { status, stderr } = run(command);
    assert.equal(status, 0, stderr);
    assert.equal(real("rev-parse", "HEAD", "MERGE_HEAD"), `${head}\n${real("rev-parse", "topic")}`);
    real("merge", "--abort");
  }
});

test("a commit made while bisecting gets the thread's name", (t) => {
  const { git, real, run, who } = setUp(t);
  for (const message of ["good", "middle", "bad"]) real("commit", "-q", "--allow-empty", "-m", message);
  const script = ["bisect", "run", "sh", "-c", "git commit -q --allow-empty -m found && git branch -f found"];
  real("bisect", "start", "HEAD", "HEAD~2");
  assert.match(run(script, { T3CODE_THREAD_ID: "another" }).stderr, /needs a Git identity/u);
  real("bisect", "reset");
  real("bisect", "start", "HEAD", "HEAD~2");
  git(...script);
  const ana = signature("ana@example.com");
  assert.equal(who("found"), `${ana} | ${ana}`);
});

test("aliases and repository iterators cannot go around the shim", (t) => {
  const { git, home, real, repo, run, who } = setUp(t);
  const ana = signature("ana@example.com");
  real("config", "alias.ci", "-c core.abbrev=9 commit --allow-empty");
  real("config", "alias.note", "ci -m 'two words'");
  real("config", "alias.sh", "!f() { git commit --allow-empty -m \"$1\"; }; f");
  git("note");
  assert.equal(who(), `${ana} | ${ana}`);
  assert.equal(real("log", "-1", "--format=%s"), "two words");
  git("sh", "from a shell");
  assert.equal(who(), `${ana} | ${ana}`);
  assert.equal(real("log", "-1", "--format=%s"), "from a shell");

  execFileSync(join(REAL_GIT_DIR, "git"), ["config", "--global", "maintained.repo", repo], { env: { HOME: home } });
  for (const separator of [[], ["--"]]) {
    git("for-each-repo", "--config=maintained.repo", ...separator, "commit", "--allow-empty", "-m", "each repo");
    assert.equal(who(), `${ana} | ${ana}`);
    assert.equal(real("log", "-1", "--format=%s"), "each repo");
    real("reset", "-q", "--hard", "HEAD~1");
  }

  for (const args of [["for-each-repo", "-h"], ["submodule", "foreach", "-h"]]) assert.match(run(args).stdout + run(args).stderr, /^usage: /u);

  for (const options of [["--no-keep-going", "--conf=maintained.repo"], ["--kee", "--conf", "maintained.repo"]]) {
    git("for-each-repo", ...options, "commit", "--allow-empty", "-m", "shortened");
    assert.equal(who(), `${ana} | ${ana}`);
    real("reset", "-q", "--hard", "HEAD~1");
  }

  const library = join(home, "library");
  execFileSync(join(REAL_GIT_DIR, "git"), ["clone", "-q", repo, library], { env: { HOME: home } });
  real("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "library");
  git("submodule", "foreach", "--quiet", "git commit --allow-empty -m 'in a submodule'");
  assert.equal(execFileSync(join(REAL_GIT_DIR, "git"), ["-C", join(repo, "library"), "log", "-1", "--format=%an <%ae>|%s"], { encoding: "utf8" }).trim(), `${ana}|in a submodule`);

  // Git ignores the case of an alias.
  real("config", "alias.commitAll", "commit --allow-empty -m mixed");
  for (const name of ["commitAll", "COMMITALL", "commitall"]) {
    git(name);
    assert.equal(who(), `${ana} | ${ana}`, name);
  }

  // A name that `alias.<name>` cannot hold.
  real("config", "alias.my_cmd.command", "!git commit --allow-empty -m subsection");
  git("my_cmd");
  assert.equal(real("log", "-1", "--format=%s|%an"), `subsection|${ANA.name}`);

  real("config", "alias.loop", "!git loop");
  const loop = run(["loop"]);
  assert.notEqual(loop.status, 0);
  assert.match(loop.stderr, /too many nested git calls/u);
});

test("a submodule update commits as the thread, for the submodule's own remote", (t) => {
  const { git, home, real, repo, run, state } = setUp(t);
  const library = join(home, "library");
  const inner = (...args) => execFileSync(join(REAL_GIT_DIR, "git"), ["-C", join(repo, "library"), "-c", "user.name=Host", "-c", "user.email=host@example.com", ...args], { encoding: "utf8" }).trim();
  const upstream = (...args) => execFileSync(join(REAL_GIT_DIR, "git"), ["-c", "user.name=Host", "-c", "user.email=host@example.com", ...args], { encoding: "utf8" });
  upstream("init", "-q", "-b", "main", library);
  upstream("-C", library, "commit", "--allow-empty", "-qm", "base");
  real("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "library");
  inner("commit", "--allow-empty", "-qm", "upstream");
  inner("branch", "upstream");
  real("add", "library");
  real("commit", "-qm", "library");
  inner("reset", "-q", "--hard", "HEAD~1");
  inner("commit", "--allow-empty", "-qm", "local");
  const local = inner("rev-parse", "HEAD");

  const update = (...args) => run(["submodule", "update", ...args], { KIROSHI_GIT_IDENTITY_STATE_DIR: join(state, "none") });
  const refused = (...args) => assert.match(update(...args).stderr, /needs a Git identity/u, args.join(" "));
  const allowed = (...args) => {
    const { status, stderr } = update(...args);
    assert.equal(status, 0, `${args.join(" ")}\n${stderr}`);
    inner("reset", "-q", "--hard", local);
  };
  const identity = () => inner("log", "-1", "--format=%an <%ae> | %cn <%ce>");
  for (const option of ["-m", "--merge", "-r", "--rebase"]) refused(option);
  allowed("--merge", "--checkout");
  allowed();
  for (const strategy of ["merge", "rebase", "!git merge"]) {
    real("config", "submodule.library.update", strategy);
    refused();
    refused("--recursive");
    allowed("--checkout");
  }
  real("config", "--unset", "submodule.library.update");
  real("config", "-f", ".gitmodules", "submodule.library.update", "merge");
  refused();
  real("config", "submodule.library.update", "checkout");
  allowed();
  // Another submodule's setting does not matter when the update leaves that one out.
  real("config", "submodule.library.update", "merge");
  real("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", library, "other");
  allowed("--", "other");
  refused("--", "library");

  // The submodule has its own author, and its remote has another address than the superproject's.
  inner("config", "author.name", "Repo Author");
  inner("config", "author.email", "repo-author@example.com");
  inner("remote", "set-url", "--push", "origin", "git@github.com:acme/library.git");
  real("remote", "add", "origin", join(home, "upper.git"));
  real("remote", "set-url", "--push", "origin", "git@github.com:someone/app.git");
  const acme = signature("ana@acme.example");
  git("submodule", "update", "--", "library");
  assert.equal(inner("log", "-1", "--format=%P").split(" ").length, 2);
  assert.equal(identity(), `${acme} | ${acme}`);
  inner("reset", "-q", "--hard", local);
  git("submodule", "update", "--rebase");
  assert.equal(identity(), `Host <host@example.com> | ${acme}`);
  inner("reset", "-q", "--hard", local);

  real("commit", "-qm", "other", "--", ".gitmodules", "other");
  execFileSync(join(REAL_GIT_DIR, "git"), ["clone", "-q", "--bare", repo, join(home, "upper.git")], { stdio: "ignore" });
  git("pull", "--rebase", "--recurse-submodules", "origin", "main");
  assert.equal(identity(), `Host <host@example.com> | ${acme}`);
});

test("an unregistered thread cannot commit through an alias", (t) => {
  const { real, run } = setUp(t, { identity: null });
  real("config", "alias.ci", "commit --allow-empty");
  real("config", "alias.sh", "!git commit --allow-empty -m x");
  for (const args of [["ci", "-m", "x"], ["CI", "-m", "x"], ["sh"], ["Sh"]]) assert.match(run(args).stderr, /needs a Git identity/u);
  // Git would correct this to `commit`, and run it.
  real("config", "help.autocorrect", "immediate");
  assert.match(run(["comit", "--allow-empty", "-m", "x"]).stderr, /not a git command/u);
  assert.throws(() => real("rev-parse", "--verify", "-q", "HEAD"));
});

test("a record the shim cannot use stops the command instead of falling back", (t) => {
  const { run, state } = setUp(t);
  const file = join(state, "threads", "thread%3A1%2Fa%25b.json");
  const good = readFileSync(file, "utf8");
  const lines = good.trimEnd().split("\n");
  const damaged = [
    good.replace('"version": 2', '"version": 1'),
    good.replace(/ {2}"defaultEmail".*\n/u, ""),
    // Without the line that names the SSH key, the rest would look like an identity that has none.
    ...lines.map((_, count) => lines.slice(0, count).join("\n")),
    good.replace(/("sshPublicKeyPath": ".*)",/u, "$1"),
    good.replace('"sshPublicKeyPath": "', '"sshPublicKeyPath": 1, "'),
    ...['"sshPublicKeyPath": "",', '"sshPublicKeyPath": null,', '"sshPublicKeyPath": 1,', '"sshPublicKeyPath": {\n    "path": "x"\n  },', '"sshPublicKeyFile": "x",'].map((member) => good.replace(/"sshPublicKeyPath": .*,/u, member)),
  ];
  for (const bad of damaged) {
    writeFileSync(file, bad);
    for (const args of [["commit", "--allow-empty", "-m", "x"], ["push", "--dry-run", "origin", "main"]]) {
      const { status, stderr } = run(args);
      assert.equal(status, 1, bad);
      assert.match(stderr, /cannot be read/u, bad);
    }
  }
  writeFileSync(file, good.trimEnd());
  assert.equal(run(["commit", "--allow-empty", "-m", "x"]).status, 0);
});

test("a dry run does not fall back to the server's account when the record is unusable", { skip: process.getuid() === 0 && "root can read everything" }, (t) => {
  const { git, real, run, state } = setUp(t);
  const remote = scratchDirectory(t);
  execFileSync(join(REAL_GIT_DIR, "git"), ["init", "-q", "--bare", remote]);
  real("commit", "--allow-empty", "-qm", "x");
  real("remote", "add", "origin", remote);
  const commands = [["push", "--dry-run", "origin", "main"], ["pull", "--dry-run", "origin"], ["pull", "--no-rebase", "--no-commit", "origin"], ["push", "origin", "main"]];
  const threads = join(state, "threads");
  const file = join(threads, "thread%3A1%2Fa%25b.json");
  git("push", "--dry-run", "origin", "main");

  // The Agent's folders are closed to other accounts unless it shares them, and then the record is not even visible.
  for (const [path, mode] of [[file, 0o600], [threads, 0o700], [state, 0o700]]) {
    chmodSync(path, 0);
    try {
      for (const args of commands) assert.match(run(args).stderr, /^git: this account cannot read .*KIROSHI_GIT_IDENTITY_GROUP_READABLE/su, `${path}: ${args.join(" ")}`);
      assert.match(run(["push", "-h"]).stdout, /^usage: git push/u);
      assert.equal(run(["status"]).status, 0);
    } finally {
      chmodSync(path, mode);
    }
  }

  writeFileSync(file, "{");
  for (const args of commands) assert.match(run(args).stderr, /^git: the Git identity saved for this thread cannot be read/u, args.join(" "));
  for (const command of ["push", "pull"]) assert.match(run([command, "-h"]).stdout, new RegExp(`^usage: git ${command}`, "u"));
});

test("commands that Git starts run the same git as the outer one", (t) => {
  const { home, real, repo, run, env } = setUp(t);
  const wrappers = join(repo, "wrappers");
  const log = join(home, "log");
  mkdirSync(wrappers);
  writeFileSync(join(wrappers, "git"), `#!/bin/sh\necho "$*" >>'${log}'\nexec '${join(REAL_GIT_DIR, "git")}' "$@"\n`, { mode: 0o755 });
  mkdirSync(join(repo, "folder"));
  real("config", "alias.st", "!cd folder && git status --short --branch");
  // A relative folder on PATH still means the same git after the alias changes directory.
  for (const folder of [wrappers, "wrappers"]) {
    writeFileSync(log, "");
    const { status, stderr } = run(["st"], { PATH: `${SHIM_DIR}:${folder}:${env.PATH}` });
    assert.equal(status, 0, stderr);
    assert.match(readFileSync(log, "utf8"), /^status --short --branch$/mu, folder);
  }
});

test("a PATH that leads back to the shim fails", (t) => {
  const { run } = setUp(t);
  const { status, stderr } = run(["status"], { KIROSHI_REAL_GIT: join(SHIM_DIR, "git") });
  assert.notEqual(status, 0);
  assert.match(stderr, /found itself|too many nested/u);
  const missing = run(["status"], { PATH: `${SHIM_DIR}:${scratchDirectory(t)}`, BASH_ENV: "" });
  assert.notEqual(missing.status, 0);
});

test("a child thread copies its parent's identity once", (t) => {
  const { env, home, repo, run, state, who } = setUp(t, { threadId: "parent" });
  const child = { ...env, T3CODE_THREAD_ID: "child:2" };
  const copy = (from, extra = {}) => spawnSync("kiroshi-git-identity", ["copy", "--from", from], { cwd: repo, env: { ...child, ...extra }, encoding: "utf8" });
  assert.match(run(["commit"], { T3CODE_THREAD_ID: "child:2" }).stderr, /kiroshi-git-identity copy --from/u);
  assert.match(copy("nobody").stderr, /has no Git identity/u);
  assert.equal(copy("parent").status, 0);
  assert.equal(copy("parent").status, 0);
  assert.equal(statSync(join(state, "threads", "child%3A2.json")).mode & 0o777, 0o600);
  assert.equal(run(["commit", "--allow-empty", "-m", "x"], { T3CODE_THREAD_ID: "child:2" }).status, 0);
  assert.match(who(), /ana@example\.com/u);

  createThreadStore({ KIROSHI_GIT_IDENTITY_STATE_DIR: state }).write("other", BEN, { replace: false, sourceTarget: { kind: "agent" } });
  const refused = copy("other");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /already has a Git identity/u);
  assert.match(readFileSync(join(state, "threads", "child%3A2.json"), "utf8"), /"defaultEmail": "ana@example\.com"/u);
  assert.equal(copy("other", { T3CODE_THREAD_ID: "" }).status, 1);
  assert.equal(spawnSync("kiroshi-git-identity", ["nonsense"], { env: child }).status, 2);
  assert.equal(existsSync(join(home, ".local")), false);
});

test("a thread of any ID commits as itself and hands its identity on", (t) => {
  const { env, repo, run, state, who } = setUp(t, { threadId: "parent" });
  const store = createThreadStore({ KIROSHI_GIT_IDENTITY_STATE_DIR: state });
  for (const [kind, threadId] of Object.entries(THREADS)) {
    const name = `Ben of ${kind}`;
    store.write(threadId, { ...BEN, name }, { replace: false, sourceTarget: { kind: "agent" } });
    const commit = run(["commit", "--allow-empty", "-qm", kind], { T3CODE_THREAD_ID: threadId });
    assert.equal(commit.status, 0, `${kind}: ${commit.stderr}`);
    assert.match(who(), new RegExp(`^${name} `, "u"));

    const child = { T3CODE_THREAD_ID: `${threadId}:child` };
    assert.equal(run(["commit", "--allow-empty", "-qm", kind], child).status, 1);
    const copied = spawnSync("kiroshi-git-identity", ["copy", "--from", threadId], { cwd: repo, env: { ...env, ...child }, encoding: "utf8" });
    assert.equal(copied.status, 0, copied.stderr);
    assert.equal(store.read(`${threadId}:child`).name, name);
    assert.equal(run(["commit", "--allow-empty", "-qm", kind], child).status, 0, kind);
  }
});

/** A stand-in for T3 Code's command, which answers as `t3 thread show --json` of 0.1.18 does and writes down how it was called. */
function addT3(home, parents, { waitMs = 0 } = {}) {
  const commands = join(home, "commands");
  mkdirSync(commands);
  writeFileSync(join(commands, "t3"), `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const words = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(commands, "asked"))}, JSON.stringify(words) + "\\n");
const parentThreadId = (${JSON.stringify(parents)})[words[2]];
setTimeout(() => {
  if (parentThreadId === undefined) process.exit(1);
  // A title and a message can hold the same words.
  const said = '"parentThreadId":"other"';
  console.log(JSON.stringify({ thread: { threadId: words[2], title: said, parentThreadId }, messages: words.includes("0") ? [] : [{ text: said }], error: null }));
}, ${waitMs});
`);
  chmodSync(join(commands, "t3"), 0o755);
  const asked = () => (existsSync(join(commands, "asked")) ? readFileSync(join(commands, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  return { commands, asked };
}

for (const [name, { records, from }] of Object.entries(CHAINS)) {
  test(`where a thread came from, its first command: ${name}`, (t) => {
    const { env, home, run, state, who } = setUp(t, { threadId: "elsewhere" });
    const { commands } = addT3(home, { d: "c", c: "b", b: "a", a: null });
    for (const [threadId, record] of Object.entries(records)) writeFileSync(join(state, "threads", `${threadId}.json`), toText(record));
    const { status, stderr } = run(["commit", "--allow-empty", "-qm", "x"], { PATH: `${env.PATH}:${commands}`, T3CODE_THREAD_ID: "d" });
    assert.equal(status, from ? 0 : 1, stderr);
    if (from) assert.match(who(), new RegExp(`^${from} `, "u"));
    else assert.match(stderr, /none yet/u);
    assert.equal(existsSync(join(state, "threads", "d.json")), from !== null);
  });
}

test("a thread keeps what its first command found, and is not looked up again", (t) => {
  const { env, home, run, state, who } = setUp(t, { threadId: "first:1" });
  const { commands, asked } = addT3(home, { "second:1": "first:1", lost: null });
  const store = createThreadStore({ KIROSHI_GIT_IDENTITY_STATE_DIR: state });
  const git = (args, threadId, PATH = `${env.PATH}:${commands}`) => run(args, { PATH, T3CODE_THREAD_ID: threadId });
  const commit = ["commit", "--allow-empty", "-qm", "x"];
  assert.equal(git(commit, "second:1").status, 0);
  assert.deepEqual(asked(), [["thread", "show", "second:1", "--json", "--messages", "0"]]);
  store.write("first:1", BEN, { replace: true, sourceTarget: { kind: "agent" } });
  assert.equal(git(commit, "second:1").status, 0);
  assert.match(who(), /ana@example\.com/u);
  // Commands that need no identity do not ask, and without T3 Code's command Git says so as before.
  assert.equal(git(["status"], "lost").status, 0);
  assert.equal(asked().length, 1);
  assert.match(git(commit, "lost", env.PATH).stderr, /none yet/u);
  assert.equal(asked().length, 1);
});

test("a commit waits two seconds for T3 Code and not longer, however many threads there are to ask about", (t) => {
  const { env, home, run } = setUp(t, { threadId: "elsewhere" });
  const { commands, asked } = addT3(home, { d: "c", c: "b", b: "a", a: null }, { waitMs: 900 });
  const started = Date.now();
  assert.match(run(["commit"], { PATH: `${env.PATH}:${commands}`, T3CODE_THREAD_ID: "d" }).stderr, /none yet/u);
  const seconds = (Date.now() - started) / 1000;
  assert.ok(seconds > 1.9 && seconds < 3, `${seconds} s`);
  assert.ok(asked().length >= 2);
});

test("Git says what the person who opened the thread has to enter", (t) => {
  const { run, state } = setUp(t);
  const store = createThreadStore({ KIROSHI_GIT_IDENTITY_STATE_DIR: state });
  const commit = () => run(["commit"], { T3CODE_THREAD_ID: "new" }).stderr;
  store.wait("new", { missing: ["sshPublicKey"] });
  assert.match(commit(), /has to enter their SSH public key first, in Settings → Plugins → Git Identity/u);
  store.wait("new", { parent: "nobody" });
  store.wait("new", { missing: ["name", "defaultEmail", "sshPublicKey"] });
  assert.match(commit(), /has to enter their name, their email, their SSH public key first/u);
});

test("a copy takes only a record that Git Identity wrote", (t) => {
  const { env, repo, state } = setUp(t, { threadId: "child" });
  writeFileSync(join(state, "threads", "bot.json"), toText({ version: 2, name: "agent[bot]", defaultEmail: "agent@example.com" }));
  rmSync(join(state, "threads", "child.json"));
  const { status, stderr } = spawnSync("kiroshi-git-identity", ["copy", "--from", "bot"], { cwd: repo, env, encoding: "utf8" });
  assert.equal(status, 1);
  assert.match(stderr, /another program gave thread bot its Git identity, for that thread alone/u);
  assert.equal(existsSync(join(state, "threads", "child.json")), false);
});

test("a thread that may not write records uses that of its parent", { skip: process.getuid() === 0 && "root can write everything" }, (t) => {
  const { env, home, run, state, who } = setUp(t, { threadId: "parent" });
  const { commands } = addT3(home, { child: "parent" });
  const threads = join(state, "threads");
  chmodSync(threads, 0o500);
  const { status, stderr } = run(["commit", "--allow-empty", "-qm", "x"], { PATH: `${env.PATH}:${commands}`, T3CODE_THREAD_ID: "child" });
  chmodSync(threads, 0o700);
  assert.equal(status, 0, stderr);
  assert.match(who(), /ana@example\.com/u);
  assert.equal(existsSync(join(threads, "child.json")), false);
});

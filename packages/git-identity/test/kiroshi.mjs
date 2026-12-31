// Runs this package in a real Kiroshi Controller and Agent, which it starts with the test support of a
// checkout of Kiroshi: made-up people and servers, and their own state in a temporary folder.
//
//   KIROSHI=<checkout of wyrd-company/kiroshi, after pnpm install in packages/service> node --test test/kiroshi.mjs
//
// The test of an update also needs the released packages that it starts from. Name their folder in EARLIER:
//
//   npm install --ignore-scripts --prefix <folder> @wyrd-company/kiroshi@0.6.1 @wyrd-company/kiroshi-plugin-git-identity@0.3.0
import assert from "node:assert/strict";
import { EventEmitter, on } from "node:events";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ANA, BEN, THREADS } from "./support.mjs";

const CHECKOUT = join(resolve(process.env.KIROSHI), "packages/service");
const load = (folder, path) => import(pathToFileURL(join(folder, path)).href);
const [{ makeBuild }, { APP, freePort, signIn }, { createFakeServers }, { startNpm }, { startOidcProvider, waitFor }] = await Promise.all(
  ["builds", "extensions", "fake-t3", "npm", "policy-helpers"].map((name) => load(CHECKOUT, `test/support/${name}.mjs`)),
);
const releaseIn = async (folder) => ({ ...(await load(folder, "src/main.mjs")), ...(await load(folder, "src/agent/config.mjs")), ...(await load(folder, "src/agent/runtime.mjs")) });

const PLUGIN = "wyrd.git-identity";
const PACKAGE = "@wyrd-company/kiroshi-plugin-git-identity";
const NEXT_VERSION = "0.4.0";
const SERVER = { url: "http://127.0.0.1:46101", environmentId: "env-a" };
const PRIVATE_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nmade-up-for-this-test\n-----END OPENSSH PRIVATE KEY-----";
// Ben has what 0.3.0 asked for, and Ana never entered a key.
const BENS = { ...BEN, sshPublicKey: ANA.sshPublicKey, emailOverrides: { acme: "ben@acme.example" }, autoApplyMode: "on-thread-created" };
// Carol decides by hand, and Dan goes by what the team chose.
const CAROLS = { name: "Carol Diaz", defaultEmail: "carol@example.com", sshPublicKey: ANA.sshPublicKey, autoApplyMode: "manual" };
const DANS = { name: "Dan Kim", defaultEmail: "dan@example.com", sshPublicKey: ANA.sshPublicKey };
const ANAS = { name: "Ana Lee", defaultEmail: ANA.defaultEmail };

/** A team with one server, whose Controller and Agent can stop and start again as another release. */
async function team(t) {
  const scratch = mkdtempSync(join(tmpdir(), "git-identity-kiroshi-"));
  const running = new Map();
  const [npm, provider, port] = [await startNpm(t), await startOidcProvider(), await freePort()];
  t.after(async () => {
    for (const one of [...running.values()].reverse()) await one.stop().catch(() => {});
    await provider.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  process.env.KIROSHI_GIT_IDENTITY_STATE_DIR = join(scratch, "identities");
  const origin = `http://127.0.0.1:${port}`;
  provider.clients["kiroshi-personal"].redirectUris.push(`${origin}/oauth/callback`);
  const servers = createFakeServers();
  servers.add(SERVER.url, SERVER.environmentId, { label: "studio" });
  // The Agent's own connection to its server, which serves calls that no person began.
  const lineages = new Map();
  const threads = new EventEmitter();
  servers.connector.localSession = async () => ({
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    environmentId: async () => SERVER.environmentId,
    async *watchThreads(signal) {
      const created = on(threads, "created", { signal });
      yield { ready: true };
      for await (const [threadId] of created) yield { threadId, kind: "thread.created", data: {} };
    },
    toolEntry: async () => undefined,
    setToolEntry: async () => {},
    close: async () => {},
    // T3 Code's whole thread, with a conversation that is longer than what Kiroshi gives to a plugin.
    readThread: async (id) => ({ thread: { id, lineage: lineages.get(id) }, messages: [{ text: "A long answer. ".repeat(30_000) }] }),
  });
  const events = [];
  const here = { scratch, npm, servers, events, api, ok, start, startAgent, session, call, save, stage, setupOf, fork, version: "1.6" };

  async function api(path, { method = "GET", body, session } = {}) {
    const headers = { Origin: APP, "Kiroshi-Api-Version": here.version, ...(session && { Authorization: `Bearer ${session}` }), ...(body !== undefined && { "Content-Type": "application/json" }) };
    const response = await fetch(new URL(`/api/${path}`, origin), { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  async function ok(path, options) {
    const { status, body } = await api(path, options);
    assert.ok(status < 300, `${options?.method ?? "GET"} ${path}: ${status} ${JSON.stringify(body)}`);
    return body;
  }
  async function restart(name, begin) {
    await running.get(name)?.stop();
    running.set(name, await begin());
    return running.get(name);
  }
  async function start(release, version) {
    here.version = version;
    const options = { state: join(scratch, "controller"), build: makeBuild(join(scratch, `build-${version}`), version), origin, listen: `127.0.0.1:${port}`, "oidc-issuer": provider.issuer, "oidc-client-id": "kiroshi-personal", owners: JSON.stringify(["owner-1"]) };
    await restart("controller", () => release.startService(release.resolveConfiguration(options, {}), { connector: servers.connector, jobOptions: { tickIntervalMs: 0 }, log: (event, fields) => events.push({ event, ...fields }) }));
    // Connections of this process to the Controller before are dead, and the first request on each fails.
    await waitFor(async () => (await Promise.allSettled(Array.from({ length: 8 }, () => fetch(`${origin}/healthz`)))).every(({ status }) => status === "fulfilled"), { label: "the Controller answers" });
  }
  async function startAgent(release, owner) {
    const configuration = release.resolveAgentConfiguration({ state: join(scratch, "agent"), "agent-controller": origin, "agent-server": SERVER.url }, {});
    const agent = await restart("agent", () => release.startAgent(configuration, { connector: servers.connector, heartbeatMs: 5_000, retryBaseMs: 50, retryMaxMs: 250 }));
    const { agentId } = agent.enrollment();
    const { agents } = await ok("v1/agents", { session: owner });
    if (agents.find((each) => each.agentId === agentId)?.state === "pending") {
      const change = { kind: "agent.approve", agentId };
      const first = await ok("v1/changes", { method: "POST", session: owner, body: { change } });
      if (first.outcome === "confirmation_required") await ok("v1/changes", { method: "POST", session: owner, body: { change, confirm: first.exposure } });
    }
    await waitFor(() => agent.status().reconciled, { label: "the Agent is connected", timeoutMs: 15_000 });
  }
  async function session(sub, name) {
    provider.setUser({ sub, name, email: `${name.toLowerCase()}@example.com` });
    return (await signIn({ api: (path, { method, body }) => api(path, { method, body }) }, provider)).done.body.session;
  }
  /** What a person's window sends about a thread. */
  let calls = 0;
  async function call(session, name, threadId, input = {}) {
    calls += 1;
    const body = { callId: `call-${calls}`, operation: `${PLUGIN}/v1/${name}`, target: { kind: "server", environmentId: SERVER.environmentId }, input, ...(threadId && { thread: { environmentId: SERVER.environmentId, threadId } }) };
    return (await ok("v1/calls", { method: "POST", session, body })).result;
  }
  async function save(session, settings) {
    const { personal } = await ok("configuration", { session });
    return api("configuration/personal", { method: "PUT", session, body: { expectedRevision: personal.revision, layers: [{ id: "personal", name: "Personal", plugins: { [PLUGIN]: { enabled: true, settings } } }] } });
  }
  function stage(owner, version) {
    return ok("plugins/stage", { method: "POST", session: owner, body: { source: "npm", packageName: PACKAGE, version } });
  }
  /** A thread that an agent delegated or somebody forked, as T3 Code tells of it. */
  function fork(threadId, parentThreadId) {
    lineages.set(threadId, { parentThreadId, relationshipToParent: "fork", rootThreadId: parentThreadId });
    threads.emit("created", threadId);
  }
  async function setupOf(session) {
    return (await ok("plugins", { session })).plugins.find(({ pluginId }) => pluginId === PLUGIN).setup;
  }
  return here;
}

/** This package as the version that will be published. */
function nextPackage(scratch) {
  const folder = join(scratch, "next");
  cpSync(fileURLToPath(new URL("..", import.meta.url)), folder, { recursive: true, filter: (path) => !/\/(node_modules|test)$/u.test(path) });
  const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ ...pkg, version: NEXT_VERSION }));
  return folder;
}

const confirmed = (staged) => staged.places.flatMap(({ exposure }) => (exposure ? [exposure] : []));
const revisions = (staged) => ({ stagedId: staged.stagedId, confirm: confirmed(staged), expectedRevision: staged.revision, expectedBaseRevision: staged.baseRevision });
const isActive = (here, owner) => waitFor(async () => (await here.ok("plugins", { session: owner })).plugins.some(({ pluginId, assignedTargets }) => pluginId === PLUGIN && assignedTargets.some(({ status }) => status === "active")), { label: "the plugin runs on the server", timeoutMs: 15_000 });
const pair = async (here, sessions) => {
  for (const session of sessions) await here.ok("pairings", { method: "POST", session, body: { link: here.servers.link(SERVER.url), environmentId: SERVER.environmentId } });
};
/** Every file below a folder, as text. */
const everythingIn = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");

test("a private key is refused in words and stored nowhere, and each thread has one identity", { timeout: 60_000 }, async (t) => {
  const here = await team(t);
  await here.start(await releaseIn(CHECKOUT), "1.6");
  const [ana, ben] = [await here.session("owner-1", "Ana"), await here.session("person-2", "Ben")];
  await here.startAgent(await releaseIn(CHECKOUT), ana);
  await pair(here, [ana, ben]);
  here.npm.publish(nextPackage(here.scratch));
  const staged = await here.stage(ana, NEXT_VERSION);
  await here.ok("plugins/add", { method: "POST", session: ana, body: { requestId: "add", places: "everywhere", use: "required", ...revisions(staged) } });
  await isActive(here, ana);

  const empty = await here.setupOf(ben);
  assert.equal(empty.ready, false);
  assert.deepEqual(Object.keys(empty.problem), ["name", "defaultEmail", "sshPublicKey"]);
  const refused = await here.save(ben, { ...BEN, sshPublicKey: PRIVATE_KEY });
  assert.equal(refused.status, 422);
  assert.deepEqual(refused.body.error.setup.problem, { sshPublicKey: "This is your private key. Keep it, and paste the line from the file whose name ends in .pub." });
  t.diagnostic(`Answer to a pasted private key: ${JSON.stringify(refused.body.error.setup.problem)}`);
  for (const [place, text] of [["the answer", JSON.stringify(refused.body)], ["the logs", JSON.stringify(here.events)], ["the files", everythingIn(here.scratch)]]) assert.equal(text.includes("made-up-for-this-test"), false, place);
  assert.deepEqual(await here.setupOf(ben), empty);
  assert.equal((await here.save(ben, BENS)).status, 200);
  assert.deepEqual(await here.setupOf(ben), { ready: true });
  // What is accepted is found by the same search.
  assert.ok(everythingIn(here.scratch).includes(BENS.sshPublicKey));

  for (const [kind, threadId] of Object.entries(THREADS)) {
    const first = await here.call(ben, "bind-thread-identity", threadId);
    assert.deepEqual(first, { identity: { name: BEN.name, defaultEmail: BEN.defaultEmail, hasSshKey: true }, isMine: true, missing: [] }, kind);
    // Ana opens the same thread, before and after she entered her own details.
    assert.deepEqual(await here.call(ana, "bind-thread-identity", threadId), { ...first, isMine: false, missing: ["name", "defaultEmail", "sshPublicKey"] }, kind);
    t.diagnostic(`${kind} (${threadId.length} characters): commits as ${first.identity.name}`);
  }
  assert.equal((await here.save(ana, ANA)).status, 200);
  const { entries } = await here.call(ana, "list-thread-identities", null, { threadIds: Object.values(THREADS) });
  assert.deepEqual([...new Set(Object.values(entries).map(({ name }) => name))], [BEN.name]);
  assert.deepEqual((await here.call(ana, "bind-thread-identity", THREADS.delegated, { replace: true })).identity.name, ANA.name);
  assert.equal((await here.call(ben, "get-thread-identity", THREADS.delegated)).isMine, false);

  // A fork of a long conversation, a delegate of that fork, and nobody who opens them.
  const nameOf = async (threadId) => (await here.call(ana, "list-thread-identities", null, { threadIds: [threadId] })).entries[threadId]?.name;
  for (const [threadId, parent] of [["fork:1", THREADS.ordinary], ["fork:2", "fork:1"]]) {
    here.fork(threadId, parent);
    await waitFor(async () => (await nameOf(threadId)) === BEN.name, { label: `${threadId} has the identity that it came from` });
  }
});

test("a server learns whom a Kynes token can name, by the email of their sign-in", { timeout: 60_000 }, async (t) => {
  const here = await team(t);
  await here.start(await releaseIn(CHECKOUT), "1.6");
  const [ana, ben, carol] = [await here.session("owner-1", "Ana"), await here.session("person-2", "Ben"), await here.session("person-3", "Carol")];
  await here.startAgent(await releaseIn(CHECKOUT), ana);
  await pair(here, [ana, ben, carol]);
  here.npm.publish(nextPackage(here.scratch));
  await here.ok("plugins/add", { method: "POST", session: ana, body: { requestId: "add", places: "everywhere", use: "required", ...revisions(await here.stage(ana, NEXT_VERSION)) } });
  await isActive(here, ana);
  const people = () => {
    try {
      return JSON.parse(readFileSync(join(process.env.KIROSHI_GIT_IDENTITY_STATE_DIR, "people.json"), "utf8"));
    } catch {
      return null;
    }
  };
  // Carol enters Ben's address as her own. The list goes by the address that they sign in with.
  assert.equal((await here.save(ben, { ...BENS, defaultEmail: "ben@work.example" })).status, 200);
  assert.equal((await here.save(carol, { ...BENS, name: "Not Ben", defaultEmail: "ben@example.com" })).status, 200);
  await here.call(ben, "bind-thread-identity", "before");
  assert.equal(people(), null);

  const name = async (operators) => {
    const { base } = await here.ok("configuration", { session: ana });
    await here.ok("configuration/base", { method: "POST", session: ana, body: { expectedRevision: base.latest.revision, layer: base.latest.layer, owner: { [PLUGIN]: { operators } } } });
  };
  await name({ ben: "Ben@Example.com" });
  await here.call(carol, "bind-thread-identity", "carols");
  assert.deepEqual(people(), { ben: null });
  await here.call(ben, "get-thread-identity", "carols");
  assert.deepEqual([people().ben.name, people().ben.defaultEmail], [BEN.name, "ben@work.example"]);

  // A thread that an agent starts tells its server, and nobody has to open it.
  rmSync(join(process.env.KIROSHI_GIT_IDENTITY_STATE_DIR, "people.json"));
  here.fork("an agent's own", null);
  await waitFor(() => people()?.ben?.name === BEN.name, { label: "the server knows Ben" });

  await name({});
  here.fork("a later one", null);
  await waitFor(() => people() === null, { label: "nobody is named any more" });
});

test("a team comes from Git Identity 0.3.0 on Kiroshi 0.6.1 with its settings and its threads", { timeout: 60_000, skip: !process.env.EARLIER && "EARLIER names no folder" }, async (t) => {
  const here = await team(t);
  const released = (name) => join(resolve(process.env.EARLIER), "node_modules/@wyrd-company", name);
  const [before, now] = [await releaseIn(released("kiroshi")), await releaseIn(CHECKOUT)];
  // What a server of one person had set, so that new threads got an identity by themselves.
  process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER = "1";
  t.after(() => delete process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER);

  await here.start(before, "1.5");
  const [ana, ben, carol, dan] = [await here.session("owner-1", "Ana"), await here.session("person-2", "Ben"), await here.session("person-3", "Carol"), await here.session("person-4", "Dan")];
  await here.startAgent(before, ana);
  await pair(here, [ana, ben, carol, dan]);
  here.npm.publish(released("kiroshi-plugin-git-identity"));
  const earlier = await here.stage(ana, "0.3.0");
  await here.ok("plugins/add", { method: "POST", session: ana, body: { requestId: "add", places: "everywhere", use: "required", ...revisions(earlier) } });
  // What the team chose for everybody: threads by hand.
  const team061 = (await here.ok("configuration", { session: ana })).base.latest;
  await here.ok("configuration/base", { method: "POST", session: ana, body: { expectedRevision: team061.revision, layer: { ...team061.layer, plugins: { ...team061.layer.plugins, [PLUGIN]: { enabled: true, settings: { autoApplyMode: "manual" } } } } } });
  for (const [session, settings] of [[ben, BENS], [ana, ANAS], [carol, CAROLS], [dan, DANS]]) {
    assert.equal((await here.save(session, settings)).status, 200);
    await here.ok(`plugins/${PLUGIN}/grants`, { method: "POST", session, body: { access: ["config.read"] } });
  }
  await isActive(here, ana);
  const bound = { ordinary: ben, delegated: ben, forked: ana };
  for (const [kind, session] of Object.entries(bound)) assert.equal((await here.call(session, "bind-thread-identity", THREADS[kind])).status, "bound", kind);
  const records = join(process.env.KIROSHI_GIT_IDENTITY_STATE_DIR, "threads");
  const files = () => Object.fromEntries(readdirSync(records).sort().map((name) => [name, readFileSync(join(records, name), "utf8")]));
  /** Everything that somebody set, and what applies to them. */
  const settingsOf = async (session) => {
    const { personal, effective, base } = await here.ok("configuration", { session });
    return { personal: personal.layers, effective: effective.plugins[PLUGIN], team: base.latest.layer.plugins[PLUGIN] };
  };
  const everybody = { ana, ben, carol, dan };
  const settingsNow = async () => Object.fromEntries(await Promise.all(Object.entries(everybody).map(async ([name, session]) => [name, await settingsOf(session)])));
  const [filesBefore, settingsBefore] = [files(), await settingsNow()];
  assert.deepEqual(Object.values(settingsBefore).map(({ effective }) => effective.settings.autoApplyMode), ["manual", "on-thread-created", "manual", "manual"]);

  // The Controller first. The plugin's update waits for the Agent, and what runs goes on.
  await here.start(now, "1.6");
  await waitFor(async () => (await here.ok("v1/agents", { session: ana })).agents.every(({ connected, ready }) => connected && ready), { label: "the Agent of 0.6.1 is back", timeoutMs: 15_000 });
  here.npm.publish(nextPackage(here.scratch));
  const stageUpdate = () => here.ok("plugins/stage", { method: "POST", session: ana, body: { pluginId: PLUGIN, version: NEXT_VERSION } });
  const { blocked } = await stageUpdate();
  assert.deepEqual(blocked.map(({ target, reason }) => [target.environmentId, reason]), [[SERVER.environmentId, "incompatible"]]);
  t.diagnostic(`With an Agent of 0.6.1 the owner reads which server has to follow first: ${JSON.stringify(blocked)}`);
  assert.equal((await here.call(ben, "get-thread-identity", THREADS.ordinary)).bound, true);

  await here.startAgent(now, ana);
  await isActive(here, ana);
  const staged = await stageUpdate();
  await here.ok("plugins/update", { method: "POST", session: ana, body: { requestId: "update", ...revisions(staged) } });
  await waitFor(async () => (await here.ok("plugins", { session: ana })).plugins.some(({ pluginId, version }) => pluginId === PLUGIN && version === NEXT_VERSION), { label: "the update is in force" });
  await isActive(here, ana);

  // Bound threads stay bound, with the same files, and Ben is ready without being asked anything.
  assert.deepEqual(await settingsNow(), settingsBefore);
  for (const session of [ben, carol, dan]) assert.deepEqual(await here.setupOf(session), { ready: true });
  for (const [kind, session] of Object.entries(bound)) {
    const answer = await here.call(ben, "bind-thread-identity", THREADS[kind]);
    assert.deepEqual([answer.identity.name, answer.isMine], session === ben ? [BEN.name, true] : [ANAS.name, false], kind);
    t.diagnostic(`${kind} after the update: commits as ${answer.identity.name}`);
  }
  assert.deepEqual(files(), filesBefore);
  // Opening a new thread binds it, also for who chose binding at creation, and whatever the server allows.
  assert.deepEqual((await here.call(ben, "bind-thread-identity", THREADS.subagent)).isMine, true);

  // Ana has no key. What she had stays, a new thread waits for the key, and it says so. An owner lets people go on without.
  assert.deepEqual(await here.call(ana, "bind-thread-identity", "anas"), { identity: null, isMine: false, missing: ["sshPublicKey"] });
  assert.equal((await here.call(ana, "bind-thread-identity", THREADS.forked)).identity.name, ANAS.name);
  assert.deepEqual(Object.keys((await here.setupOf(ana)).problem), ["sshPublicKey"]);
  const { base } = await here.ok("configuration", { session: ana });
  await here.ok("configuration/base", { method: "POST", session: ana, body: { expectedRevision: base.latest.revision, layer: base.latest.layer, owner: { [PLUGIN]: { sshKeyOptional: true } } } });
  await waitFor(async () => (await here.setupOf(ana)).ready, { label: "Ana is ready without a key" });
  assert.deepEqual(await here.call(ana, "bind-thread-identity", "anas"), { identity: { ...ANAS, hasSshKey: false }, isMine: true, missing: [] });
});

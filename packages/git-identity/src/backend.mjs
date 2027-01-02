// Kiroshi backend contract 1.6. The Agent beside each T3 Code server keeps the thread records that the
// `git` shim on that server reads. The Controller asks `checkSetup` whether a person is ready.
import { isDeepStrictEqual } from "node:util";

import manifest from "../package.json" with { type: "json" };
import { createThreadStore, stateDirectory } from "./thread-store.mjs";

const PLUGIN_ID = "wyrd.git-identity";

const summarize = (record) =>
  record && {
    name: record.name,
    defaultEmail: record.defaultEmail,
    hasSshKey: Boolean(record.sshPublicKeyPath),
    ...(record.operator && { token: { until: record.until ?? null } }),
  };

/** What the plugin answers when it cannot go on, in words of its own. */
class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The settings of the person who began the call. Kiroshi has checked each one against the manifest. */
function* readSettings() {
  const { result, error } = yield { operation: "config.read", input: {} };
  if (error) throw new Refusal("settings_unavailable", "Your Kiroshi settings could not be read. Try again.");
  return { settings: result.settings, owner: result.owner ?? {} };
}

/**
 * The thread that this one was forked or delegated from, or `null`. T3 Code names the first of all threads too, which
 * is no help: a thread between them can belong to somebody else, and only the store knows of those.
 */
function* readParent() {
  const { result, error } = yield { operation: "thread.read", input: { only: "thread" } };
  // Whether it came from another one is not known then, and a guess would stay.
  if (["unavailable", "timeout", "interrupted"].includes(error?.code)) throw new Refusal("server_unavailable", "T3 Code on this server did not say where the thread came from. Try again.");
  // A new thread gets its identity before T3 Code has the thread, which is another error.
  return result?.thread?.lineage?.parentThreadId ?? null;
}

/** Which settings a person still has to enter before a thread can have their identity. */
const missingOf = ({ settings, owner }) =>
  ["name", "defaultEmail", ...(owner.sshKeyOptional === true ? [] : ["sshPublicKey"])].filter((key) => !settings[key]?.trim());

/** The identity in a person's settings, which has to be complete. */
function identityOf({ name, defaultEmail, emailOverrides = {}, sshPublicKey: entered = "" }) {
  const sshPublicKey = entered.trim();
  // A line break or a tab would need a JSON escape that the shim does not read.
  const identity = { name: name.replace(/\s+/gu, " ").trim(), defaultEmail, ...(sshPublicKey && { sshPublicKey }) };
  // The shim looks for a remote's owner and host in lowercase, and reads no empty object.
  const overrides = Object.entries(emailOverrides).map(([key, email]) => [key.trim().toLowerCase(), email]);
  if (overrides.length > 0) identity.emailOverrides = Object.fromEntries(overrides);
  return identity;
}

const lower = (text) => text.trim().toLowerCase();

/**
 * Tells this server which people a Kynes token can name, and keeps the caller's identity for the other servers when
 * an owner named them. Owners name people by the email of their sign-in, which nobody can enter for themselves.
 * `mine` is absent without a person.
 */
function* syncPeople(store, { operators }, mine) {
  const cleared = operators !== undefined;
  const listed = Object.entries(operators ?? {}).map(([handle, email]) => [lower(handle), lower(email)]);
  // An owner who has cleared the list left it empty, which is not the same as none.
  if (listed.length === 0 && !cleared && store.readPeople() === null) return;
  // The same name twice, in other letters, could be either of the two.
  const isOnce = (handle) => listed.filter(([other]) => other === handle).length === 1;
  const { result: account } = mine !== undefined && listed.length > 0 ? yield { operation: "account.read", input: {} } : {};
  const caller = account?.email && lower(account.email);
  let { result: stored } = yield { operation: "state.read", input: { owner: "team", key: "people" } };
  // Everybody who opens a thread writes here only when something changed, so few meet.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    // Without an answer, the server keeps what it knows.
    if (!stored) return;
    const known = stored.value ?? {};
    const people = Object.fromEntries(
      listed.flatMap(([handle, email]) => {
        if (!isOnce(handle)) return [];
        if (email === caller) return mine ? [[handle, { email, identity: mine }]] : [];
        return known[handle]?.email === email ? [[handle, known[handle]]] : [];
      }),
    );
    if (!isDeepStrictEqual(people, known)) {
      const { result: saved } = yield { operation: "state.write", input: { owner: "team", key: "people", value: people, expectedRevision: stored.revision } };
      if (!saved?.written) {
        stored = saved?.current;
        continue;
      }
    }
    return store.writePeople(Object.fromEntries(listed.map(([handle]) => [handle, people[handle]?.identity ?? null])));
  }
}

/** The caller's own identity, or `null` with what is missing, and whom an owner named. */
function* readMine() {
  const read = yield* readSettings();
  const missing = missingOf(read);
  return { mine: missing.length === 0 ? identityOf(read.settings) : null, missing, owner: read.owner };
}

/**
 * What a thread has, whether that is what the caller's settings say now, and what the caller has to enter to give it
 * theirs. While a token counts, `afterToken` says the same of the identity that comes after it.
 */
function answer(store, threadId, { mine, missing }) {
  const record = store.read(threadId);
  // The helper says it to the agent whose commit it stops, and not any more once it is entered.
  if (!record) store.wait(threadId, { missing });
  const isMine = (held) => held !== null && mine !== null && store.holds(held, mine);
  const result = { identity: summarize(record), isMine: isMine(record), missing };
  if (record?.operator) {
    const claim = store.readClaim(threadId);
    result.afterToken = { identity: summarize(claim), isMine: isMine(claim) };
  }
  return result;
}

function* getThreadIdentity({ thread: { threadId } }) {
  const store = createThreadStore(process.env);
  const own = yield* readMine();
  yield* syncPeople(store, own.owner, own.mine);
  return answer(store, threadId, own);
}

function* bindThreadIdentity({ input, target: { agentId, environmentId }, thread: { threadId } }) {
  const store = createThreadStore(process.env);
  const own = yield* readMine();
  const { mine } = own;
  const replace = input.replace === true;
  if (!replace && !store.isKnown(threadId)) store.takeOver(threadId, yield* readParent());
  // With a token that counts, a person's choice waits for its end.
  if (mine && (replace || !store.read(threadId))) {
    store.write(threadId, mine, { replace, sourceTarget: { kind: "agent", agentId, environmentId } });
  }
  yield* syncPeople(store, own.owner, mine);
  return answer(store, threadId, own);
}

/**
 * Runs for each new thread, without a person. A thread that nobody opens gets an identity from the one that it came
 * from. An agent can register it with a token instead, so its server learns whom a token can name.
 */
function* onThreadCreated({ thread: { threadId } }) {
  const store = createThreadStore(process.env);
  if (!store.isKnown(threadId)) store.takeOver(threadId, yield* readParent());
  yield* syncPeople(store, (yield* readSettings()).owner);
  return { isBound: store.read(threadId) !== null };
}

function* listThreadIdentities({ input }) {
  const store = createThreadStore(process.env);
  return { entries: Object.fromEntries(input.threadIds.map((threadId) => [threadId, summarize(store.read(threadId))])) };
}

const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/** What a service owner still has to do on this server, which Kiroshi asks for as the plugin's check. */
function* leftToDo({ target }) {
  // An owner's own policy can place the plugin on the Controller, where no thread runs git.
  const shim = target.kind === "controller" ? "running" : createThreadStore(process.env).shimState();
  if (shim === "running") return { state: "ready" };
  // The shim has to leave its files where this Agent looks.
  const install = `KIROSHI_GIT_IDENTITY_STATE_DIR=${shellQuote(stateDirectory(process.env))} kiroshi-git-identity install`;
  if (shim === "installed") {
    return {
      state: "action-needed",
      title: "Restart T3 Code",
      text: `The Git helper is installed, and T3 Code has not used it since. It finds the helper when it starts. The command is for T3 Code as a background service. Otherwise, quit T3 Code on this server and open it again, or restart its container. Check again a few seconds later. If this step stays, run this as the account that runs T3 Code: ${install}`,
      command: "t3 service restart",
    };
  }
  return {
    state: "action-needed",
    title: "Put the Git helper in front of git",
    text: "Git Identity works through a small helper that runs in front of git. Run both commands on this server, as the account that runs T3 Code.",
    // The shim has to read the records that this version writes.
    command: `npm install --global ${manifest.name}@${manifest.version}\n${install}`,
  };
}

const OPERATIONS = {
  "bind-thread-identity": bindThreadIdentity,
  "get-thread-identity": getThreadIdentity,
  "on-thread-created": onThreadCreated,
  "list-thread-identities": listThreadIdentities,
  "left-to-do": leftToDo,
};

// Each worker process runs one invocation, so one generator holds its progress between steps.
let running = null;
const failed = (code, message) => [2, { code: `${PLUGIN_ID}/${code}`, message }];

function step(outcome) {
  try {
    const { done, value } = running.next(outcome);
    return [done ? 0 : 1, value];
  } catch (error) {
    if (error instanceof Refusal) return failed(error.code, error.message);
    // Its message can name folders of the server.
    return failed("folder_unavailable", `Git Identity cannot use its folder on this server${error.code ? ` (${error.code})` : ""}.`);
  }
}

export function invoke(message) {
  running = OPERATIONS[message.operation.slice(`${PLUGIN_ID}/v1/`.length)](message);
  return step();
}

export const resume = (outcome) => step(outcome);

const PUBLIC_KEY = /^(ssh-(ed25519|rsa)|ecdsa-\S+|sk-\S+) \S+( .*)?$/u;
// The header of a private key's file, PuTTY's too, or the text beneath it when only that was copied.
const PRIVATE_KEY = /PRIVATE KEY|PuTTY-User-Key-File|Private-Lines|^b3BlbnNzaC1rZXkt/u;

function keyProblem(key, isOptional) {
  if (key === "") return isOptional ? null : "Your pushes need an SSH public key. Paste the line from the file whose name ends in .pub.";
  if (PRIVATE_KEY.test(key)) return "This is your private key. Keep it, and paste the line from the file whose name ends in .pub.";
  return PUBLIC_KEY.test(key) ? null : "This is not an SSH public key. It is one line and starts with ssh-ed25519 or ssh-rsa.";
}

/** Whether a person is ready to commit and push. Kiroshi asks before it stores what they entered, and stores nothing that is refused. */
export function checkSetup({ settings, owner }) {
  const problems = Object.entries({
    name: settings.name?.trim() ? null : "Commits need a name.",
    defaultEmail: /^[^\s@]+@[^\s@]+$/u.test(settings.defaultEmail ?? "") ? null : "This is not an email address.",
    sshPublicKey: keyProblem(settings.sshPublicKey?.trim() ?? "", owner.sshKeyOptional === true),
  }).filter(([, problem]) => problem);
  return problems.length === 0 || Object.fromEntries(problems);
}

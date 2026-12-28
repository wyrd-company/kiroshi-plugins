// Kiroshi backend contract 1.4. The Agent beside each T3 Code server keeps the thread records that the
// `git` shim on that server reads.
import manifest from "../package.json" with { type: "json" };
import { createThreadStore, stateDirectory } from "./thread-store.mjs";

const PLUGIN_ID = "wyrd.git-identity";

const createTriggerAllowed = () => process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER === "1";

const summarize = (record) => record && { name: record.name, defaultEmail: record.defaultEmail, hasSshKey: Boolean(record.sshPublicKeyPath) };

/** The user's settings. Kiroshi has checked each one against the manifest. */
const readSettings = () => ({ operation: "config.read", input: {} });

/** The identity in a user's settings, or `null` while they have no name or email. */
function identityOf({ name = "", defaultEmail, emailOverrides = {}, sshPublicKey }) {
  // A line break or a tab would need a JSON escape that the shim does not read.
  const identity = { name: name.replace(/\s+/gu, " ").trim(), defaultEmail, sshPublicKey };
  if (!identity.name || !defaultEmail) return null;
  // The shim looks for a remote's owner and host in lowercase, and reads no empty object.
  const overrides = Object.entries(emailOverrides).map(([key, email]) => [key.trim().toLowerCase(), email]);
  if (overrides.length > 0) identity.emailOverrides = Object.fromEntries(overrides);
  return identity;
}

const sourceTarget = ({ agentId, environmentId }) => ({ kind: "agent", agentId, environmentId });

function* bindThreadIdentity({ input, target, thread: { threadId } }) {
  const store = createThreadStore(process.env);
  const replace = input.replace === true;
  const existing = replace ? null : store.read(threadId);
  if (existing) return { status: "unchanged", threadId, identity: summarize(existing) };
  const identity = identityOf(yield readSettings());
  if (!identity) return { status: "unconfigured", threadId, identity: null };
  const written = store.write(threadId, identity, { replace, sourceTarget: sourceTarget(target) });
  return { status: written ? "bound" : "unchanged", threadId, identity: summarize(store.read(threadId)) };
}

function* onThreadCreated({ target, thread: { threadId } }) {
  // A thread.created event does not say whose thread it is, and Kiroshi runs this once for every user
  // paired with the server. Only the host can say that all its new threads belong to one person.
  if (!createTriggerAllowed()) return { status: "skipped" };
  const store = createThreadStore(process.env);
  if (store.read(threadId)) return { status: "unchanged" };
  const settings = yield readSettings();
  const identity = identityOf(settings);
  if (settings.autoApplyMode !== "on-thread-created" || !identity) return { status: "skipped" };
  const written = store.write(threadId, identity, { replace: false, sourceTarget: sourceTarget(target) });
  return { status: written ? "bound" : "unchanged" };
}

function* getThreadIdentity({ thread: { threadId } }) {
  const record = createThreadStore(process.env).read(threadId);
  return { bound: record !== null, threadId, identity: summarize(record), createTriggerAllowed: createTriggerAllowed() };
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
  if (shim === "installed") {
    return {
      state: "action-needed",
      title: "Restart T3 Code",
      text: "The Git helper is installed, and T3 Code has not used it since. It finds the helper when it starts. The command is for T3 Code as a background service. Otherwise, quit T3 Code on this server and open it again, or restart what runs it, such as its container. Give it a few seconds before you check again. If this step stays, run “kiroshi-git-identity install” as the account that runs T3 Code.",
      command: "t3 service restart",
    };
  }
  return {
    state: "action-needed",
    title: "Put the Git helper in front of git",
    text: "Git Identity works through a small helper that runs in front of git. Run both commands on this server, as the account that runs T3 Code.",
    // The shim has to read the records that this version writes, and to leave its mark where this Agent looks.
    command: `npm install --global ${manifest.name}@${manifest.version}\nKIROSHI_GIT_IDENTITY_STATE_DIR=${shellQuote(stateDirectory(process.env))} kiroshi-git-identity install`,
  };
}

const OPERATIONS = {
  "bind-thread-identity": bindThreadIdentity,
  "on-thread-created": onThreadCreated,
  "get-thread-identity": getThreadIdentity,
  "list-thread-identities": listThreadIdentities,
  "left-to-do": leftToDo,
};

// Each worker process runs one invocation, so one generator holds its progress between steps.
let running = null;
const step = ({ done, value }) => [done ? 0 : 1, value];

export function invoke(message) {
  running = OPERATIONS[message.operation.slice(`${PLUGIN_ID}/v1/`.length)](message);
  return step(running.next());
}

export function resume(outcome) {
  if (outcome.error) return [2, { code: `${PLUGIN_ID}/settings_unavailable`, message: "Your Kiroshi settings could not be read. Try again." }];
  return step(running.next(outcome.result.settings));
}

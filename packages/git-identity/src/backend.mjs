// Kiroshi backend contract 1.4. The Agent beside each T3 Code server keeps the thread records that the
// `git` shim on that server reads.
import { createThreadStore } from "./thread-store.mjs";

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

const OPERATIONS = {
  "bind-thread-identity": bindThreadIdentity,
  "on-thread-created": onThreadCreated,
  "get-thread-identity": getThreadIdentity,
  "list-thread-identities": listThreadIdentities,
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

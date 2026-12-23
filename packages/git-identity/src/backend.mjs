// Kiroshi backend contract 1.1. The Controller serves the identity catalog, and the Agent beside each
// T3 Code server keeps the thread records its `git` shim reads. One package runs on both, and each
// operation refuses the other target.
import { listIdentities, resolveIdentity } from "./catalog.mjs";
import { PluginError } from "./errors.mjs";
import { normalizeIdentity } from "./identity.mjs";
import { createThreadStore } from "./thread-store.mjs";

const PLUGIN_ID = "wyrd.git-identity";
const RESOLVE = `${PLUGIN_ID}/v1/resolve-identity`;

const createTriggerAllowed = () => process.env.KIROSHI_GIT_IDENTITY_ALLOW_CREATE_TRIGGER === "1";

const brief = ({ id, name, defaultEmail }) => ({ id, name, defaultEmail });
const summarize = (record) =>
  record && {
    ...brief(record),
    emailOverrides: record.emailOverrides ?? {},
    hasSshKey: Boolean(record.sshPublicKeyPath ?? record.sshPublicKey),
  };

function* readSettings() {
  const outcome = yield { operation: "config.read", input: {} };
  if (outcome.error) throw new PluginError("catalog_unavailable", "Your Kiroshi settings could not be read. Try again.");
  return outcome.result.settings;
}

function* fetchIdentity(id) {
  const outcome = yield { operation: "plugin.invoke", input: { operation: RESOLVE, target: { kind: "controller" }, input: { id } } };
  if (outcome.error) {
    const { code, message } = outcome.error;
    if (code?.startsWith(`${PLUGIN_ID}/`)) throw new PluginError(code.slice(PLUGIN_ID.length + 1), message);
    throw new PluginError("catalog_unavailable", "The Kiroshi Controller could not look up your Git identity. Try again.");
  }
  const identity = normalizeIdentity(outcome.result.identity);
  if (!identity) throw new PluginError("catalog_unavailable", "The Kiroshi Controller sent a Git identity this server cannot use.");
  return identity;
}

const sourceTarget = ({ agentId, environmentId }) => ({ kind: "agent", agentId, environmentId });

function* bindThreadIdentity({ input, target, thread }) {
  const { threadId } = thread;
  const store = createThreadStore(process.env);
  const replace = input.replace === true;
  if (!replace) {
    const existing = store.read(threadId);
    if (existing) return { status: "unchanged", threadId, identity: summarize(existing) };
  }
  const id = input.identityId ?? (yield* readSettings()).identity;
  if (!id) return { status: "unconfigured", threadId, identity: null };
  const identity = yield* fetchIdentity(id);
  const written = store.write(threadId, identity, { replace, sourceTarget: sourceTarget(target) });
  return { status: written ? "bound" : "unchanged", threadId, identity: summarize(store.read(threadId)) };
}

function* onThreadCreated({ target, thread }) {
  // A thread.created event does not say whose thread it is, and Kiroshi runs this once for every user
  // paired with the server. Only the host can say that all its new threads belong to one person.
  if (!createTriggerAllowed()) return { status: "skipped" };
  const store = createThreadStore(process.env);
  if (store.read(thread.threadId)) return { status: "unchanged" };
  const { identity: id, autoApplyMode } = yield* readSettings();
  const pinned = process.env.KIROSHI_GIT_IDENTITY_CREATE_TRIGGER_IDENTITY;
  if (autoApplyMode !== "on-thread-created" || !id || (pinned && id !== pinned)) return { status: "skipped" };
  const identity = yield* fetchIdentity(id);
  const written = store.write(thread.threadId, identity, { replace: false, sourceTarget: sourceTarget(target) });
  return { status: written ? "bound" : "unchanged" };
}

function* getThreadIdentity({ thread }) {
  const record = createThreadStore(process.env).read(thread.threadId);
  return { bound: record !== null, threadId: thread.threadId, identity: summarize(record), createTriggerAllowed: createTriggerAllowed() };
}

function* listThreadIdentities({ input }) {
  const store = createThreadStore(process.env);
  return {
    entries: Object.fromEntries(
      input.threadIds.map((threadId) => {
        const record = store.read(threadId);
        return [threadId, record && brief(record)];
      }),
    ),
  };
}

const OPERATIONS = {
  "list-identities": { target: "controller", run: () => listIdentities(process.env) },
  "resolve-identity": { target: "controller", run: ({ input }) => resolveIdentity(process.env, input.id) },
  "bind-thread-identity": { target: "agent", run: bindThreadIdentity },
  "on-thread-created": { target: "agent", run: onThreadCreated },
  "get-thread-identity": { target: "agent", run: getThreadIdentity },
  "list-thread-identities": { target: "agent", run: listThreadIdentities },
};

// Each worker process runs one invocation, so one generator holds its progress between steps.
let running = null;

function step(advance) {
  try {
    const { done, value } = advance();
    return [done ? 0 : 1, value];
  } catch (error) {
    // Anything else is a fault in the host or this plugin. Kiroshi reports it as `backend_failed`.
    if (!(error instanceof PluginError)) throw error;
    return [2, { code: error.code, message: error.message }];
  }
}

export function invoke(message) {
  return step(() => {
    const operation = OPERATIONS[message.operation.slice(`${PLUGIN_ID}/v1/`.length)];
    if (message.target.kind !== operation.target) {
      const place = operation.target === "controller" ? "on the Kiroshi Controller" : "on a paired server's Kiroshi Agent";
      throw new PluginError("wrong_target", `This operation runs only ${place}.`);
    }
    running = operation.run(message);
    return running.next();
  });
}

export function resume(outcome) {
  return step(() => running.next(outcome));
}

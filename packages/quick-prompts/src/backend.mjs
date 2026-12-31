// Kiroshi backend contract 1.6, on the Controller. A team prompt is one entry in the data the plugin's
// users share. A person's own prompts are spread over 16 values of theirs, because one value holds 64 KB.
// Prompts that 0.1.0 stored are under the same keys.

const PLUGIN_ID = "wyrd.quick-prompts";
const TEAM_PREFIX = "prompt/";
const BUCKETS = [..."0123456789abcdef"];
/** Leaves room for the envelope of a page within the 256 KB that one result can carry. */
const MAX_PAGE_BYTES = 200 * 1024;

const bytesOf = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

class PluginError extends Error {
  constructor(code, message) {
    super(message);
    this.code = `${PLUGIN_ID}/${code}`;
  }
}

/** Runs one host operation. `refusal` explains an input Kiroshi has no room for. */
function* ask(operation, input, refusal) {
  const { result, error } = yield { operation, input };
  if (!error) return result;
  if (refusal && error.code === "invalid_input") throw new PluginError("full", refusal);
  throw new PluginError("storage_unavailable", "Kiroshi could not reach your prompts. Try again.");
}

const teamPrompt = (entry) =>
  entry && {
    id: entry.key.slice(TEAM_PREFIX.length),
    ...entry.value,
    revision: entry.revision,
    updatedAt: entry.updatedAt,
    updatedBy: entry.updatedBy,
  };

const team = {
  *list({ after }) {
    const { entries, next } = yield* ask("shared.list", { prefix: TEAM_PREFIX, ...(after ? { after } : {}) });
    return { prompts: entries.map(teamPrompt), next };
  },

  *save({ id, title, text, revision }) {
    const { written, entry, current } = yield* ask(
      "shared.write",
      { key: TEAM_PREFIX + id, value: { title, text }, expectedRevision: revision },
      "There is no room for this prompt. Shorten it, or delete a team prompt.",
    );
    return written ? { saved: true, prompt: teamPrompt(entry) } : { saved: false, current: teamPrompt(current) };
  },

  *delete({ id, revision }) {
    const { deleted, current } = yield* ask("shared.delete", { key: TEAM_PREFIX + id, expectedRevision: revision });
    return deleted ? { deleted } : { deleted, current: teamPrompt(current) };
  },
};

const storedIn = (bucket) => ({ owner: "person", key: `mine/${bucket}` });

/** Saves what `apply` makes of the prompts beside the one with `id`. When another window saved meanwhile, it is applied to theirs. */
function* change(id, apply) {
  const stored = storedIn(id[0]);
  let current = yield* ask("state.read", stored);
  for (;;) {
    const others = (current.value ?? []).filter((each) => each.id !== id);
    const answer = yield* ask(
      "state.write",
      { ...stored, value: apply(others), expectedRevision: current.revision },
      "There is no room for this prompt. Shorten it, or delete one of yours.",
    );
    if (answer.written) return;
    current = answer.current;
  }
}

const mine = {
  *list({ after }) {
    const prompts = [];
    let bytes = 0;
    let last = after;
    for (const bucket of BUCKETS.slice(after ? BUCKETS.indexOf(after) + 1 : 0)) {
      const found = (yield* ask("state.read", storedIn(bucket))).value ?? [];
      bytes += bytesOf(found);
      if (bytes > MAX_PAGE_BYTES) return { prompts, next: last };
      prompts.push(...found);
      last = bucket;
    }
    return { prompts, next: null };
  },

  *save({ id, title, text }) {
    const prompt = { id, title, text };
    yield* change(id, (others) => [...others, prompt]);
    return { saved: true, prompt };
  },

  *delete({ id }) {
    yield* change(id, (others) => others);
    return { deleted: true };
  },
};

const SCOPES = { mine, team };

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

export function invoke({ operation, input }) {
  return step(() => {
    running = SCOPES[input.scope][operation.slice(`${PLUGIN_ID}/v1/`.length)](input);
    return running.next();
  });
}

export function resume(outcome) {
  return step(() => running.next(outcome));
}

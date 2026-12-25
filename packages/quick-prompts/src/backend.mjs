// Kiroshi backend contract 1.2, on the Controller. A team prompt is one entry in the data the plugin's
// users share. A user's own prompts are spread over 16 private values, because one value holds 64 KB.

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

const bucketKey = (bucket) => `mine/${bucket}`;

function* readBucket(bucket) {
  return (yield* ask("state.read", { key: bucketKey(bucket) })).value ?? [];
}

const mine = {
  *list({ after }) {
    const prompts = [];
    let bytes = 0;
    let last = after;
    for (const bucket of BUCKETS.slice(after ? BUCKETS.indexOf(after) + 1 : 0)) {
      const found = yield* readBucket(bucket);
      bytes += bytesOf(found);
      if (bytes > MAX_PAGE_BYTES) return { prompts, next: last };
      prompts.push(...found);
      last = bucket;
    }
    return { prompts, next: null };
  },

  *save({ id, title, text }) {
    const prompt = { id, title, text };
    const others = (yield* readBucket(id[0])).filter((each) => each.id !== id);
    yield* ask(
      "state.write",
      { key: bucketKey(id[0]), value: [...others, prompt] },
      "There is no room for this prompt. Shorten it, or delete one of yours.",
    );
    return { saved: true, prompt };
  },

  *delete({ id }) {
    const others = (yield* readBucket(id[0])).filter((each) => each.id !== id);
    yield* ask("state.write", { key: bucketKey(id[0]), value: others });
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

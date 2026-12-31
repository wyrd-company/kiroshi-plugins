import { readFileSync } from "node:fs";

import { invoke, resume } from "../src/backend.mjs";

export const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const MAX_VALUE_BYTES = 64 * 1024;
const failure = (code) => Object.assign(new Error("private detail"), { code });

/**
 * A Controller's storage for a team, with the plugin's operations on it. `as` gives the calls of one person.
 * `meanwhile` runs once, between the next read of a person's prompts and the write that follows.
 */
export function createTeam() {
  const own = new Map();
  const shared = new Map();
  let revisions = 0;
  const team = { offline: false, meanwhile: null, calls: 0, own, as };
  const entryOf = (key) => shared.get(key) ?? null;
  const ownOf = (name, key) => own.get(`${name} ${key}`) ?? { key, exists: false, revision: null, value: null };

  const host = {
    "state.read": (name, { key }) => ownOf(name, key),
    "state.write"(name, { key, value, expectedRevision }) {
      const interrupt = team.meanwhile;
      team.meanwhile = null;
      interrupt?.();
      if (ownOf(name, key).revision !== expectedRevision) return { written: false, current: ownOf(name, key) };
      own.set(`${name} ${key}`, { key, exists: true, revision: (revisions += 1), value });
      return { key, written: true, revision: revisions };
    },
    "shared.list"(_, { prefix, after = "" }) {
      const keys = [...shared.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
      return { entries: keys.slice(0, 2).map(entryOf), next: keys.length > 2 ? keys[1] : null };
    },
    "shared.write"(name, { key, value, expectedRevision }) {
      if ((entryOf(key)?.revision ?? null) !== expectedRevision) return { written: false, current: entryOf(key) };
      shared.set(key, { key, value, revision: (revisions += 1), updatedAt: "2026-01-01T12:00:00.000Z", updatedBy: { name } });
      return { written: true, entry: entryOf(key) };
    },
    "shared.delete": (_, { key, expectedRevision }) =>
      entryOf(key)?.revision === expectedRevision ? { deleted: shared.delete(key) } : { deleted: false, current: entryOf(key) },
  };

  function ask(name, { operation, input }) {
    if (team.offline) throw failure("unavailable");
    if (operation.startsWith("state.") && input.owner !== "person") throw failure("invalid_input");
    if (Buffer.byteLength(JSON.stringify(input.value ?? null)) > MAX_VALUE_BYTES) throw failure("invalid_input");
    return structuredClone(host[operation](name, structuredClone(input)));
  }

  /** Runs an operation as Kiroshi does, in steps, and answers its result or throws its error. */
  function as(name) {
    return (operation, input) => {
      team.calls += 1;
      let reply = invoke({ operation: `wyrd.quick-prompts/v1/${operation}`, input: structuredClone(input) });
      while (reply[0] === 1) {
        try {
          reply = resume({ result: ask(name, reply[1]) });
        } catch (error) {
          reply = resume({ error: { code: error.code, message: error.message } });
        }
      }
      if (reply[0] === 2) throw Object.assign(new Error(reply[1].message), { code: reply[1].code });
      return reply[1];
    };
  }
  return team;
}

export function listAll(call, scope) {
  const prompts = [];
  let after;
  do {
    const page = call("list", { scope, ...(after ? { after } : {}) });
    prompts.push(...page.prompts);
    after = page.next;
  } while (after);
  return prompts;
}

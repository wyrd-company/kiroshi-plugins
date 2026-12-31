import { readFileSync } from "node:fs";

import { invoke, resume, tools } from "../src/backend.mjs";

export const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/**
 * One thread's value as Kiroshi keeps it, with the plugin's operations and tools on it. `meanwhile` runs
 * once, between the next read and its write, as somebody else's change does.
 */
export function createThread() {
  let stored = { key: "bookmarks", exists: false, revision: null, value: null };
  const thread = { writes: 0, meanwhile: null, offline: false, listeners: new Set(), add, tool, call, host };

  function host(operation, input) {
    if (thread.offline) throw Object.assign(new Error("private detail"), { code: "unavailable" });
    const interrupt = operation === "state.write" ? thread.meanwhile : null;
    if (interrupt) {
      thread.meanwhile = null;
      interrupt();
    }
    if (operation === "state.read") return structuredClone(stored);
    if (input.expectedRevision !== stored.revision) return { written: false, current: structuredClone(stored) };
    if (JSON.stringify(input.value).length > 64 * 1024) throw Object.assign(new Error("private detail"), { code: "invalid_input" });
    thread.writes += 1;
    stored = { key: input.key, exists: true, revision: (stored.revision ?? 0) + 1, value: structuredClone(input.value) };
    for (const listener of thread.listeners) listener();
    return { key: input.key, written: true, revision: stored.revision };
  }

  /** Runs an operation as Kiroshi does, in steps, and answers its result or throws its error. */
  function call(name, input = {}) {
    const { properties } = manifest.kiroshi.backend.operations.find((operation) => operation.name === `wyrd.bookmarks/v1/${name}`).input;
    const links = input.links ?? [input.link ?? {}, input];
    if (links.length > (properties.links?.maxItems ?? Infinity) || links.some(({ url }) => url?.length > 4_000)) throw Object.assign(new Error("The input does not match the operation's input schema."), { code: "invalid_input" });
    let reply = invoke({ operation: `wyrd.bookmarks/v1/${name}`, input });
    while (reply[0] === 1) {
      try {
        reply = resume({ result: host(reply[1].operation, reply[1].input) });
      } catch (error) {
        reply = resume({ error: { code: error.code, message: error.message } });
      }
    }
    if (reply[0] === 2) throw Object.assign(new Error(reply[1].message), { code: reply[1].code });
    return reply[1];
  }
  function add(...links) {
    return call("add", { links }).bookmarks;
  }
  function tool(name, input = {}) {
    const fail = (message) => {
      throw new Error(message);
    };
    return tools.find((each) => each.name === name).run(input, { fail, kiroshi: async (operation, value) => host(operation, value) });
  }
  return thread;
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { invoke, resume } from "../src/backend.mjs";

const MAX_VALUE_BYTES = 64 * 1024;
const refused = { error: { code: "invalid_input", message: "too large" } };

/** Private and shared storage as Kiroshi keeps them. `as` runs an operation for one user. */
function createHost() {
  const privateState = new Map();
  const shared = new Map();
  let revision = 0;
  const entryOf = (key) => shared.get(key) ?? null;
  const handlers = {
    "state.read": (user, { key }) => ({ key, value: privateState.get(`${user} ${key}`) ?? null }),
    "state.write": (user, { key, value }) => (privateState.set(`${user} ${key}`, value), { key, written: true }),
    "shared.list": (_, { prefix, after = "" }) => {
      const keys = [...shared.keys()].filter((key) => key.startsWith(prefix) && key > after).sort();
      return { entries: keys.slice(0, 2).map(entryOf), next: keys.length > 2 ? keys[1] : null };
    },
    "shared.write": (user, { key, value, expectedRevision }) => {
      if ((entryOf(key)?.revision ?? null) !== expectedRevision) return { written: false, current: entryOf(key) };
      shared.set(key, { key, value, revision: (revision += 1), updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: { name: user } });
      return { written: true, entry: entryOf(key) };
    },
    "shared.delete": (_, { key, expectedRevision }) =>
      entryOf(key)?.revision === expectedRevision ? { deleted: shared.delete(key) } : { deleted: false, current: entryOf(key) },
  };
  const as = (user) => (operation, input) => {
    let reply = invoke({ operation: `wyrd.quick-prompts/v1/${operation}`, input, target: { kind: "controller" } });
    while (reply[0] === 1) {
      const request = structuredClone(reply[1]);
      const oversized = Buffer.byteLength(JSON.stringify(request.input.value ?? null)) > MAX_VALUE_BYTES;
      reply = resume(oversized ? refused : { result: structuredClone(handlers[request.operation](user, request.input)) });
    }
    return reply[0] === 0 ? reply[1] : { error: reply[1] };
  };
  return as;
}

function listAll(call, scope) {
  const prompts = [];
  let after;
  do {
    const page = call("list", { scope, ...(after ? { after } : {}) });
    assert.ok(JSON.stringify(page).length < 256 * 1024);
    prompts.push(...page.prompts);
    after = page.next ?? undefined;
  } while (after);
  return prompts;
}

const byId = (a, b) => (a.id < b.id ? -1 : 1);

test("a user's own prompts are saved, edited and deleted, and nobody else sees them", () => {
  const as = createHost();
  const [ana, ben] = [as("Ana"), as("Ben")];
  const prompts = Array.from({ length: 40 }, (_, index) => ({ id: randomUUID(), title: `Prompt ${index}`, text: "x".repeat(8_000) }));
  for (const prompt of prompts) assert.deepEqual(ana("save", { scope: "mine", ...prompt, revision: null }), { saved: true, prompt });
  assert.deepEqual(listAll(ana, "mine").sort(byId), prompts.toSorted(byId));
  assert.deepEqual(listAll(ben, "mine"), []);

  const edited = { ...prompts[0], text: "Shorter" };
  ana("save", { scope: "mine", ...edited, revision: null });
  assert.deepEqual(ana("delete", { scope: "mine", id: prompts[1].id, revision: null }), { deleted: true });
  assert.deepEqual(listAll(ana, "mine").sort(byId), [edited, ...prompts.slice(2)].sort(byId));
});

test("a team prompt reaches everyone with its author, and an outdated change is refused with the current one", () => {
  const as = createHost();
  const [ana, ben] = [as("Ana"), as("Ben")];
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const added = ids.map((id) => ana("save", { scope: "team", id, title: "Review", text: "Review this", revision: null }).prompt);
  const seen = listAll(ben, "team");
  assert.deepEqual(seen, added.toSorted(byId));
  assert.deepEqual(seen[0].updatedBy, { name: "Ana" });

  const [target] = added;
  const { prompt } = ben("save", { scope: "team", id: target.id, title: "Review", text: "Review carefully", revision: target.revision });
  assert.deepEqual(ana("save", { scope: "team", id: target.id, title: "Mine", text: "Mine", revision: target.revision }), { saved: false, current: prompt });
  assert.deepEqual(ana("delete", { scope: "team", id: target.id, revision: target.revision }), { deleted: false, current: prompt });

  assert.deepEqual(ana("delete", { scope: "team", id: target.id, revision: prompt.revision }), { deleted: true });
  assert.deepEqual(ben("save", { scope: "team", id: target.id, title: "Late", text: "Late", revision: prompt.revision }), { saved: false, current: null });
  // Undo saves the same prompt again as new.
  assert.equal(ana("save", { scope: "team", id: target.id, title: prompt.title, text: prompt.text, revision: null }).saved, true);
});

test("a prompt there is no room for is refused with a reason and changes nothing", () => {
  const ana = createHost()("Ana");
  const id = (index) => `a000000${index}-0000-4000-8000-000000000000`;
  const save = (index) => ana("save", { scope: "mine", id: id(index), title: "Long", text: "x".repeat(20_000), revision: null });
  for (const index of [0, 1, 2]) assert.equal(save(index).saved, true);
  assert.equal(save(3).error.code, "wyrd.quick-prompts/full");
  assert.equal(listAll(ana, "mine").length, 3);
});

test("a storage failure is reported as one", () => {
  invoke({ operation: "wyrd.quick-prompts/v1/list", input: { scope: "team" } });
  assert.equal(resume({ error: { code: "backend_failed", message: "no" } })[1].code, "wyrd.quick-prompts/storage_unavailable");
});

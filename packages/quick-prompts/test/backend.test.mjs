import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { serviceContract } from "../../../scripts/kiroshi-contracts.mjs";
import { createTeam, listAll, manifest } from "./support.mjs";

const byId = (a, b) => (a.id < b.id ? -1 : 1);
const idIn = (bucket, n) => `${bucket}${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`;

test("Kiroshi accepts the manifest and runs the plugin on the Controller", () => {
  const checked = serviceContract.validatePluginManifest(manifest);
  assert.deepEqual(checked.issues ?? [], []);
  assert.deepEqual(serviceContract.placeKinds(checked.manifest), ["controller"]);
  assert.deepEqual(manifest.kiroshi.uses, ["shared.read", "shared.write", "state.read", "state.write"]);
});

test("a person's own prompts are saved, edited and deleted, and nobody else sees them", () => {
  const team = createTeam();
  const [ana, ben] = [team.as("Ana"), team.as("Ben")];
  const prompts = Array.from({ length: 40 }, (_, index) => ({ id: randomUUID(), title: `Prompt ${index}`, text: `‮${"x".repeat(8_000)}\0👩‍💻` }));
  for (const prompt of prompts) assert.deepEqual(ana("save", { scope: "mine", ...prompt, revision: null }), { saved: true, prompt });
  assert.deepEqual(listAll(ana, "mine").sort(byId), prompts.toSorted(byId));
  assert.deepEqual(listAll(ben, "mine"), []);

  const edited = { ...prompts[0], text: "Shorter" };
  ana("save", { scope: "mine", ...edited, revision: null });
  assert.deepEqual(ana("delete", { scope: "mine", id: prompts[1].id, revision: null }), { deleted: true });
  assert.deepEqual(listAll(ana, "mine").sort(byId), [edited, ...prompts.slice(2)].sort(byId));
});

test("a page of prompts fits in one answer of Kiroshi", () => {
  const ana = createTeam().as("Ana");
  for (const bucket of "0123456789abcdef") for (const n of [1, 2, 3]) ana("save", { scope: "mine", id: idIn(bucket, n), title: "Long", text: "x".repeat(20_000), revision: null });
  let after;
  do {
    const page = ana("list", { scope: "mine", ...(after ? { after } : {}) });
    assert.ok(JSON.stringify(page).length < 256 * 1024);
    after = page.next;
  } while (after);
  assert.equal(listAll(ana, "mine").length, 48);
});

test("two windows of one person save at once and both prompts stay", () => {
  const team = createTeam();
  const ana = team.as("Ana");
  const put = (n) => ana("save", { scope: "mine", id: idIn("a", n), title: `Prompt ${n}`, text: "Text", revision: null });
  put(1);
  // The backend holds one call at a time, as each worker of Kiroshi does. So another window writes as Kiroshi stores it.
  team.meanwhile = () => {
    const stored = team.own.get("Ana mine/a");
    team.own.set("Ana mine/a", { ...stored, revision: stored.revision + 100, value: [...stored.value, { id: idIn("a", 2), title: "Prompt 2", text: "Text" }] });
  };
  put(3);
  assert.deepEqual(listAll(ana, "mine").map(({ title }) => title), ["Prompt 1", "Prompt 2", "Prompt 3"]);
});

test("a team prompt reaches everyone with its author, and an outdated change is refused with the current one", () => {
  const team = createTeam();
  const [ana, ben] = [team.as("Ana"), team.as("Ben")];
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
  const ana = createTeam().as("Ana");
  const save = (n) => ana("save", { scope: "mine", id: idIn("a", n), title: "Long", text: "x".repeat(20_000), revision: null });
  for (const n of [0, 1, 2]) save(n);
  assert.throws(() => save(3), { code: "wyrd.quick-prompts/full" });
  assert.equal(listAll(ana, "mine").length, 3);
});

test("a storage failure is reported as one", () => {
  const team = createTeam();
  team.offline = true;
  assert.throws(() => team.as("Ana")("list", { scope: "team" }), { code: "wyrd.quick-prompts/storage_unavailable" });
});

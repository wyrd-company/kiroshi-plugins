// Updates this package from 0.1.0 in a Kiroshi Controller of a checkout of Kiroshi, which it starts with that
// checkout's test support: made-up people, and their own state in a temporary folder.
//
//   KIROSHI=<checkout of wyrd-company/kiroshi, after pnpm install in packages/service> \
//   EARLIER=<folder of @wyrd-company/kiroshi-plugin-quick-prompts 0.1.0 from npm> node --test test/kiroshi.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { manifest } from "./support.mjs";

const support = (file) => import(pathToFileURL(join(resolve(process.env.KIROSHI), "packages/service/test/support", file)).href);
const { add, requestFor, stage, update, updateFor, world } = await support("adding.mjs");

const byId = (a, b) => (a.id < b.id ? -1 : 1);

/** This package with a version after the one on npm, as a release gives it. */
function nextVersion(t) {
  const directory = mkdtempSync(join(tmpdir(), "quick-prompts-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of ["src", "LICENSE", "README.md", "CHANGELOG.md"]) cpSync(fileURLToPath(new URL(`../${name}`, import.meta.url)), join(directory, name), { recursive: true });
  writeFileSync(join(directory, "package.json"), JSON.stringify({ ...manifest, version: "0.2.0" }));
  return directory;
}

test("all prompts stay in an update from 0.1.0, and two people can change them at the same time", { timeout: 60_000 }, async (t) => {
  const here = await world(t);
  const controller = await here.start();
  const owner = await here.session(controller, "owner-1", "Ana");
  const guest = await here.session(controller, "person-2", "Ben");
  let calls = 0;
  /** What the frontend of a person's window sends. */
  const press = async (session, name, input) => {
    const { status, body } = await controller.v1("calls", {
      method: "POST",
      session,
      body: { callId: `press-${(calls += 1)}`, operation: `wyrd.quick-prompts/v1/${name}`, target: { kind: "controller" }, input },
    });
    assert.equal(status, 200, JSON.stringify(body));
    return body.result;
  };
  const list = async (session, scope) => {
    const prompts = [];
    let after;
    do {
      const page = await press(session, "list", { scope, ...(after ? { after } : {}) });
      prompts.push(...page.prompts);
      after = page.next;
    } while (after);
    return prompts.sort(byId);
  };
  const save = (session, scope, prompt, revision = null) => press(session, "save", { scope, ...prompt, revision });

  const added = await add(controller, owner, requestFor(await stage(controller, owner, { kind: "local", directory: resolve(process.env.EARLIER) }), "add-quick-prompts"));
  assert.equal(added.status, 201, JSON.stringify(added.body));

  const odd = { title: "‮مرحبا <b>&amp;</b> 👩‍👩‍👧‍👦 \u0000", text: `\u0000\u2028\t"'\\ \uFEFF ${"𝒳".repeat(100)}` };
  const prompts = [odd, { title: "Long", text: "x".repeat(20_000) }, ...Array.from({ length: 16 }, (_, n) => ({ title: `Prompt ${n}`, text: "Text ".repeat(300) }))].map((prompt) => ({ id: randomUUID(), ...prompt }));
  const bens = [{ id: randomUUID(), title: "Ben's own", text: "Nobody else sees this." }];
  const shared = prompts.map((prompt) => ({ ...prompt, id: randomUUID() }));
  for (const prompt of prompts) await save(owner, "mine", prompt);
  for (const prompt of bens) await save(guest, "mine", prompt);
  await Promise.all(shared.map((prompt, n) => save(n % 2 ? owner : guest, "team", prompt)));
  const before = { mine: await list(owner, "mine"), bens: await list(guest, "mine"), team: await list(guest, "team") };
  assert.deepEqual(before.mine, prompts.toSorted(byId));

  const updated = await update(controller, owner, updateFor(await stage(controller, owner, { kind: "local", directory: nextVersion(t) }), "update-quick-prompts"));
  assert.ok(updated.status < 300, JSON.stringify(updated.body));
  const { body } = await controller.api("plugins", { session: owner });
  assert.deepEqual(body.plugins.map(({ version }) => version), ["0.2.0"]);
  // With their revision, author and date too.
  assert.deepEqual({ mine: await list(owner, "mine"), bens: await list(guest, "mine"), team: await list(guest, "team") }, before);

  // Two people change one team prompt from the same version: one is told what the other wrote.
  const [target] = before.team;
  const change = (session, text) => save(session, "team", { id: target.id, title: target.title, text }, target.revision);
  const answers = await Promise.all([change(owner, "Ana's"), change(guest, "Ben's")]);
  const [won, lost] = answers[0].saved ? answers : answers.toReversed();
  assert.deepEqual([won.saved, lost.saved, lost.current], [true, false, won.prompt]);

  // And many windows save at the same moment, two of them one person's, into the same stored value.
  const more = Array.from({ length: 6 }, () => ({ id: `a${randomUUID().slice(1)}`, title: "At once", text: "Text" }));
  await Promise.all([...more.map((prompt) => save(owner, "mine", prompt)), ...more.map((prompt) => save(guest, "team", prompt))]);
  assert.equal((await list(owner, "mine")).length, prompts.length + 6);
  assert.equal((await list(owner, "team")).length, shared.length + 6);

  // An old prompt can be edited and deleted.
  await save(owner, "mine", { ...prompts[0], text: "Edited" });
  await press(owner, "delete", { scope: "mine", id: prompts[1].id, revision: null });
  const mine = await list(owner, "mine");
  assert.equal(mine.find(({ id }) => id === prompts[0].id).text, "Edited");
  assert.equal(mine.some(({ id }) => id === prompts[1].id), false);
});

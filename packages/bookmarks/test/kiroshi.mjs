// Runs this package in a Kiroshi Controller and Agent of a checkout of Kiroshi, which it starts with that
// checkout's test support: made-up people and servers, and their own state in a temporary folder.
//
//   KIROSHI=<checkout of wyrd-company/kiroshi, after pnpm install in packages/service> node --test test/kiroshi.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const support = (file) => import(pathToFileURL(join(resolve(process.env.KIROSHI), "packages/service/test/support", file)).href);
const { add, requestFor, stage, world } = await support("adding.mjs");
const { waitFor } = await support("policy-helpers.mjs");

const directory = fileURLToPath(new URL("..", import.meta.url));

/** The command that T3 Code starts for each thread's coding agent, spoken to over MCP as that agent does. */
function openThread(t, { command, args }, threadId) {
  const process = spawn(command, args, { env: { T3CODE_THREAD_ID: threadId }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => process.kill());
  const replies = new Map();
  createInterface({ input: process.stdout }).on("line", (line) => {
    const { id, result } = JSON.parse(line);
    replies.get(id)?.(result);
  });
  const ask = (method, params) =>
    new Promise((done) => {
      replies.set(replies.size + 1, done);
      process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: replies.size, method, params })}\n`);
    });
  return {
    tools: async () => (await ask("tools/list")).tools,
    async use(name, input = {}) {
      const { content, isError } = await ask("tools/call", { name, arguments: input });
      if (isError) throw new Error(content[0].text);
      return content[0].text.startsWith("{") ? JSON.parse(content[0].text) : content[0].text;
    },
  };
}

test("two people and the agents of a thread share its bookmarks, and another thread has none of them", { timeout: 60_000 }, async (t) => {
  const here = await world(t);
  let entry;
  here.servers.connector.localSession = async () => ({
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    environmentId: async () => "env-a",
    async *watchThreads(signal) {
      yield { ready: true };
      await once(signal, "abort");
    },
    toolEntry: async () => entry,
    setToolEntry: async (value) => void (entry = value),
    close: async () => {},
    readThread: async (id) => ({ id }),
  });
  const controller = await here.start();
  const owner = await here.session(controller, "owner-1", "Ana");
  await here.agent(controller, owner, "a");
  const guest = await here.session(controller, "person-2", "Ben");
  for (const session of [owner, guest]) {
    const paired = await controller.api("pairings", { method: "POST", session, body: { link: here.servers.link("http://127.0.0.1:46101"), environmentId: "env-a" } });
    assert.ok(paired.status < 300 || paired.status === 409, JSON.stringify(paired.body));
  }
  const added = await add(controller, owner, requestFor(await stage(controller, owner, { kind: "local", directory }), "add-bookmarks"));
  assert.equal(added.status, 201, JSON.stringify(added.body));
  await waitFor(() => entry, { label: "the agents' tools", timeoutMs: 15_000 });

  let calls = 0;
  /** What the frontend of a person's window sends. */
  const press = async (session, name, input = {}, threadId = "one") => {
    const { status, body } = await controller.v1("calls", {
      method: "POST",
      session,
      body: { callId: `press-${(calls += 1)}`, operation: `wyrd.bookmarks/v1/${name}`, target: { kind: "controller" }, thread: { environmentId: "env-a", threadId }, input },
    });
    assert.equal(status, 200, JSON.stringify(body));
    return body.result.bookmarks;
  };
  const agent = openThread(t, entry.transport, "one");
  const elsewhere = openThread(t, entry.transport, "two");
  assert.deepEqual((await agent.tools()).map(({ name }) => name).sort(), ["bookmarks_add", "bookmarks_list", "bookmarks_pin", "bookmarks_remove"]);

  const board = "https://github.com/orgs/acme/projects/4";
  const pull = "https://github.com/acme/shop/pull/7";
  await agent.use("bookmarks_add", { url: board, title: "Release board", kind: "board" });
  await agent.use("bookmarks_pin", { url: board, pinned: true });
  await press(guest, "add", { links: [{ url: pull, title: "Fix the form" }] });
  const everybody = [
    { url: board, title: "Release board", kind: "board", pinned: true },
    { url: pull, title: "Fix the form" },
  ];
  assert.deepEqual(await press(owner, "list"), everybody);
  assert.deepEqual(await press(guest, "list"), everybody);
  assert.deepEqual(await agent.use("bookmarks_list"), { bookmarks: everybody });
  assert.deepEqual(await elsewhere.use("bookmarks_list"), { bookmarks: [] });
  assert.deepEqual(await press(owner, "list", {}, "two"), []);

  // Everybody at once: no change is lost.
  await Promise.all([
    ...[1, 2, 3].map((n) => agent.use("bookmarks_add", { url: `https://example.com/agent/${n}`, title: `Agent ${n}` })),
    ...[1, 2, 3].map((n) => press(n % 2 ? owner : guest, "add", { links: [{ url: `https://example.com/person/${n}` }] })),
  ]);
  assert.equal((await press(owner, "list")).length, 8);

  assert.equal(await agent.use("bookmarks_remove", { url: pull }), "Removed.");
  assert.equal((await press(guest, "list")).some(({ url }) => url === pull), false);
  await assert.rejects(agent.use("bookmarks_pin", { url: pull, pinned: true }), /No bookmark in this thread has that address\./u);
  await assert.rejects(agent.use("bookmarks_add", { url: board }), /`title` is missing/u);

  // Many windows hear of a change and read at once. None of them is refused.
  const reads = await Promise.all(Array.from({ length: 60 }, (_, index) => press(index % 2 ? owner : guest, "list")));
  assert.ok(reads.every((bookmarks) => bookmarks.length === 7));
});

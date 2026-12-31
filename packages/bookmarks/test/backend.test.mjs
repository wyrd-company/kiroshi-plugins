import assert from "node:assert/strict";
import { test } from "node:test";

import { serviceContract } from "../../../scripts/kiroshi-contracts.mjs";
import { tools } from "../src/backend.mjs";
import { createThread, manifest } from "./support.mjs";

const BOARD = "https://github.com/orgs/acme/projects/4";
const BRIEF = "https://example.com/brief";

test("Kiroshi accepts the manifest and the tools, and runs the plugin on the Controller and on servers", () => {
  const checked = serviceContract.validatePluginManifest(manifest);
  assert.deepEqual(checked.issues ?? [], []);
  assert.deepEqual(serviceContract.placeKinds(checked.manifest), ["controller", "server"]);
  for (const { run: _run, ...declaration } of tools) assert.ok(serviceContract.isApiValue("ExportedTool", declaration), declaration.name);
});

test("a person adds, renames, pins and removes a link", () => {
  const thread = createThread();
  assert.deepEqual(thread.call("list"), { bookmarks: [], revision: null });
  assert.deepEqual(thread.add({ url: BRIEF }, { url: ` ${BOARD} `, title: " Release board " }), [
    { url: BRIEF, title: "example.com/brief" },
    { url: BOARD, title: "Release board" },
  ]);
  assert.equal(thread.call("edit", { url: BRIEF, link: { url: BRIEF, title: "Design brief" } }).bookmarks[0].title, "Design brief");
  assert.equal(thread.call("pin", { url: BRIEF, pinned: true }).bookmarks[0].pinned, true);
  assert.deepEqual(thread.call("remove", { url: BOARD }), { bookmarks: [{ url: BRIEF, title: "Design brief", pinned: true }], revision: 4 });
});

test("a page has one bookmark, however often and in whatever form it is added", () => {
  const thread = createThread();
  thread.add({ url: BRIEF, title: "Design brief" }, { url: BOARD });
  thread.call("pin", { url: BRIEF, pinned: true });
  assert.deepEqual(thread.add({ url: "HTTPS://Example.com/brief" })[0], { url: BRIEF, title: "Design brief", pinned: true });
  assert.deepEqual(thread.call("edit", { url: BRIEF, link: { url: BOARD, title: "Board" } }).bookmarks, [{ url: BOARD, title: "Board", pinned: true }]);
});

test("issues and pull requests are links like any other, and only web addresses are links", () => {
  const thread = createThread();
  const links = ["https://github.com/acme/shop/pull/7", "https://github.com/acme/shop/issues/8", "http://localhost:5173/"];
  assert.deepEqual(thread.add(...links.map((url) => ({ url }))).map(({ url }) => url), links);
  for (const url of ["javascript:alert(1)", "file:///etc/hosts", "example.com", "https://"]) {
    assert.throws(() => thread.add({ url }), { code: "wyrd.bookmarks/not-a-link", message: "An address starts with https:// or http://." });
  }
});

test("nothing is written, and nobody is told, when nothing changes", async () => {
  const thread = createThread();
  let signals = 0;
  thread.listeners.add(() => (signals += 1));
  await assert.rejects(thread.tool("pin", { url: BRIEF, pinned: true }));
  await assert.rejects(thread.tool("remove", { url: BRIEF }));
  assert.deepEqual([thread.writes, signals, thread.call("list").revision], [0, 0, null]);

  await thread.tool("add", { url: BRIEF, title: "Design brief", kind: "document" });
  assert.equal(signals, 1);
  await thread.tool("pin", { url: BRIEF, pinned: false });
  await thread.tool("add", { url: BRIEF, title: "Design brief", pinned: false });
  thread.call("edit", { url: BRIEF, link: { url: BRIEF, title: "Design brief" } });
  assert.deepEqual(thread.call("remove", { url: BOARD }), { bookmarks: [{ url: BRIEF, title: "Design brief", kind: "document" }], revision: 1 });
  await thread.tool("pin", { url: BRIEF, pinned: true });
  await thread.tool("pin", { url: BRIEF, pinned: true });
  assert.deepEqual([thread.writes, signals], [2, 2]);
});

test("an agent cannot save an address that a person could not change any more", async () => {
  const thread = createThread();
  await assert.rejects(thread.tool("add", { url: `https://example.com/${"ü".repeat(1_000)}`, title: "Long" }), { message: "An address has up to 4,000 characters." });
});

test("a change that somebody else makes at the same time is kept", async () => {
  const thread = createThread();
  thread.add({ url: BRIEF, title: "Design brief" });
  // The operations share one module, as in one worker, so the second writer is a tool.
  let other;
  thread.meanwhile = () => {
    thread.host("state.write", { key: "bookmarks", value: [{ url: BRIEF, title: "Design brief" }, { url: BOARD, title: "Release board" }], expectedRevision: 1 });
  };
  assert.deepEqual(thread.call("pin", { url: BRIEF, pinned: true }).bookmarks, [
    { url: BRIEF, title: "Design brief", pinned: true },
    { url: BOARD, title: "Release board" },
  ]);
  thread.meanwhile = () => (other = thread.call("remove", { url: BOARD }));
  await thread.tool("add", { url: "https://example.com/test", title: "Test report" });
  assert.equal(other.bookmarks.length, 1);
  assert.deepEqual(thread.call("list").bookmarks.map(({ title }) => title), ["Design brief", "Test report"]);
});

test("an agent adds, updates, pins, lists and removes what people see", async () => {
  const thread = createThread();
  assert.deepEqual(await thread.tool("add", { url: BOARD, title: "Release board", kind: "board" }), { url: BOARD, title: "Release board", kind: "board" });
  assert.deepEqual(await thread.tool("pin", { url: BOARD, pinned: true }), { url: BOARD, title: "Release board", kind: "board", pinned: true });
  assert.deepEqual(await thread.tool("add", { url: BOARD, title: "Board" }), { url: BOARD, title: "Board", kind: "board", pinned: true });
  assert.deepEqual(await thread.tool("list"), { bookmarks: thread.call("list").bookmarks });
  assert.equal(await thread.tool("remove", { url: BOARD }), "Removed.");
  assert.deepEqual(thread.call("list").bookmarks, []);
});

test("an agent and a person are told what is wrong, without details that are not theirs", async () => {
  const thread = createThread();
  await assert.rejects(thread.tool("add", { url: "example.com", title: "Brief" }), { message: "An address starts with https:// or http://." });
  await assert.rejects(thread.tool("pin", { url: BRIEF, pinned: true }), { message: "No bookmark in this thread has that address." });
  await assert.rejects(thread.tool("remove", { url: BRIEF }), { message: "No bookmark in this thread has that address." });
  const full = Array.from({ length: 20 }, (_, index) => ({ url: `https://example.com/${index}/${"x".repeat(3_900)}` }));
  assert.throws(() => thread.add(...full), { message: "This thread has no room for more bookmarks." });
  thread.offline = true;
  assert.throws(() => thread.call("list"), { code: "wyrd.bookmarks/not-reached", message: "The bookmarks could not be reached. Try again." });
  await assert.rejects(thread.tool("list"), { message: "The bookmarks could not be reached. Try again." });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SHIM_DIR = fileURLToPath(new URL("../shim", import.meta.url));
// Git's own directory holds the real binary, whatever wrappers the PATH of the test run has.
export const REAL_GIT_DIR = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();

export const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** Thread IDs in the forms that T3 Code 0.1.18 gives them. Kiroshi promises nothing about their form. */
const DELEGATED = `thread:delegated-task:${encodeURIComponent("command:mcp:0b4b9a52-6c0f-4d0e-9f43-2f1f6c1f0a11:delegate-task:review-the-form-1")}`;
export const THREADS = {
  ordinary: "5f0c7f86-3a52-4a55-9d3e-6f1f2a9b7c10",
  delegated: DELEGATED,
  forked: "command:mcp:7d1c2c44-52a0-4a0b-8b1e-0f6a5a2f9d77:fork-thread:try-another-way:fork",
  subagent: "thread:subagent:9f86d081884c7d65",
  // An agent chooses the last part, so nothing keeps the ID short enough to name a file.
  "delegated with a long name": `${DELEGATED}-${"find%20out%20why%20".repeat(12)}`,
  "delegated with another long name": `${DELEGATED}-${"find%20out%20why%20".repeat(12)}2`,
};

/**
 * Who a new thread "d" gets its identity from, when it came from "c", which came from "b", which came from "a". The
 * trigger, opening the thread and the helper in front of git keep to the same rule. `records` is what the threads
 * have when "d" begins, and nobody else has one.
 */
const own = (name) => ({ version: 2, name, defaultEmail: `${name}@example.com`, boundAt: "2026-12-31T10:00:00.000Z", sourceTarget: { kind: "agent" } });
const { sourceTarget: _none, ...another } = own("bot");
export const CHAINS = {
  "the direct parent counts": { records: { c: own("carol"), b: own("ben"), a: own("ana") }, from: "carol" },
  "a parent without a record passes on its own parent's": { records: { b: own("ben"), a: own("ana") }, from: "ben" },
  "so do two of them": { records: { a: own("ana") }, from: "ana" },
  "nobody has one": { records: {}, from: null },
  "another program's record is for its thread alone": { records: { c: another, a: own("ana") }, from: null },
  "and ends the search further back too": { records: { b: another, a: own("ana") }, from: null },
  "a damaged record ends the search": { records: { c: "{", b: own("ben"), a: own("ana") }, from: null },
  "and so does one that lacks a name": { records: { b: { version: 2 }, a: own("ana") }, from: null },
  "a thread that somebody switched passes on what it has now": { records: { c: own("carol"), a: own("ana") }, from: "carol" },
};
export const toText = (record) => (typeof record === "string" ? record : `${JSON.stringify(record, null, 2)}\n`);

/** The settings of two people. */
export const ANA = {
  name: 'Ana "Ace" O\'Neil \\ Lee',
  defaultEmail: "ana@example.com",
  emailOverrides: { acme: "ana@acme.example", "git.example.org": "ana@org.example" },
  sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly ana@laptop",
};
export const BEN = { name: "Ben Ito", defaultEmail: "ben@example.com" };
export const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyOfBen ben@laptop";

export function scratchDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), "git-identity-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

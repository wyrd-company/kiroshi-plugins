import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SHIM_DIR = fileURLToPath(new URL("../shim", import.meta.url));
// Git's own directory holds the real binary, whatever wrappers the PATH of the test run has.
export const REAL_GIT_DIR = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();

/** The settings of two people. */
export const ANA = {
  name: 'Ana "Ace" O\'Neil \\ Lee',
  defaultEmail: "ana@example.com",
  emailOverrides: { acme: "ana@acme.example", "git.example.org": "ana@org.example" },
  sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly ana@laptop",
};
export const BEN = { name: "Ben Ito", defaultEmail: "ben@example.com" };

export function scratchDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), "git-identity-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

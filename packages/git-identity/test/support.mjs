import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SHIM_DIR = fileURLToPath(new URL("../shim", import.meta.url));

export const ANA = {
  id: "ana",
  name: 'Ana "Ace" O\'Neil \\ Lee',
  defaultEmail: "ana@example.com",
  emailOverrides: { acme: "ana@acme.example", "git.example.org": "ana@org.example" },
  sshPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKeyForTestsOnly ana@laptop",
};
export const BEN = { id: "ben", name: "Ben Ito", defaultEmail: "ben@example.com" };

export function scratchDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), "git-identity-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

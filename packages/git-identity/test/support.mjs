import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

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

/**
 * Starts a stand-in for OpenBao. It runs on its own thread, because the backend blocks this one while it
 * waits for the answer. `routes` maps a path to `{ status, body }`, and `*` answers every other path.
 */
export async function startBao(t, routes, { socket = false } = {}) {
  const worker = new Worker(new URL("./bao-server.mjs", import.meta.url), { workerData: { routes, listen: socket ? join(scratchDirectory(t), "bao.sock") : null } });
  t.after(() => worker.terminate());
  const answer = () => new Promise((resolve, reject) => worker.once("message", resolve).once("error", reject));
  const address = await answer();
  return {
    address,
    /** Every request so far, as `{ url, headers }`. */
    requests() {
      const requests = answer();
      worker.postMessage("requests");
      return requests;
    },
  };
}

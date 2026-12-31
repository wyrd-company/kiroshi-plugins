// Thread records on the server host. The `git` shim reads them on every commit and push, so each write
// appears whole or not at all, and the JSON keeps one member per line for the shim's parser.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const RECORD_VERSION = 2;
/** A file name holds 255 bytes with its `.json`. The ID of a thread that an agent delegated can be longer. */
const NAME_MAX_BYTES = 250;

/** The file name for a thread ID, as `shim/thread-file` finds it. Throws for an ID that cannot name a file inside `threads/`. */
export function encodeThreadId(threadId) {
  if (threadId === "" || threadId === "." || threadId === ".." || threadId.includes("\0")) {
    throw new Error("The thread ID cannot name a thread record.");
  }
  const name = threadId.replaceAll("%", "%25").replaceAll("/", "%2F").replaceAll(":", "%3A");
  if (Buffer.byteLength(name) <= NAME_MAX_BYTES) return name;
  return `sha256-${createHash("sha256").update(threadId).digest("hex")}`;
}

export function stateDirectory(env) {
  if (env.KIROSHI_GIT_IDENTITY_STATE_DIR) return env.KIROSHI_GIT_IDENTITY_STATE_DIR;
  return join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "kiroshi-git-identity");
}

function isMissing(error) {
  return error.code === "ENOENT";
}

export function createThreadStore(env) {
  const root = stateDirectory(env);
  const threads = join(root, "threads");
  const keys = join(root, "keys");
  const groupReadable = env.KIROSHI_GIT_IDENTITY_GROUP_READABLE === "1";
  const directoryMode = groupReadable ? 0o750 : 0o700;
  const fileMode = groupReadable ? 0o640 : 0o600;

  const recordPath = (threadId) => join(threads, `${encodeThreadId(threadId)}.json`);

  /** The mode of a folder that this account owns. Whoever owns a folder can put another record in it. */
  function ownMode(path) {
    const { mode, uid } = statSync(path);
    if (uid !== process.getuid()) throw new Error(`Another account owns ${path}.`);
    return mode;
  }

  function ensureDirectory(path, wanted = directoryMode) {
    mkdirSync(path, { recursive: true, mode: wanted });
    // The umask can narrow the mode, and an earlier run may have used the other topology.
    const mode = ownMode(path);
    if ((mode & 0o777) !== wanted) chmodSync(path, (mode & 0o7000) | wanted);
  }

  /** Writes `content` beside `path`, then hands the temporary file to `publish`. */
  function publishFile(path, content, publish) {
    const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, content, { flag: "wx", mode: fileMode });
      chmodSync(temporary, fileMode);
      return publish(temporary);
    } finally {
      try {
        unlinkSync(temporary);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
  }

  const keyContent = (sshPublicKey) => `${sshPublicKey}\n`;
  const keyPath = (sshPublicKey) => join(keys, `${createHash("sha256").update(keyContent(sshPublicKey)).digest("hex")}.pub`);

  function cachePublicKey(sshPublicKey) {
    const path = keyPath(sshPublicKey);
    ensureDirectory(root);
    ensureDirectory(keys);
    publishFile(path, keyContent(sshPublicKey), (temporary) => renameSync(temporary, path));
    return path;
  }

  /** The thread's record, or `null` when it has none that this version can read. */
  function read(threadId) {
    let text;
    try {
      ownMode(root);
      ownMode(threads);
      text = readFileSync(recordPath(threadId), "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    try {
      const record = JSON.parse(text);
      return record?.version === RECORD_VERSION ? record : null;
    } catch {
      return null;
    }
  }

  /** Writes a record. Without `replace`, an existing readable one wins, even when another writer published it a moment ago. */
  function publish(threadId, record, replace) {
    const path = recordPath(threadId);
    ensureDirectory(root);
    ensureDirectory(threads);
    publishFile(path, `${JSON.stringify(record, null, 2)}\n`, (temporary) => {
      if (!replace) {
        try {
          linkSync(temporary, path);
          return;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          // A damaged record binds nothing, so it must not block the first bind forever.
          if (read(threadId)) return;
        }
      }
      renameSync(temporary, path);
    });
  }

  return {
    /**
     * What the shim says about itself on this server: "missing", "installed", or "running" once T3 Code has used
     * it since. An Agent under another account or in a container sees neither the shim nor T3 Code's PATH, so
     * both leave files in a folder that the group may write. No identity is read from there.
     */
    shimState() {
      const helper = join(root, "helper");
      ensureDirectory(root);
      ensureDirectory(helper, groupReadable ? 0o770 : 0o700);
      if (!existsSync(join(helper, "installed"))) return "missing";
      return existsSync(join(helper, "running")) ? "running" : "installed";
    },

    /** Whether a record says what a new one for `identity` would. */
    holds(record, { sshPublicKey, ...publicFields }) {
      const { version, boundAt, sourceTarget, ...held } = record;
      return isDeepStrictEqual(held, { ...publicFields, ...(sshPublicKey ? { sshPublicKeyPath: keyPath(sshPublicKey) } : {}) });
    },

    read,

    /** Binds an identity to a thread. Without `replace`, a record that is there stays. */
    write(threadId, identity, { replace, sourceTarget }) {
      const { sshPublicKey, ...publicFields } = identity;
      const record = {
        version: RECORD_VERSION,
        ...publicFields,
        ...(sshPublicKey ? { sshPublicKeyPath: cachePublicKey(sshPublicKey) } : {}),
        boundAt: new Date().toISOString(),
        sourceTarget,
      };
      publish(threadId, record, replace);
    },

    /**
     * Gives a thread without a record that of the first of `parents` that has one, whole. Another program can write
     * a record for one thread alone, such as for an agent that commits as itself, and that one names no
     * `sourceTarget`. It is not taken over, and neither is one from further back.
     */
    takeOver(threadId, parents) {
      const record = parents.map(read).find(Boolean);
      if (record?.sourceTarget) publish(threadId, record, false);
    },
  };
}

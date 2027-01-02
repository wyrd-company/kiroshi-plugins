// Thread records on the server host. The `git` shim reads them on every commit and push, so each write
// appears whole or not at all, and the JSON keeps one member per line for the shim's parser.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const RECORD_VERSION = 2;
/** The version of a record that a Kynes token gave. A helper from before that cannot check the token, so it must not know it. */
const TOKEN_RECORD_VERSION = 3;
/** As in `shim/thread-file`. */
const MAX_PARENTS = 5;
/** A file name holds 255 bytes with its `.json`. The ID of a thread that an agent delegated can be longer. */
const NAME_MAX_BYTES = 250;

/** The file name for a thread ID, as `shim/thread-file` finds it. Throws for an ID that cannot name a file inside `threads/`. */
export function encodeThreadId(threadId) {
  if (threadId === "" || threadId === "." || threadId === ".." || threadId.includes("\0")) {
    throw new Error("The thread ID cannot name a thread record.");
  }
  const name = threadId.replaceAll("%", "%25").replaceAll("/", "%2F").replaceAll(":", "%3A");
  if (Buffer.byteLength(name) <= NAME_MAX_BYTES) return name;
  // No other name has a percent sign before an "s", so this one is for no other thread.
  return `%sha256-${createHash("sha256").update(threadId).digest("hex")}`;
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
  const tokenPath = (threadId) => join(root, "tokens", encodeThreadId(threadId));
  /** While a token counts, the record that the thread has without it: what a person chose, or what it took over. */
  const claimPath = (threadId) => join(root, "claims", `${encodeThreadId(threadId)}.json`);
  const peoplePath = join(root, "people.json");
  const waitingPath = (threadId) => join(root, "waiting", `${encodeThreadId(threadId)}.json`);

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
  function publishFile(path, content, publish, mode = fileMode) {
    const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, content, { flag: "wx", mode });
      chmodSync(temporary, mode);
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

  const isText = (value) => typeof value === "string" && value !== "";

  /** Whether the shim can use a record. One that it refuses gives a thread no identity. */
  const isWhole = (record) =>
    (record?.version === RECORD_VERSION || (record?.version === TOKEN_RECORD_VERSION && isText(record.operator) && (record.until === undefined || !Number.isNaN(Date.parse(record.until))))) &&
    isText(record.name) &&
    isText(record.defaultEmail) &&
    (record.sshPublicKeyPath === undefined || isText(record.sshPublicKeyPath)) &&
    (record.emailOverrides === undefined || (record.emailOverrides !== null && typeof record.emailOverrides === "object" && Object.values(record.emailOverrides).every(isText)));

  /** The text of a file in the store, or `null` when there is none. */
  function readText(path) {
    try {
      ownMode(root);
      ownMode(dirname(path));
      return readFileSync(path, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  /** What a file in the store holds, or `null` when there is none or it is damaged. */
  // A folder that this account cannot use is no answer, so that is no `null`.
  const readJson = (path) => parse(readText(path));

  /** The token that gave a thread its identity, or `null`. */
  const readToken = (threadId) => readText(tokenPath(threadId))?.trim() || null;

  /** Deletes the token of a thread because `token` has ended, unless the thread has a newer one by now. */
  function dropToken(threadId, token) {
    try {
      if (readText(tokenPath(threadId))?.trim() === token) rmSync(tokenPath(threadId), { force: true });
    } catch {
      // It has ended all the same, which is what the caller has to say. The next look tries again.
    }
  }

  /** An identity that a token gave ends with the token. The helper deletes one that was revoked, and this one that is over. */
  function hasEnded(threadId, { version, until }) {
    if (version !== TOKEN_RECORD_VERSION) return false;
    const token = readToken(threadId);
    if (!token) return true;
    const isOver = Date.parse(until) <= Date.now();
    if (isOver) dropToken(threadId, token);
    return isOver;
  }

  /**
   * The record of the identity that a thread has now, or `null` when it has none that this version can read or it has
   * ended. Once a token has ended, the record that the thread has without it comes back, and counts from then on.
   */
  function read(threadId, mayFallBack = true) {
    const text = readText(recordPath(threadId));
    const record = parse(text);
    if (!isWhole(record)) return null;
    if (!hasEnded(threadId, record)) return record;
    return mayFallBack ? fallBack(threadId, text) : null;
  }

  /** Puts the claim of a thread whose token has ended in the place of the record with the text `ended`. */
  function fallBack(threadId, ended) {
    if (readText(claimPath(threadId)) === null) return null;
    // A new token can have come meanwhile, and the claim waits for that one to end.
    if (readText(recordPath(threadId)) === ended) {
      try {
        renameSync(claimPath(threadId), recordPath(threadId));
      } catch (error) {
        // Another reader was faster.
        if (!isMissing(error)) throw error;
      }
    }
    return read(threadId, false);
  }

  /** What a thread whose identity came with a token has without it, or `null`. */
  function readClaim(threadId) {
    const claim = readJson(claimPath(threadId));
    return claim?.version === RECORD_VERSION && isWhole(claim) ? claim : null;
  }

  /** Keeps the text of a claim for a thread, or deletes its claim for `null`. */
  function keepClaim(threadId, text) {
    const path = claimPath(threadId);
    if (text === null) return rmSync(path, { force: true });
    ensureDirectory(root);
    ensureDirectory(dirname(path));
    publishFile(path, text, (temporary) => renameSync(temporary, path));
  }

  /** Whether a thread has a record, readable or not. */
  const hasRecord = (threadId) => existsSync(recordPath(threadId));

  /** Keeps what is known of a thread that has no identity yet: its parent, and what the person who opened it has to enter. */
  function wait(threadId, news) {
    const path = waitingPath(threadId);
    const known = readJson(path) ?? {};
    ensureDirectory(root);
    ensureDirectory(dirname(path));
    publishFile(path, `${JSON.stringify({ ...known, ...news }, null, 2)}\n`, (temporary) => renameSync(temporary, path));
  }

  /**
   * Writes a record, and says whether it did. `mayReplace` gets the text of one that is there at the last moment, which
   * another writer can have published a moment ago.
   */
  function publish(threadId, record, mayReplace) {
    const path = recordPath(threadId);
    ensureDirectory(root);
    ensureDirectory(threads);
    const isWritten = publishFile(path, `${JSON.stringify(record, null, 2)}\n`, (temporary) => {
      try {
        linkSync(temporary, path);
        return true;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      if (!mayReplace(readText(path))) return false;
      renameSync(temporary, path);
      return true;
    });
    if (isWritten) rmSync(waitingPath(threadId), { force: true });
    return isWritten;
  }

  /** A damaged record binds nothing, and neither does one that has ended, so it must not block a bind forever. */
  const isOpen = (threadId) => read(threadId) === null;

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

    /** Whether a record says what a new one for `identity` would, and its key is still there. */
    holds(record, { sshPublicKey, ...publicFields }) {
      const { version, boundAt, sourceTarget, operator, until, ...held } = record;
      if (held.sshPublicKeyPath && !existsSync(held.sshPublicKeyPath)) return false;
      return isDeepStrictEqual(held, { ...publicFields, ...(sshPublicKey ? { sshPublicKeyPath: keyPath(sshPublicKey) } : {}) });
    },

    read,

    /**
     * Binds an identity to a thread. Without `replace`, a record that is there stays, and its token with it. With
     * `replace`, a token that counts still comes first: the identity is the thread's claim, which comes back once the
     * token ends.
     */
    write(threadId, identity, { replace, sourceTarget }) {
      const { sshPublicKey, ...publicFields } = identity;
      const record = {
        version: RECORD_VERSION,
        ...publicFields,
        ...(sshPublicKey ? { sshPublicKeyPath: cachePublicKey(sshPublicKey) } : {}),
        boundAt: new Date().toISOString(),
        sourceTarget,
      };
      const text = `${JSON.stringify(record, null, 2)}\n`;
      if (read(threadId)?.version === TOKEN_RECORD_VERSION) {
        if (!replace) return;
        const held = readText(recordPath(threadId));
        keepClaim(threadId, text);
        // The token can have ended meanwhile, and the record that came back is another one.
        if (readText(recordPath(threadId)) === held) return;
      }
      if (publish(threadId, record, () => replace || isOpen(threadId))) {
        rmSync(tokenPath(threadId), { force: true });
        rmSync(claimPath(threadId), { force: true });
      }
    },

    readClaim,

    /** The text of a thread's record, by which `writeToken` sees whether it is still the same. */
    textOf: (threadId) => readText(recordPath(threadId)),

    readToken,

    dropToken,

    /**
     * Gives a thread the identity of an operator for as long as `token` counts, and says whether it did. It takes the
     * place of the record with the text `held` in one step, so the thread always has one of them, and of no other: a
     * person can have chosen one meanwhile. A record without a token becomes the thread's claim, which comes back once
     * the token ends. The token of another operator does not: the newest one counts. The token is for this account alone.
     */
    writeToken(threadId, token, person, operator, until, held = readText(recordPath(threadId))) {
      const path = tokenPath(threadId);
      const former = readText(path);
      const formerClaim = readText(claimPath(threadId));
      const keep = (text) => publishFile(path, text, (temporary) => renameSync(temporary, path), 0o600);
      const record = { version: TOKEN_RECORD_VERSION, ...person, operator, ...(until ? { until } : {}), boundAt: new Date().toISOString() };
      const heldRecord = parse(held);
      const claim = heldRecord?.version === TOKEN_RECORD_VERSION ? formerClaim : isWhole(heldRecord) ? held : null;
      ensureDirectory(root);
      ensureDirectory(dirname(path), 0o700);
      keep(`${token}\n`);
      let isWritten = false;
      try {
        keepClaim(threadId, claim);
        isWritten = publish(threadId, record, (text) => text === held);
      } finally {
        if (!isWritten) {
          // As it was before. Only a record from a token needs one.
          if (former !== null && readJson(recordPath(threadId))?.version === TOKEN_RECORD_VERSION) keep(former);
          else rmSync(path, { force: true });
          keepClaim(threadId, formerClaim);
        }
      }
      return isWritten;
    },

    /** The people that a token can name on this server, by their operator's handle, or `null` before anybody told it. */
    readPeople: () => readJson(peoplePath),

    /** Keeps `people`, with `null` for one who has not entered their details. Without any, nothing is kept. */
    writePeople(people) {
      if (Object.keys(people).length === 0) return rmSync(peoplePath, { force: true });
      const kept = Object.entries(people).map(([handle, identity]) => {
        const { sshPublicKey, ...publicFields } = identity ?? {};
        return [handle, identity && { ...publicFields, ...(sshPublicKey ? { sshPublicKeyPath: cachePublicKey(sshPublicKey) } : {}) }];
      });
      ensureDirectory(root);
      publishFile(peoplePath, JSON.stringify(Object.fromEntries(kept)), (temporary) => renameSync(temporary, peoplePath));
    },

    /**
     * Gives a thread without a record the one of its parent, whole, and of the parent's parent only when that one has
     * no record at all. Any record ends the search: one that is damaged or has ended, and one that names no
     * `sourceTarget`. Another program wrote that for one thread alone, such as for an agent that commits as itself.
     * A Kynes token counts for its holder alone, so a parent with a token passes on its claim, or nothing.
     * `shim/thread-file` keeps to the same rule.
     */
    takeOver(threadId, parentId) {
      if (parentId) wait(threadId, { parent: parentId });
      for (let id = parentId, step = 0; id && step < MAX_PARENTS; step += 1) {
        if (hasRecord(id)) {
          const present = read(id);
          const record = present?.version === TOKEN_RECORD_VERSION ? readClaim(id) : present;
          if (record?.sourceTarget) publish(threadId, record, () => isOpen(threadId));
          return;
        }
        id = readJson(waitingPath(id))?.parent;
      }
    },

    /** Whether a thread has or had an identity. One that ended is no reason to look at where the thread came from. */
    isKnown: hasRecord,

    wait,
  };
}

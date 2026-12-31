// Asks the command `kynes` whether a token counts for a thread. Registering and the check before each command of Git
// go by this one answer: https://github.com/wyrd-company/kynes/blob/main/docs/specifications/token.schema.json
import { spawnSync } from "node:child_process";

const LIMIT_MS = 10_000;

/** The owner's setting, for the sentences that send somebody there. */
export const LIST = "“People that a Kynes token can name”, in the settings of Git Identity on the Kiroshi Controller";

/** Why nobody can tell whether a token counts. That says nothing about the token, so nothing changes. */
const PROBLEMS = {
  missing: "the command `kynes`, which checks the token, is not on the PATH of this server.",
  setup: "Kynes is not set up right on this server, so the token could not be checked. This says more: kynes config validate --mode client",
  silent: "Kynes did not answer, so the token could not be checked. Try again in a moment.",
  odd: "Kynes gave an answer that does not say whether the token counts, so it could not be checked. Its version may not fit this one of Git Identity.",
};

const REASONS = {
  expired: "It has expired.",
  revoked: "Its operator revoked it.",
  "not-holder": "It was given to another thread, and a token counts for its holder alone.",
  "unknown-operator": "Kynes does not know the operator who signed it.",
  malformed: "It is not a whole Kynes token. It may have been cut short.",
};

const isText = (value) => typeof value === "string" && value !== "";
const areAll = (list, ...keys) => Array.isArray(list) && list.every((each) => keys.every((key) => isText(each?.[key])));
const isEnd = (value) => value === null || (isText(value) && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/iu.test(value) && !Number.isNaN(Date.parse(value)));

/** Whether Kynes says that a token is good, and has looked at everything. */
const isGood = (said) =>
  said?.valid === true && said["holder-checked"] === true && said["revocation-checked"] === true && isText(said.operator) && areAll(said.grants, "name", "value") && areAll(said.directives, "text", "by") && isEnd(said.expires);

const refusal = (reason) => ({ reason, why: REASONS[reason] ?? `Kynes says: ${reason}.` });

/**
 * Returns `{ operator, until, directives }` for a token with which `threadId` works for the operator who signed it,
 * `{ reason, why }` for one that does not count, and `{ problem }` when nobody can tell.
 */
export function askKynes(token, threadId) {
  const { error, status, stdout } = spawnSync("kynes", ["verify", "--no-offline", "--json", "--as", `t3-thread:${threadId}`], {
    env: { ...process.env, KYNES_TOKEN: token },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: LIMIT_MS,
    // One that hangs may not listen to anything else.
    killSignal: "SIGKILL",
  });
  if (error?.code === "ENOENT") return { problem: PROBLEMS.missing };
  if (error?.code === "ETIMEDOUT" || status === 3) return { problem: PROBLEMS.silent };
  if (status === 2) return { problem: PROBLEMS.setup };
  let said = null;
  try {
    said = JSON.parse(stdout);
  } catch {
    // An answer that was cut short is as good as none.
  }
  if (status === 1 && said?.valid === false && isText(said.reason)) return refusal(said.reason);
  if (status !== 0 || !isGood(said)) return { problem: PROBLEMS.odd };
  const { operator, grants, directives, expires } = said;
  if (Date.parse(expires) <= Date.now()) return refusal("expired");
  // Only an operator can say that somebody works for them.
  if (!grants.some(({ name, value }) => name === "operator" && value === operator)) {
    return { reason: "no-grant", why: `It does not hold the grant operator=${operator}, so it does not let you work as ${operator}.` };
  }
  return { operator, until: expires, directives };
}

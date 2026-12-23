// The identity catalog, read only on the Controller: OpenBao or Vault when the service configures a
// path, otherwise the `identities` setting.
import { execFileSync } from "node:child_process";

import { PluginError } from "./errors.mjs";
import { IDENTITY_ID_PATTERN, normalizeIdentity } from "./identity.mjs";

const CLI_TIMEOUT_MS = 10_000;
const NOT_FOUND = Symbol("not found");

const unavailable = (message) => new PluginError("catalog_unavailable", message);
const notFound = () => new PluginError("identity_not_found", "That Git identity is not in the catalog. Choose another one in Settings → Plugins.");

function readBao(env, subcommand, path) {
  const cli = env.KIROSHI_GIT_IDENTITY_BAO_CLI || "bao";
  const mount = env.KIROSHI_GIT_IDENTITY_BAO_MOUNT || "secret";
  let stdout;
  try {
    stdout = execFileSync(cli, ["kv", subcommand, `-mount=${mount}`, "-format=json", path], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: CLI_TIMEOUT_MS,
    });
  } catch (error) {
    if (error.status === 2 && (error.stdout?.trim() === "{}" || /No value found/u.test(error.stderr ?? ""))) return NOT_FOUND;
    if (error.code === "ENOENT") throw unavailable("The Controller cannot find its OpenBao or Vault command. Ask the service owner to check KIROSHI_GIT_IDENTITY_BAO_CLI.");
    if (error.code === "ETIMEDOUT") throw unavailable("The identity catalog did not answer in time. Try again.");
    throw unavailable("The Controller could not read the identity catalog. Ask the service owner to check its OpenBao or Vault address and access.");
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw unavailable("The identity catalog gave an answer the Controller could not read.");
  }
}

function readBaoSecret(env, prefix, id) {
  const secret = readBao(env, "get", `${prefix}/${id}`);
  // A deleted version still answers, with no data.
  const data = secret === NOT_FOUND ? null : secret?.data?.data;
  return data ? { ...data, id } : null;
}

function* readConfiguredIdentities() {
  const outcome = yield { operation: "config.read", input: {} };
  if (outcome.error) throw unavailable("Your Kiroshi settings could not be read. Try again.");
  const { identities } = outcome.result.settings;
  return Array.isArray(identities) ? identities : [];
}

const baoPrefix = (env) => (env.KIROSHI_GIT_IDENTITY_BAO_PATH ?? "").replace(/^\/+|\/+$/gu, "");

/** Every well-formed identity in the catalog. */
export function* listIdentities(env) {
  const prefix = baoPrefix(env);
  let records;
  if (prefix) {
    const keys = readBao(env, "list", prefix);
    if (keys !== NOT_FOUND && !Array.isArray(keys)) throw unavailable("The identity catalog gave an answer the Controller could not read.");
    const ids = keys === NOT_FOUND ? [] : keys.filter((key) => IDENTITY_ID_PATTERN.test(key));
    records = ids.map((id) => readBaoSecret(env, prefix, id));
  } else {
    records = yield* readConfiguredIdentities();
  }
  return { source: prefix ? "openbao" : "config", identities: records.map(normalizeIdentity).filter(Boolean) };
}

/** One identity by ID. */
export function* resolveIdentity(env, id) {
  // Checked before the ID becomes part of a secret path.
  if (!IDENTITY_ID_PATTERN.test(id)) throw new PluginError("invalid_identity_id", "That is not a valid Git identity ID.");
  const prefix = baoPrefix(env);
  const record = prefix ? readBaoSecret(env, prefix, id) : (yield* readConfiguredIdentities()).find((entry) => entry?.id === id);
  if (!record) throw notFound();
  const identity = normalizeIdentity(record);
  if (!identity) throw unavailable(`The catalog entry for ${id} is incomplete or malformed. Ask whoever maintains it to correct its name, email, or key.`);
  return { identity };
}

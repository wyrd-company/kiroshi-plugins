// The identity catalog, read only on the Controller: OpenBao or Vault when the service configures a
// path, otherwise the `identities` setting.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PluginError } from "./errors.mjs";
import { IDENTITY_ID_PATTERN, normalizeIdentity } from "./identity.mjs";

const BAO_CLIENT = fileURLToPath(new URL("./bao-client.mjs", import.meta.url));
const BAO_TIMEOUT_MS = 10_000;

const unavailable = (message) => new PluginError("catalog_unavailable", message);
const notFound = () => new PluginError("identity_not_found", "That Git identity is not in the catalog. Choose another one in Settings → Plugins.");

const firstSet = (env, ...names) => names.map((name) => env[name]).find(Boolean);

function readBaoFile(path, what) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    throw unavailable(`The Controller cannot read its OpenBao ${what} file. Ask the service owner to check it.`);
  }
}

/** The connection, from the variables that Kiroshi's own OpenBao connection uses, in the same order. */
function baoConnection(env) {
  const address = firstSet(env, "KIROSHI_VAULT_ADDRESS", "BAO_ADDR", "VAULT_ADDR");
  if (!address) throw unavailable("The Controller has no OpenBao address. Ask the service owner to set BAO_ADDR for it.");
  if (!/^(?:https?:\/\/[^/]|unix:\/\/\/)/u.test(address) || (!address.startsWith("unix:") && !URL.canParse(address))) {
    throw unavailable("The Controller's OpenBao address is not valid. Ask the service owner to use https://, http:// or unix:///path/to/socket.");
  }
  const tokenFile = env.KIROSHI_VAULT_AUTH_TOKEN_FILE;
  const caFile = address.startsWith("https:") && firstSet(env, "KIROSHI_VAULT_CA_CERT", "BAO_CACERT", "VAULT_CACERT");
  return {
    address,
    token: firstSet(env, "KIROSHI_VAULT_AUTH_TOKEN", "BAO_TOKEN", "VAULT_TOKEN") ?? (tokenFile && readBaoFile(tokenFile, "token")),
    namespace: firstSet(env, "KIROSHI_VAULT_NAMESPACE", "BAO_NAMESPACE", "VAULT_NAMESPACE"),
    ca: caFile ? readBaoFile(caFile, "CA certificate") : undefined,
  };
}

const encodePath = (path) => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/** The `data` that OpenBao answers for each path under the mount, or `null` where it holds nothing. */
function readBao(env, paths) {
  const mount = encodePath(firstSet(env, "KIROSHI_GIT_IDENTITY_BAO_MOUNT", "KIROSHI_VAULT_MOUNT") ?? "secret");
  const input = JSON.stringify({ ...baoConnection(env), paths: paths.map((path) => `${mount}/${path}`) });
  const { stdout, error } = spawnSync(process.execPath, [BAO_CLIENT], { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"], timeout: BAO_TIMEOUT_MS, maxBuffer: Infinity });
  if (error?.code === "ETIMEDOUT") throw unavailable("OpenBao did not answer in time. Try again.");
  let answer;
  try {
    answer = JSON.parse(stdout);
  } catch {
    throw unavailable("The Controller could not start its OpenBao request. Try again.");
  }
  if (answer.failure) throw unavailable(`The Controller could not connect to OpenBao (${answer.failure}). Ask the service owner to check its address and certificate.`);
  return answer.responses.map(readBaoResponse);
}

function readBaoResponse({ status, body }) {
  let content;
  try {
    content = JSON.parse(body);
  } catch {
    throw unavailable(`OpenBao gave an answer the Controller could not read (HTTP ${status}).`);
  }
  if (status === 200) return content.data;
  // A path that holds nothing has no errors to report. A mount that does not exist has.
  if (status === 404 && !content.errors?.length) return null;
  if (status === 404) throw unavailable("OpenBao has no such mount. Ask the service owner to check KIROSHI_GIT_IDENTITY_BAO_MOUNT.");
  if (status === 403) throw unavailable("OpenBao refused the Controller's request. Ask the service owner to check its token, and that the token may list and read the identities.");
  throw unavailable(`OpenBao could not answer (HTTP ${status}). Try again.`);
}

function readBaoSecrets(env, prefix, ids) {
  const answers = readBao(env, ids.map((id) => `data/${encodePath(prefix)}/${id}`));
  return answers.map((secret, index) => (secret?.data ? { ...secret.data, id: ids[index] } : null));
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
    const [listing] = readBao(env, [`metadata/${encodePath(prefix)}?list=true`]);
    const ids = (listing?.keys ?? []).filter((key) => IDENTITY_ID_PATTERN.test(key));
    records = readBaoSecrets(env, prefix, ids);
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
  const record = prefix ? readBaoSecrets(env, prefix, [id])[0] : (yield* readConfiguredIdentities()).find((entry) => entry?.id === id);
  if (!record) throw notFound();
  const identity = normalizeIdentity(record);
  if (!identity) throw unavailable(`The catalog entry for ${id} is incomplete or malformed. Ask whoever maintains it to correct its name, email, or key.`);
  return { identity };
}

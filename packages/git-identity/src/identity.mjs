// The identity record both sides share: what the catalog may hold and what a thread record is built from.
// The `git` shim parses thread records line by line, so a value that needed a JSON escape other than
// `\"` and `\\` would break it. Refusing control characters here is what makes that parser safe.

export const IDENTITY_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const EMAIL_PATTERN = /^[^\s\p{Cc}<>@"\\]+@[^\s\p{Cc}<>@"\\]+$/u;
const OVERRIDE_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;
const SSH_PUBLIC_KEY_PATTERN = /^(?:ssh|ecdsa|sk)-[A-Za-z0-9@.-]+ [A-Za-z0-9+/]+={0,3}(?: [^\p{Cc}]*)?$/u;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isUnset = (value) => value === undefined || value === null || value === "";
const isEmail = (value) => typeof value === "string" && value.length <= 254 && EMAIL_PATTERN.test(value);

/** Returns the record with only its known members, or `null` when it is malformed. */
export function normalizeIdentity(value) {
  if (!isObject(value)) return null;
  const { id, defaultEmail, emailOverrides, sshPublicKey } = value;
  if (typeof id !== "string" || !IDENTITY_ID_PATTERN.test(id)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (name === "" || name.length > 200 || /\p{Cc}/u.test(name) || !name.isWellFormed()) return null;
  if (!isEmail(defaultEmail)) return null;

  const identity = { id, name, defaultEmail };
  if (!isUnset(emailOverrides)) {
    if (!isObject(emailOverrides)) return null;
    const overrides = Object.entries(emailOverrides).map(([key, email]) => [key.toLowerCase(), email]);
    if (!overrides.every(([key, email]) => OVERRIDE_KEY_PATTERN.test(key) && isEmail(email))) return null;
    if (overrides.length > 0) identity.emailOverrides = Object.fromEntries(overrides);
  }
  if (!isUnset(sshPublicKey)) {
    if (typeof sshPublicKey !== "string" || !SSH_PUBLIC_KEY_PATTERN.test(sshPublicKey.trim())) return null;
    identity.sshPublicKey = sshPublicKey.trim();
  }
  return identity;
}

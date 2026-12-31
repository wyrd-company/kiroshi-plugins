// `kiroshi-git-identity register`: gives the thread that it runs in the Git identity of the operator who signed its
// Kynes token, for as long as the token counts. The thread is the one that T3 Code names in the environment, and
// Kynes checks that the token was given to that one.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { createThreadStore } from "../src/thread-store.mjs";

const KYNES_LIMIT_MS = 15_000;
const LIST = "“People that a Kynes token can name”, in the settings of Git Identity on the Kiroshi Controller";

function stop(...lines) {
  console.error(lines.map((line, index) => (index === 0 ? `kiroshi-git-identity: ${line}` : `  ${line}`)).join("\n"));
  process.exit(1);
}

const WHY = {
  expired: "It has expired.",
  revoked: "Its operator revoked it.",
  "not-holder": "It was given to another thread, and a token counts for its holder alone.",
  "unknown-operator": "Kynes does not know the operator who signed it.",
  malformed: "It is not a whole Kynes token. It may have been cut short.",
};

function readToken([option, path, ...rest]) {
  if (option === undefined) return (process.env.KYNES_TOKEN ?? "").trim();
  if (option !== "--token-file" || !path || rest.length > 0) stop("give the token in KYNES_TOKEN or with --token-file <path>. An argument would show it to every program on this server.");
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    return stop(`${path} cannot be read (${error.code}).`);
  }
}

/** What Kynes says of the token for this thread. */
function verify(token, threadId) {
  const { error, status, stdout, stderr } = spawnSync("kynes", ["verify", "--no-offline", "--json", "--as", `t3-thread:${threadId}`], {
    env: { ...process.env, KYNES_TOKEN: token },
    encoding: "utf8",
    timeout: KYNES_LIMIT_MS,
  });
  if (error?.code === "ENOENT") stop("the command `kynes` is not on the PATH of this server, so nobody can check the token. Nothing was changed.");
  if (error || status === 3) stop("Kynes did not answer, so nobody can tell whether the token counts. Nothing was changed. Try again in a moment.");
  if (status === 2) stop(`Kynes is not set up right on this server: ${stderr.trim()}`, "Nothing was changed.");
  return JSON.parse(stdout);
}

const threadId = process.env.T3CODE_THREAD_ID;
if (!threadId) stop("run this inside a T3 Code thread. T3CODE_THREAD_ID is not set.");
const token = readToken(process.argv.slice(2));
if (!token) stop("put the Kynes token in KYNES_TOKEN, or name its file with --token-file <path>.");

const said = verify(token, threadId);
const ask = "Ask whoever gave you the token for one that is right, and run this again. Nothing was changed.";
if (!said.valid) stop(`the token does not count. ${WHY[said.reason] ?? `Kynes says: ${said.reason}.`}`, ask);
if (!said["holder-checked"] || !said["revocation-checked"]) stop("Kynes did not check whether the token is yours and still counts.", ask);
const { operator, expires } = said;
// Only an operator can say that somebody works for them.
if (!said.grants.some(({ name, value }) => name === "operator" && value === operator)) stop(`the token does not hold the grant operator=${operator}, so it does not let you work as ${operator}.`, ask);

try {
  const store = createThreadStore(process.env);
  const people = store.readPeople();
  if (people === null) {
    stop(`Git Identity has not told this server yet whom a token can name. A service owner sets that under ${LIST}.`, "This server hears of it when somebody opens a thread here or a new one starts. Nothing was changed.");
  }
  if (!Object.hasOwn(people, operator)) {
    stop(`the operator ${operator} is not on the list ${LIST}.`, `A service owner can add ${operator} there, with the email that they sign in with. Nothing was changed.`);
  }
  const person = people[operator];
  if (person === null) {
    stop(
      `Git Identity does not know the details of ${operator} yet.`,
      `${operator} has to enter them in T3 Code, in Settings → Plugins → Git Identity, and open a thread on this server once.`,
      `If that is done, Kiroshi may not know the email that ${operator} signs in with: ${operator} signs out of Kiroshi and in again once, then opens a thread.`,
      "If that does not help, it is not the email on the list, or two accounts share it, and a service owner has to look. Nothing was changed.",
    );
  }

  const present = store.read(threadId);
  // Another program can let an agent commit as its own bot, which nobody chose in Kiroshi. The operator's token says more.
  const isBots = present?.version === 2 && present.name.endsWith("[bot]") && present.sourceTarget === undefined;
  if (present && !isBots && present.operator !== operator) {
    const isTheirs = present.name === person.name && present.defaultEmail === person.defaultEmail;
    if (present.operator || !isTheirs) stop(`this thread commits as ${present.name}, and a token does not replace that.`, `If it should be ${person.name}, ask the user to choose “Use my identity” in the thread details in T3 Code.`);
    console.log(`This thread already commits as ${present.name}, so it needs no token.`);
    process.exit();
  }
  store.writeToken(threadId, token, person, operator, expires);
  const end = expires ? ` until ${expires}, or until ${operator} revokes the token` : `, until ${operator} revokes the token`;
  console.log(`This thread now commits and pushes as ${person.name} <${person.defaultEmail}>${end}.`);
  if (said.directives.length > 0) {
    console.log("The token binds you to these rules:");
    for (const { text, by } of said.directives) console.log(`- ${text} (${by})`);
  }
} catch (error) {
  stop(`this account cannot use Git Identity's folder on this server (${error.code ?? error.message}).`, "It works when the Kiroshi Agent and the threads share one account. Nothing was changed.");
}

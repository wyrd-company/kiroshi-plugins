// `kiroshi-git-identity register`: gives the thread that it runs in the Git identity of the operator who signed its
// Kynes token, for as long as the token counts. The thread is the one that T3 Code names in the environment, and
// Kynes checks that the token was given to that one.
import { readFileSync } from "node:fs";

import { createThreadStore } from "../src/thread-store.mjs";
import { askKynes, LIST } from "./kynes.mjs";

function stop(...lines) {
  console.error(lines.map((line, index) => (index === 0 ? `kiroshi-git-identity: ${line}` : `  ${line}`)).join("\n"));
  process.exit(1);
}

function readToken([option, path, ...rest]) {
  if (option === undefined) return (process.env.KYNES_TOKEN ?? "").trim();
  if (option !== "--token-file" || !path || rest.length > 0) stop("give the token in KYNES_TOKEN or with --token-file <path>. An argument would show it to every program on this server.");
  try {
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    // Whoever gives the token itself here would find it in the message.
    return stop(`the file that --token-file names cannot be read (${error.code}).`);
  }
}

const threadId = process.env.T3CODE_THREAD_ID;
if (!threadId) stop("run this inside a T3 Code thread. T3CODE_THREAD_ID is not set.");
const token = readToken(process.argv.slice(2));
if (!token) stop("put the Kynes token in KYNES_TOKEN, or name its file with --token-file <path>.");

const { problem, why, operator, until, directives } = askKynes(token, threadId);
if (problem) stop(problem, "Nothing was changed.");
if (why) stop(`the token does not count. ${why}`, "Ask whoever gave you the token for one that is right, and run this again. Nothing was changed.");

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
      `If that does not help, it is not the email on the list, two accounts share it, or the list has ${operator} twice, and a service owner has to look. Nothing was changed.`,
    );
  }

  // A token comes before what somebody chose for the thread, and before what it took over, whichever came first. That
  // waits as the thread's claim until the token ends. Kynes checked that this token is for this thread, so it also
  // takes the place of another operator's: the newest one counts. Reading first brings back a claim whose token ended.
  const present = store.read(threadId);
  const held = store.textOf(threadId);
  if (!store.writeToken(threadId, token, person, operator, until, held)) stop("this thread got another identity at this moment.", "Run this again. Nothing was changed.");
  const end = until ? ` until ${until}, or until ${operator} revokes the token` : `, until ${operator} revokes the token`;
  console.log(`This thread now commits and pushes as ${person.name} <${person.defaultEmail}>${end}.`);
  if (present?.operator && present.operator !== operator) console.log(`The token of ${present.operator} does not count for this thread any more.`);
  const after = store.readClaim(threadId);
  console.log(after ? `After that, it commits as ${after.name} <${after.defaultEmail}>, whom T3 Code gave this thread.` : "After that, it has no Git identity until somebody opens it in T3 Code.");
  if (directives.length > 0) {
    console.log("The token binds you to these rules:");
    for (const { text, by } of directives) console.log(`- ${text} (${by})`);
  }
} catch (error) {
  stop(`this account cannot use Git Identity's folder on this server (${error.code ?? error.message}).`, "It works when the Kiroshi Agent and the threads share one account. Nothing was changed.");
}

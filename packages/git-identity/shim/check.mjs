// `shim/git` runs this before each command that needs an identity, in a thread whose identity came with a Kynes token.
// It ends with 0 when the token still counts, and otherwise says why not and what to do.
import { createThreadStore } from "../src/thread-store.mjs";
import { askKynes, LIST } from "./kynes.mjs";

const [, , name] = process.argv;
const threadId = process.env.T3CODE_THREAD_ID;

function stop(...lines) {
  for (const line of lines) console.error(`git: ${line}`);
  process.exit(1);
}

const again = `Ask whoever gave you the token for a new one and run: kiroshi-git-identity register. Or ask ${name} to open this thread in T3 Code, or to send a message in it.`;

try {
  const store = createThreadStore(process.env);

  /** Stops the command that came too late for the token. The identity that the thread has without it counts from the next one. */
  const ended = (because) => {
    const claim = store.read(threadId);
    if (claim && claim.version !== 3) {
      stop(`the Kynes token that let this thread commit as ${name} ${because}`, `From the next command on, this thread commits as ${claim.name} <${claim.defaultEmail}>, whom T3 Code gave it. Run the command again to commit as them. ${again}`);
    }
    stop(`the Kynes token that let this thread commit as ${name} ${because}`, again);
  };

  // Reading the record brings back the claim of a token that has ended.
  const record = store.read(threadId);
  if (record?.version !== 3) ended("has ended.");
  const { operator } = record;
  const token = store.readToken(threadId);

  // An owner can have changed the list since.
  const people = store.readPeople() ?? {};
  const person = Object.hasOwn(people, operator) ? people[operator] : null;
  if (!person) stop(`this thread may not commit as ${name} any more. The operator ${operator} is not on the list ${LIST}, or has not entered everything.`, "Ask a service owner.");
  if (person.name !== record.name || person.defaultEmail !== record.defaultEmail) {
    stop(`this thread commits as ${name}, and the operator ${operator} has other details now. To use those, run this again with your token: kiroshi-git-identity register`);
  }

  // Without an answer from Kynes, the thread commits as nobody else either.
  const answer = askKynes(token, threadId);
  if (answer.problem) stop(`this thread commits as ${name} with a Kynes token. ${answer.problem}`);
  const why = answer.why ?? (answer.operator === operator ? null : `${answer.operator} signed it, and not ${operator}.`);
  if (why) {
    // These two are for good, so the thread goes back to its claim, or to whoever opens it next.
    if (["expired", "revoked"].includes(answer.reason)) {
      store.dropToken(threadId, token);
      ended(`does not count any more. ${why}`);
    }
    stop(`the Kynes token that let this thread commit as ${name} does not count any more. ${why}`, again);
  }
} catch (error) {
  stop(`this account cannot use Git Identity's folder on this server (${error.code ?? error.message}), so it cannot tell whether this thread may commit as ${name}.`);
}

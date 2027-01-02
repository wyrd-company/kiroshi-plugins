// Kiroshi frontend contract 1.4. Kiroshi loads this file alone into T3 Code, so it imports nothing.
//
// All places show one answer per thread: whose name its commits carry, and whether that is the person's own.
// The row in the thread details and the name below the message box show it, a thread's menu can change it,
// and a field filters and groups the thread list by it. The message check shows nothing. It is the one part
// that runs for every thread that is opened, so it gives a thread its identity, at the latest before a
// message leaves. People enter their details in the form that Kiroshi draws from the manifest.

const PLUGIN_ID = "wyrd.git-identity";
const CALL_MS = 10_000;
const HALF_A_YEAR_MS = 182 * 24 * 3_600_000;
/** Kiroshi takes 64 KB in one request, and a thread's ID can be long. */
const IDS_PER_CALL_BYTES = 32 * 1024;
const FIELD_TEXT_MAX_LENGTH = 200;

// Lucide's icons, which are T3 Code's too: https://lucide.dev (ISC).
const icon = (shape) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
const COMMIT = icon('<circle cx="12" cy="12" r="3"/><path d="M3 12h6"/><path d="M15 12h6"/>');
const USE_MINE = icon('<path d="m16 11 2 2 4-4"/><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/>');
const AGAIN = icon('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>');

const settingsOf = (host) => host.getSettings()?.effective ?? {};
/**
 * What the person has entered, as the server summarizes it, or `null` while a commit would lack something. Only the
 * server knows whether the owner lets people go on without a key.
 */
function mineOf(host) {
  const { name, defaultEmail, sshPublicKey } = settingsOf(host);
  const hasSshKey = Boolean(sshPublicKey?.trim());
  return name && defaultEmail && (hasSshKey || windowOf(host)?.missing?.length === 0) ? { name, defaultEmail, hasSshKey } : null;
}
const bindsByItself = (host) => host.getSettings() !== null && settingsOf(host).autoApplyMode !== "manual";

// --- What this window knows of each thread --------------------------------------------------------------

/** Another sign-in has another signal, and so starts with nothing. */
const signIns = new WeakMap();
/** The sign-in of now, for a thread's menu, to which Kiroshi gives no signal. */
let present = null;
const keyOf = ({ environmentId, threadId }) => JSON.stringify([environmentId, threadId]);

/** What a window knows in the sign-in of `signInSignal`, or `null` in one that has ended or that nobody has told of. */
function windowOf({ signInSignal = present }) {
  if (!signInSignal || (signInSignal === present && present.aborted)) return null;
  // The answer to somebody who has signed out can come late.
  if (!signInSignal.aborted) present = signInSignal;
  if (!signIns.has(signInSignal)) signIns.set(signInSignal, { threads: new Map(), fields: new Set(), missing: null });
  return signIns.get(signInSignal);
}

function knownOf(host, thread) {
  const { threads, fields } = windowOf(host);
  const key = keyOf(thread);
  if (!threads.has(key)) threads.set(key, { thread, fields, answer: null, failure: null, isBusy: false, views: new Set(), refresh: null, last: Promise.resolve() });
  return threads.get(key);
}

const call = async ({ host, signal }, { thread }, name, input = {}) =>
  (await host.callOperation(`${PLUGIN_ID}/v1/${name}`, { target: { kind: "server", environmentId: thread.environmentId }, thread, input, signal, deadlineMs: CALL_MS })).result;

/** Requests about a thread run one after the other, so an answer is never older than the one before it. */
function enqueue(known, work) {
  const run = known.last.then(work);
  known.last = run.catch(() => {});
  return run;
}

function draw(known) {
  for (const view of [...known.views]) view.draw?.();
}

function take(known, host, answer) {
  Object.assign(known, { answer, failure: null });
  const here = windowOf(host);
  if (here) here.missing = answer.missing;
  watchEnd(known);
  draw(known);
  for (const field of [...known.fields]) field(known.thread, answer.identity);
}

/** The longest wait that a timer holds. One that fires early reads the thread, and the answer sets the next. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/** Reads a thread again by itself when the token that gave its identity ends, so every place shows what comes after. */
function watchEnd(known) {
  clearTimeout(known.end);
  const until = Date.parse(known.answer?.identity?.token?.until ?? "");
  if (Number.isNaN(until)) return;
  known.end = setTimeout(() => void refresh(known), Math.min(Math.max(until - Date.now(), 0) + 1_000, TIMER_MAX_MS));
  // A browser gives a number. Node.js, which runs the tests, would wait for the timer otherwise.
  known.end?.unref?.();
}

function fail(known, title, error, retry) {
  // What Kiroshi says of it is for whoever looks into it, and not for the person.
  console.warn(`Git Identity: ${title}.`, error.code, error.reason ?? "", error.message);
  known.failure = { title, reason: describe(error), retry };
  draw(known);
}

function describe({ code, reason }) {
  if (reason === "incompatible") return "The Kiroshi Agent on this server is too old for Git Identity. A service owner has to update it.";
  if (reason === "no_pairing") return "Kiroshi is not connected to this server for you. The page of Git Identity in Settings → Plugins says why.";
  if (code === `${PLUGIN_ID}/server_unavailable`) return "T3 Code on this server is busy or away. Try again in a moment.";
  if (code === `${PLUGIN_ID}/settings_unavailable`) return "Your name and email could not be read. Try again.";
  if (code === `${PLUGIN_ID}/folder_unavailable`) return "Git Identity cannot use its folder on this server. Tell whoever runs the server.";
  if (["unavailable", "timeout", "interrupted"].includes(code)) return "The server did not answer. Try again. If that does not help, tell whoever runs it that its Kiroshi Agent is away.";
  return "Something went wrong in Kiroshi. Try again. If that does not help, tell a service owner.";
}

/** Reads a thread's identity, and gives it the person's when it has none and they let it. */
function refresh(known) {
  known.refresh ??= enqueue(known, async () => {
    // Whoever asks from here on wants a newer answer.
    known.refresh = null;
    for (const view of known.views) {
      if (!view.isStarted || view.signal.aborted) continue;
      const binds = bindsByItself(view.host);
      try {
        return take(known, view.host, await call(view, known, binds ? "bind-thread-identity" : "get-thread-identity"));
      } catch (error) {
        // The view that asked is gone, so another one asks.
        if (view.signal.aborted) continue;
        // A thread keeps the identity that it has, whether or not the server answers.
        if (!known.answer?.identity) fail(known, binds ? "Git identity not saved" : "Git identity not loaded", error, () => press(known, () => refresh(known)));
        return;
      }
    }
  });
  return known.refresh;
}

/** Does what the person pressed, once, and shows that it is under way. */
async function press(known, work) {
  if (known.isBusy) return;
  known.isBusy = true;
  draw(known);
  try {
    await work();
  } finally {
    known.isBusy = false;
    draw(known);
  }
}

/** Gives a thread the person's identity, whatever it has. With a token that counts, theirs comes after the token. */
const switchToMine = (known, { host, signal }) =>
  press(known, async () => {
    try {
      const answer = await enqueue(known, () => call({ host, signal }, known, "bind-thread-identity", { replace: true }));
      // The name stays the token's, so the row opens to say what the press did.
      known.reveal = Boolean(answer.afterToken);
      take(known, host, answer);
    } catch (error) {
      if (!signal.aborted) fail(known, "Git identity not saved", error, (view) => switchToMine(known, view));
    }
  });

/** Whether the person can make the thread theirs: now, or after the token that counts, unless it is their own token. */
const canSwitch = ({ answer }) => answer?.missing.length === 0 && !answer.isMine && !answer.afterToken?.isMine;
const switchTitle = ({ answer }, words = "identity") => (answer?.afterToken ? `Use my ${words} after the token` : `Use my ${words}`);

/** When the identity ends that a token gave, in words that follow a name. */
function untilOf({ until }) {
  if (!until) return "until it is revoked";
  // The year or the time, whichever tells more, so that it fits on one line.
  const isFar = Date.parse(until) - Date.now() > HALF_A_YEAR_MS;
  return `until ${new Date(until).toLocaleString(undefined, { month: "short", day: "numeric", ...(isFar ? { year: "numeric" } : { hour: "numeric", minute: "2-digit" }) })}`;
}

/** Who a thread commits as once its token ends. */
const afterOf = (afterToken) => (afterToken?.identity ? (afterToken.isMine ? "you" : afterToken.identity.name) : "whoever opens it next");
const capital = (text) => `${text[0].toUpperCase()}${text.slice(1)}`;

/** Follows the thread of a place until the place ends, and calls `drawn` whenever there is something new to show. */
function follow({ scope, host, signal }, drawn) {
  let view = null;
  function update({ thread, isServerThread }) {
    const known = knownOf(host, thread);
    if (view?.known === known && view.isStarted === isServerThread) return;
    view?.known.views.delete(view);
    view = { known, host, signal, isStarted: isServerThread, draw: drawn };
    known.views.add(view);
    drawn?.();
    if (isServerThread) void refresh(known);
  }
  const again = () => {
    drawn?.();
    if (view.isStarted) void refresh(view.known);
  };
  host.onSettingsChange(again);
  host.onActiveTargetsChange(again);
  signal.addEventListener("abort", () => view.known.views.delete(view), { once: true });
  update(scope);
  return { update, get known() { return view.known; }, get isStarted() { return view.isStarted; } };
}

/** The identity to show: the thread's, or for one that has not begun the one that it will get. */
const shownIdentity = ({ known, isStarted }, host) => known.answer?.identity ?? (!isStarted && bindsByItself(host) ? mineOf(host) : null);

// --- The places -----------------------------------------------------------------------------------------

/** What a person still has to enter, on the row and in its tooltip. */
function lacking(missing) {
  const NAMES = { name: "your name", defaultEmail: "your email", sshPublicKey: "your SSH public key" };
  const LABELS = { name: "Git name missing", defaultEmail: "Git email missing", sshPublicKey: "SSH key missing" };
  const words = new Intl.ListFormat("en").format(missing.map((key) => NAMES[key]));
  return { label: missing.length === 1 ? LABELS[missing[0]] : "Git identity not entered", words };
}

function mountRow(context) {
  const { element, host, signal } = context;
  const { parts } = host;
  const document = element.ownerDocument;
  let shown = "";
  let view = null;

  function details({ defaultEmail, hasSshKey, token }, afterToken) {
    const list = document.createElement("dl");
    list.style.cssText = "display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 12px";
    const tokenLines = token ? [["Kynes token", capital(untilOf(token))], ["After the token", capital(afterOf(afterToken))]] : [];
    for (const [term, text] of [["Email", defaultEmail], ["SSH key", hasSshKey ? "Set" : "Not set"], ...tokenLines]) {
      const [dt, dd] = ["dt", "dd"].map((tag) => document.createElement(tag));
      dt.textContent = term;
      dd.textContent = text;
      dd.style.cssText = "text-align: end; overflow-wrap: anywhere; color: var(--foreground)";
      list.append(dt, dd);
    }
    return list;
  }

  function actionFor(known, title, svg, run) {
    const button = parts.iconButton(title, svg, run);
    // A disabled button would lose the focus.
    if (known.isBusy) {
      button.ariaDisabled = "true";
      button.style.opacity = "0.64";
    }
    return button;
  }

  function rowFor({ known, identity, missing, isOpen }) {
    if (known.failure) {
      const { title, reason, retry } = known.failure;
      return parts.row({ icon: COMMIT, tone: "warning", label: title, title: reason, action: actionFor(known, "Try again", AGAIN, () => void retry({ host, signal })) });
    }
    // One thing stands at the end of a row, and what a person can do comes first.
    const end = canSwitch(known) ? { action: actionFor(known, switchTitle(known), USE_MINE, () => void switchToMine(known, { host, signal })) } : identity?.token ? { value: "Token" } : {};
    if (identity) {
      // While a token counts, the name is its person's. Who comes after it is what a press on the button changes.
      const afterToken = known.answer?.afterToken;
      const title = identity.token ? `Commits as ${identity.name} with a Kynes token ${untilOf(identity.token)}. Then as ${afterOf(afterToken)}.` : `Commits as ${identity.name}`;
      return parts.row({ icon: COMMIT, label: identity.name, title, details: details(identity, afterToken), expanded: isOpen, ...end });
    }
    if (missing.length > 0) {
      const { label, words } = lacking(missing);
      return parts.row({ icon: COMMIT, tone: "warning", label, title: `Commits in this thread are refused until you enter ${words}. Press to do that in Settings.`, activate: () => host.openSettings() });
    }
    // The person decides by hand which threads get their identity.
    return parts.row({ icon: COMMIT, label: "No Git identity", ...end });
  }

  function drawRow() {
    if (!view) return;
    const { known } = view;
    const identity = shownIdentity(view, host);
    // A new thread waits for the same as the others. Until a server has answered, there is nothing to say.
    const missing = known.answer?.missing ?? (view.isStarted ? null : windowOf(host)?.missing) ?? [];
    const isEmpty = !identity && !known.failure && missing.length === 0 && !canSwitch(known);
    const now = isEmpty ? "" : JSON.stringify([keyOf(known.thread), identity, known.answer?.afterToken, known.failure, canSwitch(known), missing, known.isBusy]);
    if (now === shown) return;
    const isSameThread = shown !== "" && now !== "" && JSON.parse(shown)[0] === JSON.parse(now)[0];
    const isOpen = known.reveal || (isSameThread && element.querySelector("[aria-expanded]")?.ariaExpanded === "true");
    known.reveal = false;
    const focused = element.contains(document.activeElement) ? document.activeElement.ariaLabel : null;
    const hadFocus = element.contains(document.activeElement);
    shown = now;
    element.replaceChildren(...(isEmpty ? [] : [rowFor({ known, identity, missing, isOpen })]));
    if (!hadFocus) return;
    const buttons = [...element.querySelectorAll("button")];
    (buttons.find(({ ariaLabel }) => ariaLabel && ariaLabel === focused) ?? buttons[0])?.focus();
  }

  view = follow(context, drawRow);
  drawRow();
  return { update: view.update };
}

function mountBelow(context) {
  const { element, host } = context;
  let shown = null;
  let view = null;
  function drawName() {
    const name = (view && shownIdentity(view, host)?.name) ?? null;
    if (name === shown) return;
    shown = name;
    if (name === null) return element.replaceChildren();
    const button = host.parts.iconButton(`Commits as ${name}`, COMMIT, () => host.openSettings());
    const text = element.ownerDocument.createElement("span");
    text.textContent = name;
    text.style.cssText = "max-width: 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap";
    button.append(text);
    element.replaceChildren(button);
  }
  view = follow(context, drawName);
  drawName();
  return { update: view.update };
}

function menuItems({ scope: { thread }, host, signal }) {
  const known = windowOf(host)?.threads.get(keyOf(thread));
  if (!known?.answer?.identity || !canSwitch(known)) return [];
  return [{
    title: switchTitle(known, "Git identity"),
    icon: COMMIT,
    async run() {
      await switchToMine(known, { host, signal });
      const { failure, views, answer } = known;
      // Without a row in view, nothing else says it.
      if ([...views].some((view) => view.draw)) return;
      if (failure) host.notify({ type: "error", title: failure.title, description: failure.reason });
      else if (answer.afterToken) host.notify({ type: "info", title: "The Kynes token comes first", description: `This thread commits as ${answer.identity.name} ${untilOf(answer.identity.token)}. Then it commits as you.` });
    },
  }];
}

/** Gives the thread its identity before the agent gets the message, and never keeps the message back. */
async function bindBeforeSending({ thread }, context) {
  const known = knownOf(context, thread);
  // One that a token gave can have ended meanwhile, and only the server knows.
  const identity = known.answer?.identity;
  if ((!identity || identity.token) && bindsByItself(context)) {
    const view = { known, host: context, signal: context.signal, isStarted: true };
    known.views.add(view);
    try {
      await refresh(known);
    } finally {
      known.views.delete(view);
    }
  }
  return { action: "send" };
}

// --- The thread list ------------------------------------------------------------------------------------

/** Parts of a list of threads that each fit into one request. */
function* partsOf(threads) {
  let part = [];
  let size = 0;
  for (const thread of threads) {
    const bytes = new TextEncoder().encode(JSON.stringify(thread.threadId)).length + 1;
    if (part.length > 0 && size + bytes > IDS_PER_CALL_BYTES) {
      yield part;
      part = [];
      size = 0;
    }
    part.push(thread);
    size += bytes;
  }
  if (part.length > 0) yield part;
}

function observeThreads(context) {
  const { sink, signal, callOperation, activeTargets, onActiveTargetsChange } = context;
  let listed = context.threads;
  /** The text of each thread that a server told of, and `null` for one without an identity. */
  const values = new Map();
  const asked = new Set();
  const toText = (identity) => identity && `${identity.name} <${identity.defaultEmail}>`.slice(0, FIELD_TEXT_MAX_LENGTH);
  const show = (threads) => sink.set(threads.filter((thread) => values.has(keyOf(thread))).map((thread) => ({ thread, value: values.get(keyOf(thread)) })));
  const servers = () => new Set(activeTargets().filter(({ kind }) => kind === "agent").map(({ environmentId }) => environmentId));

  async function askServer(environmentId, threads) {
    for (const part of partsOf(threads)) {
      const { result } = await callOperation(`${PLUGIN_ID}/v1/list-thread-identities`, { target: { kind: "server", environmentId }, input: { threadIds: part.map(({ threadId }) => threadId) }, signal, deadlineMs: CALL_MS });
      // What another place of this window learned meanwhile is newer.
      const told = part.filter((thread) => !values.has(keyOf(thread)));
      for (const thread of told) values.set(keyOf(thread), toText(result.entries[thread.threadId]));
      show(told);
    }
  }

  /** Asks about each thread once. This window hears of what it changes itself. */
  async function ask() {
    const online = servers();
    const wanted = listed.filter((thread) => online.has(thread.environmentId) && !asked.has(keyOf(thread)) && !values.has(keyOf(thread)));
    for (const thread of wanted) asked.add(keyOf(thread));
    const byServer = Object.entries(Object.groupBy(wanted, ({ environmentId }) => environmentId));
    const outcomes = await Promise.allSettled(byServer.map(([environmentId, threads]) => askServer(environmentId, threads)));
    if (signal.aborted) return;
    outcomes.forEach(({ reason }, index) => {
      if (!reason) return;
      console.warn("Git Identity: the thread list could not be read.", reason.code, reason.reason ?? "", reason.message);
      // They are asked about again once the list or the servers change. A field that says it failed would stop.
      for (const thread of byServer[index][1]) asked.delete(keyOf(thread));
    });
  }

  const { fields } = windowOf(context);
  const hear = (thread, identity) => {
    const key = keyOf(thread);
    if (values.has(key) && values.get(key) === toText(identity)) return;
    values.set(key, toText(identity));
    show(listed.filter((each) => keyOf(each) === key));
  };
  fields.add(hear);
  signal.addEventListener("abort", () => fields.delete(hear), { once: true });
  onActiveTargetsChange(() => void ask());
  void ask();
  return {
    update(next) {
      listed = next;
      show(listed);
      void ask();
    },
  };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.4",
  contributions: [
    { point: "thread-details-widget", id: "thread-identity", title: "Thread details", mount: mountRow },
    { point: "composer-below", side: "right", id: "below-message", title: "Below the message box", startsHidden: true, mount: mountBelow },
    { point: "thread-menu", id: "use-mine", title: "Menu of a thread in the sidebar", items: menuItems },
    { point: "message-check", id: "bind-thread", title: "Git identity", progress: "Setting the Git identity", check: bindBeforeSending, mount: (context) => ({ update: follow(context).update }) },
    {
      point: "thread-field", id: "git-identity", title: "Git identity", icon: COMMIT, singular: "Git identity", plural: "Git identities",
      valueType: "text", capabilities: ["group", "filter"], observe: observeThreads,
    },
  ],
};

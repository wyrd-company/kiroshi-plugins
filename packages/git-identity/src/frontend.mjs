// Kiroshi frontend contract 1.1. Kiroshi loads this file alone into T3 Code Desktop, so it imports nothing.
//
// Three surfaces share one module: the thread details card, the sidebar status and the thread list field.
// Binding a thread changes no setting and no target, so they tell each other about it through `bindings`
// below. People enter their identity in the form that Kiroshi draws from the manifest.

const PLUGIN_ID = "wyrd.git-identity";
const operation = (name) => `${PLUGIN_ID}/v1/${name}`;
/** When to look again for a binding that the server makes as it creates the thread. */
const RECHECK_DELAYS_MS = [1000, 1500, 2500];
const THREADS_PER_CALL = 500;
const FIELD_TEXT_MAX_LENGTH = 200;

const label = ({ name, defaultEmail }) => `${name} <${defaultEmail}>`;
/** Whether the user has entered what a commit needs. */
const hasIdentity = (settings) => Boolean(settings?.name && settings.defaultEmail);
const keyOf = ({ environmentId, threadId }) => JSON.stringify([environmentId, threadId]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- Bindings shared by every surface ------------------------------------------------------------------

const bindings = {
  listeners: new Set(),
  /** How many identities were announced for each thread. A request that began before the latest is out of date. */
  announced: new Map(),
  /** Reads and automatic binds under way, by operation and thread, so surfaces share one request. */
  pending: new Map(),

  /** Tells every other surface the identity that `source` just read or bound. */
  publish(source, thread, identity) {
    this.announced.set(keyOf(thread), this.version(thread) + 1);
    for (const listener of [...this.listeners]) if (listener !== source) listener({ ...thread, identity });
  },

  version(thread) {
    return this.announced.get(keyOf(thread)) ?? 0;
  },

  subscribe(listener, signal) {
    this.listeners.add(listener);
    signal.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
  },
};

async function callThread(host, name, thread, input = {}) {
  const { result } = await host.callOperation(operation(name), {
    target: { kind: "server", environmentId: thread.environmentId },
    thread,
    input,
  });
  return result;
}

/** The answer to a call that no announcement overtook. Only for calls that can be repeated. */
async function callUntilCurrent(host, name, thread, input) {
  for (;;) {
    const version = bindings.version(thread);
    const result = await callThread(host, name, thread, input);
    if (version === bindings.version(thread)) return result;
  }
}

/** Surfaces that ask the same question at the same time get one answer. */
function shareCall(host, name, thread, input) {
  const key = `${name} ${keyOf(thread)}`;
  let call = bindings.pending.get(key);
  if (!call) {
    call = callUntilCurrent(host, name, thread, input).finally(() => bindings.pending.delete(key));
    bindings.pending.set(key, call);
  }
  return call;
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

const onlineAgents = (targets) => targets.filter(({ kind }) => kind === "agent");

/**
 * Follows one surface's thread: reads its identity, binds it when the user's settings say so, and calls
 * `render` with the state each time that changes.
 */
function watchThread({ host, signal, render }) {
  let thread = null;
  let turn = 0;
  let state = { status: "none" };
  /** The user's own switch under way. Nothing else changes this surface until it settles. */
  let switching = null;

  const settings = () => host.getSettings()?.effective ?? null;
  const isOnline = () => onlineAgents(host.activeTargets()).some(({ environmentId }) => environmentId === thread.environmentId);
  const show = (next) => {
    state = next;
    render({ ...state, settings: settings(), thread });
  };
  const accept = ({ identity, createTriggerAllowed = state.createTriggerAllowed }) => {
    // A thread first seen without an identity is no news.
    if (identity || state.identity) bindings.publish(onBinding, thread, identity);
    show({ status: "ready", identity, createTriggerAllowed });
  };

  async function applyAutomatically(isStale) {
    if (!hasIdentity(settings()) || settings().autoApplyMode === "manual") return;
    if (settings().autoApplyMode === "on-thread-created" && state.createTriggerAllowed) {
      // This server binds the thread itself as it creates it, which can finish after Desktop opens it.
      for (const ms of RECHECK_DELAYS_MS) {
        await delay(ms, signal);
        if (isStale()) return;
        const found = await shareCall(host, "get-thread-identity", thread);
        if (isStale()) return;
        if (found.bound) return accept(found);
      }
      return;
    }
    show({ ...state, status: "binding" });
    const bound = await shareCall(host, "bind-thread-identity", thread, { replace: false });
    if (!isStale()) accept(bound);
  }

  async function run(work) {
    const current = (turn += 1);
    const isStale = () => signal.aborted || current !== turn;
    try {
      await work(isStale);
    } catch (error) {
      if (isStale()) return;
      // The surface that started a shared request can close before the answer. Ask again from here.
      if (error.code === "cancelled") return refresh();
      show({ ...state, status: "failed", message: describeFailure(error) });
    }
  }

  function refresh() {
    if (!thread) return;
    if (switching) return show(state);
    if (!isOnline()) {
      turn += 1;
      return show({ ...state, status: "offline" });
    }
    return run(async (isStale) => {
      if (state.status !== "ready") show({ ...state, status: "loading" });
      const found = await shareCall(host, "get-thread-identity", thread);
      if (isStale()) return;
      accept(found);
      if (!found.bound) await applyAutomatically(isStale);
    });
  }

  /** Binds the user's identity, whatever refreshes or thread changes happen meanwhile. */
  async function useMine() {
    const target = thread;
    const isShown = () => !signal.aborted && thread !== null && keyOf(thread) === keyOf(target);
    const current = (switching = {});
    turn += 1;
    show({ ...state, status: "binding" });
    let next;
    try {
      const { identity } = await callThread(host, "bind-thread-identity", target, { replace: true });
      bindings.publish(onBinding, target, identity);
      next = { status: "ready", identity };
    } catch (error) {
      next = { status: "failed", message: describeFailure(error) };
    }
    if (switching === current) switching = null;
    if (!isShown()) return;
    turn += 1;
    show({ ...state, ...next });
    // The server may have gone offline while this waited.
    if (!isOnline()) void refresh();
  }

  function onBinding({ identity, ...bound }) {
    if (!thread || keyOf(bound) !== keyOf(thread) || switching) return;
    // This surface's own read answers a thread without an identity, and may go on to bind it.
    if (identity === null && !state.identity) return;
    if (state.status === "ready" && same(state.identity, identity)) return;
    // Newer than anything under way here.
    turn += 1;
    show({ ...state, status: isOnline() ? "ready" : "offline", identity });
  }
  bindings.subscribe(onBinding, signal);
  host.onSettingsChange(() => (thread ? void refresh() : show(state)));
  host.onActiveTargetsChange(() => void refresh());

  return {
    refresh,
    follow(next, status = "none") {
      if (next && thread && keyOf(next) === keyOf(thread)) return;
      turn += 1;
      switching = null;
      thread = next && { environmentId: next.environmentId, threadId: next.threadId };
      show({ status: thread ? "loading" : status });
      void refresh();
    },
    useMine,
  };
}

function describeFailure({ code, message }) {
  if (code === "backend_failed") return "This server could not read or save the thread's Git identity. Check that its Kiroshi Agent can write to the Git Identity state directory.";
  return message || "Something went wrong. Try again.";
}

// --- Elements ------------------------------------------------------------------------------------------

const STYLES = `
  :host { display: block; }
  * { box-sizing: border-box; }
  .stack { display: grid; gap: 8px; min-width: 0; font-size: 0.8125rem; line-height: 1.45; color: var(--foreground, inherit); }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
  .strip { display: flex; align-items: center; gap: 8px; min-height: 28px; min-width: 0; font-size: 0.75rem; color: var(--muted-foreground, inherit); }
  .strip button { font-size: inherit; }
  .line { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grow { flex: 1 1 0; }
  .muted { color: var(--muted-foreground, inherit); }
  .badge { flex: none; padding: 0 6px; border: 1px solid var(--border, currentColor); border-radius: 999px; font-size: 0.6875rem; color: var(--muted-foreground, inherit); }
  .alert { color: var(--destructive-foreground, var(--foreground, inherit)); }
  .alert::before { content: "⚠ "; }
  p, h4 { margin: 0; }
  h4 { font-size: 0.8125rem; font-weight: 500; }
  button {
    min-height: 28px; padding: 2px 10px; font: inherit; font-size: 0.75rem; font-weight: 500; color: var(--foreground, inherit);
    /* The host's --input colour is too faint for the outline of a control. */
    background: transparent; border: 1px solid color-mix(in srgb, var(--foreground, currentColor) 50%, transparent); border-radius: calc(var(--radius, 8px) - 2px); cursor: pointer;
  }
  button:hover:not([aria-disabled="true"]) { background: var(--accent, transparent); }
  button.primary { color: var(--primary-foreground, inherit); background: var(--primary, transparent); border-color: transparent; }
  button.primary:hover:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--primary) 90%, transparent); }
  button.quiet { border-color: transparent; }
  button[aria-disabled="true"] { opacity: 0.6; cursor: default; }
  button:focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 2px; }
`;

/** A scoped root, so Desktop's styles and this plugin's do not reach each other. Theme variables do. */
function createRoot(element) {
  const root = element.attachShadow({ mode: "open" });
  const sheet = new element.ownerDocument.defaultView.CSSStyleSheet();
  sheet.replaceSync(STYLES);
  root.adoptedStyleSheets = [sheet];
  return root;
}

function createElements(document) {
  return function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === "onclick") node.addEventListener("click", value);
      else node.setAttribute(name, value === true ? "" : value);
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  };
}

/** Replaces a region's content and keeps keyboard focus on the control with the same `data-key`. */
function replaceContent(root, region, ...children) {
  const key = root.activeElement && region.contains(root.activeElement) ? root.activeElement.dataset.key : undefined;
  region.replaceChildren(...children.flat().filter(Boolean));
  if (key) [...region.querySelectorAll("[data-key]")].find((node) => node.dataset.key === key)?.focus();
}

/**
 * Makes buttons that ignore presses while `isBusy()`. They are not `disabled` meanwhile, because a
 * disabled button drops keyboard focus.
 */
function createButtons(h, isBusy) {
  return (key, text, onclick, attributes = {}) =>
    h("button", { type: "button", "data-key": key, "aria-disabled": isBusy() ? "true" : null, onclick: () => void (isBusy() || onclick()), ...attributes }, text);
}

// --- Thread details card and sidebar -------------------------------------------------------------------

function mountThreadCard({ element, scope, host, signal }) {
  const root = createRoot(element);
  const h = createElements(element.ownerDocument);
  const status = h("div", { role: "status", "aria-live": "polite", class: "stack" });
  const actions = h("div", { class: "row" });
  root.append(h("div", { class: "stack" }, h("h4", null, "Git identity"), status, actions));

  let busy = false;
  const button = createButtons(h, () => busy);
  const freeButton = createButtons(h, () => false);
  const describe = (identity) => [
    h("div", { class: "row" }, h("span", { class: "line", title: label(identity) }, label(identity)), identity.hasSshKey && h("span", { class: "badge" }, "SSH key")),
  ];

  const watch = watchThread({
    host,
    signal,
    render({ status: phase, identity, settings, message }) {
      const mine = hasIdentity(settings);
      busy = phase === "loading" || phase === "binding";
      const lines = [];
      if (phase === "draft") lines.push(h("p", { class: "muted" }, "Identity binds once thread starts"));
      if (identity) lines.push(...describe(identity));
      if (phase === "offline") lines.push(h("p", { class: "muted" }, "Server offline"));
      if (phase === "failed") lines.push(h("p", { class: "alert" }, message));
      if (phase === "binding") lines.push(h("p", { class: "muted" }, "Setting Git identity…"));
      if (phase === "loading" && !identity) lines.push(h("p", { class: "muted" }, "Checking Git identity…"));
      if (phase === "ready" && !identity) lines.push(h("p", null, settings && !mine ? "Git identity not set" : "Unassigned"));
      replaceContent(root, status, lines);

      const reachable = busy || phase === "ready" || phase === "failed";
      replaceContent(root, actions, [
        reachable && mine && button("use", "Use my identity", () => void watch.useMine(), { class: identity ? "quiet" : "primary" }),
        phase === "failed" && button("retry", "Retry", () => void watch.refresh()),
        reachable && phase !== "failed" && button("refresh", "Refresh", () => void watch.refresh(), { class: "quiet" }),
        freeButton("settings", "Settings", () => host.openSettings(), { class: settings && !mine ? "primary" : "quiet" }),
      ]);
    },
  });
  const follow = ({ thread, isServerThread }) => watch.follow(isServerThread ? thread : null, "draft");
  follow(scope);
  return { update: follow };
}

function mountSidebarStatus({ element, scope, host, signal }) {
  const root = createRoot(element);
  const h = createElements(element.ownerDocument);
  const strip = h("div", { class: "strip" });
  const status = h("div", { role: "status", "aria-live": "polite", class: "line grow" });
  root.append(strip);

  const TEXT = { none: "No thread open", loading: "Checking Git identity…", binding: "Setting Git identity…", offline: "Server offline" };
  const watch = watchThread({
    host,
    signal,
    render({ status: phase, identity, settings, message }) {
      if (settings && !hasIdentity(settings)) {
        const text = "Git identity not set";
        const configure = h("button", { type: "button", "data-key": "action", title: text, onclick: () => host.openSettings() }, "Configure Git Identity");
        return replaceContent(root, strip, configure);
      }
      const text = phase === "failed" ? message : (TEXT[phase] ?? `Git: ${identity ? label(identity) : "Unassigned"}`);
      status.textContent = phase === "failed" ? "Git identity failed" : text;
      status.title = text;
      const retry = phase === "failed" && h("button", { type: "button", "data-key": "action", onclick: () => void watch.refresh() }, "Retry");
      replaceContent(root, strip, status, retry);
    },
  });
  watch.follow(scope.activeThread);
  return { update: ({ activeThread }) => watch.follow(activeThread) };
}

// --- Thread list field ---------------------------------------------------------------------------------

function observeThreads({ threads, sink, signal, callOperation, activeTargets, onActiveTargetsChange, onSettingsChange }) {
  let listed = threads;
  let turn = 0;
  /** Text for each bound thread, and `null` for one without an identity or with its server offline. */
  const values = new Map();
  const toText = (identity) => identity && label(identity).slice(0, FIELD_TEXT_MAX_LENGTH);
  function show(shown) {
    const online = new Set(onlineAgents(activeTargets()).map(({ environmentId }) => environmentId));
    // Kiroshi keeps the last value it got for a thread, so an offline server's threads need an empty one.
    for (const thread of shown) if (!online.has(thread.environmentId)) values.set(keyOf(thread), null);
    sink.set(shown.filter((thread) => values.has(keyOf(thread))).map((thread) => ({ thread, value: values.get(keyOf(thread)) })));
  }

  async function readServer(environmentId, wanted, isStale) {
    for (let start = 0; start < wanted.length; start += THREADS_PER_CALL) {
      const batch = wanted.slice(start, start + THREADS_PER_CALL);
      const versions = batch.map((thread) => bindings.version(thread));
      const { result } = await callOperation(operation("list-thread-identities"), {
        target: { kind: "server", environmentId },
        input: { threadIds: batch.map(({ threadId }) => threadId) },
        signal,
      });
      if (isStale()) return;
      // A thread announced since the request began already has a newer value.
      const current = batch.filter((thread, index) => bindings.version(thread) === versions[index]);
      for (const thread of current) values.set(keyOf(thread), toText(result.entries[thread.threadId]));
      show(current);
    }
  }

  async function read(isWanted) {
    const current = (turn += 1);
    const isStale = () => signal.aborted || current !== turn;
    const wanted = listed.filter(isWanted);
    const servers = onlineAgents(activeTargets())
      .map(({ environmentId }) => [environmentId, wanted.filter((thread) => thread.environmentId === environmentId)])
      .filter(([, serverThreads]) => serverThreads.length > 0);
    const outcomes = await Promise.allSettled(servers.map(([environmentId, serverThreads]) => readServer(environmentId, serverThreads, isStale)));
    if (isStale() || outcomes.length === 0 || outcomes.some(({ status }) => status === "fulfilled")) return;
    sink.fail(describeFailure(outcomes[0].reason));
  }

  bindings.subscribe((event) => {
    const thread = listed.find((candidate) => keyOf(candidate) === keyOf(event));
    if (!thread || values.get(keyOf(thread)) === toText(event.identity)) return;
    values.set(keyOf(thread), toText(event.identity));
    show([thread]);
  }, signal);
  const readAll = () => void read(() => true);
  onActiveTargetsChange(() => {
    show(listed);
    readAll();
  });
  onSettingsChange(readAll);
  readAll();
  return {
    update(next) {
      listed = next;
      show(listed);
      // A new list rarely changes who the bound threads belong to, so ask only about the others.
      void read((thread) => !values.get(keyOf(thread)));
    },
  };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.1",
  contributions: [
    { point: "thread-details-widget", id: "thread-identity", title: "Git identity", mount: mountThreadCard },
    { point: "sidebar-widget", id: "identity-status", title: "Git identity", mount: mountSidebarStatus },
    { point: "thread-field", id: "git-identity", title: "Git identity", valueType: "text", capabilities: ["display", "group", "filter"], observe: observeThreads },
  ],
};

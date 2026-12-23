// Kiroshi frontend contract 1.1. Kiroshi loads this file alone into T3 Code Desktop, so it imports nothing.
//
// Four surfaces share one module: the identity picker in Settings → Plugins, the thread details card,
// the sidebar status and the thread list field. Binding a thread changes no setting and no target, so
// they tell each other about it through `bindings` below.

const PLUGIN_ID = "wyrd.git-identity";
const operation = (name) => `${PLUGIN_ID}/v1/${name}`;
/** When to look again for a binding that the server makes as it creates the thread. */
const RECHECK_DELAYS_MS = [1000, 1500, 2500];
const THREADS_PER_CALL = 500;
const FIELD_TEXT_MAX_LENGTH = 200;

const label = ({ name, defaultEmail }) => `${name} <${defaultEmail}>`;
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
    const { identity, autoApplyMode = "on-thread-open" } = settings() ?? {};
    if (!identity || autoApplyMode === "manual") return;
    if (autoApplyMode === "on-thread-created" && state.createTriggerAllowed) {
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

  /** Binds the user's selected identity, whatever refreshes or thread changes happen meanwhile. */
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
  /* The host's --input colour is too faint for the outline of a control. */
  button, input, textarea { --control-border: color-mix(in srgb, var(--foreground, currentColor) 50%, transparent); }
  .stack { display: grid; gap: 8px; min-width: 0; font-size: 0.8125rem; line-height: 1.45; color: var(--foreground, inherit); }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
  .apart { padding-top: 8px; border-top: 1px solid var(--border, currentColor); }
  .strip { display: flex; align-items: center; gap: 8px; min-height: 28px; min-width: 0; font-size: 0.75rem; color: var(--muted-foreground, inherit); }
  .strip button { font-size: inherit; }
  .line { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grow { flex: 1 1 0; }
  .muted { color: var(--muted-foreground, inherit); }
  .strong { font-weight: 500; }
  .badge { flex: none; padding: 0 6px; border: 1px solid var(--border, currentColor); border-radius: 999px; font-size: 0.6875rem; color: var(--muted-foreground, inherit); }
  .alert { color: var(--destructive-foreground, var(--foreground, inherit)); }
  .alert::before { content: "⚠ "; }
  p, h4, fieldset, ul { margin: 0; padding: 0; border: 0; }
  h4, legend { font-size: 0.8125rem; font-weight: 500; }
  legend { padding: 0 0 8px; }
  .identities { display: grid; border: 1px solid var(--border, currentColor); border-radius: var(--radius, 8px); }
  .identity { display: flex; align-items: center; gap: 8px; padding: 8px 12px; min-width: 0; }
  .identity + .identity { border-top: 1px solid var(--border, currentColor); }
  .identity label { display: flex; flex: 1 1 0; align-items: center; gap: 12px; min-width: 0; min-height: 32px; cursor: pointer; }
  .identity input { flex: none; width: 16px; height: 16px; margin: 0; accent-color: var(--primary, auto); }
  .identity .text { display: grid; min-width: 0; }
  button {
    min-height: 28px; padding: 2px 10px; font: inherit; font-size: 0.75rem; font-weight: 500; color: var(--foreground, inherit);
    background: transparent; border: 1px solid var(--control-border); border-radius: calc(var(--radius, 8px) - 2px); cursor: pointer;
  }
  button:hover:not([aria-disabled="true"]) { background: var(--accent, transparent); }
  button.primary { color: var(--primary-foreground, inherit); background: var(--primary, transparent); border-color: transparent; }
  button.primary:hover:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--primary) 90%, transparent); }
  button.destructive { color: var(--destructive-foreground, var(--foreground, inherit)); border-color: var(--destructive, currentColor); }
  button.quiet { border-color: transparent; }
  button[aria-disabled="true"] { opacity: 0.6; cursor: default; }
  :is(button, input, textarea):focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 2px; }
  form { display: grid; gap: 12px; padding: 12px; border: 1px solid var(--border, currentColor); border-radius: var(--radius, 8px); }
  .field { display: grid; gap: 4px; min-width: 0; }
  .field :is(input, textarea) {
    width: 100%; min-height: 32px; padding: 4px 8px; font: inherit; color: inherit; background: var(--background, transparent);
    border: 1px solid var(--control-border); border-radius: calc(var(--radius, 8px) - 2px);
  }
  .field :is(input, textarea):read-only { opacity: 0.7; }
  .field [aria-invalid="true"] { border-color: var(--destructive, currentColor); }
  .field textarea { resize: vertical; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace !important; font-size: 0.75rem !important; }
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
      if (name === "onclick" || name === "onchange" || name === "onsubmit") node.addEventListener(name.slice(2), value);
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
  if (key) focusKey(region, key);
}

function focusKey(region, key) {
  [...region.querySelectorAll("[data-key]")].find((node) => node.dataset.key === key)?.focus();
}

/**
 * Makes buttons that ignore presses while `isBusy()`. They are not `disabled` meanwhile, because a
 * disabled button drops keyboard focus, and Desktop's settings dialog then moves it elsewhere.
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
      const mine = settings?.identity;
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
      const switching = identity && identity.id !== mine;
      replaceContent(root, actions, [
        reachable && mine && button("use", switching ? "Switch to mine" : "Use my identity", () => void watch.useMine(), { class: switching ? null : identity ? "quiet" : "primary" }),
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
      if (settings && !settings.identity) {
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

// --- Settings → Plugins --------------------------------------------------------------------------------

/** Reads the add and edit form. The rules match `normalizeIdentity` in identity.mjs. */
export function parseIdentityForm(form) {
  const errors = {};
  const identity = { id: form.id.trim(), name: form.name.trim(), defaultEmail: form.defaultEmail.trim() };
  const isEmail = (text) => text.length <= 254 && /^[^\s\p{Cc}<>@"\\]+@[^\s\p{Cc}<>@"\\]+$/u.test(text);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(identity.id)) errors.id = "Use up to 64 lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit.";
  if (identity.name === "" || identity.name.length > 200 || /\p{Cc}/u.test(identity.name)) errors.name = "Enter the name to show on commits.";
  if (!isEmail(identity.defaultEmail)) errors.defaultEmail = "Enter an email address.";

  const overrides = {};
  for (const line of form.emailOverrides.split("\n").filter((text) => text.trim() !== "")) {
    const [key, email, ...rest] = line.split("=").map((text) => text.trim());
    if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(key) || rest.length > 0 || !isEmail(email ?? "")) errors.emailOverrides = `“${line.trim()}” is not an owner or host, an equals sign and an email address.`;
    else overrides[key.toLowerCase()] = email;
  }
  if (Object.keys(overrides).length > 0) identity.emailOverrides = overrides;

  const key = form.sshPublicKey.trim();
  if (/PRIVATE KEY/u.test(key)) errors.sshPublicKey = "That is a private key. Paste the one-line public key, from the file that ends in .pub.";
  else if (key !== "" && !/^(?:ssh|ecdsa|sk)-[A-Za-z0-9@.-]+ [A-Za-z0-9+/]+={0,3}(?: [^\p{Cc}]*)?$/u.test(key)) errors.sshPublicKey = "Paste one public key line, such as “ssh-ed25519 AAAA… comment”.";
  else if (key !== "") identity.sshPublicKey = key;
  return { identity, errors };
}

const FORM_FIELDS = [
  { key: "id", title: "ID", hint: "A short name for this identity, such as “work”." },
  { key: "name", title: "Name", hint: "Shown as the author and committer." },
  { key: "defaultEmail", title: "Default email", type: "email" },
  { key: "emailOverrides", title: "Email for specific owners or hosts (optional)", hint: "One on each line: owner or host = email. For example, acme = ana@acme.example.", rows: 2 },
  { key: "sshPublicKey", title: "SSH public key (optional)", hint: "Selects this key in your SSH agent when you push. Never paste a private key.", rows: 2 },
];

function describeIdentity({ emailOverrides, sshPublicKey }) {
  const count = Object.keys(emailOverrides ?? {}).length;
  const [type, , ...comment] = (sshPublicKey ?? "").split(" ");
  return [count > 0 && `${count} email ${count === 1 ? "override" : "overrides"}`, type && ["SSH key", type.replace(/^ssh-/u, ""), comment.join(" ")].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}

function mountPicker({ element, scope: initial, host, signal }) {
  const root = createRoot(element);
  const h = createElements(element.ownerDocument);
  const notice = h("div", { role: "status", "aria-live": "polite", class: "row" });
  const list = h("div", { class: "stack" });
  const editor = h("div");
  root.append(h("div", { class: "stack" }, notice, list, editor));

  let scope = initial;
  let catalog = null;
  let loading = false;
  let turn = 0;
  let saving = 0;
  let signature;
  /** What the open form was filled from: `{ index, basis }`. */
  let editing = null;

  const settings = () => scope.settings.effective;
  const layerOf = (key) => scope.settings.provenance.settings[key]?.layerKind;
  const configured = () => (Array.isArray(settings().identities) ? settings().identities : []);
  const editable = () => catalog?.source === "config" && layerOf("identities") !== "base";
  /** Who owns the catalog, and the entry at `index`, which is `null` for a new one. */
  const editorBasis = (index) => JSON.stringify([editable(), layerOf("identities"), index === null ? null : configured()[index]]);
  const button = createButtons(h, () => saving > 0);
  const say = (...children) => replaceContent(root, notice, ...children);
  const complain = (message, ...actions) => say(h("p", { role: "alert", class: "alert" }, message), ...actions);

  /** Runs one settings change. Kiroshi sends the result back through `update`. */
  async function save(change, done) {
    saving += 1;
    say(h("p", { class: "muted" }, "Saving…"));
    renderList();
    const result = await change();
    saving -= 1;
    if (signal.aborted) return result.ok;
    if (result.ok) say(...(done ?? []));
    else complain(result.message);
    renderList();
    return result.ok;
  }

  const saveCatalog = (identities, done) => save(() => host.updateSettings({ identities }), done);

  /** The personal catalog, or `null` without one, whatever the order of the keys that Kiroshi sends. */
  const personalCatalog = () => (layerOf("identities") === "personal" ? configured() : null);
  const sorted = (_, value) => (value === null || typeof value !== "object" || Array.isArray(value) ? value : Object.fromEntries(Object.entries(value).sort()));
  const same = (one, other) => JSON.stringify(one, sorted) === JSON.stringify(other, sorted);
  let undoFits = () => false;
  /** Undo writes the whole catalog back, so it is only offered until something else changes the catalog. */
  function undo(previous, next) {
    undoFits = () => [previous, next].some((expected) => same(personalCatalog(), expected));
    return button("undo", "Undo", () => void saveCatalog(previous), { class: "quiet", "aria-disabled": null });
  }
  function dropOutdatedUndo() {
    if (notice.querySelector("[data-key=undo]") && !undoFits()) say(h("p", null, "The catalog has changed since, so the removal can no longer be undone."));
  }

  async function load() {
    const current = (turn += 1);
    loading = true;
    renderList();
    let next;
    try {
      next = (await host.callOperation(operation("list-identities"), { target: { kind: "controller" }, input: {}, signal })).result;
    } catch (error) {
      next = { failure: error.message || "The identities could not be loaded. Try again." };
    }
    if (signal.aborted || current !== turn) return;
    loading = false;
    catalog = next;
    renderList();
  }

  function renderIdentity(entry, index) {
    const known = catalog.identities.find(({ id }) => id === entry?.id);
    const identity = known ?? entry ?? {};
    const name = identity.name || identity.id || `Entry ${index + 1}`;
    // Two identities can share a name, and a button is also read or heard without its row.
    const fullName = identity.defaultEmail ? `${name} (${identity.defaultEmail})` : name;
    const details = known ? describeIdentity(known) : loading ? "Checking…" : "This entry is incomplete, so it cannot be used.";
    const text = h(
      "span",
      { class: "text" },
      h("span", { class: "line strong" }, name),
      h("span", { class: "line muted" }, [identity.defaultEmail, details].filter(Boolean).join(" · ")),
    );
    return h(
      "div",
      { class: "identity" },
      known
        ? h(
            "label",
            null,
            h("input", { type: "radio", name: "identity", value: known.id, "data-key": `choose ${known.id}`, checked: settings().identity === known.id, onchange: () => void save(() => host.updateSettings({ identity: known.id })) }),
            text,
          )
        : h("div", { class: "text grow" }, text),
      editable() && button(`edit ${index}`, "Edit", () => openEditor(index), { class: "quiet", "aria-label": `Edit ${fullName}` }),
      editable() &&
        button(
          `remove ${index}`,
          "Remove",
          () => {
            const previous = configured();
            const next = previous.toSpliced(index, 1);
            void saveCatalog(next, [h("p", null, `Removed ${fullName}.`), undo(previous, next)]);
          },
          { class: "quiet destructive", "aria-label": `Remove ${fullName}` },
        ),
    );
  }

  function renderList() {
    closeOutdatedEditor();
    dropOutdatedUndo();
    if (!catalog) return replaceContent(root, list, h("p", { class: "muted", role: "status" }, "Loading identities…"));
    if (catalog.failure) {
      return replaceContent(root, list, h("p", { role: "alert", class: "alert" }, catalog.failure), h("div", { class: "row" }, button("retry", "Retry", () => ((catalog = null), void load()))));
    }
    const selected = settings().identity;
    const found = catalog.identities.some(({ id }) => id === selected);
    // Settings can hold entries the Controller skips. Only this section can repair them, so show them too.
    const removable = catalog.source === "config" && personalCatalog() !== null;
    const entries = editable() ? configured() : catalog.identities;
    const empty = catalog.source === "openbao" ? "OpenBao returned no identities under the configured path. Ask the service owner to add one." : "No identities are configured yet.";
    replaceContent(
      root,
      list,
      entries.length === 0 && h("p", { class: "muted" }, empty),
      entries.length > 0 && !selected && h("p", null, "No identity is selected yet. Choose who your threads commit as."),
      selected && !found && !loading && h("p", { class: "alert" }, `Your selected identity “${selected}” is not in the catalog. Choose another one.`),
      entries.length > 0 &&
        h("fieldset", null, h("legend", null, "Commit and push as"), h("div", { class: "identities" }, entries.map(renderIdentity))),
      h(
        "div",
        { class: "row" },
        editable() && button("add", "Add identity", () => openEditor(null)),
        layerOf("identity") === "personal" && button("reset", "Reset selection", () => void save(() => host.resetSetting("identity")), { class: "quiet" }),
      ),
      layerOf("identities") === "base" && catalog.source === "config" && h("p", { class: "muted" }, "Your team maintains this catalog. Ask the service owner to change it in /controller."),
      removable &&
        h(
          "div",
          { class: "row apart" },
          h("p", { class: "muted" }, "This catalog is yours alone. If you remove it, any catalog your team has set applies."),
          button(
            "remove-catalog",
            "Remove personal catalog",
            () => {
              const previous = settings().identities;
              void save(() => host.resetSetting("identities"), [h("p", null, "Removed your personal catalog."), undo(previous, null)]);
            },
            { class: "destructive" },
          ),
        ),
    );
  }

  function closeEditor(origin) {
    editing = null;
    editor.replaceChildren();
    if (origin) focusKey(list, origin);
  }

  /** Saving a form writes the whole catalog, so a form must not outlive the entry or the catalog it came from. */
  function closeOutdatedEditor() {
    if (editing === null || saving > 0 || editing.basis === editorBasis(editing.index)) return;
    closeEditor();
    notice.append(h("p", null, "This catalog changed, so the open form was closed without saving."));
  }

  function openEditor(index) {
    const entry = index === null ? {} : (configured()[index] ?? {});
    const known = catalog.identities.some(({ id }) => id === entry.id);
    const text = (value) => (typeof value === "string" ? value : "");
    const start = {
      id: text(entry.id),
      name: text(entry.name),
      defaultEmail: text(entry.defaultEmail),
      emailOverrides: Object.entries(entry.emailOverrides ?? {}).map((pair) => pair.join(" = ")).join("\n"),
      sshPublicKey: text(entry.sshPublicKey),
    };
    const fields = FORM_FIELDS.map(({ key, title, hint, type = "text", rows }) => {
      const input = h(rows ? "textarea" : "input", {
        id: key,
        type: rows ? null : type,
        rows,
        class: rows ? "mono" : null,
        autocomplete: "off",
        spellcheck: "false",
        // Threads and the selection refer to an identity by its ID.
        readonly: key === "id" && known,
        "aria-describedby": hint ? `${key}-hint ${key}-error` : `${key}-error`,
      });
      input.value = start[key];
      const error = h("p", { id: `${key}-error`, class: "alert", hidden: true });
      return { key, input, error, node: h("div", { class: "field" }, h("label", { for: key }, title), input, hint && h("p", { id: `${key}-hint`, class: "muted" }, hint), error) };
    });
    const origin = index === null ? "add" : `edit ${index}`;
    const submit = async (event) => {
      event.preventDefault();
      if (saving > 0) return;
      const { identity, errors } = parseIdentityForm(Object.fromEntries(fields.map(({ key, input }) => [key, input.value])));
      const current = configured();
      if (!errors.id && current.some((other, position) => position !== index && other?.id === identity.id)) errors.id = "Another identity already has this ID.";
      for (const { key, input, error } of fields) {
        error.textContent = errors[key] ?? "";
        error.hidden = !errors[key];
        input.setAttribute("aria-invalid", String(Boolean(errors[key])));
      }
      const wrong = fields.find(({ key }) => errors[key]);
      if (wrong) return wrong.input.focus();
      // Kiroshi may send the saved catalog back before the save ends, and that is no reason to give up the form.
      const openedFrom = editing;
      editing = null;
      if (await saveCatalog(index === null ? [...current, identity] : current.with(index, identity))) return closeEditor(origin);
      editing = openedFrom;
      closeOutdatedEditor();
    };
    editor.replaceChildren(
      h(
        "form",
        { onsubmit: (event) => void submit(event), novalidate: true, "aria-labelledby": "form-title" },
        h("h4", { id: "form-title" }, index === null ? "Add identity" : `Edit ${start.name || start.id || "identity"}`),
        fields.map(({ node }) => node),
        h("div", { class: "row" }, h("button", { type: "submit", class: "primary" }, "Save identity"), button("cancel", "Cancel", () => closeEditor(origin), { class: "quiet" })),
      ),
    );
    editing = { index, basis: editorBasis(index) };
    fields.find(({ input }) => !input.readOnly).input.focus();
  }

  function update(next) {
    scope = next;
    // What the catalog depends on: the static identities, and a Controller that can answer.
    const controller = scope.targets.find(({ target }) => target.kind === "controller")?.status;
    const latest = JSON.stringify([settings().identities ?? null, controller ?? null]);
    if (latest === signature) return renderList();
    signature = latest;
    void load();
  }
  update(initial);
  return { update };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.1",
  contributions: [
    { point: "settings-section", id: "identity-picker", title: "Identities", manages: ["identity", "identities"], mount: mountPicker },
    { point: "thread-details-widget", id: "thread-identity", title: "Git identity", mount: mountThreadCard },
    { point: "sidebar-widget", id: "identity-status", title: "Git identity", mount: mountSidebarStatus },
    { point: "thread-field", id: "git-identity", title: "Git identity", valueType: "text", capabilities: ["display", "group", "filter"], observe: observeThreads },
  ],
};

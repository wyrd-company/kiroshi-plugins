// Kiroshi frontend contract 1.2. Kiroshi loads this file alone into T3 Code Desktop, so it imports nothing.
//
// Two surfaces share one module: the popup of the button in the message box, and the panel in
// Settings → Plugins. `library` holds the prompts they both show.

const PLUGIN_ID = "wyrd.quick-prompts";
const TITLE_MAX_LENGTH = 100;
const TEXT_MAX_LENGTH = 20_000;
const PREVIEW_LENGTH = 200;

const GROUPS = [
  { scope: "mine", title: "Mine", hint: "Only you can see and use these." },
  { scope: "team", title: "Team", hint: "Everyone who uses this plugin here can use, change and delete these." },
];

const quoted = ({ title }) => `“${title}”`;
const keyOf = (scope, { id }) => `${scope} ${id}`;
const describeFailure = ({ message }) => message || "Something went wrong. Try again.";

// --- Prompts shared by both surfaces -------------------------------------------------------------------

async function call(host, name, input) {
  return (await host.callOperation(`${PLUGIN_ID}/v1/${name}`, { target: { kind: "controller" }, input })).result;
}

async function readScope(host, scope) {
  const prompts = [];
  let after = null;
  do {
    const page = await call(host, "list", { scope, ...(after === null ? {} : { after }) });
    prompts.push(...page.prompts);
    after = page.next;
  } while (after !== null);
  return prompts;
}

const library = {
  /** `{ mine, team }`, or `null` until the first read. */
  lists: null,
  /**
   * The settings snapshot `lists` was read under. The browser keeps this module when a user signs out, and
   * another user can sign in to the same window. Kiroshi never gives two sign-ins the same snapshot, so a
   * list is only reused under its own.
   */
  session: null,
  /** Counts changes made here, so a read that one of them overtook is made again. */
  changes: 0,
  listeners: new Set(),

  open(host, signal, listener) {
    const session = host.getSettings();
    if (session === null || session !== this.session) this.lists = null;
    this.session = session;
    this.listeners.add(listener);
    signal.addEventListener("abort", () => this.listeners.delete(listener), { once: true });
  },

  publish(lists) {
    this.lists = lists;
    for (const listener of [...this.listeners]) listener();
  },

  async refresh(host, signal) {
    const { session } = this;
    for (;;) {
      const { changes } = this;
      const [mine, team] = await Promise.all([readScope(host, "mine"), readScope(host, "team")]);
      if (signal.aborted || session !== this.session) return;
      if (changes === this.changes) return this.publish({ mine, team });
    }
  },

  /** Puts `prompt` in place of the one with `id`, or removes that one when `prompt` is `null`. */
  replace(scope, id, prompt) {
    this.changes += 1;
    if (this.lists === null) return;
    const others = this.lists[scope].filter((each) => each.id !== id);
    this.publish({ ...this.lists, [scope]: prompt ? [...others, prompt] : others });
  },

  async save(host, scope, { id, title, text, revision = null }) {
    const result = await call(host, "save", { scope, id, title, text, revision });
    this.replace(scope, id, result.saved ? result.prompt : result.current);
    return result;
  },

  async delete(host, scope, { id, revision = null }) {
    const result = await call(host, "delete", { scope, id, revision });
    this.replace(scope, id, result.deleted ? null : result.current);
    return result;
  },
};

const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });

/** The prompts that hold every word of `query`, by title, with those that match in the title first. */
export function findPrompts(prompts, query) {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const holds = (text) => words.every((word) => text.toLowerCase().includes(word));
  const sorted = prompts.toSorted(byTitle);
  const titled = sorted.filter(({ title }) => holds(title));
  return [...titled, ...sorted.filter((prompt) => !titled.includes(prompt) && holds(`${prompt.title}\n${prompt.text}`))];
}

function newId(window) {
  // `crypto.randomUUID` is missing when Kiroshi is opened over plain HTTP.
  const hex = Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u, "$1-$2-$3-$4-$5");
}

const authorOf = ({ updatedBy }, unnamed = "Someone") => updatedBy?.name ?? unnamed;
const dateOf = ({ updatedAt }) => new Date(updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" });

// --- Elements ------------------------------------------------------------------------------------------

const STYLES = `
  :host { display: block; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  /* The host's --input colour is too faint for the outline of a control. */
  button, input, textarea { --control-border: color-mix(in srgb, var(--foreground, currentColor) 50%, transparent); }
  /* A title can be one long word, and it must never push the rest out of view. */
  .stack { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; overflow-wrap: anywhere; font-size: 0.8125rem; line-height: 1.45; color: var(--foreground, inherit); }
  .stack.wide { gap: 16px; }
  .popup { width: min(26rem, calc(100vw - 64px)); }
  /* An empty live region stays in the page, so that what appears in it is announced, but takes no room. */
  .stack > [role="status"]:empty { margin-top: -8px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
  .line { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .grow { flex: 1 1 12rem; }
  .muted { color: var(--muted-foreground, inherit); }
  .strong { font-weight: 500; }
  .alert { color: var(--destructive-foreground, var(--foreground, inherit)); }
  .alert::before { content: "⚠ "; }
  p, h4, fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
  h4, legend { font-size: 0.8125rem; font-weight: 500; }
  legend { padding: 0 0 4px; }
  .prompts { border: 1px solid var(--border, currentColor); border-radius: var(--radius, 8px); }
  .prompt { padding: 8px 12px; }
  .prompt + .prompt { border-top: 1px solid var(--border, currentColor); }
  .text { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; }
  .results { max-height: min(20rem, 45vh); overflow-y: auto; overscroll-behavior: contain; }
  .results .heading { padding: 6px 8px 2px; font-size: 0.75rem; font-weight: 500; color: var(--muted-foreground, inherit); }
  .option { display: grid; padding: 6px 8px; border-radius: calc(var(--radius, 8px) - 2px); cursor: pointer; }
  .option[aria-selected="true"] { background: var(--accent, transparent); outline: 1px solid color-mix(in srgb, var(--foreground, currentColor) 65%, transparent); outline-offset: -1px; }
  .option[aria-selected="true"] .muted { color: inherit; }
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
  form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .field { display: grid; gap: 4px; min-width: 0; }
  .input {
    width: 100%; min-height: 32px; padding: 4px 8px; font: inherit; color: inherit; background: var(--background, transparent);
    border: 1px solid var(--control-border); border-radius: calc(var(--radius, 8px) - 2px);
  }
  .input[aria-invalid="true"] { border-color: var(--destructive, currentColor); }
  textarea.input { resize: vertical; }
  .choice { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; margin-right: 16px; cursor: pointer; }
  .choice input { width: 16px; height: 16px; margin: 0; accent-color: var(--primary, auto); }
  .prompt .other { flex-basis: 100%; }
  .other { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; padding: 12px; border: 1px solid var(--border, currentColor); border-radius: var(--radius, 8px); }
  .other .body { max-height: 10rem; overflow: auto; white-space: pre-wrap; }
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
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value === true ? "" : value);
    }
    node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  };
}

function focusKey(region, ...keys) {
  const nodes = [...region.querySelectorAll("[data-key]")];
  keys.map((key) => nodes.find((node) => node.dataset.key === key)).find(Boolean)?.focus();
}

/** Replaces a region's content and keeps keyboard focus on the control with the same `data-key`. */
function replaceContent(root, region, ...children) {
  const key = root.activeElement && region.contains(root.activeElement) ? root.activeElement.dataset.key : undefined;
  region.replaceChildren(...children.flat().filter(Boolean));
  if (key) focusKey(region, key);
}

/**
 * Makes buttons that ignore presses while `isBusy()`. They are not `disabled` meanwhile, because a
 * disabled button drops keyboard focus, and Desktop's settings dialog then moves it elsewhere.
 */
function createButtons(h, isBusy) {
  return (key, text, onclick, attributes = {}) =>
    h("button", { type: "button", "data-key": key, "aria-disabled": isBusy() ? "true" : null, onclick: () => void (isBusy() || onclick()), ...attributes }, text);
}

/** The first line of a prompt's text that says something, short enough for a list. */
const previewOf = ({ text }) => text.trim().slice(0, PREVIEW_LENGTH).replaceAll(/\s+/gu, " ");

/** A team prompt as somebody else left it, in full, so that the user decides about what they have seen. */
const otherVersion = (h, message, { title, text }) =>
  h(
    "section",
    { class: "other", role: "alert" },
    h("p", { class: "strong" }, message),
    h("p", { class: "strong" }, title),
    h("p", { class: "body", tabindex: "0", "aria-label": "Text of the other version" }, text),
  );

// --- The add and edit form -----------------------------------------------------------------------------

/** Reads the form. The limits match the `save` operation in package.json. */
export function parsePromptForm(form) {
  const title = form.title.trim();
  const errors = {};
  if (title === "" || title.length > TITLE_MAX_LENGTH) errors.title = `Enter a title of up to ${TITLE_MAX_LENGTH} characters.`;
  if (form.text.trim() === "") errors.text = "Enter the text to insert.";
  else if (form.text.length > TEXT_MAX_LENGTH) errors.text = `This text has ${form.text.length} characters. A prompt holds up to ${TEXT_MAX_LENGTH}.`;
  return { title, text: form.text, errors };
}

/**
 * A form for one prompt. `scope` is `null` for a new prompt, whose owner the user chooses. `onSaved` gets
 * the scope and the saved prompt, and `onCancel` runs when the user gives up what they typed.
 */
function createPromptForm({ h, window, host, signal, scope, prompt, onSaved, onCancel }) {
  const id = prompt.id ?? newId(window);
  let revision = prompt.revision ?? null;
  let busy = false;

  const field = (key, title, node) => {
    node.value = prompt[key] ?? "";
    const error = h("p", { id: `${key}-error`, class: "alert", hidden: true });
    return { node, error, element: h("div", { class: "field" }, h("label", { for: key }, title), node, error) };
  };
  const fields = {
    title: field("title", "Title", h("input", { id: "title", class: "input", type: "text", autocomplete: "off", "aria-describedby": "title-error" })),
    text: field("text", "Text", h("textarea", { id: "text", class: "input", rows: 8, "aria-describedby": "text-error" })),
  };
  const choices = GROUPS.map((group, index) => h("input", { type: "radio", name: "scope", value: group.scope, checked: index === 0 }));
  const conflict = h("div", { hidden: true });
  const failure = h("p", { role: "alert", class: "alert", hidden: true });
  const submit = h("button", { type: "submit", class: "primary" }, "Save");
  const cancel = createButtons(h, () => busy)("cancel", "Cancel", onCancel, { class: "quiet" });

  function setBusy(next) {
    busy = next;
    for (const button of [submit, cancel]) {
      if (busy) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
    }
  }

  /** Somebody else got there first. What the user typed stays, and saving again is their own decision. */
  function showConflict(current) {
    revision = current?.revision ?? null;
    submit.textContent = current ? "Replace with mine" : "Save mine as new";
    cancel.textContent = "Discard mine";
    conflict.replaceChildren(
      current
        ? otherVersion(h, `${authorOf(current)} changed this prompt while you were editing, so yours is not saved yet. This is the other version:`, current)
        : h("p", { class: "other", role: "alert" }, "Someone deleted this prompt while you were editing, so yours is not saved."),
    );
    conflict.hidden = false;
    submit.focus();
  }

  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const { errors, ...entered } = parsePromptForm({ title: fields.title.node.value, text: fields.text.node.value });
    for (const [key, { node, error }] of Object.entries(fields)) {
      error.textContent = errors[key] ?? "";
      error.hidden = !errors[key];
      node.setAttribute("aria-invalid", String(Boolean(errors[key])));
    }
    const wrong = Object.keys(fields).find((key) => errors[key]);
    if (wrong) return fields[wrong].node.focus();

    const target = scope ?? choices.find(({ checked }) => checked).value;
    failure.hidden = true;
    setBusy(true);
    try {
      const result = await library.save(host, target, { id, ...entered, revision });
      if (signal.aborted) return;
      if (result.saved) onSaved(target, result.prompt);
      else showConflict(result.current);
    } catch (error) {
      failure.textContent = describeFailure(error);
      failure.hidden = false;
    } finally {
      setBusy(false);
    }
  }

  const element = h(
    "form",
    { onsubmit: (event) => void save(event), novalidate: true, "aria-labelledby": "form-title" },
    h("h4", { id: "form-title" }, scope ? `Edit ${quoted(prompt)}` : "New prompt"),
    conflict,
    fields.title.element,
    fields.text.element,
    !scope && h("fieldset", null, h("legend", null, "Who can use it"), GROUPS.map(({ scope: value }, index) => h("label", { class: "choice" }, choices[index], value === "mine" ? "Only me" : "Everyone on my team"))),
    failure,
    h("div", { class: "row" }, submit, cancel),
  );
  return { element, focus: () => fields.title.node.focus() };
}

// --- The popup in the message box ----------------------------------------------------------------------

const REFUSALS = {
  "no-composer": "The message box is not available right now.",
  "other-thread": "You moved to another thread. Try again to use this one.",
  "not-accepting": "The message box cannot take text right now. Try again in a moment.",
};

function mountPopup({ element, scope, host, signal }) {
  const document = element.ownerDocument;
  const root = createRoot(element);
  const h = createElements(document);
  const button = createButtons(h, () => false);

  let { thread } = scope;
  let failure = null;
  let form = null;
  /** The rows on screen, in order, and the one that Enter inserts. */
  let rows = [];
  let active = null;
  /** While the pointer is on the list, its rows stay where they are. */
  let pointing = false;
  let outdated = false;

  const search = h("input", {
    id: "search",
    class: "input",
    type: "text",
    role: "combobox",
    autocomplete: "off",
    spellcheck: "false",
    "aria-controls": "results",
    "aria-autocomplete": "list",
    oninput: () => ((active = null), render()),
    onkeydown: onKey,
  });
  const results = h("div", {
    id: "results",
    class: "results",
    role: "listbox",
    "aria-label": "Prompts",
    onpointerenter: () => (pointing = true),
    onpointerleave: () => {
      pointing = false;
      if (outdated) render();
    },
  });
  const status = h("div", { role: "status", "aria-live": "polite", class: "stack" });
  const complain = (message) => status.replaceChildren(h("p", { role: "alert", class: "alert" }, message));
  const actions = h("div", { class: "row" }, button("save-message", "Save message as prompt", saveMessage, { class: "quiet" }), button("manage", "Manage prompts", () => (host.openSettings(), host.close()), { class: "quiet" }));
  const searchField = h("div", { class: "field" }, h("label", { for: "search" }, "Search prompts"), search);
  const browse = h("div", { class: "stack" }, searchField, results, status, actions);
  const editor = h("div", { hidden: true });
  root.append(h("div", { class: "stack popup" }, browse, editor));

  function setActive(row) {
    active = row?.key ?? null;
    for (const { key, node } of rows) node.setAttribute("aria-selected", String(key === active));
    if (row) search.setAttribute("aria-activedescendant", row.node.id);
    else search.removeAttribute("aria-activedescendant");
  }

  function onKey(event) {
    // Enter that ends an input method's composition chooses nothing.
    if (event.isComposing || rows.length === 0) return;
    const index = rows.findIndex(({ key }) => key === active);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      const next = rows[(index + step + rows.length) % rows.length];
      setActive(next);
      next.node.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") choose(rows[index]);
    else return;
    event.preventDefault();
  }

  function choose({ prompt }) {
    const result = host.insertComposerText(prompt.text, { thread });
    if (result.ok) return host.close();
    complain(REFUSALS[result.reason] ?? "The prompt could not be inserted. Try again.");
  }

  function saveMessage() {
    const result = host.readComposerText({ thread });
    if (!result.ok) return complain(REFUSALS[result.reason] ?? "The message could not be read. Try again.");
    if (result.text.trim() === "") return complain("The message box is empty. Write the message you want to save first.");
    openForm({ text: result.text });
  }

  function renderRow(group, prompt, index) {
    const node = h(
      "div",
      {
        id: `option-${group.scope}-${index}`,
        class: "option",
        role: "option",
        // The search field keeps the focus, so the user can go on typing.
        onpointerdown: (event) => event.preventDefault(),
        onmousedown: (event) => event.preventDefault(),
        onpointermove: () => active === row.key || setActive(row),
        onclick: () => choose(row),
      },
      h("span", { class: "line strong" }, prompt.title),
      h("span", { class: "line muted" }, previewOf(prompt)),
      group.scope === "team" && h("span", { class: "line muted" }, `${authorOf(prompt)} · ${dateOf(prompt)}`),
    );
    const row = { key: keyOf(group.scope, prompt), prompt, node };
    return row;
  }

  function render() {
    outdated = false;
    const { lists } = library;
    const found = GROUPS.map((group) => ({ ...group, rows: lists ? findPrompts(lists[group.scope], search.value).map((prompt, index) => renderRow(group, prompt, index)) : [] }));
    const shown = found.filter((group) => group.rows.length > 0);
    rows = shown.flatMap((group) => group.rows);
    results.hidden = rows.length === 0;
    search.setAttribute("aria-expanded", String(rows.length > 0));
    results.replaceChildren(
      ...shown.map(({ scope: name, title, rows: options }) =>
        h("div", { role: "group", "aria-labelledby": `group-${name}` }, h("div", { id: `group-${name}`, class: "heading", role: "presentation" }, title), options.map(({ node }) => node)),
      ),
    );
    setActive(rows.find(({ key }) => key === active) ?? rows[0]);

    const none = lists !== null && lists.mine.length + lists.team.length === 0;
    searchField.hidden = none || (!lists && failure !== null);
    replaceContent(root, status, [
      !lists && !failure && h("p", { class: "muted" }, "Loading prompts…"),
      failure && h("p", { role: "alert", class: "alert" }, failure),
      failure && h("div", { class: "row" }, button("retry", "Retry", () => void load())),
      !failure && none && h("p", null, "Save the prompts you use often, and insert them here with a click. You can keep them to yourself or share them with your team."),
      !failure && none && h("div", { class: "row" }, button("add", "Add a prompt", () => openForm({}), { class: "primary" })),
      lists && !none && rows.length === 0 && h("p", { class: "muted" }, "No prompt matches your search."),
    ]);
  }

  async function load() {
    failure = null;
    render();
    try {
      await library.refresh(host, signal);
    } catch (error) {
      if (signal.aborted) return;
      failure = describeFailure(error);
      render();
    }
  }

  function openForm(prompt) {
    const close = () => {
      form = null;
      editor.hidden = true;
      browse.hidden = false;
      editor.replaceChildren();
      render();
      focus();
    };
    form = createPromptForm({ h, window: document.defaultView, host, signal, scope: null, prompt, onCancel: close, onSaved: (name, saved) => ((active = keyOf(name, saved)), close()) });
    editor.replaceChildren(form.element);
    editor.hidden = false;
    browse.hidden = true;
    form.focus();
  }

  function focus() {
    if (form) form.focus();
    else if (searchField.hidden) focusKey(browse, "add", "retry", "manage");
    else search.focus();
  }

  library.open(host, signal, () => {
    if (pointing && rows.length > 0) return void (outdated = true);
    const searching = root.activeElement === search;
    render();
    // Without prompts there is nothing to search, and the field the user was in has gone.
    if (searching && searchField.hidden) focus();
  });
  void load();
  return {
    update: (next) => ({ thread } = next),
    focus,
  };
}

// --- Settings → Plugins --------------------------------------------------------------------------------

function mountPanel({ element, host, signal }) {
  const document = element.ownerDocument;
  const root = createRoot(element);
  const h = createElements(document);
  const notice = h("div", { role: "status", "aria-live": "polite", class: "row" });
  const list = h("div", { class: "stack wide" });
  const editor = h("div", { hidden: true });
  root.append(h("div", { class: "stack" }, notice, list, editor));

  let failure = null;
  let busy = false;
  /**
   * The prompt that the user is asked about before it is deleted, as `{ scope, prompt, changed }`. It keeps
   * the version the user was asked about, whatever a refresh brings, so Kiroshi refuses to delete another one.
   */
  let confirming = null;

  const button = createButtons(h, () => busy);
  const say = (...children) => replaceContent(root, notice, ...children);
  const complain = (message) => say(h("p", { role: "alert", class: "alert" }, message));

  /** Runs one change to the prompts, and explains a failure. */
  async function change(work) {
    busy = true;
    render();
    try {
      await work();
    } catch (error) {
      if (!signal.aborted) complain(describeFailure(error));
    }
    busy = false;
    if (!signal.aborted) render();
  }

  const remove = (scope, prompt) =>
    change(async () => {
      const result = await library.delete(host, scope, prompt);
      if (signal.aborted) return;
      confirming = null;
      if (result.current) {
        confirming = { scope, prompt: result.current, changed: true };
        say();
        render();
        return focusKey(list, `keep ${keyOf(scope, prompt)}`);
      }
      if (result.deleted) say(h("p", null, `Deleted ${quoted(prompt)}.`), button("undo", "Undo", () => void restore(scope, prompt), { class: "quiet", "aria-disabled": null }));
      else say(h("p", null, `Someone else already deleted ${quoted(prompt)}.`));
      focusKey(result.deleted ? notice : list, "undo", "add");
    });

  const restore = (scope, prompt) =>
    change(async () => {
      const result = await library.save(host, scope, { ...prompt, revision: null });
      if (signal.aborted) return;
      say(h("p", null, result.saved ? `Restored ${quoted(prompt)}.` : `Someone else already restored ${quoted(prompt)}.`));
      focusKey(list, `edit ${keyOf(scope, prompt)}`);
    });

  function openForm(scope, prompt) {
    const origin = scope ? `edit ${keyOf(scope, prompt)}` : "add";
    const close = (key) => {
      editor.replaceChildren();
      editor.hidden = true;
      list.hidden = false;
      render();
      focusKey(list, key, "add");
    };
    const form = createPromptForm({
      h,
      window: document.defaultView,
      host,
      signal,
      scope,
      prompt,
      onCancel: () => close(origin),
      onSaved: (name, saved) => {
        say(h("p", null, `Saved ${quoted(saved)}.`));
        close(`edit ${keyOf(name, saved)}`);
      },
    });
    confirming = null;
    say();
    editor.replaceChildren(form.element);
    editor.hidden = false;
    list.hidden = true;
    form.focus();
  }

  function renderPrompt(scope, prompt) {
    const key = keyOf(scope, prompt);
    const asked = confirming && keyOf(confirming.scope, confirming.prompt) === key ? confirming : null;
    const ask = (next) => {
      confirming = next;
      render();
      focusKey(list, next ? `keep ${key}` : `delete ${key}`);
    };
    return h(
      "div",
      { class: "prompt row", role: "listitem" },
      h(
        "div",
        { class: "text grow" },
        h("span", { class: "line strong" }, prompt.title),
        h("span", { class: "line muted" }, previewOf(prompt)),
        scope === "team" && h("span", { class: "muted" }, `Last changed by ${authorOf(prompt, "someone")} on ${dateOf(prompt)}`),
      ),
      asked?.changed && otherVersion(h, `${authorOf(asked.prompt)} changed this prompt in the meantime, so it is not deleted. This is the new version:`, asked.prompt),
      asked
        ? h(
            "div",
            { class: "row", role: "group", "aria-label": `Delete ${quoted(asked.prompt)}?` },
            h("p", { id: "confirm" }, scope === "team" ? `Delete ${quoted(asked.prompt)} for everyone?` : `Delete ${quoted(asked.prompt)}?`),
            button(`confirm ${key}`, "Delete", () => void remove(scope, asked.prompt), { class: "destructive", "aria-describedby": "confirm" }),
            button(`keep ${key}`, "Keep", () => ask(null), { class: "quiet", "aria-describedby": "confirm" }),
          )
        : [
            button(`edit ${key}`, "Edit", () => openForm(scope, prompt), { class: "quiet", "aria-label": `Edit ${quoted(prompt)}` }),
            button(`delete ${key}`, "Delete", () => ask({ scope, prompt }), { class: "quiet destructive", "aria-label": `Delete ${quoted(prompt)}` }),
          ],
    );
  }

  function render() {
    const { lists } = library;
    // Someone else can delete the prompt that the user is still being asked about.
    if (confirming && !busy && lists && !lists[confirming.scope].some(({ id }) => id === confirming.prompt.id)) {
      say(h("p", null, `Someone else already deleted ${quoted(confirming.prompt)}.`));
      confirming = null;
    }
    const none = lists && lists.mine.length + lists.team.length === 0;
    replaceContent(root, list, [
      failure && h("p", { role: "alert", class: "alert" }, failure),
      failure && h("div", { class: "row" }, button("retry", "Retry", () => void load())),
      !lists && !failure && h("p", { class: "muted", role: "status" }, "Loading prompts…"),
      none && h("p", null, "Save the prompts you use often, and insert them with the Quick prompts button in the message box. You can keep them to yourself or share them with your team."),
      lists && h("div", { class: "row" }, button("add", "Add prompt", () => openForm(null, {}), { class: none ? "primary" : null })),
      lists &&
        !none &&
        GROUPS.map(({ scope, title, hint }) =>
          h(
            "section",
            { class: "stack", "aria-labelledby": `group-${scope}` },
            h("div", null, h("h4", { id: `group-${scope}` }, title), h("p", { class: "muted" }, hint)),
            lists[scope].length === 0
              ? h("p", { class: "muted" }, scope === "mine" ? "You have no prompts of your own." : "Your team has no prompts yet.")
              : h("div", { class: "prompts", role: "list", "aria-labelledby": `group-${scope}` }, lists[scope].toSorted(byTitle).map((prompt) => renderPrompt(scope, prompt))),
          ),
        ),
    ].flat());
  }

  async function load() {
    failure = null;
    render();
    try {
      await library.refresh(host, signal);
    } catch (error) {
      if (signal.aborted) return;
      failure = describeFailure(error);
      render();
    }
  }

  library.open(host, signal, render);
  void load();
  // The Controller may have become able to answer since.
  return { update: () => void (failure && load()) };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.2",
  contributions: [
    {
      point: "composer-button",
      id: "quick-prompts",
      title: "Quick prompts",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z"/><path d="M9 8h6M9 12h4"/></svg>',
      mount: mountPopup,
    },
    { point: "settings-section", id: "prompts", title: "Prompts", mount: mountPanel },
  ],
};

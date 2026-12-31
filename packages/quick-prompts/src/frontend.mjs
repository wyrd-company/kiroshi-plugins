// Kiroshi frontend contract 1.4. Kiroshi loads this file alone into T3 Code, so it imports nothing.
//
// Four places share one library of prompts: the popup of the button in the message box, the same popup in
// the window for a comment on a cited text, the button under a person's message, and the list in
// Settings → Plugins.

const PLUGIN_ID = "wyrd.quick-prompts";
const TITLE_MAX_LENGTH = 100;
const TEXT_MAX_LENGTH = 20_000;
const PREVIEW_LENGTH = 200;
const CONFIRMATION_MS = 2_000;

const GROUPS = [
  { scope: "mine", title: "Mine" },
  { scope: "team", title: "Team" },
];

// Lucide's icons, which are T3 Code's too: https://lucide.dev (ISC).
const icon = (shape) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
const PROMPT = icon('<path d="M14 14a2 2 0 0 0 2-2V8h-2"/><path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"/><path d="M8 14a2 2 0 0 0 2-2V8H8"/>');
const SEARCH = icon('<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>');
const SAVE = icon('<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>');
const SETTINGS = icon('<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>');
const PENCIL = icon('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>');
const TRASH = icon('<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>');
const CHECK = icon('<path d="M20 6 9 17l-5-5"/>');

const quoted = ({ title }) => `“${title}”`;
const keyOf = (scope, { id }) => `${scope} ${id}`;
const reasonOf = ({ message }) => message || "Something went wrong. Try again.";

// --- The library that all places share -------------------------------------------------------------------

/** What this window knows. Another sign-in has another signal, and so starts with nothing. */
const signIns = new WeakMap();

/** `lists` is `{ mine, team }`, or `null` until the first read, and `failure` says why the last one failed. `changes` counts those made here, so that a read that one of them overtook is made again. */
function libraryOf({ signInSignal }) {
  if (!signIns.has(signInSignal)) signIns.set(signInSignal, { lists: null, failure: null, changes: 0, views: new Set(), isReading: false, isStale: false });
  return signIns.get(signInSignal);
}

const call = async ({ host, signal }, name, input) =>
  (await host.callOperation(`${PLUGIN_ID}/v1/${name}`, { target: { kind: "controller" }, input, signal })).result;

async function readScope(view, scope) {
  const prompts = [];
  let after = null;
  do {
    const page = await call(view, "list", { scope, ...(after === null ? {} : { after }) });
    prompts.push(...page.prompts);
    after = page.next;
  } while (after !== null);
  return prompts;
}

function publish(library, next) {
  Object.assign(library, next);
  for (const view of [...library.views]) view.draw();
}

/** Takes a failure away and reads again, for a person who opens the prompts or asks for them. */
function load({ library }) {
  if (library.failure !== null) publish(library, { failure: null });
  void read(library);
}

/** Reads all prompts once, however many views ask meanwhile, and once more when they changed during that. */
async function read(library) {
  library.isStale = true;
  if (library.isReading) return;
  library.isReading = true;
  while (library.isStale && library.views.size > 0) {
    library.isStale = false;
    const [view] = library.views;
    const { changes } = library;
    try {
      const [mine, team] = await Promise.all([readScope(view, "mine"), readScope(view, "team")]);
      if (changes === library.changes) publish(library, { lists: { mine, team }, failure: null });
      else library.isStale = true;
    } catch (error) {
      // The view that asked is gone, so another one asks.
      if (view.signal.aborted) library.isStale = true;
      else publish(library, { failure: reasonOf(error) });
    }
  }
  library.isReading = false;
}

/** Calls `draw` on every change of the library until the view ends. */
function watch({ signal, host }, draw) {
  const view = { signal, host, library: libraryOf(host), draw };
  view.library.views.add(view);
  signal.addEventListener("abort", () => view.library.views.delete(view), { once: true });
  return view;
}

/** Puts `prompt` in place of the one with `id`, or removes that one when `prompt` is `null`. */
function replace({ library }, scope, id, prompt) {
  library.changes += 1;
  if (library.lists === null) return;
  const others = library.lists[scope].filter((each) => each.id !== id);
  publish(library, { lists: { ...library.lists, [scope]: prompt ? [...others, prompt] : others } });
}

async function save(view, scope, { id, title, text, revision = null }) {
  const result = await call(view, "save", { scope, id, title, text, revision });
  replace(view, scope, id, result.saved ? result.prompt : result.current);
  return result;
}

async function remove(view, scope, { id, revision = null }) {
  const result = await call(view, "delete", { scope, id, revision });
  replace(view, scope, id, result.deleted ? null : result.current);
  return result;
}

const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byTitle = (a, b) => compare(a.title, b.title);

/** The prompts that hold every word of `query`, by title, with those that match in the title first. */
export function findPrompts(prompts, query) {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const holds = (text) => words.every((word) => text.toLowerCase().includes(word));
  const titled = [];
  const others = [];
  for (const prompt of prompts.toSorted(byTitle)) {
    if (holds(prompt.title)) titled.push(prompt);
    else if (holds(`${prompt.title}\n${prompt.text}`)) others.push(prompt);
  }
  return [...titled, ...others];
}

function newId({ crypto }) {
  // `crypto.randomUUID` is missing when Kiroshi is opened over plain HTTP.
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/u, "$1-$2-$3-$4-$5");
}

// --- A prompt from a message -----------------------------------------------------------------------------

/** What a person attached or cited stands in a message as a link of T3 Code's own, which belongs to that message. */
const OWN_LINK = /!?\[([^[\]\n]{0,512})\]\((t3-(?:context|citation):[^\s)[]+)\)/gu;
/** Of a citation, what the person wrote about it. */
const commentIn = (url) => URL.parse(url)?.searchParams.get("comment") ?? "";

/** The words of a message as a prompt can hold them, with the names of attachments. Nothing when it has no words beside those. */
export function wordsOf(text) {
  const words = text.replace(OWN_LINK, (_, _name, url) => commentIn(url));
  return words.trim() === "" ? "" : text.replace(OWN_LINK, (_, name, url) => (url.startsWith("t3-citation:") ? commentIn(url) : name)).trim();
}

/** The first sentence of a text as its title, or its first part when that says something by itself. */
export function titleOf(text) {
  const [line = ""] = text.trim().split(/\s*\n/u, 1);
  const [sentence] = line.split(/[.!?:](?=\s|$)/u, 1);
  const [part] = sentence.split(/[,;](?=\s)/u, 1);
  const title = !/[\p{L}\p{N}]/u.test(sentence) ? line : part.trim().split(/\s+/u, 3).length < 3 ? sentence.trim() : part.trim();
  if (title.length <= TITLE_MAX_LENGTH) return title;
  // At a word's end when there is one, and never within a character.
  const start = title.slice(0, TITLE_MAX_LENGTH);
  return start.slice(0, start.lastIndexOf(" ") > 0 ? start.lastIndexOf(" ") : undefined).replace(/[\uD800-\uDBFF]$/u, "");
}

// --- Elements --------------------------------------------------------------------------------------------

const STYLES = `
.wyrd-prompts {
  display: grid; grid-template-columns: minmax(0, 1fr); color: var(--foreground); font-size: 0.875rem; line-height: 1.25rem; overflow-wrap: anywhere;
  [hidden] { display: none; }
  &.popup { width: min(21.25rem, calc(100vw - 4rem)); }
  &.settings { gap: 2px; }
  .muted { color: var(--muted-foreground); }
  .alert { color: var(--destructive-foreground); }
  .line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .small, h4 { font-size: 0.75rem; line-height: 1rem; }
  h4 { padding: 6px 8px; font-weight: 500; color: var(--muted-foreground); }
  .end { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }

  /* The name of T3 Code's field stays for assistive technology, and the icon says it to everyone else. */
  .search { position: relative; }
  .search label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .search input { padding-inline-start: 30px; }
  .search > svg { position: absolute; z-index: 1; inset-block: 0; inset-inline-start: 9px; margin-block: auto; width: 16px; height: 16px; color: var(--muted-foreground); pointer-events: none; }

  .results { max-height: min(16.25rem, 45dvh); margin-top: 4px; overflow-y: auto; overscroll-behavior: contain; }
  .option { min-height: 28px; padding: 4px 8px; border-radius: var(--radius-sm); cursor: pointer; }
  .option[aria-selected="true"] { background: color-mix(in srgb, var(--foreground) 9%, transparent); }
  /* Two lines at most, so that the entry under the pointer stays there when the one before it closes. */
  .option .small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--muted-foreground); }
  .notice:not(:empty) { display: grid; justify-items: start; gap: 8px; padding: 8px; }
  .foot { margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--border); gap: 2px; }

  .prompt { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-width: 0; padding-block: 6px; }
  .prompt > :first-child { flex: 1 1 12rem; min-width: 0; }
  @media (hover: hover) { .prompt:not(:hover, :focus-within) > .icons { opacity: 0; } }
  /* Opening another form would lose what was typed in this one. */
  &.editing .icons { visibility: hidden; }
  .other { flex-basis: 100%; display: grid; gap: 4px; }
  .body { max-height: 10rem; overflow: auto; white-space: pre-wrap; }

  form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
  &.settings :is(h4, .notice) { padding-inline: 0; }
  &.settings .notice:not(:empty) { grid-auto-flow: column; justify-content: start; align-items: center; }
  &.settings form { padding-block: 8px; }
  .field { display: grid; gap: 6px; }
  .field > label { font-weight: 500; }
  textarea {
    width: 100%; min-height: 8rem; max-height: 40dvh; field-sizing: content; resize: none; padding: 5px 9px; outline: none; overflow-wrap: anywhere;
    background: var(--background); border: 1px solid var(--input); border-radius: var(--radius-lg);
  }
  :root.dark & textarea { background: color-mix(in srgb, var(--input) 32%, transparent); }
  textarea:focus-visible { border-color: var(--ring); box-shadow: inset 0 0 0 3px color-mix(in srgb, var(--ring) 24%, transparent); }
  textarea[aria-invalid="true"] { border-color: color-mix(in srgb, var(--destructive) 36%, transparent); }
  .share { display: flex; align-items: center; gap: 8px; width: fit-content; cursor: pointer; }
  .share input { appearance: none; display: grid; width: 16px; height: 16px; border: 1px solid var(--input); border-radius: 4px; cursor: inherit; }
  .share input:checked { background: var(--primary); border-color: var(--primary); }
  .share input:checked::before { content: ""; place-self: center; width: 8px; height: 4px; margin-top: -2px; border: solid var(--primary-foreground); border-width: 0 0 2px 2px; rotate: -45deg; }
  .share input:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
  @media (width < 40rem) {
    font-size: 1rem; line-height: 1.5rem;
    .option { min-height: 32px; }
  }
}`;

function createElements(document) {
  return (tag, attributes, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  };
}

function drawing(document, svg) {
  const template = document.createElement("template");
  template.innerHTML = svg;
  const drawn = template.content.firstElementChild;
  drawn.setAttribute("aria-hidden", "true");
  return drawn;
}

/** Puts `nodes` into `parent` and leaves those alone that are in place, so that a form keeps its cursor. */
function arrange(parent, nodes) {
  const kept = new Set(nodes);
  for (const child of [...parent.children]) if (!kept.has(child)) child.remove();
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
}

const focusKey = (root, ...keys) => {
  const nodes = [...root.querySelectorAll("[data-key]")];
  keys.map((key) => nodes.find((node) => node.dataset.key === key)).find(Boolean)?.focus();
};

function keyed(node, key) {
  node.dataset.key = key;
  return node;
}

/** The start of a prompt's text on one line. */
const previewOf = ({ text }) => text.trim().slice(0, PREVIEW_LENGTH).replaceAll(/\s+/gu, " ");

/** A team prompt as somebody else left it, in full, so that a person decides about what they have seen. */
const otherVersion = (h, message, { title, text }) =>
  h(
    "section",
    { class: "other", role: "alert" },
    h("p", {}, message),
    h("p", { dir: "auto" }, title),
    h("p", { class: "body muted", dir: "auto", tabindex: "0", "aria-label": "Text of the other version" }, text),
  );

const authorOf = ({ updatedBy }) => updatedBy?.name ?? "Someone";

let elements = 0;
/** The document has more than this plugin in it, so each view has ids of its own. */
const newPrefix = () => `wyrd-prompts-${(elements += 1)}`;

// --- The form -------------------------------------------------------------------------------------------

/** Reads the form. The limits match the `save` operation in package.json. */
export function parsePromptForm(form) {
  const title = form.title.trim();
  const errors = {};
  if (title === "" || title.length > TITLE_MAX_LENGTH) errors.title = `Enter a title of up to ${TITLE_MAX_LENGTH} characters.`;
  if (form.text.trim() === "") errors.text = "Enter the text to insert.";
  else if (form.text.length > TEXT_MAX_LENGTH) errors.text = `This text has ${form.text.length.toLocaleString()} characters. A prompt holds up to ${TEXT_MAX_LENGTH.toLocaleString()}.`;
  return { title, text: form.text, errors };
}

/**
 * A form for one prompt. `scope` is `null` for a new prompt, which a person can share. `onSaved` gets the
 * scope and the saved prompt, and `onCancel` runs when a person gives up what they typed.
 */
function createForm({ h, window, view, scope, prompt, onSaved, onCancel }) {
  const { parts } = view.host;
  const prefix = newPrefix();
  const id = prompt.id ?? newId(window);
  let revision = prompt.revision ?? null;
  let isBusy = false;

  const title = parts.textField({ label: "Title", value: prompt.title ?? "" });
  title.input.autocomplete = "off";
  const textError = h("p", { id: `${prefix}-error`, class: "small alert", role: "alert" });
  const area = h("textarea", { id: `${prefix}-text`, dir: "auto", "aria-describedby": textError.id });
  area.value = prompt.text ?? "";
  const text = {
    input: area,
    element: h("div", { class: "field" }, h("label", { for: area.id }, "Text"), area, textError),
    setError(message) {
      textError.textContent = message;
      textError.hidden = message === "";
      area.setAttribute("aria-invalid", String(message !== ""));
    },
  };
  text.setError("");
  const fields = { title, text };
  for (const { input, setError } of Object.values(fields)) input.addEventListener("input", () => setError(""));

  const share = h("input", { type: "checkbox" });
  const conflict = h("div", { hidden: "" });
  const failure = h("p", { role: "alert", class: "alert", hidden: "" });
  const submit = parts.button({ label: "Save", weight: "main" });
  const cancel = parts.button({ label: "Cancel", weight: "quiet", activate: () => isBusy || onCancel() });

  /** The buttons are not `disabled` meanwhile, because a disabled button loses the focus. */
  function setBusy(next) {
    isBusy = next;
    for (const button of [submit, cancel]) button.setAttribute("aria-disabled", String(next));
  }

  /** Somebody else got there first. What was typed stays, and saving it again is a decision. */
  function showConflict(current) {
    revision = current?.revision ?? null;
    submit.textContent = current ? "Replace with mine" : "Save mine as new";
    cancel.textContent = "Discard mine";
    conflict.replaceChildren(
      current
        ? otherVersion(h, `${authorOf(current)} changed this prompt while you were editing, so yours is not saved yet. This is the other version:`, current)
        : h("p", { role: "alert" }, "Someone deleted this prompt while you were editing, so yours is not saved."),
    );
    conflict.hidden = false;
    submit.focus();
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (isBusy) return;
    const { errors, ...entered } = parsePromptForm({ title: title.input.value, text: area.value });
    for (const [key, field] of Object.entries(fields)) field.setError(errors[key] ?? "");
    const wrong = Object.keys(fields).find((key) => errors[key]);
    if (wrong) return fields[wrong].input.focus();

    const target = scope ?? (share.checked ? "team" : "mine");
    failure.hidden = true;
    setBusy(true);
    try {
      const result = await save(view, target, { id, ...entered, revision });
      if (view.signal.aborted) return;
      if (result.saved) onSaved(target, result.prompt);
      else showConflict(result.current);
    } catch (error) {
      failure.textContent = reasonOf(error);
      failure.hidden = false;
    } finally {
      setBusy(false);
    }
  }

  /** Marks the title from its end to its start, so that the start is in view and typing replaces it. */
  function focus() {
    title.input.focus();
    title.input.setSelectionRange(0, title.input.value.length, "backward");
  }

  const element = h(
    "form",
    { onsubmit: (event) => void onSubmit(event), novalidate: "", "aria-label": scope ? `Edit ${quoted(prompt)}` : "New prompt" },
    conflict,
    title.element,
    text.element,
    !scope && h("label", { class: "share" }, share, "Share with my team"),
    failure,
    h("div", { class: "end" }, cancel, submit),
  );
  return { element, id, focus };
}

// --- The popup to pick from ------------------------------------------------------------------------------

const REFUSALS = {
  "no-composer": (what) => `Your ${what} is not in reach right now.`,
  "other-thread": () => "You moved to another thread. Try again to use this one.",
  "not-accepting": (what) => `Your ${what} cannot take text right now. Try again in a moment.`,
};
const refusalOf = ({ reason }, what) => REFUSALS[reason]?.(what) ?? "That did not work. Try again.";

/** The popup is the same for a message and for a comment. `what` is the word for it. */
const popupFor = (what) => (context) => {
  const { element, scope, host, signal } = context;
  const { parts } = host;
  const document = element.ownerDocument;
  const h = createElements(document);
  const prefix = newPrefix();

  let { thread } = scope;
  let form = null;
  /** The entries on screen, in order, and the one that Enter inserts. */
  let rows = [];
  let active = null;
  /** While the pointer is on the list, its entries stay where they are. */
  let isPointing = false;
  let isOutdated = false;

  const { element: field, input: search } = parts.textField({ label: "Search prompts" });
  Object.assign(search, { autocomplete: "off", placeholder: "Search prompts", spellcheck: false });
  for (const [name, value] of Object.entries({ role: "combobox", "aria-controls": `${prefix}-results`, "aria-autocomplete": "list" })) search.setAttribute(name, value);
  search.addEventListener("input", () => draw(null));
  search.addEventListener("keydown", onKey);
  const searchBox = h("div", { class: "search" }, field, drawing(document, SEARCH));

  const results = h("div", {
    id: `${prefix}-results`,
    class: "results",
    role: "listbox",
    "aria-label": "Prompts",
    onpointerenter: () => (isPointing = true),
    onpointerleave() {
      isPointing = false;
      if (isOutdated) draw();
    },
  });
  const notice = h("div", { class: "notice", role: "status" });
  const complain = (message) => notice.replaceChildren(h("p", { role: "alert", class: "alert" }, message));
  const foot = h(
    "div",
    { class: "foot end" },
    parts.iconButton(`Save this ${what} as a prompt`, SAVE, saveText),
    parts.iconButton("Manage prompts", SETTINGS, () => {
      host.openSettings();
      host.close();
    }),
  );
  const browse = h("div", {}, searchBox, results, notice, foot);
  const root = h("div", { class: "wyrd-prompts popup" }, browse);
  element.append(h("style", {}, STYLES), root);

  /** Marks one entry and shows its text. The others show their title alone. */
  function setActive(row) {
    if (active) {
      active.node.setAttribute("aria-selected", "false");
      active.preview.remove();
    }
    active = row ?? null;
    if (!row) return search.removeAttribute("aria-activedescendant");
    row.node.setAttribute("aria-selected", "true");
    row.node.append(row.preview);
    search.setAttribute("aria-activedescendant", row.node.id);
  }

  function onKey(event) {
    // Enter that ends an input method's composition chooses nothing.
    if (event.isComposing || !active) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      setActive(rows.at((rows.indexOf(active) + step) % rows.length));
      active.node.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") choose(active);
    else return;
    event.preventDefault();
  }

  function choose({ prompt }) {
    const result = host.insertComposerText(prompt.text, { thread });
    if (result.ok) return host.close();
    complain(refusalOf(result, what));
  }

  function saveText() {
    const result = host.readComposerText({ thread });
    if (!result.ok) return complain(refusalOf(result, what));
    const text = wordsOf(result.text);
    if (text === "") return complain(`Your ${what} is empty. Write what you want to save first.`);
    openForm({ title: titleOf(text), text });
  }

  function rowOf(scope, prompt, index) {
    const node = h(
      "div",
      {
        id: `${prefix}-${scope}-${index}`,
        class: "option",
        role: "option",
        "aria-selected": "false",
        // The search field keeps the focus, so that a person can go on typing.
        onpointerdown: (event) => event.preventDefault(),
        onmousedown: (event) => event.preventDefault(),
        onpointermove: () => active === row || setActive(row),
        onclick: () => choose(row),
      },
      h("div", { class: "line", dir: "auto" }, prompt.title),
    );
    const row = { key: keyOf(scope, prompt), prompt, node, preview: h("div", { class: "small", dir: "auto" }, previewOf(prompt)) };
    return row;
  }

  /** Draws what the search finds, with the entry of this `key` marked, or else the first one. */
  function draw(key = active?.key) {
    if (form) return;
    isOutdated = false;
    const { lists, failure } = view.library;
    const groups = GROUPS.map(({ scope, title }) => ({ scope, title, rows: lists ? findPrompts(lists[scope], search.value).map((prompt, index) => rowOf(scope, prompt, index)) : [] })).filter((group) => group.rows.length > 0);
    rows = groups.flatMap((group) => group.rows);
    results.replaceChildren(
      ...groups.map((group) =>
        h("div", { role: "group", "aria-labelledby": `${prefix}-${group.scope}` }, h("h4", { id: `${prefix}-${group.scope}`, role: "presentation" }, group.title), ...group.rows.map(({ node }) => node)),
      ),
    );
    setActive(rows.find((row) => row.key === key) ?? rows[0]);
    results.hidden = rows.length === 0;
    search.setAttribute("aria-expanded", String(rows.length > 0));

    const hasNone = lists !== null && lists.mine.length + lists.team.length === 0;
    const held = document.activeElement;
    searchBox.hidden = hasNone || (lists === null && failure !== null);
    notice.replaceChildren(
      ...[
        failure && h("p", { role: "alert", class: "alert" }, failure),
        failure && keyed(parts.button({ label: "Try again", activate: () => load(view) }), "retry"),
        !failure && lists === null && h("p", { class: "muted" }, "Loading prompts…"),
        !failure && hasNone && h("p", { class: "muted" }, "No prompts yet."),
        !failure && hasNone && keyed(parts.button({ label: "Add a prompt", activate: () => openForm({}) }), "add"),
        lists !== null && !hasNone && rows.length === 0 && h("p", { class: "muted" }, "No prompt has these words."),
      ].filter(Boolean),
    );
    if (searchBox.hidden && (held === search || !held?.isConnected)) focus();
  }

  function openForm(prompt) {
    const close = (key) => {
      form = null;
      root.replaceChildren(browse);
      isPointing = false;
      draw(key);
      focus();
    };
    form = createForm({ h, window: document.defaultView, view, scope: null, prompt, onCancel: () => close(), onSaved: (saved, { id }) => close(keyOf(saved, { id })) });
    root.replaceChildren(form.element);
    form.focus();
  }

  function focus() {
    if (form) form.focus();
    else if (searchBox.hidden) focusKey(root, "add", "retry");
    else search.focus();
  }

  const view = watch(context, () => (isPointing && rows.length > 0 ? void (isOutdated = true) : draw()));
  load(view);
  draw();
  return {
    update: (next) => void ({ thread } = next),
    focus,
  };
};

// --- The button under a person's message ------------------------------------------------------------------

function mountMessageButton(context) {
  const { element, host } = context;
  const { defaultView: window } = element.ownerDocument;
  let text = "";
  let view = null;
  let label = "";
  let isSaving = false;

  function show(next, svg, press) {
    if (next === label) return;
    label = next;
    element.replaceChildren(...(next ? [host.parts.iconButton(next, svg, press)] : []));
  }

  function draw() {
    if (isSaving) return;
    const lists = view?.library.lists;
    const canSave = lists && text !== "" && text.length <= TEXT_MAX_LENGTH && !GROUPS.some(({ scope }) => lists[scope].some((prompt) => prompt.text === text));
    show(canSave ? "Save as a prompt" : "", PROMPT, () => void press());
  }

  async function press() {
    if (isSaving) return;
    // Like T3 Code's own copy button, it says for a moment that it worked. Then it has nothing left to do.
    isSaving = true;
    try {
      await save(view, "mine", { id: newId(window), title: titleOf(text), text });
      if (view.signal.aborted) return;
      show("Saved as a prompt", CHECK, () => {});
      await new Promise((resolve) => setTimeout(resolve, CONFIRMATION_MS));
    } catch (error) {
      if (!view.signal.aborted) host.notify({ type: "error", title: "The message was not saved as a prompt.", description: reasonOf(error) });
    }
    isSaving = false;
    if (!view.signal.aborted) draw();
  }

  function update({ message }) {
    text = message.role === "user" ? wordsOf(message.text) : "";
    if (text && !view) {
      view = watch(context, draw);
      if (view.library.lists === null && !view.library.isReading) void read(view.library);
    }
    draw();
  }
  update(context.scope);
  return { update };
}

// --- Settings → Plugins ----------------------------------------------------------------------------------

const dateOf = ({ updatedAt }) => new Date(updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" });

function mountPanel(context) {
  const { element, host, signal } = context;
  const { parts } = host;
  const document = element.ownerDocument;
  const h = createElements(document);
  const root = h("div", { class: "wyrd-prompts settings" });
  element.append(h("style", {}, STYLES), root);
  const notice = h("div", { class: "notice", role: "status" });

  let isBusy = false;
  /** The open form and the key of the prompt that it edits, which is `null` for a new one. */
  let form = null;
  /**
   * The prompt that a person is asked about before it is deleted, as `{ scope, prompt, isChanged }`. It keeps
   * the version they were asked about, whatever a read brings, so Kiroshi refuses to delete another one.
   */
  let asked = null;

  const say = (message, action) => notice.replaceChildren(...[message && h("p", {}, message), action].filter(Boolean));

  /** Runs one change to the prompts, and explains a failure. */
  async function change(work) {
    if (isBusy) return;
    isBusy = true;
    try {
      await work();
    } catch (error) {
      if (!signal.aborted) notice.replaceChildren(h("p", { role: "alert", class: "alert" }, reasonOf(error)));
    }
    isBusy = false;
  }

  const removePrompt = (scope, prompt) =>
    change(async () => {
      const result = await remove(view, scope, prompt);
      if (signal.aborted) return;
      asked = result.current ? { scope, prompt: result.current, isChanged: true } : null;
      if (asked) say();
      else if (result.deleted) say(`Deleted ${quoted(prompt)}.`, keyed(parts.button({ label: "Undo", activate: () => void restore(scope, prompt) }), "undo"));
      else say(`Someone else already deleted ${quoted(prompt)}.`);
      draw();
      focusKey(root, asked ? `keep ${keyOf(scope, prompt)}` : "undo", "add");
    });

  const restore = (scope, prompt) =>
    change(async () => {
      const result = await save(view, scope, { ...prompt, revision: null });
      if (signal.aborted) return;
      say(result.saved ? "" : `Someone else already restored ${quoted(prompt)}.`);
      focusKey(root, `edit ${keyOf(scope, prompt)}`);
    });

  function openForm(scope, prompt) {
    const close = (key) => {
      form = null;
      draw();
      focusKey(root, key, "add");
    };
    const { element: node, focus } = createForm({
      h,
      window: document.defaultView,
      view,
      scope,
      prompt,
      onCancel: () => close(scope ? `edit ${keyOf(scope, prompt)}` : "add"),
      onSaved: (saved, { id }) => close(`edit ${keyOf(saved, { id })}`),
    });
    form = { key: scope && keyOf(scope, prompt), node };
    asked = null;
    say();
    draw();
    focus();
  }

  function ask(next, key) {
    asked = next;
    say();
    draw();
    focusKey(root, key);
  }

  /** The rows by key, each with what it was drawn for. There can be hundreds, and a press changes one or two. */
  const rows = new Map();

  function rowOf(scope, prompt) {
    const key = keyOf(scope, prompt);
    if (form?.key === key) return form.node;
    const question = asked && keyOf(asked.scope, asked.prompt) === key ? asked : null;
    const drawnFor = JSON.stringify([prompt, question]);
    if (rows.get(key)?.drawnFor !== drawnFor) rows.set(key, { drawnFor, node: createRow(scope, prompt, question) });
    return rows.get(key).node;
  }

  function createRow(scope, prompt, question) {
    const key = keyOf(scope, prompt);
    return h(
      "div",
      { class: "prompt" },
      h(
        "div",
        {},
        h("div", { class: "line", dir: "auto", title: prompt.title }, prompt.title),
        h("div", { class: "line small muted", dir: "auto" }, previewOf(prompt)),
        scope === "team" && h("div", { class: "small muted" }, `${authorOf(prompt)} changed it on ${dateOf(prompt)}`),
      ),
      question?.isChanged && otherVersion(h, `${authorOf(question.prompt)} changed this prompt in the meantime, so it is not deleted. This is the new version:`, question.prompt),
      question
        ? h(
            "div",
            { class: "end", role: "group", "aria-label": `Delete ${quoted(question.prompt)}` },
            h("p", {}, scope === "team" ? "Delete it for everyone?" : "Delete it?"),
            keyed(parts.button({ label: "Keep", weight: "quiet", activate: () => ask(null, `delete ${key}`) }), `keep ${key}`),
            parts.button({ label: "Delete", activate: () => void removePrompt(scope, question.prompt) }),
          )
        : h(
            "div",
            { class: "end icons" },
            keyed(parts.iconButton(`Edit ${quoted(prompt)}`, PENCIL, () => openForm(scope, prompt)), `edit ${key}`),
            keyed(parts.iconButton(`Delete ${quoted(prompt)}`, TRASH, () => ask({ scope, prompt }, `keep ${key}`)), `delete ${key}`),
          ),
    );
  }

  function draw() {
    const { lists, failure } = view.library;
    const keys = new Set(lists && GROUPS.flatMap(({ scope }) => lists[scope].map((prompt) => keyOf(scope, prompt))));
    // Someone else can delete the prompt that a person is still asked about.
    if (asked && !isBusy && lists && !keys.has(keyOf(asked.scope, asked.prompt))) {
      say(`Someone else already deleted ${quoted(asked.prompt)}.`);
      asked = null;
    }
    // A form without its row stays, and saves what was typed as a new prompt.
    const isOrphan = form !== null && (form.key === null || !lists || !keys.has(form.key));
    const key = root.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    root.classList.toggle("editing", form !== null);
    for (const known of rows.keys()) if (lists && !keys.has(known)) rows.delete(known);
    arrange(
      root,
      [
        failure && h("p", { role: "alert", class: "alert" }, failure),
        failure && h("div", {}, keyed(parts.button({ label: "Try again", activate: () => load(view) }), "retry")),
        !failure && lists === null && h("p", { class: "muted", role: "status" }, "Loading prompts…"),
        isOrphan && form.node,
        lists && form === null && h("div", {}, keyed(parts.button({ label: "Add a prompt", activate: () => openForm(null, {}) }), "add")),
        notice,
        ...GROUPS.flatMap(({ scope, title }) => (lists?.[scope].length ? [h("h4", {}, title), ...lists[scope].toSorted(byTitle).map((prompt) => rowOf(scope, prompt))] : [])),
      ].filter(Boolean),
    );
    if (key && !root.contains(document.activeElement)) focusKey(root, key);
  }

  const view = watch(context, draw);
  load(view);
  draw();
  // The Controller may have become able to answer since.
  return { update: () => void (view.library.failure && load(view)) };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.4",
  contributions: [
    { point: "composer-button", id: "quick-prompts", title: "Quick Prompts", icon: PROMPT, mount: popupFor("message") },
    { point: "cite-button", id: "comment", title: "Quick Prompts", icon: PROMPT, mount: popupFor("comment") },
    { point: "message-action", id: "save-message", title: "Under your own messages", mount: mountMessageButton },
    { point: "settings-section", id: "prompts", title: "Prompts", mount: mountPanel },
  ],
};

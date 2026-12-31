// Kiroshi frontend contract 1.4. Kiroshi loads this file alone into T3 Code, so it imports nothing.
//
// Three places show one list of a thread: its surface in the side panel has all bookmarks, the thread
// details have the pinned ones, and the button under an answer has the links that are not there yet.

const PLUGIN_ID = "wyrd.bookmarks";
const CONFIRMATION_MS = 2_000;
const TITLE_MAX_LENGTH = 200;
const URL_MAX_LENGTH = 4_000;
const LINKS_PER_CALL = 100;

// Lucide's icons, which are T3 Code's too: https://lucide.dev (ISC).
const icon = (shape) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shape}</svg>`;
const BOOKMARK = icon('<path d="M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"/>');
const BOOKMARK_PLUS = icon('<path d="M12 7v6"/><path d="M15 10H9"/><path d="M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"/>');
const CHECK = icon('<path d="M20 6 9 17l-5-5"/>');
const PIN = icon('<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>');
const PIN_OFF = icon('<path d="M12 17v5"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/><path d="m2 2 20 20"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/>');
const MORE = icon('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>');
const COPY = icon('<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>');
const PENCIL = icon('<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>');
const TRASH = icon('<path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>');
const PLUS = icon('<path d="M5 12h14"/><path d="M12 5v14"/>');
const LINK = icon('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>');
const BOARD = icon('<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M8 7v7"/><path d="M12 7v4"/><path d="M16 7v9"/>');
const DOCUMENT = icon('<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>');
const SITE = icon('<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>');
const KINDS = { board: BOARD, document: DOCUMENT, site: SITE };
const iconOf = ({ kind }) => KINDS[kind] ?? LINK;

// --- A thread's bookmarks, shared by all places ---------------------------------------------------------

/** What this window knows of each thread. Another sign-in has another signal, and so starts with nothing. */
const signIns = new WeakMap();

function knownOf({ signInSignal }, thread) {
  if (!signIns.has(signInSignal)) signIns.set(signInSignal, new Map());
  const threads = signIns.get(signInSignal);
  const key = JSON.stringify([thread.environmentId, thread.threadId]);
  if (!threads.has(key)) threads.set(key, { bookmarks: null, revision: -1, views: new Set(), isReading: false, isStale: false });
  return threads.get(key);
}

const call = async ({ host, thread, signal }, name, input = {}) =>
  (await host.callOperation(`${PLUGIN_ID}/v1/${name}`, { target: { kind: "controller" }, thread, input, signal })).result;

/** Shows `bookmarks` everywhere, unless they are older than what is shown, as a slow answer can be. */
function take(known, { bookmarks, revision }) {
  if ((revision ?? 0) <= known.revision) return;
  known.revision = revision ?? 0;
  known.bookmarks = bookmarks;
  for (const view of [...known.views]) view.draw();
}

/** Reads the bookmarks once, however many views ask meanwhile, and once more when they change during that. */
async function read(known) {
  known.isStale = true;
  if (known.isReading) return;
  known.isReading = true;
  while (known.isStale && known.views.size > 0) {
    // All views hear of the same change, one after the other.
    await null;
    known.isStale = false;
    const [view] = known.views;
    if (!view) break;
    try {
      take(known, await call(view, "list"));
    } catch (error) {
      // The view that asked is gone, so another one asks.
      if (view.signal.aborted) known.isStale = true;
      else if (known.bookmarks === null) for (const each of [...known.views]) each.fail?.(error);
    }
  }
  known.isReading = false;
}

/** Calls `draw` on every change of the thread's bookmarks, whoever makes it, until the view ends. */
function watch({ scope: { thread }, signal, host }, { draw, fail }) {
  const known = knownOf(host, thread);
  const view = { thread, signal, host, known, draw, fail };
  known.views.add(view);
  signal.addEventListener("abort", () => known.views.delete(view), { once: true });
  host.onDataChange({ owner: "thread", thread }, () => void read(known));
  // While another view shows the thread, what is known is up to date.
  if (known.views.size === 1 || (known.bookmarks === null && !known.isReading)) void read(known);
  return view;
}

/** Makes a change and shows it. Answers whether it was made, and says why when it was not. */
async function change(view, name, input) {
  try {
    take(view.known, await call(view, name, input));
    return true;
  } catch ({ message }) {
    if (!view.signal.aborted) view.host.notify({ type: "error", title: "The bookmarks were not changed.", description: message });
    return false;
  }
}

// --- The links of an answer -----------------------------------------------------------------------------

// The text is read once from its start to its end, and none of these patterns can try a stretch of it in
// many ways. An answer can hold anything, and it is read again each time it grows.

/** What begins or ends something: a block of code, code in a line, a bracket, an escape or an address. */
const TOKEN = /^ {0,3}(?:`{3,}|~{3,})|`+|!?\[|\]|\\[\s\S]|https?:\/\//gimu;
/** What stands behind the brackets of a link: its address, and perhaps a short title in quotes. */
const TARGET = /\(\s*<?(https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))+)>?(?:\s+(?:"[^"]{0,300}"|'[^']{0,300}'|\([^()]{0,300}\)))?\s*\)/iuy;
const ADDRESS = /[^\s<>"`|\\]+/uy;
/** Within brackets an address ends with them, because it can be the text of a link. */
const ADDRESS_IN_BRACKETS = /[^\s<>"`|\\\]]+/uy;

function find(pattern, text, index) {
  pattern.lastIndex = index;
  return pattern.exec(text);
}

/** Where the code ends that `mark` begins at `index`, or `null` when it begins none. `unpaired` has the lengths of marks without a partner. */
function endOfCode(text, index, mark, unpaired) {
  const { length, 0: sign } = mark.trimStart();
  const start = index + mark.length;
  if (length >= 3 && (index === 0 || text[index - 1] === "\n")) {
    const nextLine = text.indexOf("\n", start) + 1 || text.length + 1;
    // With a backtick behind it, a fence of backticks is code in a line.
    if (sign === "~" || !text.slice(start, nextLine).includes("`")) {
      const closing = find(new RegExp(`^ {0,3}${sign}{${length},}[ \\t]*$`, "gmu"), text, nextLine);
      return closing ? closing.index + closing[0].length : text.length;
    }
  }
  if (unpaired.has(length)) return null;
  const marks = /`+/gu;
  for (let next = find(marks, text, start); next; next = marks.exec(text)) if (next[0].length === length) return marks.lastIndex;
  unpaired.add(length);
  return null;
}

/** A bare address without the punctuation of the sentence around it. */
function trimmed(address) {
  let surplus = address.split(")").length - address.split("(").length;
  let end = address.length;
  while (end > 0 && (".,;:!?'*_~]".includes(address[end - 1]) || (address[end - 1] === ")" && surplus-- > 0))) end -= 1;
  return address.slice(0, end);
}

const plain = (title) =>
  title.slice(0, 1_000).replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/[*`~]|(?<!\w)_|_(?!\w)/gu, "").replace(/\\(.)/gu, "$1").replace(/\s+/gu, " ").trim().slice(0, TITLE_MAX_LENGTH);

/** The links in a Markdown text, in their order, as `{ start, address, title? }`. */
function readLinks(markdown) {
  const found = [];
  const brackets = [];
  const unpaired = new Set();
  let index = 0;
  for (let token = find(TOKEN, markdown, 0); token; token = find(TOKEN, markdown, index)) {
    const { 0: mark, index: start } = token;
    index = start + mark.length;
    if (mark[0] === "\\") continue;
    if (mark.endsWith("[")) {
      brackets.push({ start, end: index, isImage: mark[0] === "!" });
    } else if (mark === "]") {
      const opening = brackets.pop();
      const target = opening && find(TARGET, markdown, index);
      if (!target) continue;
      index = TARGET.lastIndex;
      // An address or an image within the text of a link is a part of that link.
      while (found.at(-1)?.start > opening.start) found.pop();
      if (opening.isImage) continue;
      found.push({ start: opening.start, address: target[1], title: markdown.slice(opening.end, start) });
      brackets.length = 0;
    } else if (/^h/iu.test(mark)) {
      const pattern = brackets.length > 0 ? ADDRESS_IN_BRACKETS : ADDRESS;
      const rest = find(pattern, markdown, index);
      if (!rest) continue;
      index = pattern.lastIndex;
      found.push({ start, address: trimmed(mark + rest[0]) });
    } else {
      index = endOfCode(markdown, start, mark, unpaired) ?? index;
    }
  }
  return found;
}

/** The web links that a Markdown text shows, each once, with their text as the title when they have one. */
export function linksIn(markdown) {
  const links = new Map();
  for (const { address, title: text = "" } of readLinks(markdown)) {
    const url = URL.parse(address)?.href;
    if (!url || url.length > URL_MAX_LENGTH) continue;
    const title = plain(text);
    if (!links.get(url)?.title) links.set(url, { url, ...(title && { title }) });
  }
  return [...links.values()];
}

const nameOf = ({ title, url }) => title ?? url.replace(/^https?:\/\//u, "").replace(/\/$/u, "");

function mountAnswerButton(context) {
  const { element, host } = context;
  let links = [];
  /** The links that are not on the list yet, as it is now. */
  let left = [];
  let view = null;
  let label = "";
  let confirming = false;

  function show(next, svg, press) {
    if (next === label) return;
    label = next;
    element.replaceChildren(...(next ? [host.parts.iconButton(next, svg, press)] : []));
  }

  function draw() {
    if (confirming || view === null || view.known.bookmarks === null) return;
    left = links.filter(({ url }) => !view.known.bookmarks.some((bookmark) => bookmark.url === url));
    if (left.length === 0) return show("");
    show(left.length === 1 ? `Bookmark ${nameOf(left[0])}` : `Bookmark ${left.length} links`, BOOKMARK_PLUS, () => void save());
  }

  async function save() {
    if (confirming) return;
    // Like T3 Code's own copy button, it says for a moment that it worked. Then it has nothing left to do.
    confirming = true;
    let isSaved = true;
    for (let from = 0; isSaved && from < left.length; from += LINKS_PER_CALL) isSaved = await change(view, "add", { links: left.slice(from, from + LINKS_PER_CALL) });
    if (view.signal.aborted) return;
    if (isSaved) {
      show("Bookmarked", CHECK, () => {});
      await new Promise((resolve) => setTimeout(resolve, CONFIRMATION_MS));
    }
    confirming = false;
    if (!view.signal.aborted) draw();
  }

  function update({ message }) {
    links = message.role === "assistant" ? linksIn(message.text) : [];
    if (links.length > 0) view ??= watch(context, { draw });
    draw();
  }
  update(context.scope);
  return { update };
}

// --- The pinned bookmarks in the thread details ---------------------------------------------------------

function mountPinned(context) {
  const { element, host } = context;
  let shown = "[]";
  const view = watch(context, { draw });

  function draw() {
    const pinned = (view.known.bookmarks ?? []).filter((bookmark) => bookmark.pinned);
    if (JSON.stringify(pinned) === shown) return;
    shown = JSON.stringify(pinned);
    element.replaceChildren(
      ...pinned.map((bookmark) => host.parts.row({ icon: iconOf(bookmark), label: bookmark.title, href: bookmark.url })),
    );
  }
  draw();
}

// --- The surface in the side panel ----------------------------------------------------------------------

const STYLES = `
.wyrd-bookmarks {
  display: grid; color: var(--foreground); font-size: 0.875rem; line-height: 1.25rem;
  h2 { padding: 4px 8px; font-size: 0.75rem; line-height: 1rem; font-weight: 500; color: var(--muted-foreground); }
  h2:not(:first-child) { margin-top: 4px; }
  .line { display: flex; align-items: center; min-width: 0; min-height: 32px; padding-right: 4px; border-radius: var(--radius-md); }
  .line:is(:hover, :has(:focus-visible), :has([aria-expanded="true"])) { background: color-mix(in srgb, var(--accent) 60%, transparent); }
  .open { flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 32px; padding: 0 8px; border-radius: inherit; text-align: start; cursor: pointer; }
  .open:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
  .open svg { flex: none; width: 16px; height: 16px; color: var(--muted-foreground); }
  .open span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .quiet { color: var(--muted-foreground); }
  /* As on T3 Code's linked items, what a row can do shows on the row in use. A finger cannot point, so it always shows there. */
  @media (hover: hover) { .line:not(:hover, :has(:focus-visible), :has([aria-expanded="true"])) > button:not(.open) { opacity: 0; } }
  form { display: grid; gap: 10px; padding: 6px 8px 8px; }
  .end { display: flex; justify-content: flex-end; gap: 6px; }
}`;

function createElements(document) {
  return (tag, attributes, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
      else node.setAttribute(name, value);
    }
    node.append(...children);
    return node;
  };
}

/** Puts `nodes` into `parent` and leaves those alone that are in place, so that a form keeps its cursor. */
function arrange(parent, nodes) {
  for (const child of [...parent.children]) if (!nodes.includes(child)) child.remove();
  nodes.forEach((node, index) => {
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
  });
}

function mountPanel(context) {
  const { element, host } = context;
  const { parts } = host;
  const document = element.ownerDocument;
  const h = createElements(document);
  const drawing = (svg) => {
    const template = document.createElement("template");
    template.innerHTML = svg;
    const drawn = template.content.firstElementChild;
    drawn.setAttribute("aria-hidden", "true");
    return drawn;
  };

  const root = h("div", { class: "wyrd-bookmarks" });
  element.append(h("style", {}, STYLES), root);
  /** The rows by address, each with the bookmark that it was drawn for. */
  const rows = new Map();
  /** The open form and the address it edits, which is `null` for a new link. */
  let form = null;

  const headings = { pinned: h("h2", {}, "Pinned"), others: h("h2", {}, "Others") };
  const add = h("button", { type: "button", class: "open quiet", "data-key": "add", onclick: () => openForm(null) }, drawing(PLUS), h("span", {}, "Add a link"));
  const addLine = h("div", { class: "line" }, add);

  function focus(key) {
    [...root.querySelectorAll("[data-key]")].find((node) => node.dataset.key === key)?.focus();
  }

  async function copy(url) {
    try {
      await document.defaultView.navigator.clipboard.writeText(url);
    } catch {
      host.notify({ type: "error", title: "The link was not copied.", description: "This window cannot use the clipboard." });
    }
  }

  function createRow(bookmark) {
    const { url, title, pinned = false } = bookmark;
    const link = h("a", { class: "open", href: url, title: `${title}\n${url}`, "data-key": `open ${url}` }, drawing(iconOf(bookmark)), h("span", { dir: "auto" }, title));
    link.addEventListener("click", (event) => {
      // Other ways to press a link, as with Ctrl, stay the browser's.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      host.openLink(url);
    });
    const pin = parts.iconButton(pinned ? `Unpin ${title}` : `Pin ${title} to the thread details`, pinned ? PIN_OFF : PIN, () => void change(view, "pin", { url, pinned: !pinned }));
    pin.dataset.key = `pin ${url}`;
    const more = parts.iconButton(`More for ${title}`, MORE, () =>
      parts.menu(more, [
        { title: "Copy link", icon: COPY, run: () => copy(url) },
        { title: "Edit", icon: PENCIL, run: () => openForm(bookmark) },
        { title: "Remove", icon: TRASH, run: () => void change(view, "remove", { url }) },
      ]),
    );
    more.ariaHasPopup = "menu";
    more.dataset.key = `more ${url}`;
    return h("div", { class: "line" }, link, pin, more);
  }

  function rowOf(bookmark) {
    if (form?.url === bookmark.url) return form.node;
    const drawnFor = JSON.stringify(bookmark);
    if (rows.get(bookmark.url)?.drawnFor !== drawnFor) rows.set(bookmark.url, { drawnFor, node: createRow(bookmark) });
    return rows.get(bookmark.url).node;
  }

  function draw() {
    const bookmarks = view.known.bookmarks;
    if (bookmarks === null) return;
    // Somebody else removed the bookmark that is being edited. What was typed stays, and saves it again.
    const isOrphan = form !== null && form.url !== null && !bookmarks.some(({ url }) => url === form.url);
    const pinned = bookmarks.filter((bookmark) => bookmark.pinned);
    const others = bookmarks.filter((bookmark) => !bookmark.pinned);
    const key = root.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
    const lines = [...root.querySelectorAll(".line")];
    const held = lines.findIndex((line) => line.contains(document.activeElement));
    arrange(root, [
      ...(pinned.length > 0 ? [headings.pinned, ...pinned.map(rowOf)] : []),
      ...(pinned.length > 0 && others.length > 0 ? [headings.others] : []),
      ...others.map(rowOf),
      ...(isOrphan || form?.url === null ? [form.node] : []),
      ...(form?.url === null ? [] : [addLine]),
    ]);
    for (const url of rows.keys()) if (!bookmarks.some((bookmark) => bookmark.url === url)) rows.delete(url);
    if (!key || root.contains(document.activeElement)) return;
    focus(key);
    // The row that had the focus is gone, so the next one gets it. The last line, which adds a link, stays.
    if (held >= 0 && !root.contains(document.activeElement)) lines.slice(held + 1).find((line) => line.isConnected)?.lastElementChild.focus();
  }

  function openForm(bookmark) {
    let isBusy = false;
    const url = parts.textField({ label: "Address", value: bookmark?.url ?? "" });
    const title = parts.textField({ label: "Name", value: bookmark?.title ?? "" });
    Object.assign(url.input, { placeholder: "https://", inputMode: "url", autocomplete: "off", spellcheck: false });
    Object.assign(title.input, { autocomplete: "off", maxLength: TITLE_MAX_LENGTH });
    url.input.dataset.key = "address";
    title.input.dataset.key = "name";
    url.input.addEventListener("input", () => url.setError(""));

    function close(key) {
      form = null;
      draw();
      focus(key);
    }
    const back = () => close(bookmark ? `more ${bookmark.url}` : "add");
    async function save(event) {
      event.preventDefault();
      if (isBusy) return;
      const address = URL.parse(url.input.value.trim());
      const isLink = /^https?:$/u.test(address?.protocol ?? "");
      if (!isLink || address.href.length > URL_MAX_LENGTH) {
        url.setError(isLink ? "An address has up to 4,000 characters." : "An address starts with https:// or http://.");
        return url.input.focus();
      }
      isBusy = true;
      const name = title.input.value.trim();
      const link = { url: address.href, ...(name && { title: name }) };
      const isSaved = await (bookmark ? change(view, "edit", { url: bookmark.url, link }) : change(view, "add", { links: [link] }));
      isBusy = false;
      if (isSaved && !view.signal.aborted) close(bookmark ? `more ${link.url}` : "add");
    }
    const node = h(
      "form",
      { novalidate: "", onsubmit: (event) => void save(event), onkeydown: (event) => event.key === "Escape" && (event.stopPropagation(), back()) },
      url.element,
      title.element,
      h("div", { class: "end" }, parts.button({ label: "Cancel", weight: "quiet", activate: back }), parts.button({ label: "Save", weight: "main" })),
    );
    form = { url: bookmark?.url ?? null, node };
    draw();
    (bookmark ? title : url).input.focus();
  }

  const view = watch(context, { draw, fail: ({ message }) => host.reportError(message) });
  draw();
  return {
    // Its thread never changes, and whether the tab is in front changes nothing.
    update() {},
    focus: () => root.querySelector("a, button")?.focus(),
  };
}

export default {
  pluginId: PLUGIN_ID,
  contractVersion: "1.4",
  contributions: [
    { point: "right-panel-tab", id: "bookmarks", title: "Bookmarks", icon: BOOKMARK, letter: "K", mount: mountPanel },
    { point: "thread-details-widget", id: "pinned", title: "Pinned links in the thread details", mount: mountPinned },
    { point: "message-action", id: "add-links", title: "Under an answer with links", mount: mountAnswerButton },
  ],
};

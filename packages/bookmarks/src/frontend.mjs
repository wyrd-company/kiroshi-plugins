// Kiroshi frontend contract 1.4. Kiroshi loads this file alone into T3 Code, so it imports nothing.
//
// Three places show one list of a thread: its surface in the side panel has all bookmarks, the thread
// details have the pinned ones, and the button under an answer has the links that are not there yet.

const PLUGIN_ID = "wyrd.bookmarks";
/** Kiroshi does not say when a thread's data changes, so what others do shows after this long. */
const REFRESH_MS = 5_000;
const CONFIRMATION_MS = 2_000;
const TITLE_MAX_LENGTH = 200;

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
  if (!threads.has(key)) threads.set(key, { bookmarks: null, revision: -1, views: new Set(), following: false, wake: () => {} });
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

/** Reads the bookmarks again and again for as long as a view shows them in a window that can be seen. */
async function follow(known) {
  if (known.following) return;
  known.following = true;
  while (known.views.size > 0) {
    const view = [...known.views].find(({ element }) => element.ownerDocument.visibilityState !== "hidden");
    try {
      if (view) take(known, await call(view, "list"));
    } catch (error) {
      // The view that asked went away, and another one can ask at once.
      if (view.signal.aborted) continue;
      if (known.bookmarks === null) for (const each of [...known.views]) each.fail?.(error);
    }
    if (known.views.size === 0) break;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, REFRESH_MS);
      known.wake = () => (clearTimeout(timer), resolve());
    });
  }
  known.following = false;
}

/** Calls `draw` on every change of the thread's bookmarks until the view ends. */
function watch({ element, scope: { thread }, signal, host }, { draw, fail }) {
  const known = knownOf(host, thread);
  const view = { element, thread, signal, host, known, draw, fail };
  const isFirst = known.views.size === 0;
  known.views.add(view);
  signal.addEventListener("abort", () => {
    known.views.delete(view);
    if (known.views.size === 0) known.wake();
  }, { once: true });
  if (isFirst) known.wake();
  void follow(known);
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

// What a link in Markdown can be mistaken for comes first: a block of code and an image. Code within a line
// comes after links, because a link's text can hold some.
const MARKDOWN = new RegExp(
  [
    /^ {0,3}(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\k<fence>[`~]*[ \t]*$|(?![\s\S]))/,
    /!\[[^\]]*\]\([^)]*\)/,
    /\[(?<title>(?:\\.|!?\[[^[\]]*\]|[^[\]\\])*)\]\(\s*<?(?<target>https?:\/\/(?:[^\s<>()]|\([^\s<>()]*\))+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/,
    /(?<!`)(?<ticks>`+)(?!`)[\s\S]*?[^`]\k<ticks>(?!`)/,
    /(?<bare>https?:\/\/[^\s<>"`|\\]+)/,
  ].map(({ source }) => source).join("|"),
  "gimu",
);

/** A bare address without the punctuation of the sentence around it. */
function trimmed(address) {
  let url = address.replace(/[.,;:!?'*_~\]]+$/u, "");
  while (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1).replace(/[.,;:!?'*_~]+$/u, "");
  return url;
}

const plain = (title) =>
  title.replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/[*`~]|(?<!\w)_|_(?!\w)/gu, "").replace(/\\(.)/gu, "$1").replace(/\s+/gu, " ").trim().slice(0, TITLE_MAX_LENGTH);

/** The web links that a Markdown text shows, each once, with their text as the title when they have one. */
export function linksIn(markdown) {
  const links = new Map();
  for (const { groups } of markdown.matchAll(MARKDOWN)) {
    const address = groups.target ?? (groups.bare && trimmed(groups.bare));
    const url = address && URL.parse(address)?.href;
    if (!url) continue;
    const title = plain(groups.title ?? "");
    if (!links.get(url)?.title) links.set(url, { url, ...(title && { title }) });
  }
  return [...links.values()];
}

const nameOf = ({ title, url }) => title ?? url.replace(/^https?:\/\//u, "").replace(/\/$/u, "");

function mountAnswerButton(context) {
  const { element, host } = context;
  let links = [];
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
    const left = links.filter(({ url }) => !view.known.bookmarks.some((bookmark) => bookmark.url === url));
    if (left.length === 0) return show("");
    show(left.length === 1 ? `Bookmark ${nameOf(left[0])}` : `Bookmark ${left.length} links`, BOOKMARK_PLUS, () => void save(left));
  }

  async function save(left) {
    if (confirming) return;
    // Like T3 Code's own copy button, it says for a moment that it worked. Then it has nothing left to do.
    confirming = true;
    const isSaved = await change(view, "add", { links: left });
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
      ...pinned.map((bookmark) => {
        const open = () => void element.ownerDocument.defaultView.open(bookmark.url, "_blank", "noopener,noreferrer");
        return host.parts.row({ icon: iconOf(bookmark), label: bookmark.title, activate: open });
      }),
    );
  }
  draw();
}

// --- The surface in the side panel ----------------------------------------------------------------------

const STYLES = `
.wyrd-bookmarks {
  display: grid; padding: 6px; color: var(--foreground); font-size: 0.875rem; line-height: 1.25rem;
  h2 { padding: 4px 8px; font-size: 0.75rem; line-height: 1rem; font-weight: 500; color: var(--muted-foreground); }
  h2:not(:first-child) { margin-top: 4px; }
  .line { display: flex; align-items: center; min-width: 0; min-height: 32px; padding-right: 4px; border-radius: var(--radius-md); }
  .line:is(:hover, :focus-within, :has([aria-expanded="true"])) { background: color-mix(in srgb, var(--accent) 60%, transparent); }
  .open { flex: 1; display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 32px; padding: 0 8px; border-radius: inherit; text-align: start; cursor: pointer; }
  .open:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
  .open svg { flex: none; width: 16px; height: 16px; color: var(--muted-foreground); }
  .open span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .quiet { color: var(--muted-foreground); }
  /* As on T3 Code's linked items, what a row can do shows on the row in use. A finger cannot point, so it always shows there. */
  @media (hover: hover) { .line:not(:hover, :focus-within, :has([aria-expanded="true"])) > button:not(.open) { opacity: 0; } }
  form { display: grid; gap: 6px; padding: 6px 8px; }
  input { width: 100%; min-width: 0; height: 28px; padding: 0 9px; border: 1px solid var(--input); border-radius: var(--radius-lg); background: var(--background); outline: none; }
  input::placeholder { color: var(--placeholder); }
  input:focus-visible { border-color: var(--ring); }
  input[aria-invalid="true"] { border-color: var(--destructive); }
  .wrong { font-size: 0.75rem; line-height: 1rem; color: var(--destructive-foreground); }
  .end { display: flex; justify-content: flex-end; gap: 6px; }
  .end button { height: 24px; padding: 0 8px; border-radius: var(--control-radius); font-size: 0.75rem; font-weight: 500; cursor: pointer; }
  .end button:hover { background: var(--accent); }
  .end button:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  .end [type="submit"] { background: var(--primary); color: var(--primary-foreground); }
  .end [type="submit"]:hover { background: color-mix(in srgb, var(--primary) 90%, transparent); }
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
    const link = h("a", { class: "open", href: url, target: "_blank", rel: "noopener noreferrer", title: `${title}\n${url}`, "data-key": `open ${url}` }, drawing(iconOf(bookmark)), h("span", { dir: "auto" }, title));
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
    arrange(root, [
      ...(pinned.length > 0 ? [headings.pinned, ...pinned.map(rowOf)] : []),
      ...(pinned.length > 0 && others.length > 0 ? [headings.others] : []),
      ...others.map(rowOf),
      ...(isOrphan || form?.url === null ? [form.node] : []),
      ...(form?.url === null ? [] : [addLine]),
    ]);
    for (const url of rows.keys()) if (!bookmarks.some((bookmark) => bookmark.url === url)) rows.delete(url);
    if (key && !root.contains(document.activeElement)) focus(key);
  }

  function openForm(bookmark) {
    let isBusy = false;
    const url = h("input", { "aria-label": "Address", placeholder: "https://", inputmode: "url", autocomplete: "off", spellcheck: "false", "data-key": "address", oninput: () => check(true) });
    const title = h("input", { "aria-label": "Name", placeholder: "Name", autocomplete: "off", maxlength: TITLE_MAX_LENGTH, "data-key": "name" });
    const wrong = h("p", { class: "wrong", role: "alert" });
    url.value = bookmark?.url ?? "";
    title.value = bookmark?.title ?? "";

    /** Says that the address is wrong when it is, and otherwise that it is not. */
    function check(isTyping = false) {
      const isWrong = !isTyping && !/^https?:$/u.test(URL.parse(url.value.trim())?.protocol ?? "");
      wrong.textContent = isWrong ? "An address starts with https:// or http://." : "";
      wrong.hidden = !isWrong;
      url.setAttribute("aria-invalid", String(isWrong));
      return !isWrong;
    }
    function close(key) {
      form = null;
      draw();
      focus(key);
    }
    const back = () => close(bookmark ? `more ${bookmark.url}` : "add");
    async function save(event) {
      event.preventDefault();
      if (isBusy) return;
      if (!check()) return url.focus();
      isBusy = true;
      const link = { url: url.value.trim(), ...(title.value.trim() && { title: title.value.trim() }) };
      const isSaved = await (bookmark ? change(view, "edit", { url: bookmark.url, link }) : change(view, "add", { links: [link] }));
      isBusy = false;
      if (isSaved && !view.signal.aborted) close(bookmark ? `more ${URL.parse(link.url).href}` : "add");
    }
    const node = h(
      "form",
      { novalidate: "", onsubmit: (event) => void save(event), onkeydown: (event) => event.key === "Escape" && (event.stopPropagation(), back()) },
      url,
      wrong,
      title,
      h("div", { class: "end" }, h("button", { type: "button", onclick: back }, "Cancel"), h("button", { type: "submit" }, "Save")),
    );
    check(true);
    form = { url: bookmark?.url ?? null, node };
    draw();
    (bookmark ? title : url).focus();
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

// Kiroshi backend contract 1.6. Operations serve the frontend and run on the Controller. The tools serve
// coding agents and run beside their T3 Code server. Both keep a thread's bookmarks in one value, which
// Kiroshi stores once for everyone in the thread. A bookmark is `{ url, title, kind?, pinned? }`.

const PLUGIN_ID = "wyrd.bookmarks";
const STORED = { owner: "thread", key: "bookmarks" };
const TITLE_MAX_LENGTH = 200;
const URL_MAX_LENGTH = 4_000;

const NOT_A_LINK = "An address starts with https:// or http://.";
const TOO_LONG = "An address has up to 4,000 characters.";
const NOT_FOUND = "No bookmark in this thread has that address.";

/** The address as a browser writes it, so that one page has one bookmark. */
function addressOf(url) {
  const parsed = URL.parse(url.trim());
  if (!/^https?:$/u.test(parsed?.protocol ?? "")) throw new Error(NOT_A_LINK);
  if (parsed.href.length > URL_MAX_LENGTH) throw new Error(TOO_LONG);
  return parsed.href;
}

const titleOf = ({ title, url }) => title?.trim().slice(0, TITLE_MAX_LENGTH) || url.replace(/^https?:\/\//u, "").replace(/\/$/u, "").slice(0, TITLE_MAX_LENGTH);

/** A bookmark in the one form that is stored, so that two that say the same are equal. */
const bookmarkOf = ({ url, title, kind, pinned }) => ({ url, title: titleOf({ url, title }), ...(kind && { kind }), ...(pinned && { pinned: true }) });

const indexOf = (bookmarks, url) => bookmarks.findIndex((bookmark) => bookmark.url === url);

/** Adds a link, or gives the bookmark that it already has what `link` says about it. */
function add(bookmarks, link) {
  const at = indexOf(bookmarks, link.url);
  return at < 0 ? [...bookmarks, bookmarkOf(link)] : bookmarks.with(at, bookmarkOf({ ...bookmarks[at], ...link }));
}

/** Gives a bookmark another title or address. One that already has the new address makes way for it. */
function edit(bookmarks, url, link) {
  const at = indexOf(bookmarks, url);
  if (at < 0) return add(bookmarks, link);
  const edited = bookmarkOf({ ...bookmarks[at], title: undefined, ...link });
  return bookmarks.with(at, edited).filter((bookmark) => bookmark === edited || bookmark.url !== edited.url);
}

const pin = (bookmarks, url, pinned) => bookmarks.map((bookmark) => (bookmark.url === url ? bookmarkOf({ ...bookmark, pinned }) : bookmark));
const remove = (bookmarks, url) => bookmarks.filter((bookmark) => bookmark.url !== url);

// Each of these yields the host operations it needs and is sent their results, so that the operations and
// the tools share them although Kiroshi calls the two in different ways.

function* read() {
  const { value, revision } = yield ["state.read", STORED];
  return { bookmarks: value ?? [], revision };
}

/** Saves what `apply` makes of the bookmarks, unless that is what they are already. When somebody else saved meanwhile, it is applied to theirs. */
function* change(apply) {
  let current = yield ["state.read", STORED];
  for (;;) {
    const before = current.value ?? [];
    const bookmarks = apply(before);
    if (JSON.stringify(bookmarks) === JSON.stringify(before)) return { before, bookmarks, revision: current.revision };
    const answer = yield ["state.write", { ...STORED, value: bookmarks, expectedRevision: current.revision }];
    if (answer.written) return { before, bookmarks, revision: answer.revision };
    current = answer.current;
  }
}

const linkOf = ({ url, ...rest }) => ({ url: addressOf(url), ...rest });
/** Kiroshi refuses a value over 64 KB, and nothing else that this plugin writes. */
const failureOf = ({ code }) => (code === "invalid_input" ? "This thread has no room for more bookmarks." : "The bookmarks could not be reached. Try again.");

// --- Operations for the frontend -----------------------------------------------------------------------

const OPERATIONS = {
  list: () => read(),
  add({ links }) {
    const added = links.map(linkOf);
    return change((bookmarks) => added.reduce(add, bookmarks));
  },
  edit({ url, link }) {
    const edited = linkOf(link);
    return change((bookmarks) => edit(bookmarks, url, edited));
  },
  pin: ({ url, pinned }) => change((bookmarks) => pin(bookmarks, url, pinned)),
  remove: ({ url }) => change((bookmarks) => remove(bookmarks, url)),
};

let steps;

function reply({ done, value }) {
  if (!done) return [1, { operation: value[0], input: value[1] }];
  return [0, { bookmarks: value.bookmarks, revision: value.revision }];
}

export function invoke({ operation, input }) {
  try {
    steps = OPERATIONS[operation.split("/").at(-1)](input);
  } catch (error) {
    return [2, { code: `${PLUGIN_ID}/not-a-link`, message: error.message }];
  }
  return reply(steps.next());
}

export function resume({ result, error }) {
  if (error) return [2, { code: `${PLUGIN_ID}/not-reached`, message: failureOf(error) }];
  return reply(steps.next(result));
}

// --- Tools for coding agents ---------------------------------------------------------------------------

const URL_INPUT = { type: "string", description: "The link's web address." };
const PINNED_INPUT = { type: "boolean", description: "Whether the link also stands in the thread details, which are always in view." };

/** A tool that answers what `run` returns, or fails with words that the agent can act on. */
const tool = (name, description, properties, required, run) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
  async run(input, { kiroshi, fail }) {
    /** Goes through the steps of `read` or `change`. */
    const follow = async (steps) => {
      let step = steps.next();
      while (!step.done) step = steps.next(await kiroshi(...step.value));
      return step.value;
    };
    let answer;
    try {
      answer = await run(input.url === undefined ? input : linkOf(input), follow);
    } catch (error) {
      fail([NOT_A_LINK, TOO_LONG].includes(error.message) ? error.message : failureOf(error));
    }
    return answer ?? fail(NOT_FOUND);
  },
});

/** The bookmark of `url`, or nothing when there is none. */
const found = ({ bookmarks }, url) => bookmarks[indexOf(bookmarks, url)];

export const tools = [
  tool(
    "add",
    "Bookmark a link in this thread, where everyone in the thread finds it. When the link is already bookmarked, this changes its title, kind or pin.",
    {
      url: URL_INPUT,
      title: { type: "string", description: "A short name that says what the link leads to." },
      kind: { enum: ["board", "document", "site"], description: "Which icon the link gets. Leave it out when none fits." },
      pinned: PINNED_INPUT,
    },
    ["url", "title"],
    async ({ url, title, kind, pinned }, follow) => found(await follow(change((bookmarks) => add(bookmarks, { url, title, ...(kind && { kind }), ...(pinned !== undefined && { pinned }) }))), url),
  ),
  tool("list", "List the bookmarks of this thread.", {}, [], async (_input, follow) => ({ bookmarks: (await follow(read())).bookmarks })),
  tool("pin", "Pin a bookmark of this thread to the thread details, or take the pin away.", { url: URL_INPUT, pinned: PINNED_INPUT }, ["url", "pinned"], async ({ url, pinned }, follow) =>
    found(await follow(change((bookmarks) => pin(bookmarks, url, pinned))), url),
  ),
  tool("remove", "Remove a bookmark from this thread, for everyone in it.", { url: URL_INPUT }, ["url"], async ({ url }, follow) =>
    indexOf((await follow(change((bookmarks) => remove(bookmarks, url)))).before, url) < 0 ? undefined : "Removed.",
  ),
];

// Shadow DOM root, safe element builders, Lucide icons, T3 Code provider marks, and focus preservation.
import { ICONS, PROVIDER_MARKS } from "./constants.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";

export function createRoot(element, styles) {
  const root = element.attachShadow({ mode: "open" });
  const win = element.ownerDocument.defaultView;
  if (win && typeof win.CSSStyleSheet === "function" && "adoptedStyleSheets" in root) {
    try {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(styles);
      root.adoptedStyleSheets = [sheet];
      return root;
    } catch {
      // Fall back to <style> in environments without constructable stylesheets.
    }
  }
  const style = element.ownerDocument.createElement("style");
  style.textContent = styles;
  root.append(style);
  return root;
}

export function createElements(document) {
  return function h(tag, attributes, ...children) {
    const node = document.createElement(tag);
    let deferredValue;
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === "value" && ("value" in node)) {
        deferredValue = String(value);
      } else if (name === "checked" && ("checked" in node)) {
        node.checked = Boolean(value);
      } else if (name === "indeterminate" && ("indeterminate" in node)) {
        node.indeterminate = Boolean(value);
      } else if (name.startsWith("on") && typeof value === "function") {
        node.addEventListener(name.slice(2).toLowerCase(), value);
      } else {
        node.setAttribute(name, value === true ? "" : String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
    }
    if (deferredValue !== undefined) {
      node.value = deferredValue;
    }
    return node;
  };
}

function appendSvgFragments(document, svg, markup) {
  // Static icon paths from constants.mjs only (never user data).
  const wrapper = document.createElement("div");
  wrapper.innerHTML = `<svg xmlns="${SVG_NS}">${markup}</svg>`;
  const parsed = wrapper.firstElementChild;
  if (!parsed) return;
  while (parsed.firstChild) svg.append(parsed.firstChild);
}

export function createIcon(document, name, cls = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", cls ? `i ${cls}` : "i");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const markup = ICONS[name];
  if (markup) appendSvgFragments(document, svg, markup);
  return svg;
}

export function createProviderMark(document, provider, size = 16) {
  const mark = PROVIDER_MARKS[provider];
  if (!mark) {
    const fallback = createIcon(document, "gauge");
    fallback.setAttribute("width", String(size));
    fallback.setAttribute("height", String(size));
    fallback.style.width = `${size}px`;
    fallback.style.height = `${size}px`;
    fallback.style.flex = "none";
    return fallback;
  }
  if (mark.img) {
    const img = document.createElement("img");
    img.src = mark.img;
    img.width = size;
    img.height = size;
    img.alt = "";
    img.setAttribute("aria-hidden", "true");
    img.style.flex = "none";
    return img;
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", mark.viewBox);
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", mark.fill);
  svg.setAttribute("aria-hidden", "true");
  svg.style.flex = "none";
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill-rule", "evenodd");
  path.setAttribute("clip-rule", "evenodd");
  path.setAttribute("d", mark.path);
  svg.append(path);
  return svg;
}

export function createButton(doc, h, { kind = "", iconName = null, text, disabled = false, focusId = null, ariaLabel = null, type = "button", onclick }) {
  return h(
    "button",
    {
      type,
      class: `b-btn ${kind}`.trim(),
      disabled,
      "data-focus": focusId,
      "aria-label": ariaLabel,
      onclick,
    },
    iconName ? createIcon(doc, iconName) : null,
    text,
  );
}

export function canonicalIdentityValue(value) {
  if (Array.isArray(value)) return value.map(canonicalIdentityValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalIdentityValue(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Single control-identity builder shared by the Budget page and thread details:
 * derives a control's key from everything its press does (its exact outgoing Broam payload
 * and any pools it spends on) so nothing can be omitted for one control.
 */
export function controlIdentityKey(prefix, payload, poolIds = []) {
  const pools = [...new Set((poolIds ?? []).filter(Boolean))].sort();
  return `${prefix}:${JSON.stringify(canonicalIdentityValue({ payload, pools }))}`;
}

export function retryPressIdentityKey(prefix, press) {
  return controlIdentityKey(prefix, { action: press.action, payload: press.payload, "change-id": press.id });
}

export function dismissPressIdentityKey(prefix, press) {
  return controlIdentityKey(prefix, { scopeKey: press.scopeKey, "change-id": press.id });
}

export function patchChildren(parent, nextNodes) {
  const next = nextNodes.flat(Infinity).filter(Boolean);
  const nextSet = new Set(next);
  for (const child of [...parent.childNodes]) {
    if (!nextSet.has(child)) parent.removeChild(child);
  }
  let cursor = parent.firstChild;
  for (const node of next) {
    if (node === cursor) {
      cursor = cursor.nextSibling;
    } else {
      parent.insertBefore(node, cursor);
    }
  }
}

export function createNodeCache(shell) {
  const map = new Map();
  return {
    get(key) {
      return map.get(key);
    },
    reuseNode(key, createFn, updateFn) {
      let node = map.get(key);
      if (!node) {
        node = createFn();
        map.set(key, node);
      }
      updateFn?.(node);
      return node;
    },
    prune() {
      for (const [key, node] of map) {
        if (!shell.contains(node)) map.delete(key);
      }
    },
    clear() {
      map.clear();
    },
  };
}

export function syncInputValue(root, input, value) {
  const next = String(value ?? "");
  if (input.value === next) {
    input._syncedValue = next;
    return;
  }
  if (safeActiveElement(root) === input && input._syncedValue === next) {
    return;
  }
  input.value = next;
  input._syncedValue = next;
}

/** Updates a reused button's icon and text node in place without detaching inner children during a click. */
export function syncButtonContent(doc, btn, { iconName = null, iconCls = "", text = "" } = {}) {
  const iconSig = iconName ? `${iconName}:${iconCls}` : "";
  if (btn._iconSig !== iconSig) {
    btn._iconSig = iconSig;
    if (btn._iconEl && btn._iconEl.parentNode === btn) btn.removeChild(btn._iconEl);
    btn._iconEl = iconName ? createIcon(doc, iconName, iconCls) : null;
    if (btn._iconEl) btn.insertBefore(btn._iconEl, btn.firstChild);
  }
  if (!btn._textNode || btn._textNode.parentNode !== btn) {
    btn._textNode = doc.createTextNode(text);
    btn.append(btn._textNode);
  } else if (btn._textNode.nodeValue !== text) {
    btn._textNode.nodeValue = text;
  }
}

export function renderSection(h, { id, title, action = null, children, reuseNode = null }) {
  if (!reuseNode) {
    return h(
      "section",
      { class: "b-section", id, "aria-labelledby": `${id}-t` },
      h("header", null, h("h2", { id: `${id}-t`, tabindex: "-1", "data-focus": `section-${id}-head` }, title), action),
      children,
    );
  }
  const heading = reuseNode(
    `section-head:${id}`,
    () => h("h2", { id: `${id}-t`, tabindex: "-1", "data-focus": `section-${id}-head` }, title),
    (el) => {
      if (el.textContent !== title) el.textContent = title;
    },
  );
  const header = reuseNode(`section-header:${id}`, () => h("header"));
  patchChildren(header, [heading, action]);
  const section = reuseNode(`section:${id}`, () => h("section", { class: "b-section", id, "aria-labelledby": `${id}-t` }));
  patchChildren(section, [header, children]);
  return section;
}

export function renderCopyCommand(doc, h, { text, copyId, copied, onCopy }) {
  return h(
    "span",
    { class: "b-code" },
    h("code", null, text),
    h(
      "button",
      {
        type: "button",
        class: "b-btn b-ghost b-square",
        "data-focus": `copy-${copyId}`,
        "aria-label": copied ? "Copied" : "Copy the command",
        onclick: () => onCopy(text, copyId),
      },
      createIcon(doc, copied ? "check" : "copy"),
    ),
  );
}

export function safeActiveElement(root) {
  try {
    return root.activeElement;
  } catch {
    return null;
  }
}

export function focusByKey(root, ...keys) {
  const nodes = [...root.querySelectorAll("[data-focus]")];
  for (const key of keys) {
    if (!key) continue;
    const found = nodes.find((node) => node.dataset.focus === key);
    if (found && !found.disabled) {
      found.focus();
      return true;
    }
  }
  return false;
}

const FOCUSABLE_SELECTOR = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

function isUsableFocusable(node) {
  return Boolean(node && !node.disabled && typeof node.focus === "function");
}

function replacementFocusKeys(key) {
  if (!key) return [];
  if (key.startsWith("bar-share-") && key.endsWith("-input")) {
    const base = key.slice(0, -"-input".length);
    return [base, `edge-${base.slice("bar-share-".length)}`];
  }
  if (key.startsWith("row-share-") && key.endsWith("-input")) {
    return [key.slice(0, -"-input".length)];
  }
  if (key.startsWith("cell-share-") && key.endsWith("-input")) {
    const rest = key.slice("cell-share-".length, -"-input".length);
    return [`cell-${rest}`];
  }
  if (key === "save-shares-btn" || key.startsWith("save-shares:")) return ["use-limit-btn", "retry-shares-preview-btn", "section-shares-head", "cancel-shares-btn"];
  if (key === "use-limit-btn") return ["section-shares-head", "cancel-shares-btn"];
  if (key === "retry-shares-preview-btn") return ["section-shares-head", "use-limit-btn", "cancel-shares-btn"];
  if (key === "retry-add-preview-btn") return ["af-share", "add-budget-btn"];
  if (key === "retry-cap-preview-btn") return ["add-limit-btn"];
  if (key.startsWith("add-budget-submit:")) return ["section-shares-head", "af-name", "add-budget-btn"];
  if (key.startsWith("edit-budget-submit:") || key.startsWith("edit-budget-remove:")) return ["section-budgets-head", "section-shares-head"];
  if (key.startsWith("cap-save:")) return ["section-limits-head", "add-limit-btn"];
  if (key.startsWith("lends:")) return ["section-budgets-head", "section-shares-head"];
  if (key.startsWith("ws-hold:") || key.startsWith("ws-rm:")) return ["section-environments-head", "section-shares-head"];
  if (key.startsWith("withdraw-override:")) return ["section-overrides-head", "section-shares-head"];
  if (key.startsWith("ready-add:") || key.startsWith("ready-order:") || key.startsWith("ready-remove:")) return ["section-ready-head", "section-shares-head"];
  if (key.startsWith("promo-save:") || key.startsWith("promo-remove:")) return ["section-shares-head"];
  if (key.startsWith("cap-input-")) {
    const rest = key.slice("cap-input-".length);
    if (rest === "new") return ["add-limit-btn"];
    const dash = rest.lastIndexOf("-");
    const wt = dash > 0 ? rest.slice(0, dash) : rest;
    const pool = dash > 0 ? rest.slice(dash + 1) : "all";
    return pool === "all" ? [`cap-share-${wt}`, "add-limit-btn"] : [`cap-cell-${wt}-${pool}`, `cap-share-${wt}`, "add-limit-btn"];
  }
  if (key.startsWith("retry-press:") || key.startsWith("retry-press-")) return ["section-shares-head", "retry-overview-btn", "add-budget-btn"];
  if (key.startsWith("dismiss-press:") || key.startsWith("dismiss-press-")) return ["section-shares-head", "retry-overview-btn", "add-budget-btn"];
  if (key === "toast-undo" || key.startsWith("toast-undo:") || key.startsWith("toast-undo-")) return ["toast-undo-more", "section-shares-head", "add-budget-btn"];
  if (
    key.startsWith("details-override:") ||
    key.startsWith("details-another-btn:") ||
    key.startsWith("details-another-input:") ||
    key.startsWith("details-another-submit:") ||
    key === "details-another-input" ||
    key === "details-another-submit" ||
    key === "details-another-btn"
  ) {
    return ["details-override-head", "details-head"];
  }
  if (key === "details-override-head" || key === "details-active-override-head") {
    return ["details-head"];
  }
  if (key.startsWith("details-move:") || key.startsWith("details-ask:")) {
    return ["details-head"];
  }
  if (key.startsWith("details-withdraw:")) {
    return ["details-active-override-head", "details-head"];
  }
  if (key === "details-label-budget" || key === "details-label-type" || key === "details-label-whole" || key === "details-label-cancel") {
    return ["details-label-btn", "details-head"];
  }
  if (key.startsWith("details-label-save:") || key === "details-label-save") {
    return ["details-head", "details-label-btn"];
  }
  if (key === "details-label-btn") {
    return ["details-head", "details-retry-btn"];
  }
  if (key.startsWith("details-retry-press:") || key.startsWith("details-dismiss-press:")) {
    return ["details-override-head", "details-active-override-head", "details-head"];
  }
  return [];
}

/** Captures focus key, row/section context, and text selection before a DOM replace. */
export function captureFocus(root) {
  const active = safeActiveElement(root);
  if (!active) return null;
  const key = active.dataset?.focus ?? active.id ?? null;
  const rowEl = active.closest?.("tr[id], li[id]") ?? null;
  const sectionEl = active.closest?.("section[id], tbody[id]") ?? null;
  const isText = active.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(active.type);
  return {
    key,
    byId: !active.dataset?.focus && Boolean(active.id),
    rowId: rowEl?.id ?? null,
    sectionId: sectionEl?.id ?? null,
    replacements: replacementFocusKeys(key),
    start: isText ? active.selectionStart : null,
    end: isText ? active.selectionEnd : null,
  };
}

function findById(root, id) {
  if (!id) return null;
  if (typeof root.getElementById === "function") {
    const found = root.getElementById(id);
    if (found) return found;
  }
  return [...root.querySelectorAll("[id]")].find((node) => node.id === id) ?? null;
}

function findFocusNode(root, key, byId = false) {
  if (!key) return null;
  if (byId) return findById(root, key);
  const byData = [...root.querySelectorAll("[data-focus]")].find((node) => node.dataset.focus === key);
  if (byData) return byData;
  return findById(root, key);
}

function nodeFocusKey(node) {
  return node?.dataset?.focus ?? node?.id ?? null;
}

/**
 * Restores focus after a render using one rule:
 * - Never steals focus from outside the plugin unless `allowFocusEntry` is explicitly set by a
 *   synchronous user-driven UI transition (opening a form or inline input).
 * - Otherwise follows: explicit target keys -> exact previously focused control (preserving text
 *   selection) -> replacement control -> same row -> same section -> page fallback.
 * Returns the focus key of the element that ended up focused (or null if focus was not moved).
 */
export function restoreFocus(root, saved, explicitKeys = [], { allowFocusEntry = false } = {}) {
  const explicit = Array.isArray(explicitKeys) ? explicitKeys.filter(Boolean) : explicitKeys ? [explicitKeys] : [];
  if (!saved && (!allowFocusEntry || explicit.length === 0)) return null;

  for (const key of explicit) {
    const target = findFocusNode(root, key, false);
    if (isUsableFocusable(target)) {
      target.focus();
      return nodeFocusKey(target);
    }
  }

  if (!saved) return null;

  if (saved.key) {
    const exact = findFocusNode(root, saved.key, saved.byId);
    if (isUsableFocusable(exact)) {
      if (safeActiveElement(root) !== exact) {
        exact.focus();
        if (saved.start !== null && saved.end !== null && typeof exact.setSelectionRange === "function") {
          try {
            exact.setSelectionRange(saved.start, saved.end);
          } catch {
            // Some input types do not support selection ranges.
          }
        }
      }
      return nodeFocusKey(exact);
    }
    for (const key of saved.replacements ?? []) {
      const replacement = findFocusNode(root, key, false);
      if (isUsableFocusable(replacement)) {
        replacement.focus();
        return nodeFocusKey(replacement);
      }
    }
  }

  if (saved.rowId) {
    const row = findById(root, saved.rowId);
    const rowControl = row?.querySelector(FOCUSABLE_SELECTOR);
    if (isUsableFocusable(rowControl)) {
      rowControl.focus();
      return nodeFocusKey(rowControl);
    }
  }

  if (saved.sectionId) {
    const section = findById(root, saved.sectionId);
    const sectionControl = section?.querySelector(FOCUSABLE_SELECTOR);
    if (isUsableFocusable(sectionControl)) {
      sectionControl.focus();
      return nodeFocusKey(sectionControl);
    }
  }

  // Last resort when focus was inside the plugin and its row/section vanished or became disabled.
  const retryPress = root.querySelector('[data-focus^="retry-press:"], [data-focus^="retry-press-"]');
  if (isUsableFocusable(retryPress)) {
    retryPress.focus();
    return nodeFocusKey(retryPress);
  }
  for (const key of ["section-shares-head", "retry-overview-btn", "open-settings-btn", "add-budget-btn"]) {
    const fallback = findFocusNode(root, key, false);
    if (isUsableFocusable(fallback)) {
      fallback.focus();
      return nodeFocusKey(fallback);
    }
  }
  const anyControl = root.querySelector(FOCUSABLE_SELECTOR);
  if (isUsableFocusable(anyControl)) {
    anyControl.focus();
    return nodeFocusKey(anyControl);
  }
  return null;
}

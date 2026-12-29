// Shadow DOM root, safe element builders, Lucide icons, provider marks, and focus preservation.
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
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === "value" && ("value" in node)) {
        node.value = String(value);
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

/** Captures focus key and text selection before a DOM replace, and restores them afterwards. */
export function captureFocus(root) {
  const active = safeActiveElement(root);
  if (!active) return null;
  const key = active.dataset?.focus ?? active.id ?? null;
  if (!key) return null;
  const isText = active.tagName === "INPUT" && !["checkbox", "radio", "button", "submit"].includes(active.type);
  return {
    key,
    byId: !active.dataset?.focus && Boolean(active.id),
    start: isText ? active.selectionStart : null,
    end: isText ? active.selectionEnd : null,
  };
}

export function restoreFocus(root, saved) {
  if (!saved) return;
  const target = saved.byId
    ? root.getElementById?.(saved.key) ?? root.querySelector(`#${CSS.escape(saved.key)}`)
    : [...root.querySelectorAll("[data-focus]")].find((node) => node.dataset.focus === saved.key);
  if (!target || target.disabled) return;
  target.focus();
  if (saved.start !== null && saved.end !== null && typeof target.setSelectionRange === "function") {
    try {
      target.setSelectionRange(saved.start, saved.end);
    } catch {
      // Some input types do not support selection ranges.
    }
  }
}

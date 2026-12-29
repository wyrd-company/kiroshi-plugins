// The week division bar: drag edges within Broam's [least, most] bounds, or press any number to type.
// Never computes budget rules; reads all shares, bounds and usage from Broam's Division.
import { pct, poolNameById, startingShareOf, targetKey } from "./format.mjs";
import { createProviderMark, patchChildren, patchWhenChanged, reuseButton, syncInputValue } from "./dom.mjs";

/** Single validator for an active pointer drag or keyboard share move across renewals and session changes. */
export function checkActiveDrag(drag, { sessionId, overview }) {
  if (!drag) return { holds: false, reason: "none" };
  if (drag.sessionId !== sessionId) return { holds: false, reason: "session" };
  const division = overview?.division;
  if (!division) return { holds: false, reason: "missing" };
  if (drag.poolId !== null && !(division.pools ?? []).some((p) => p.id === drag.poolId)) {
    return { holds: false, reason: "pool-gone" };
  }
  const current = startingShareOf(division, drag.target, drag.poolId);
  if (!current.exists || current.share === null) {
    return { holds: false, reason: "target-gone" };
  }
  if (current.share !== drag.startShare) {
    return { holds: false, reason: "share-changed", peerShare: current.share };
  }
  return { holds: true, reason: "ok" };
}

export function readShareInfo(division, target, poolId) {
  if (target.kind === "reserve") {
    const rp = poolId ? division.reserve.pools.find((x) => x.pool === poolId) : null;
    return rp
      ? { share: rp.share, least: rp.least, most: rp.most, differs: rp.differs, used: undefined }
      : { share: division.reserve.share, least: division.reserve.least, most: division.reserve.most, differs: false, used: undefined };
  }
  const budget = division.budgets.find((b) => b.id === target.budget);
  if (!budget) return { share: 0, least: null, most: null, differs: false, used: undefined, ownShare: 0, ownUsed: undefined };
  if (!poolId) {
    return {
      share: budget.share,
      least: budget.least,
      most: budget.most,
      differs: false,
      used: undefined,
      ownShare: budget["share-beside-epics"],
      ownUsed: undefined,
    };
  }
  const bp = budget.pools.find((x) => x.pool === poolId);
  if (!bp) return { share: budget.share, least: budget.least, most: budget.most, differs: false, used: undefined, ownShare: budget["share-beside-epics"], ownUsed: undefined };
  return {
    share: bp.share,
    least: bp.least,
    most: bp.most,
    differs: bp.differs,
    used: bp.used,
    ownShare: bp.own.share,
    ownUsed: bp.own.used,
  };
}

/** A share number that turns into a numeric input when `typing` is true. */
export function renderShareControl({ doc, h, root, reuseNode, focusId, name, value, text, typing, disabled, bad, label, onType, onText, onSave, onCancel }) {
  if (!typing) {
    const ownerDoc = doc ?? root?.ownerDocument ?? root?.host?.ownerDocument;
    return reuseButton(ownerDoc, h, reuseNode, focusId, {
      className: "d-num",
      disabled,
      ariaLabel: `${label ?? `${name}’s share`}: ${pct(value)}. Change`,
      text: pct(value),
      stopPropagation: true,
      onclick: onType,
    });
  }
  const inputKey = `${focusId}-input`;
  const input = reuseNode(
    inputKey,
    () => {
      const inp = h("input", {
        type: "text",
        inputmode: "decimal",
        autocomplete: "off",
        "data-focus": inputKey,
      });
      inp.value = String(text ?? value);
      inp.addEventListener("click", (event) => event.stopPropagation());
      inp.addEventListener("input", (event) => inp._onText?.(event.currentTarget.value));
      inp.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          inp._onSave?.();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          inp._onCancel?.();
        }
      });
      return inp;
    },
    (inp) => {
      const aria = label ?? `${name}’s share, in percent`;
      if (inp.getAttribute("aria-label") !== aria) inp.setAttribute("aria-label", aria);
      if (bad) inp.setAttribute("aria-invalid", "true");
      else inp.removeAttribute("aria-invalid");
      syncInputValue(root, inp, text ?? String(value));
      inp._onText = onText;
      inp._onSave = onSave;
      inp._onCancel = onCancel;
    },
  );
  const wrap = reuseNode(`share-field:${focusId}`, () => h("span", { class: "b-field d-field" }, input, h("span", null, "%")));
  patchChildren(wrap, [input, wrap.lastChild]);
  return wrap;
}

/** Thin visual division strip shown inside AddBudget on narrow screens. */
export function renderStrip({ h, reuseNode = null, stripKey = "d-strip", division, freshBudgetId }) {
  const buildSegments = () => {
    const topLevel = division.budgets.filter((b) => b.product === null && b.id !== "unassigned");
    const segments = [];
    for (const b of topLevel) {
      const inner = division.budgets.filter((e) => e.product === b.id);
      if (inner.length > 0) {
        for (const e of inner) {
          segments.push(h("i", { class: `d-epic${e.id === freshBudgetId ? " d-new" : ""}`, style: `flex-grow:${Math.max(e.share, 0.01)}` }));
        }
        segments.push(h("i", { class: b.id === freshBudgetId ? "d-new" : null, style: `flex-grow:${Math.max(b["share-beside-epics"], 0.01)}` }));
      } else {
        segments.push(h("i", { class: b.id === freshBudgetId ? "d-new" : null, style: `flex-grow:${Math.max(b.share, 0.01)}` }));
      }
    }
    const unassigned = division.budgets.find((b) => b.id === "unassigned");
    segments.push(h("i", { class: "d-un", style: `flex-grow:${Math.max(unassigned?.share ?? 0, 0.01)}` }));
    segments.push(h("i", { class: "d-res", style: `flex-grow:${Math.max(division.reserve.share, 0.01)}` }));
    return segments;
  };
  if (!reuseNode) return h("div", { class: "d-strip", "aria-hidden": "true" }, buildSegments());
  const sig = JSON.stringify([
    freshBudgetId,
    division.reserve.share,
    division.budgets.map((b) => [b.id, b.product, b.share, b["share-beside-epics"]]),
  ]);
  return patchWhenChanged(reuseNode(stripKey, () => h("div", { class: "d-strip", "aria-hidden": "true" })), sig, buildSegments);
}

/** Interactive week division bar with draggable/keyboard edges and inline typing. */
export function renderBar({
  doc,
  h,
  root,
  shell,
  reuseNode,
  signal,
  sessionId,
  baseDivision,
  division,
  poolId,
  vertical,
  typing,
  texts,
  badKeys,
  disabled,
  freshBudgetId,
  dragState,
  registerActiveDrag,
  onDragStart,
  onDragLive,
  onDragCancel,
  onDragCommit,
  onKeyMove,
  onType,
  onText,
  onSave,
  onCancel,
}) {
  const poolName = poolId ? poolNameById(division, poolId) : null;
  const barEl = reuseNode("bar-root", () => h("div", { class: "d-bar", role: "group" }));

  const displayedShare = (target) => {
    const info = readShareInfo(division, target, poolId);
    const key = targetKey(target);
    if (dragState && dragState.key === key) {
      return { ...info, share: dragState.value };
    }
    return info;
  };

  // During a pointer drag, visually adjust the parent/unassigned remainder so the bar stays balanced until pointerup calls shares.preview.
  const visualDelta = (() => {
    if (!dragState) return { target: null, delta: 0, parentId: null };
    const info = readShareInfo(division, dragState.target, poolId);
    const budget = dragState.target.kind === "budget" ? division.budgets.find((b) => b.id === dragState.target.budget) : null;
    return { target: dragState.target, delta: dragState.value - info.share, parentId: budget?.product ?? null };
  })();

  const unassignedInfo = readShareInfo(division, { kind: "budget", budget: "unassigned" }, poolId);
  const unassignedShare = Math.max(0, unassignedInfo.share - (visualDelta.target && visualDelta.parentId === null ? visualDelta.delta : 0));

  const ownShareOf = (budget) => {
    const info = readShareInfo(division, { kind: "budget", budget: budget.id }, poolId);
    let own = info.ownShare ?? info.share;
    if (visualDelta.target) {
      if (visualDelta.parentId === budget.id) own = Math.max(0, own - visualDelta.delta);
      else if (visualDelta.target.kind === "budget" && visualDelta.target.budget === budget.id) own = Math.max(0, own + visualDelta.delta);
    }
    return own;
  };

  const roundTenths = (n) => Math.round(n * 10) / 10;

  const makeEdge = ({ target, name, back = false }) => {
    const info = displayedShare(target);
    if (info.least === null || info.most === null) return null;
    const min = roundTenths(info.least);
    const max = roundTenths(info.most);
    const now = info.share;
    const key = targetKey(target);
    const clamp = (value) => {
      if (min >= max) return min;
      if (Math.floor(max) < Math.ceil(min)) {
        return Math.max(min, Math.min(max, roundTenths(value)));
      }
      const rounded = Math.round(value);
      if (rounded < min) return min;
      if (rounded > max) return max;
      return rounded;
    };

    const onPointerDown = (event) => {
      if (disabled) return;
      if (event.button !== undefined && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const handle = event.currentTarget;
      const ownerDoc = handle.ownerDocument;
      const win = ownerDoc?.defaultView ?? globalThis;
      const pointerId = event.pointerId;
      handle.focus();
      const rect = barEl.getBoundingClientRect();
      const size = Math.max(1, vertical ? rect.height : rect.width);
      const from = vertical ? event.clientY : event.clientX;
      const start = now;
      const baseStart = startingShareOf(baseDivision ?? division, target, poolId).share;
      let latest = start;
      let finished = false;
      let captured = false;

      if (typeof pointerId === "number" && typeof shell?.setPointerCapture === "function") {
        try {
          shell.setPointerCapture(pointerId);
          captured = true;
        } catch {
          // Synthetic pointer events in tests may not be capturable.
        }
      }

      const cleanup = () => {
        if (finished) return false;
        finished = true;
        win.removeEventListener("pointermove", onMove);
        win.removeEventListener("pointerup", onUp);
        win.removeEventListener("pointercancel", onPointerCancel);
        win.removeEventListener("blur", onBlur);
        win.removeEventListener("keydown", onKeyDown, true);
        ownerDoc?.removeEventListener("visibilitychange", onVisibility);
        shell?.removeEventListener("lostpointercapture", onLostCapture);
        signal?.removeEventListener("abort", onAbort);
        if (captured && typeof shell?.releasePointerCapture === "function") {
          try {
            if (shell.hasPointerCapture?.(pointerId)) shell.releasePointerCapture(pointerId);
          } catch {
            // Ignore if already released.
          }
        }
        registerActiveDrag?.(null, dragRecord);
        return true;
      };

      const cancel = (focusKey = null) => {
        if (!cleanup()) return;
        onDragCancel(focusKey);
      };

      const dragRecord = {
        sessionId,
        key,
        target,
        poolId,
        startShare: baseStart,
        cancel: () => cancel(null),
      };

      const matchesPointer = (ev) => pointerId === undefined || ev.pointerId === undefined || ev.pointerId === pointerId;

      const onMove = (moveEvent) => {
        if (finished || !matchesPointer(moveEvent)) return;
        const currentPos = vertical ? moveEvent.clientY : moveEvent.clientX;
        const next = clamp(start + ((back ? -1 : 1) * 100 * (currentPos - from)) / size);
        if (next !== latest) {
          latest = next;
          onDragLive({ key, target, value: next });
        }
      };

      const onUp = (upEvent) => {
        if (!matchesPointer(upEvent)) return;
        if (!cleanup()) return;
        onDragLive(null);
        if (latest !== start) onDragCommit(target, latest, poolId);
      };

      const onPointerCancel = (cancelEvent) => {
        if (!matchesPointer(cancelEvent)) return;
        cancel(`edge-${key}`);
      };

      const onLostCapture = (lostEvent) => {
        if (!matchesPointer(lostEvent)) return;
        cancel(`edge-${key}`);
      };

      const onBlur = () => cancel(null);
      const onVisibility = () => {
        if (ownerDoc?.visibilityState === "hidden") cancel(null);
      };
      const onKeyDown = (keyEvent) => {
        if (keyEvent.key === "Escape") {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          cancel(`edge-${key}`);
        }
      };
      const onAbort = () => cancel(null);

      onDragStart?.();
      registerActiveDrag?.(dragRecord);
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onPointerCancel);
      win.addEventListener("blur", onBlur);
      win.addEventListener("keydown", onKeyDown, true);
      ownerDoc?.addEventListener("visibilitychange", onVisibility);
      shell?.addEventListener("lostpointercapture", onLostCapture);
      signal?.addEventListener("abort", onAbort, { once: true });
    };

    const keyStep = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
    const edgeKey = `edge-${key}`;
    return reuseNode(
      edgeKey,
      () => {
        const el = h("button", { type: "button", role: "slider", "data-focus": edgeKey });
        el.addEventListener("pointerdown", (ev) => el._onPointerDown?.(ev));
        el.addEventListener("keydown", (ev) => el._onKeyDown?.(ev));
        return el;
      },
      (el) => {
        el.className = `d-edge${back ? " d-back" : ""}`;
        el.disabled = Boolean(disabled);
        el.setAttribute("aria-orientation", vertical ? "vertical" : "horizontal");
        el.setAttribute("aria-label", `${name}’s share${poolName ? ` of ${poolName}` : ""}`);
        el.setAttribute("aria-valuemin", String(min));
        el.setAttribute("aria-valuemax", String(max));
        el.setAttribute("aria-valuenow", String(now));
        el.setAttribute("aria-valuetext", pct(now));
        el._onPointerDown = onPointerDown;
        el._onKeyDown = (event) => {
          if (disabled) return;
          let next = null;
          if (event.key in keyStep) next = clamp(now + keyStep[event.key]);
          else if (event.key === "Home") next = min;
          else if (event.key === "End") next = max;
          if (next !== null) {
            event.preventDefault();
            const baseStart = startingShareOf(baseDivision ?? division, target, poolId).share;
            (onKeyMove ?? onDragCommit)(target, next, poolId, baseStart, {
              repeat: Boolean(event.repeat),
              pressKey: event.key,
              pressCode: event.code ?? "",
              moved: next !== now,
            });
          }
        };
      },
    );
  };

  const makeLeaf = ({ leafKey, target, name, value, cls = "", editable = true, differs = false, used }) => {
    const key = target ? targetKey(target) : leafKey ?? name;
    const isTyping = Boolean(target && typing?.at === "bar" && typing.key === key);
    const tiny = isTyping ? "" : value < 3 ? " d-none" : value < 6 ? " d-tiny" : "";
    const fillPct = poolId && used !== undefined && value > 0 ? Math.min(100, (100 * used) / value) : null;

    const controlNode =
      editable && target
        ? renderShareControl({
            doc,
            h,
            root,
            reuseNode,
            focusId: `bar-share-${key}`,
            name,
            value,
            text: texts[key],
            typing: isTyping,
            disabled,
            bad: badKeys.includes(key),
            onType: () => onType(target, "bar", poolId),
            onText: (t) => onText(target, t, poolId),
            onSave,
            onCancel,
          })
        : reuseNode(
            `bar-still:${key}`,
            () => h("span", { class: "d-num d-still" }),
            (el) => {
              const t = pct(value);
              if (el.textContent !== t) el.textContent = t;
            },
          );

    return reuseNode(
      `bar-leaf:${key}`,
      () => {
        const fillEl = h("i", { class: "d-fill" });
        const nameEl = h("span", { class: "d-name" });
        const textWrap = h("span", { class: "d-text" }, nameEl);
        const leaf = h("div", null, textWrap);
        leaf._els = { fillEl, nameEl, textWrap };
        return leaf;
      },
      (leaf) => {
        leaf.className = `d-leaf ${cls}${tiny}${poolId && editable && differs ? " d-own" : ""}`.trim();
        const { fillEl, nameEl, textWrap } = leaf._els;
        if (nameEl.textContent !== name) nameEl.textContent = name;
        if (nameEl.getAttribute("title") !== name) nameEl.setAttribute("title", name);
        patchChildren(textWrap, [nameEl, controlNode]);
        if (fillPct !== null) {
          fillEl.setAttribute("style", `${vertical ? "block" : "inline"}-size:${fillPct}%`);
          patchChildren(leaf, [fillEl, textWrap]);
        } else {
          patchChildren(leaf, [textWrap]);
        }
      },
    );
  };

  const grow = (n) => `flex-grow:${Math.max(n, 0.01)}`;
  const topBudgets = division.budgets.filter((b) => b.product === null && b.id !== "unassigned");
  const parts = [];

  for (const b of topBudgets) {
    const bTarget = { kind: "budget", budget: b.id };
    const bInfo = displayedShare(bTarget);
    const inner = division.budgets.filter((e) => e.product === b.id);
    const isFresh = b.id === freshBudgetId;
    const canDrag = !disabled && !isFresh;

    if (inner.length > 0) {
      const innerNodes = inner.map((e) => {
        const eTarget = { kind: "budget", budget: e.id };
        const eInfo = displayedShare(eTarget);
        const eFresh = e.id === freshBudgetId;
        const ePart = reuseNode(
          `bar-part:${e.id}`,
          () => h("div", { class: "d-part" }),
          (el) => {
            el.className = `d-part${eFresh ? " d-new" : ""}`;
            el.setAttribute("style", grow(eInfo.share));
          },
        );
        patchChildren(ePart, [
          makeLeaf({ target: eTarget, name: e.name, value: eInfo.share, cls: "d-epic", editable: !eFresh, differs: eInfo.differs, used: eInfo.used }),
          !disabled && !eFresh ? makeEdge({ target: eTarget, name: e.name }) : null,
        ]);
        return ePart;
      });
      const restVal = ownShareOf(b);
      const restPart = reuseNode(
        `bar-part:${b.id}:rest`,
        () => h("div", { class: "d-part" }),
        (el) => el.setAttribute("style", grow(restVal)),
      );
      patchChildren(restPart, [makeLeaf({ leafKey: `${b.id}:rest`, target: null, name: "Everything else", value: restVal, editable: false, used: bInfo.ownUsed })]);
      innerNodes.push(restPart);

      const innerWrap = reuseNode(`bar-inner:${b.id}`, () => h("div", { class: "d-inner" }));
      patchChildren(innerWrap, innerNodes);

      const bPart = reuseNode(
        `bar-part:${b.id}`,
        () => h("div", { class: "d-part d-has" }),
        (el) => {
          el.className = `d-part d-has${isFresh ? " d-new" : ""}`;
          el.setAttribute("style", grow(bInfo.share));
        },
      );
      patchChildren(bPart, [
        makeLeaf({ target: bTarget, name: b.name, value: bInfo.share, cls: "d-top", editable: !isFresh, differs: bInfo.differs }),
        innerWrap,
        canDrag ? makeEdge({ target: bTarget, name: b.name }) : null,
      ]);
      parts.push(bPart);
    } else {
      const bPart = reuseNode(
        `bar-part:${b.id}`,
        () => h("div", { class: "d-part" }),
        (el) => {
          el.className = `d-part${isFresh ? " d-new" : ""}`;
          el.setAttribute("style", grow(bInfo.share));
        },
      );
      patchChildren(bPart, [
        makeLeaf({ target: bTarget, name: b.name, value: bInfo.share, editable: !isFresh, differs: bInfo.differs, used: bInfo.used }),
        canDrag ? makeEdge({ target: bTarget, name: b.name }) : null,
      ]);
      parts.push(bPart);
    }
  }

  const unPart = reuseNode(
    "bar-part:unassigned",
    () => h("div", { class: "d-part" }),
    (el) => el.setAttribute("style", grow(unassignedShare)),
  );
  patchChildren(unPart, [makeLeaf({ leafKey: "unassigned", target: null, name: "Unassigned", value: unassignedShare, cls: "d-un", editable: false, used: unassignedInfo.used })]);
  parts.push(unPart);

  const reserveTarget = { kind: "reserve" };
  const reserveInfo = displayedShare(reserveTarget);
  const canDragReserve = !disabled && (topBudgets.length > 0 || reserveInfo.share > 0);
  const resPart = reuseNode(
    "bar-part:reserve",
    () => h("div", { class: "d-part" }),
    (el) => el.setAttribute("style", grow(reserveInfo.share)),
  );
  patchChildren(resPart, [
    canDragReserve ? makeEdge({ target: reserveTarget, name: "Reserve", back: true }) : null,
    makeLeaf({ target: reserveTarget, name: "Reserve", value: reserveInfo.share, cls: "d-res", editable: true, differs: reserveInfo.differs }),
  ]);
  parts.push(resPart);

  barEl.className = `d-bar${vertical ? " d-tall" : ""}${unassignedShare < 3 ? " d-shut" : ""}`;
  barEl.setAttribute("aria-label", poolName ? `${poolName}’s week, divided` : "The week, divided");
  patchChildren(barEl, parts);
  return barEl;
}

/** Provider switcher tabs over the division bar. */
export function renderProviderTabs({ doc, h, reuseNode, division, selectedPoolId, onSelect }) {
  const pools = division.pools ?? [];
  const countsByProvider = new Map();
  for (const pool of pools) countsByProvider.set(pool.provider, (countsByProvider.get(pool.provider) ?? 0) + 1);

  const hasDiffers = (poolId) => {
    if (division.reserve.pools.some((rp) => rp.pool === poolId && rp.differs)) return true;
    return division.budgets.some((b) => b.pools.some((bp) => bp.pool === poolId && bp.differs));
  };

  const allTab = reuseButton(doc, h, reuseNode, "pool-tab-all", {
    className: "",
    ariaPressed: String(selectedPoolId === null),
    text: "Every provider",
    onclick: () => onSelect(null),
  });

  const poolTabs = pools.map((pool) => {
    const differs = hasDiffers(pool.id);
    const multi = (countsByProvider.get(pool.provider) ?? 0) > 1;
    const label = `${pool.name} only${differs ? ", differs" : ""}`;
    return reuseButton(doc, h, reuseNode, `pool-tab-${pool.id}`, {
      className: "",
      ariaPressed: String(selectedPoolId === pool.id),
      title: label,
      ariaLabel: label,
      createChildren: (btn) => {
        const mark = createProviderMark(doc, pool.provider, 15);
        btn._els = { mark, nameSpan: h("span"), dotEl: h("i", { class: "d-dot", "aria-hidden": "true" }) };
        return mark;
      },
      onclick: () => onSelect(pool.id),
      update: (btn) => {
        const { mark, nameSpan, dotEl } = btn._els;
        if (multi && nameSpan.textContent !== pool.name) nameSpan.textContent = pool.name;
        patchChildren(btn, [mark, multi ? nameSpan : null, differs ? dotEl : null]);
      },
    });
  });

  const wrap = reuseNode("bar-provider-tabs", () => h("div", { class: "d-where", role: "group", "aria-label": "Divide" }));
  patchChildren(wrap, [allTab, ...poolTabs]);
  return wrap;
}

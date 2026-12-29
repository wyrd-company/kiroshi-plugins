// The week division bar: drag edges within Broam's [least, most] bounds, or press any number to type.
// Never computes budget rules; reads all shares, bounds and usage from Broam's Division.
import { pct, poolNameById, targetKey } from "./format.mjs";
import { createProviderMark } from "./dom.mjs";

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
export function renderShareControl({ h, focusId, name, value, text, typing, disabled, bad, label, onType, onText, onSave, onCancel }) {
  if (!typing) {
    return h(
      "button",
      {
        type: "button",
        class: "d-num",
        disabled,
        "data-focus": focusId,
        "aria-label": `${label ?? `${name}’s share`}: ${pct(value)}. Change`,
        onclick: (event) => {
          event.stopPropagation();
          onType();
        },
      },
      pct(value),
    );
  }
  const input = h("input", {
    type: "text",
    inputmode: "decimal",
    autocomplete: "off",
    "data-focus": `${focusId}-input`,
    "aria-label": label ?? `${name}’s share, in percent`,
    value: text ?? String(value),
    "aria-invalid": bad ? "true" : null,
    onclick: (event) => event.stopPropagation(),
    oninput: (event) => onText(event.currentTarget.value),
    onkeydown: (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        onSave();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    },
  });
  return h("span", { class: "b-field d-field" }, input, h("span", null, "%"));
}

/** Thin visual division strip shown inside AddBudget on narrow screens. */
export function renderStrip({ h, division, freshBudgetId }) {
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
  return h("div", { class: "d-strip", "aria-hidden": "true" }, segments);
}

/** Interactive week division bar with draggable/keyboard edges and inline typing. */
export function renderBar({
  h,
  shell,
  signal,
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
  onDragLive,
  onDragCancel,
  onDragCommit,
  onType,
  onText,
  onSave,
  onCancel,
}) {
  const poolName = poolId ? poolNameById(division, poolId) : null;
  let barEl = null;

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
      const doc = handle.ownerDocument;
      const win = doc?.defaultView ?? globalThis;
      const pointerId = event.pointerId;
      handle.focus();
      const rect = barEl.getBoundingClientRect();
      const size = Math.max(1, vertical ? rect.height : rect.width);
      const from = vertical ? event.clientY : event.clientX;
      const start = now;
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
        doc?.removeEventListener("visibilitychange", onVisibility);
        shell?.removeEventListener("lostpointercapture", onLostCapture);
        signal?.removeEventListener("abort", onAbort);
        if (captured && typeof shell?.releasePointerCapture === "function") {
          try {
            if (shell.hasPointerCapture?.(pointerId)) shell.releasePointerCapture(pointerId);
          } catch {
            // Ignore if already released.
          }
        }
        registerActiveDrag?.(null);
        return true;
      };

      const cancel = (focusKey = null) => {
        if (!cleanup()) return;
        onDragCancel(focusKey);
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
        if (doc?.visibilityState === "hidden") cancel(null);
      };
      const onKeyDown = (keyEvent) => {
        if (keyEvent.key === "Escape") {
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          cancel(`edge-${key}`);
        }
      };
      const onAbort = () => cancel(null);

      registerActiveDrag?.(() => cancel(null));
      win.addEventListener("pointermove", onMove);
      win.addEventListener("pointerup", onUp);
      win.addEventListener("pointercancel", onPointerCancel);
      win.addEventListener("blur", onBlur);
      win.addEventListener("keydown", onKeyDown, true);
      doc?.addEventListener("visibilitychange", onVisibility);
      shell?.addEventListener("lostpointercapture", onLostCapture);
      signal?.addEventListener("abort", onAbort, { once: true });
    };

    const keyStep = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
    return h("button", {
      type: "button",
      class: `d-edge${back ? " d-back" : ""}`,
      role: "slider",
      disabled,
      "data-focus": `edge-${key}`,
      "aria-orientation": vertical ? "vertical" : "horizontal",
      "aria-label": `${name}’s share${poolName ? ` of ${poolName}` : ""}`,
      "aria-valuemin": String(min),
      "aria-valuemax": String(max),
      "aria-valuenow": String(now),
      "aria-valuetext": pct(now),
      onpointerdown: onPointerDown,
      onkeydown: (event) => {
        if (disabled) return;
        let next = null;
        if (event.key in keyStep) next = clamp(now + keyStep[event.key]);
        else if (event.key === "Home") next = min;
        else if (event.key === "End") next = max;
        if (next !== null) {
          event.preventDefault();
          if (next !== now) onDragCommit(target, next, poolId);
        }
      },
    });
  };

  const makeLeaf = ({ target, name, value, cls = "", editable = true, differs = false, used }) => {
    const key = target ? targetKey(target) : name;
    const isTyping = Boolean(target && typing?.at === "bar" && typing.key === key);
    const tiny = isTyping ? "" : value < 3 ? " d-none" : value < 6 ? " d-tiny" : "";
    const fillPct = poolId && used !== undefined && value > 0 ? Math.min(100, (100 * used) / value) : null;

    return h(
      "div",
      { class: `d-leaf ${cls}${tiny}${poolId && editable && differs ? " d-own" : ""}`.trim() },
      fillPct !== null ? h("i", { class: "d-fill", style: `${vertical ? "block" : "inline"}-size:${fillPct}%` }) : null,
      h(
        "span",
        { class: "d-text" },
        h("span", { class: "d-name", title: name }, name),
        editable && target
          ? renderShareControl({
              h,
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
          : h("span", { class: "d-num d-still" }, pct(value)),
      ),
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
        return h(
          "div",
          { class: `d-part${eFresh ? " d-new" : ""}`, style: grow(eInfo.share) },
          makeLeaf({ target: eTarget, name: e.name, value: eInfo.share, cls: "d-epic", editable: !eFresh, differs: eInfo.differs, used: eInfo.used }),
          !disabled && !eFresh ? makeEdge({ target: eTarget, name: e.name }) : null,
        );
      });
      const restVal = ownShareOf(b);
      innerNodes.push(
        h(
          "div",
          { class: "d-part", style: grow(restVal) },
          makeLeaf({ target: null, name: "Everything else", value: restVal, editable: false, used: bInfo.ownUsed }),
        ),
      );
      parts.push(
        h(
          "div",
          { class: `d-part d-has${isFresh ? " d-new" : ""}`, style: grow(bInfo.share) },
          makeLeaf({ target: bTarget, name: b.name, value: bInfo.share, cls: "d-top", editable: !isFresh, differs: bInfo.differs }),
          h("div", { class: "d-inner" }, innerNodes),
          canDrag ? makeEdge({ target: bTarget, name: b.name }) : null,
        ),
      );
    } else {
      parts.push(
        h(
          "div",
          { class: `d-part${isFresh ? " d-new" : ""}`, style: grow(bInfo.share) },
          makeLeaf({ target: bTarget, name: b.name, value: bInfo.share, editable: !isFresh, differs: bInfo.differs, used: bInfo.used }),
          canDrag ? makeEdge({ target: bTarget, name: b.name }) : null,
        ),
      );
    }
  }

  parts.push(
    h(
      "div",
      { class: "d-part", style: grow(unassignedShare) },
      makeLeaf({ target: null, name: "Unassigned", value: unassignedShare, cls: "d-un", editable: false, used: unassignedInfo.used }),
    ),
  );

  const reserveTarget = { kind: "reserve" };
  const reserveInfo = displayedShare(reserveTarget);
  const canDragReserve = !disabled && (topBudgets.length > 0 || reserveInfo.share > 0);
  parts.push(
    h(
      "div",
      { class: "d-part", style: grow(reserveInfo.share) },
      canDragReserve ? makeEdge({ target: reserveTarget, name: "Reserve", back: true }) : null,
      makeLeaf({ target: reserveTarget, name: "Reserve", value: reserveInfo.share, cls: "d-res", editable: true, differs: reserveInfo.differs }),
    ),
  );

  barEl = h(
    "div",
    {
      class: `d-bar${vertical ? " d-tall" : ""}${unassignedShare < 3 ? " d-shut" : ""}`,
      role: "group",
      "aria-label": poolName ? `${poolName}’s week, divided` : "The week, divided",
    },
    parts,
  );
  return barEl;
}

/** Provider switcher tabs over the division bar. */
export function renderProviderTabs({ doc, h, division, selectedPoolId, onSelect }) {
  const pools = division.pools ?? [];
  const countsByProvider = new Map();
  for (const pool of pools) countsByProvider.set(pool.provider, (countsByProvider.get(pool.provider) ?? 0) + 1);

  const hasDiffers = (poolId) => {
    if (division.reserve.pools.some((rp) => rp.pool === poolId && rp.differs)) return true;
    return division.budgets.some((b) => b.pools.some((bp) => bp.pool === poolId && bp.differs));
  };

  const buttons = [
    h(
      "button",
      {
        type: "button",
        "data-focus": "pool-tab-all",
        "aria-pressed": String(selectedPoolId === null),
        onclick: () => onSelect(null),
      },
      "Every provider",
    ),
    ...pools.map((pool) => {
      const differs = hasDiffers(pool.id);
      const multi = (countsByProvider.get(pool.provider) ?? 0) > 1;
      const label = `${pool.name} only${differs ? ", differs" : ""}`;
      return h(
        "button",
        {
          type: "button",
          "data-focus": `pool-tab-${pool.id}`,
          "aria-pressed": String(selectedPoolId === pool.id),
          title: label,
          "aria-label": label,
          onclick: () => onSelect(pool.id),
        },
        createProviderMark(doc, pool.provider, 15),
        multi ? h("span", null, pool.name) : null,
        differs ? h("i", { class: "d-dot", "aria-hidden": "true" }) : null,
      );
    }),
  ];
  return h("div", { class: "d-where", role: "group", "aria-label": "Divide" }, buttons);
}

// Top status banners (connectivity, Xolotl, unmeasured accounts, coding agents not asking, planned epics),
// loading skeleton, and Undo toast for the Broam budget page.
import { controlIdentityKey, createButton, createIcon, dismissPressIdentityKey, focusByKey, patchChildren, retryPressIdentityKey, syncButtonContent } from "./dom.mjs";
import { andList, formatAge, formatClockTime, formatShortTime, pct, poolNameById } from "./format.mjs";

export function formatAccountsLeftOut(entries) {
  const parts = entries.map((entry) => `${entry.accounts} more ${entry.provider.name} ${entry.accounts === 1 ? "account" : "accounts"}`);
  const singular = entries.length === 1 && entries[0].accounts === 1;
  return `${andList(parts)} ${singular ? "was" : "were"} used this week and ${singular ? "is" : "are"} not in these figures.`;
}

export function renderBanners(ctx) {
  const { doc, h, root, reuseNode, host, state, mutationsDisabled, getPresses, retryPress, dismissPress, loadOverview, openAddForm } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const out = [];
  const overview = state.overview;
  const presses = getPresses();
  const anyPressBusy = presses.some((p) => p.stage === "saving" || p.stage === "checking");
  const checkingPresses = presses.filter((p) => p.stage === "checking");
  const openPresses = presses.filter((p) => p.stage === "open");

  const makePressActions = (press) => {
    const retryKey = retryPressIdentityKey("retry-press", press);
    const dismissKey = dismissPressIdentityKey("dismiss-press", press);
    const retryBtn = reuseNode(
      retryKey,
      () => {
        const el = h("button", { type: "button", class: "b-btn b-primary", "data-focus": retryKey, "data-action": "retry-press", "data-scope-key": press.scopeKey });
        el.addEventListener("click", () => el._onPress?.());
        return el;
      },
      (el) => {
        el.disabled = anyPressBusy;
        el._onPress = () => void retryPress(press.scopeKey);
        syncButtonContent(doc, el, { text: "Try again" });
      },
    );
    const dismissBtn = reuseNode(
      dismissKey,
      () => {
        const el = h("button", { type: "button", class: "b-btn b-ghost", "data-focus": dismissKey, "data-action": "dismiss-press", "data-scope-key": press.scopeKey });
        el.addEventListener("click", () => el._onPress?.());
        return el;
      },
      (el) => {
        el.disabled = anyPressBusy;
        el._onPress = () => dismissPress(press.scopeKey);
        syncButtonContent(doc, el, { text: "Dismiss" });
      },
    );
    const acts = reuseNode(`press-acts:${press.scopeKey}:${press.id}`, () => h("div", { class: "b-acts" }));
    patchChildren(acts, [retryBtn, dismissBtn]);
    return acts;
  };

  if (state.transport?.kind === "denied") {
    const detail =
      state.transport.message && state.transport.message.trim().toLowerCase() !== "broam is not connected."
        ? state.transport.message
        : "Set Broam’s address in Settings → Plugins.";
    out.push(
      h(
        "div",
        { class: "b-alert", role: "alert" },
        createIcon(doc, "plug-zap"),
        h("p", null, h("b", null, "Broam is not connected. "), detail),
        typeof host.openSettings === "function" ? btn({ text: "Open settings", focusId: "open-settings-btn", onclick: () => host.openSettings() }) : null,
        btn({ kind: "b-ghost", iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
      ),
    );
  } else if (state.transport?.kind === "unauthenticated") {
    out.push(
      h(
        "div",
        { class: "b-alert b-alert-error", role: "alert" },
        createIcon(doc, "circle-alert"),
        h("p", null, h("b", null, "Sign-in ended. "), state.transport.message),
        btn({ iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
      ),
    );
  } else if (state.transport?.kind === "refused") {
    out.push(
      h(
        "div",
        { class: "b-alert b-alert-error", role: "alert" },
        createIcon(doc, "circle-alert"),
        h("p", null, state.transport.message),
        btn({ iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
      ),
    );
  } else if (state.transport?.kind === "unreachable") {
    // One box, one button, one age: if an open press failed because Broam is unreachable,
    // name that exact press and retry its immutable record here.
    const firstOpen = openPresses[0] ?? null;
    const age = overview?.at ? ` Figures from ${formatClockTime(overview.at)} (${formatAge(overview.at)}).` : "";
    const pendingNote = firstOpen ? ` Outcome unknown: ${firstOpen.label}.` : "";
    const box = reuseNode("banner-unreachable", () => h("div", { class: "b-alert", role: "status" }, createIcon(doc, "wifi-off"), h("p")));
    const msgP = box.children[1];
    const msgSig = `${age}\0${pendingNote}`;
    if (msgP._sig !== msgSig) {
      msgP._sig = msgSig;
      msgP.replaceChildren(h("b", null, "Broam can’t be reached. "), doc.createTextNode(`Budgets may not be applied.${age}${pendingNote}`));
    }
    const actionNode = firstOpen
      ? makePressActions(firstOpen)
      : reuseNode("retry-overview-btn", () =>
          btn({ iconName: "refresh-cw", text: "Retry", focusId: "retry-overview-btn", onclick: () => void loadOverview() }),
        );
    patchChildren(box, [box.firstChild, msgP, actionNode]);
    out.push(box);
  }

  for (const press of checkingPresses) {
    out.push(
      reuseNode(
        `press-check:${press.scopeKey}:${press.id}`,
        () => h("div", { class: "b-alert b-plan", role: "status" }, createIcon(doc, "loader-circle", "spin"), h("p", null, `Checking whether ${press.label} was saved…`)),
      ),
    );
  }

  // Show any open press not already folded into the single unreachable box above.
  const shownOpenPresses = state.transport?.kind === "unreachable" ? openPresses.slice(1) : openPresses;
  for (const press of shownOpenPresses) {
    const boxKey = `press-open:${press.scopeKey}:${press.id}`;
    const box = reuseNode(boxKey, () => h("div", { class: "b-alert b-alert-error", role: "alert" }, createIcon(doc, "circle-alert"), h("p")));
    const msgP = box.children[1];
    const msgSig = `${press.label}\0${press.error || ""}`;
    if (msgP._sig !== msgSig) {
      msgP._sig = msgSig;
      msgP.replaceChildren(h("b", null, `Outcome unknown: ${press.label}. `), doc.createTextNode(press.error || "Broam did not answer."));
    }
    patchChildren(box, [box.firstChild, msgP, makePressActions(press)]);
    out.push(box);
  }

  if (!overview) return out;

  if (overview["xolotl-silent-since"]) {
    out.push(
      h(
        "div",
        { class: "b-alert", role: "status" },
        createIcon(doc, "wifi-off"),
        h("p", null, h("b", null, "Xolotl isn’t answering. "), `No reading since ${formatShortTime(overview["xolotl-silent-since"])}. Budgets not applied.`),
      ),
    );
  }

  if (overview["accounts-left-out"]?.length > 0) {
    out.push(
      h(
        "div",
        { class: "b-alert b-plan", role: "status" },
        createIcon(doc, "info"),
        h("p", null, h("b", null, "Other accounts not measured. "), formatAccountsLeftOut(overview["accounts-left-out"])),
      ),
    );
  }

  for (const ws of overview.workspaces ?? []) {
    if (!ws.held) continue;
    for (const agent of ws["coding-agents"] ?? []) {
      if (agent.state !== "not-asking") continue;
      const turns = agent["turns-without-asking"];
      const since = agent.since ? ` since ${formatShortTime(agent.since)}` : "";
      out.push(
        h(
          "div",
          { class: "b-alert", role: "status" },
          createIcon(doc, "triangle-alert"),
          h("p", null, h("b", null, `${agent.name} on ${ws.name} isn’t held. `), `${turns} ${turns === 1 ? "turn" : "turns"}${since} without asking.`),
          btn({
            text: "Show",
            onclick: () => {
              const targetId = `env-${ws.id}`;
              const targetEl =
                root.getElementById?.(targetId) ??
                [...root.querySelectorAll("[id]")].find((node) => node.id === targetId) ??
                root.querySelector("#environments");
              targetEl?.scrollIntoView?.({ block: "center" });
              if (!focusByKey(root, `copy-agent-${ws.id}-${agent["provider-instance"]}`)) {
                targetEl?.querySelector('[data-action="ws-hold"]')?.focus?.();
              }
            },
          }),
        ),
      );
    }
  }

  for (const plan of overview.planned ?? []) {
    if (state.addForm?.key === `plan:${plan.owner}`) continue;
    const estList = andList((plan.estimate?.pools ?? []).map((ep) => `${pct(ep.estimated)} of ${poolNameById(overview.division, ep.pool)}`));
    out.push(
      h(
        "div",
        { class: "b-alert b-plan" },
        createIcon(doc, "target"),
        h("p", null, h("b", null, `${plan.name}: planned, no budget. `), estList ? `Estimate ${estList}.` : null),
        btn({
          text: "Add budget",
          disabled: mutationsDisabled(),
          onclick: () =>
            openAddForm({
              key: `plan:${plan.owner}`,
              name: plan.name,
              owner: plan.owner,
              shareText: plan.estimate?.["offers-share"] ?? "",
              plan,
              first: !overview["limits-set"] && overview.division.budgets.every((b) => b.id === "unassigned"),
            }),
        }),
      ),
    );
  }

  return out;
}

export function renderLoadingSkeleton(h) {
  const skelPools = [0, 1, 2].map(() =>
    h(
      "div",
      { class: "b-pool" },
      h("div", { class: "b-pool-top" }, h("i", { class: "b-skel", style: "inline-size:80px" }), h("i", { class: "b-skel b-end", style: "inline-size:60px" })),
      h("i", { class: "b-skel b-skel-bar" }),
      h("i", { class: "b-skel", style: "inline-size:70%" }),
    ),
  );
  return [
    h(
      "div",
      { "aria-busy": "true", "aria-label": "Loading budgets" },
      h("section", { class: "d-wrap" }, h("header", null, h("h2", null, "Shares")), h("i", { class: "b-skel", style: "block-size:76px;border-radius:10px" })),
      h("div", { class: "b-pools", style: "--cols:3" }, skelPools),
      h(
        "div",
        { class: "b-fields", style: "margin-block-start:16px" },
        [0, 1, 2, 3].map(() => h("i", { class: "b-skel", style: "block-size:28px" })),
      ),
    ),
  ];
}

export function renderToasts(ctx) {
  const { doc, h, reuseNode, state, canSendChange, getPress, getUndos, runUndo, dismissNotice, toggleUndoMore } = ctx;
  const undos = getUndos();
  const notice = state.notice;
  if (undos.length === 0 && !notice) return null;
  const items = [];

  const makeUndoButton = (entry) => {
    const entryPress = getPress(`undo:${entry.changeId}`);
    const entryBusy = entryPress?.stage === "saving" || entryPress?.stage === "checking";
    const payload = { undo: entry.changeId };
    const focusId = controlIdentityKey("toast-undo", payload);
    return reuseNode(
      focusId,
      () => {
        const el = h("button", {
          type: "button",
          class: "b-btn b-ghost",
          "data-focus": focusId,
          "data-action": "toast-undo",
          "data-change-id": entry.changeId,
        });
        el.addEventListener("click", () => el._onPress?.());
        return el;
      },
      (el) => {
        el.disabled = entryBusy || Boolean(entryPress) || !canSendChange();
        const aria = `Undo ${entry.text}`;
        if (el.getAttribute("aria-label") !== aria) el.setAttribute("aria-label", aria);
        el._onPress = () => void runUndo(entry.changeId);
        syncButtonContent(doc, el, {
          iconName: entryBusy ? "loader-circle" : "undo-2",
          iconCls: entryBusy ? "spin" : "",
          text: entryBusy ? "Undoing…" : "Undo",
        });
      },
    );
  };

  if (notice) {
    const noticeBox = reuseNode(
      "page-toast-notice",
      () => h("div", { class: "b-toast" }),
      (el) => {
        el.className = `b-toast${notice.isError ? " b-toast-error" : ""}`;
        el.setAttribute("role", notice.isError ? "alert" : "status");
      },
    );
    const dismissBtn = notice.isError
      ? reuseNode("page-toast-notice-dismiss", () => {
          const el = h("button", { type: "button", class: "b-btn b-ghost b-square", "aria-label": "Dismiss" }, createIcon(doc, "x"));
          el.addEventListener("click", () => el._onPress?.());
          return el;
        }, (el) => {
          el._onPress = dismissNotice;
        })
      : null;
    patchChildren(noticeBox, [
      createIcon(doc, notice.isError ? "circle-alert" : "circle-check"),
      h("span", null, notice.text),
      dismissBtn,
    ]);
    items.push(noticeBox);
  }

  if (undos.length > 0) {
    const newest = undos[0];
    const older = undos.slice(1);
    const newestBtn = makeUndoButton(newest);
    const moreBtn =
      older.length > 0
        ? reuseNode(
            "toast-undo-more",
            () => {
              const el = h("button", { type: "button", class: "b-btn b-ghost", "data-focus": "toast-undo-more", "aria-controls": "b-undo-more" });
              el.addEventListener("click", () => el._onPress?.());
              return el;
            },
            (el) => {
              el.setAttribute("aria-expanded", String(Boolean(state.undoExpanded)));
              const label = state.undoExpanded ? "Hide" : `+${older.length} more`;
              if (el.textContent !== label) el.textContent = label;
              el._onPress = () => toggleUndoMore();
            },
          )
        : null;

    const newestBox = reuseNode(`toast-box:${newest.changeId}`, () =>
      h("div", { class: "b-toast", role: "status" }, createIcon(doc, "circle-check"), h("span")),
    );
    const newestText = newestBox.children[1];
    if (newestText.textContent !== newest.text) newestText.textContent = newest.text;
    patchChildren(newestBox, [newestBox.firstChild, newestText, newestBtn, moreBtn]);
    items.push(newestBox);

    if (older.length > 0 && state.undoExpanded) {
      const listEl = reuseNode("b-undo-more", () => h("ul", { id: "b-undo-more", class: "b-toast-list", "aria-label": "Earlier changes that can be undone" }));
      const olderRows = older.map((entry) => {
        const li = reuseNode(`toast-older:${entry.changeId}`, () => h("li", null, h("span")));
        const span = li.firstChild;
        if (span.textContent !== entry.text) span.textContent = entry.text;
        patchChildren(li, [span, makeUndoButton(entry)]);
        return li;
      });
      patchChildren(listEl, olderRows);
      items.push(listEl);
    }
  }

  const wrap = reuseNode("page-toasts", () => {
    const el = h("div", { class: "b-toasts" });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && el._isExpanded?.()) {
        e.preventDefault();
        el._onCloseMore?.();
      }
    });
    return el;
  }, (el) => {
    el._isExpanded = () => Boolean(state.undoExpanded);
    el._onCloseMore = () => toggleUndoMore(false);
  });
  patchChildren(wrap, items);
  return wrap;
}

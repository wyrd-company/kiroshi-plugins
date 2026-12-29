// Top status banners (connectivity, Xolotl, unmeasured accounts, coding agents not asking, planned epics),
// loading skeleton, and Undo toast for the Broam budget page.
import { controlIdentityKey, createIcon, dismissPressIdentityKey, focusByKey, patchChildren, retryPressIdentityKey, reuseButton } from "./dom.mjs";
import { andList, formatAge, formatClockTime, formatShortTime, pct, poolNameById } from "./format.mjs";

export function formatAccountsLeftOut(entries) {
  const parts = entries.map((entry) => `${entry.accounts} more ${entry.provider.name} ${entry.accounts === 1 ? "account" : "accounts"}`);
  const singular = entries.length === 1 && entries[0].accounts === 1;
  return `${andList(parts)} ${singular ? "was" : "were"} used this week and ${singular ? "is" : "are"} not in these figures.`;
}

export function renderBanners(ctx) {
  const { doc, h, root, reuseNode, host, state, mutationsDisabled, getPresses, retryPress, dismissPress, loadOverview, openAddForm } = ctx;
  const out = [];
  const overview = state.overview;
  const presses = getPresses();
  const anyPressBusy = presses.some((p) => p.stage === "saving" || p.stage === "checking");
  const checkingPresses = presses.filter((p) => p.stage === "checking");
  const openPresses = presses.filter((p) => p.stage === "open");

  const makeAlert = (key, { cls = "b-alert", role = "status", iconName, iconCls = "", lead = null, body = "", actions = [] }) => {
    const box = reuseNode(key, () => h("div", { class: cls, role }, createIcon(doc, iconName, iconCls), h("p")));
    const msgP = box.children[1];
    const msgSig = `${lead ?? ""}\0${body}`;
    if (msgP._sig !== msgSig) {
      msgP._sig = msgSig;
      msgP.replaceChildren(...(lead ? [h("b", null, lead)] : []), ...(body ? [doc.createTextNode(body)] : []));
    }
    patchChildren(box, [box.firstChild, msgP, ...actions]);
    return box;
  };

  const makePressActions = (press) => {
    const retryKey = retryPressIdentityKey("retry-press", press);
    const dismissKey = dismissPressIdentityKey("dismiss-press", press);
    const retryBtn = reuseButton(doc, h, reuseNode, retryKey, {
      className: "b-btn b-primary",
      attrs: { "data-action": "retry-press", "data-scope-key": press.scopeKey },
      disabled: anyPressBusy,
      text: "Try again",
      onclick: () => void retryPress(press.scopeKey),
    });
    const dismissBtn = reuseButton(doc, h, reuseNode, dismissKey, {
      className: "b-btn b-ghost",
      attrs: { "data-action": "dismiss-press", "data-scope-key": press.scopeKey },
      disabled: anyPressBusy,
      text: "Dismiss",
      onclick: () => dismissPress(press.scopeKey),
    });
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
      makeAlert("banner-denied", {
        role: "alert",
        iconName: "plug-zap",
        lead: "Broam is not connected. ",
        body: detail,
        actions: [
          typeof host.openSettings === "function"
            ? reuseButton(doc, h, reuseNode, "open-settings-btn", { text: "Open settings", onclick: () => host.openSettings() })
            : null,
          reuseButton(doc, h, reuseNode, "retry-denied-btn", {
            className: "b-btn b-ghost",
            iconName: "refresh-cw",
            text: "Retry",
            onclick: () => void loadOverview(),
          }),
        ],
      }),
    );
  } else if (state.transport?.kind === "unauthenticated") {
    out.push(
      makeAlert("banner-unauth", {
        cls: "b-alert b-alert-error",
        role: "alert",
        iconName: "circle-alert",
        lead: "Sign-in ended. ",
        body: state.transport.message,
        actions: [
          reuseButton(doc, h, reuseNode, "retry-unauth-btn", { iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
        ],
      }),
    );
  } else if (state.transport?.kind === "refused") {
    out.push(
      makeAlert("banner-refused", {
        cls: "b-alert b-alert-error",
        role: "alert",
        iconName: "circle-alert",
        body: state.transport.message,
        actions: [
          reuseButton(doc, h, reuseNode, "retry-refused-btn", { iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
        ],
      }),
    );
  } else if (state.transport?.kind === "unreachable") {
    const firstOpen = openPresses[0] ?? null;
    const age = overview?.at ? ` Figures from ${formatClockTime(overview.at)} (${formatAge(overview.at)}).` : "";
    const pendingNote = firstOpen ? ` Outcome unknown: ${firstOpen.label}.` : "";
    out.push(
      makeAlert("banner-unreachable", {
        iconName: "wifi-off",
        lead: "Broam can’t be reached. ",
        body: `Budgets may not be applied.${age}${pendingNote}`,
        actions: [
          firstOpen
            ? makePressActions(firstOpen)
            : reuseButton(doc, h, reuseNode, "retry-overview-btn", { iconName: "refresh-cw", text: "Retry", onclick: () => void loadOverview() }),
        ],
      }),
    );
  }

  for (const press of checkingPresses) {
    out.push(
      makeAlert(`press-check:${press.scopeKey}:${press.id}`, {
        cls: "b-alert b-plan",
        iconName: "loader-circle",
        iconCls: "spin",
        body: `Checking whether ${press.label} was saved…`,
      }),
    );
  }

  const shownOpenPresses = state.transport?.kind === "unreachable" ? openPresses.slice(1) : openPresses;
  for (const press of shownOpenPresses) {
    out.push(
      makeAlert(`press-open:${press.scopeKey}:${press.id}`, {
        cls: "b-alert b-alert-error",
        role: "alert",
        iconName: "circle-alert",
        lead: `Outcome unknown: ${press.label}. `,
        body: press.error || "Broam did not answer.",
        actions: [makePressActions(press)],
      }),
    );
  }

  if (!overview) return out;

  if (overview["xolotl-silent-since"]) {
    out.push(
      makeAlert("banner-xolotl", {
        iconName: "wifi-off",
        lead: "Xolotl isn’t answering. ",
        body: `No reading since ${formatShortTime(overview["xolotl-silent-since"])}. Budgets not applied.`,
      }),
    );
  }

  if (overview["accounts-left-out"]?.length > 0) {
    out.push(
      makeAlert("banner-accounts-left-out", {
        cls: "b-alert b-plan",
        iconName: "info",
        lead: "Other accounts not measured. ",
        body: formatAccountsLeftOut(overview["accounts-left-out"]),
      }),
    );
  }

  for (const ws of overview.workspaces ?? []) {
    if (!ws.held) continue;
    for (const agent of ws["coding-agents"] ?? []) {
      if (agent.state !== "not-asking") continue;
      const turns = agent["turns-without-asking"];
      const since = agent.since ? ` since ${formatShortTime(agent.since)}` : "";
      const key = `${ws.id}:${agent["provider-instance"]}`;
      out.push(
        makeAlert(`banner-not-asking:${key}`, {
          iconName: "triangle-alert",
          lead: `${agent.name} on ${ws.name} isn’t held. `,
          body: `${turns} ${turns === 1 ? "turn" : "turns"}${since} without asking.`,
          actions: [
            reuseButton(doc, h, reuseNode, `not-asking-show:${key}`, {
              focusId: null,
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
          ],
        }),
      );
    }
  }

  for (const plan of overview.planned ?? []) {
    if (state.addForm?.key === `plan:${plan.owner}`) continue;
    const estList = andList((plan.estimate?.pools ?? []).map((ep) => `${pct(ep.estimated)} of ${poolNameById(overview.division, ep.pool)}`));
    out.push(
      makeAlert(`banner-plan:${plan.owner}`, {
        cls: "b-alert b-plan",
        role: null,
        iconName: "target",
        lead: `${plan.name}: planned, no budget. `,
        body: estList ? `Estimate ${estList}.` : "",
        actions: [
          reuseButton(doc, h, reuseNode, `plan-add:${plan.owner}`, {
            focusId: null,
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
        ],
      }),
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
    const focusId = controlIdentityKey("toast-undo", { undo: entry.changeId });
    return reuseButton(doc, h, reuseNode, focusId, {
      className: "b-btn b-ghost",
      attrs: { "data-action": "toast-undo", "data-change-id": entry.changeId },
      disabled: entryBusy || Boolean(entryPress) || !canSendChange(),
      ariaLabel: `Undo ${entry.text}`,
      iconName: entryBusy ? "loader-circle" : "undo-2",
      iconCls: entryBusy ? "spin" : "",
      text: entryBusy ? "Undoing…" : "Undo",
      onclick: () => void runUndo(entry.changeId),
    });
  };

  if (notice) {
    const noticeBox = reuseNode(
      "page-toast-notice",
      () => {
        const icon = createIcon(doc, "circle-check");
        const span = h("span");
        const el = h("div", { class: "b-toast" }, icon, span);
        el._els = { icon, span, isError: false };
        return el;
      },
      (el) => {
        el.className = `b-toast${notice.isError ? " b-toast-error" : ""}`;
        el.setAttribute("role", notice.isError ? "alert" : "status");
        if (el._els.isError !== Boolean(notice.isError)) {
          el._els.isError = Boolean(notice.isError);
          el._els.icon = createIcon(doc, notice.isError ? "circle-alert" : "circle-check");
        }
        if (el._els.span.textContent !== notice.text) el._els.span.textContent = notice.text;
      },
    );
    const dismissBtn = notice.isError
      ? reuseButton(doc, h, reuseNode, "page-toast-notice-dismiss", {
          className: "b-btn b-ghost b-square",
          focusId: null,
          ariaLabel: "Dismiss",
          iconName: "x",
          text: "",
          onclick: dismissNotice,
        })
      : null;
    patchChildren(noticeBox, [noticeBox._els.icon, noticeBox._els.span, dismissBtn]);
    items.push(noticeBox);
  }

  if (undos.length > 0) {
    const newest = undos[0];
    const older = undos.slice(1);
    const newestBtn = makeUndoButton(newest);
    const moreBtn =
      older.length > 0
        ? reuseButton(doc, h, reuseNode, "toast-undo-more", {
            className: "b-btn b-ghost",
            ariaControls: "b-undo-more",
            ariaExpanded: String(Boolean(state.undoExpanded)),
            text: state.undoExpanded ? "Hide" : `+${older.length} more`,
            onclick: () => toggleUndoMore(),
          })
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

  const wrap = reuseNode(
    "page-toasts",
    () => {
      const el = h("div", { class: "b-toasts" });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && el._isExpanded?.()) {
          e.preventDefault();
          el._onCloseMore?.();
        }
      });
      return el;
    },
    (el) => {
      el._isExpanded = () => Boolean(state.undoExpanded);
      el._onCloseMore = () => toggleUndoMore(false);
    },
  );
  patchChildren(wrap, items);
  return wrap;
}

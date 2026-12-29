// Top status banners (connectivity, Xolotl, unmeasured accounts, coding agents not asking, planned epics),
// loading skeleton, and Undo toast for the Broam budget page.
import { createButton, createIcon, focusByKey } from "./dom.mjs";
import { andList, formatAge, formatClockTime, formatShortTime, pct, poolNameById } from "./format.mjs";

export function formatAccountsLeftOut(entries) {
  const parts = entries.map((entry) => `${entry.accounts} more ${entry.provider.name} ${entry.accounts === 1 ? "account" : "accounts"}`);
  const singular = entries.length === 1 && entries[0].accounts === 1;
  return `${andList(parts)} ${singular ? "was" : "were"} used this week and ${singular ? "is" : "are"} not in these figures.`;
}

export function renderBanners(ctx) {
  const { doc, h, root, host, state, mutationsDisabled, getPresses, retryPress, dismissPress, loadOverview, openAddForm } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const out = [];
  const overview = state.overview;
  const presses = getPresses();
  const anyPressBusy = presses.some((p) => p.stage === "saving" || p.stage === "checking");
  const checkingPresses = presses.filter((p) => p.stage === "checking");
  const openPresses = presses.filter((p) => p.stage === "open");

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
    out.push(
      h(
        "div",
        { class: "b-alert", role: "status" },
        createIcon(doc, "wifi-off"),
        h("p", null, h("b", null, "Broam can’t be reached. "), "Budgets may not be applied.", age, pendingNote),
        firstOpen
          ? h(
              "div",
              { class: "b-acts" },
              btn({
                kind: "b-primary",
                focusId: `retry-press-${firstOpen.scopeKey}`,
                text: "Try again",
                disabled: anyPressBusy,
                onclick: () => void retryPress(firstOpen.scopeKey),
              }),
              btn({
                kind: "b-ghost",
                focusId: `dismiss-press-${firstOpen.scopeKey}`,
                text: "Dismiss",
                disabled: anyPressBusy,
                onclick: () => dismissPress(firstOpen.scopeKey),
              }),
            )
          : btn({ iconName: "refresh-cw", text: "Retry", focusId: "retry-overview-btn", onclick: () => void loadOverview() }),
      ),
    );
  }

  for (const press of checkingPresses) {
    out.push(
      h(
        "div",
        { class: "b-alert b-plan", role: "status" },
        createIcon(doc, "loader-circle", "spin"),
        h("p", null, `Checking whether ${press.label} was saved…`),
      ),
    );
  }

  // Show any open press not already folded into the single unreachable box above.
  const shownOpenPresses = state.transport?.kind === "unreachable" ? openPresses.slice(1) : openPresses;
  for (const press of shownOpenPresses) {
    out.push(
      h(
        "div",
        { class: "b-alert b-alert-error", role: "alert" },
        createIcon(doc, "circle-alert"),
        h("p", null, h("b", null, `Outcome unknown: ${press.label}. `), press.error || "Broam did not answer."),
        h(
          "div",
          { class: "b-acts" },
          btn({
            kind: "b-primary",
            focusId: `retry-press-${press.scopeKey}`,
            text: "Try again",
            disabled: anyPressBusy,
            onclick: () => void retryPress(press.scopeKey),
          }),
          btn({
            kind: "b-ghost",
            focusId: `dismiss-press-${press.scopeKey}`,
            text: "Dismiss",
            disabled: anyPressBusy,
            onclick: () => dismissPress(press.scopeKey),
          }),
        ),
      ),
    );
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
              focusByKey(root, `copy-agent-${ws.id}-${agent["provider-instance"]}`, `ws-hold-${ws.id}`);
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
  const { doc, h, state, canSendChange, getPress, getUndos, runUndo, dismissNotice, toggleUndoMore } = ctx;
  const undos = getUndos();
  const notice = state.notice;
  if (undos.length === 0 && !notice) return null;
  const btn = (opts) => createButton(doc, h, opts);
  const items = [];

  if (notice) {
    items.push(
      h(
        "div",
        { class: `b-toast${notice.isError ? " b-toast-error" : ""}`, role: notice.isError ? "alert" : "status" },
        createIcon(doc, notice.isError ? "circle-alert" : "circle-check"),
        h("span", null, notice.text),
        notice.isError
          ? h(
              "button",
              {
                type: "button",
                class: "b-btn b-ghost b-square",
                "aria-label": "Dismiss",
                onclick: dismissNotice,
              },
              createIcon(doc, "x"),
            )
          : null,
      ),
    );
  }

  if (undos.length > 0) {
    const newest = undos[0];
    const older = undos.slice(1);
    const newestPress = getPress(`undo:${newest.changeId}`);
    const newestBusy = newestPress?.stage === "saving" || newestPress?.stage === "checking";
    items.push(
      h(
        "div",
        { class: "b-toast", role: "status" },
        createIcon(doc, "circle-check"),
        h("span", null, newest.text),
        btn({
          kind: "b-ghost",
          iconName: newestBusy ? "loader-circle" : "undo-2",
          text: newestBusy ? "Undoing…" : "Undo",
          focusId: "toast-undo",
          ariaLabel: `Undo ${newest.text}`,
          disabled: newestBusy || Boolean(newestPress) || !canSendChange(),
          onclick: () => void runUndo(newest.changeId),
        }),
        older.length > 0
          ? h(
              "button",
              {
                type: "button",
                class: "b-btn b-ghost",
                "data-focus": "toast-undo-more",
                "aria-expanded": String(Boolean(state.undoExpanded)),
                "aria-controls": "b-undo-more",
                onclick: () => toggleUndoMore(),
              },
              state.undoExpanded ? "Hide" : `+${older.length} more`,
            )
          : null,
      ),
    );

    if (older.length > 0 && state.undoExpanded) {
      items.push(
        h(
          "ul",
          { id: "b-undo-more", class: "b-toast-list", "aria-label": "Earlier changes that can be undone" },
          older.map((entry) => {
            const entryPress = getPress(`undo:${entry.changeId}`);
            const entryBusy = entryPress?.stage === "saving" || entryPress?.stage === "checking";
            return h(
              "li",
              null,
              h("span", null, entry.text),
              btn({
                kind: "b-ghost",
                iconName: entryBusy ? "loader-circle" : "undo-2",
                text: entryBusy ? "Undoing…" : "Undo",
                focusId: `toast-undo-${entry.changeId}`,
                ariaLabel: `Undo ${entry.text}`,
                disabled: entryBusy || Boolean(entryPress) || !canSendChange(),
                onclick: () => void runUndo(entry.changeId),
              }),
            );
          }),
        ),
      );
    }
  }

  return h(
    "div",
    {
      class: "b-toasts",
      onkeydown: (e) => {
        if (e.key === "Escape" && state.undoExpanded) {
          e.preventDefault();
          toggleUndoMore(false);
        }
      },
    },
    items,
  );
}

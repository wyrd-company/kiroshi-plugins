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
  const { doc, h, root, host, state, mutationsDisabled, getPresses, retryPress, loadOverview, openAddForm } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const out = [];
  const overview = state.overview;
  const presses = getPresses();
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
        h("p", null, h("b", null, "Broam can’t be reached. "), "Budgets not applied. Held threads free within 15 seconds.", age, pendingNote),
        firstOpen
          ? btn({
              kind: "b-primary",
              focusId: `retry-press-${firstOpen.scopeKey}`,
              text: "Try again",
              onclick: () => void retryPress(firstOpen.scopeKey),
            })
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
        btn({
          kind: "b-primary",
          focusId: `retry-press-${press.scopeKey}`,
          text: "Try again",
          onclick: () => void retryPress(press.scopeKey),
        }),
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
              const targetEl = root.querySelector(`#env-${CSS.escape(ws.id)}`) ?? root.querySelector("#environments");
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

export function renderToast(ctx) {
  const { doc, h, state, isUnreachable, isUndoStillValid, getPress, runUndo, dismissToast } = ctx;
  const toast = state.toast;
  if (!toast) return null;
  const btn = (opts) => createButton(doc, h, opts);
  const undoPress = toast.undoChangeId ? getPress(`undo:${toast.undoChangeId}`) : null;
  const undoBusy = undoPress?.stage === "saving" || undoPress?.stage === "checking";
  const canUndo = !toast.isError && isUndoStillValid(toast) && !undoPress;
  return h(
    "div",
    { class: `b-toast${toast.isError ? " b-toast-err" : ""}`, role: toast.isError ? "alert" : "status" },
    h("span", null, toast.text),
    canUndo || undoBusy
      ? btn({
          kind: "b-ghost",
          iconName: undoBusy ? "loader-circle" : "undo-2",
          text: undoBusy ? "Undoing…" : "Undo",
          focusId: "toast-undo",
          disabled: undoBusy || isUnreachable(),
          onclick: () => void runUndo(),
        })
      : null,
    toast.isError
      ? h(
          "button",
          {
            type: "button",
            class: "b-btn b-ghost b-square",
            "aria-label": "Dismiss",
            onclick: dismissToast,
          },
          createIcon(doc, "x"),
        )
      : null,
  );
}

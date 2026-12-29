// Lower lists on the budget page: Held threads, Ready work (feature-gated for task 22),
// Resets to claim (shown only when present), Overrides this week (shown only when present),
// By person, and Models.
import { isFeatureHidden } from "./constants.mjs";
import { createButton, createIcon, createProviderMark, renderSection } from "./dom.mjs";
import { andList, formatClockTime, formatDate, formatLongTime, formatShortTime, pct, poolNameById, round1 } from "./format.mjs";
import { describeState } from "./status.mjs";

export function renderHeldList(ctx, heldThreads) {
  const { doc, h, host, getEnforcementMode } = ctx;
  const mode = getEnforcementMode();
  return h(
    "ul",
    { class: "b-list" },
    heldThreads.map((item) => {
      const info = describeState("held", item, mode);
      if (!info.shown) return null;
      return h(
        "li",
        null,
        h(
          "button",
          {
            type: "button",
            class: "b-line-btn",
            "data-focus": `held-${item.thread.workspace}-${item.thread.thread}`,
            "aria-label": info.spoken,
            onclick: () => host.openThread?.({ environmentId: item.thread.workspace, threadId: item.thread.thread }),
          },
          createProviderMark(doc, item.pool.provider, 16),
          h("span", { class: "b-grow" }, h("b", null, item.title || item.thread.thread), h("span", { class: "b-dim" }, info.why)),
          item.need ? h("span", { class: "b-needs" }, `Needs ${round1(item.need.low)}–${pct(item.need.high)}`) : null,
          info.badge ? h("span", { class: `b-state b-${info.badge.tone}` }, createIcon(doc, info.badge.icon), info.badge.text) : null,
          createIcon(doc, "chevron-right", "b-dim"),
        ),
      );
    }),
  );
}

export function renderHeldNow(ctx) {
  const { h, state, getEnforcementMode } = ctx;
  const held = state.overview["held-threads"] ?? [];
  if (held.length === 0 || getEnforcementMode() === "not-applied") return null;
  return renderSection(h, { id: "held", title: `Held threads, ${held.length}`, children: renderHeldList(ctx, held) });
}

export function renderReady(ctx) {
  const { doc, h, state, features, canSendChange, mutationsDisabled, setPendingFocus, render, runAction } = ctx;
  if (isFeatureHidden("ready-work", features)) return null;
  const btn = (opts) => createButton(doc, h, opts);
  const ready = state.overview.ready ?? [];
  const division = state.overview.division;
  const readyForm = state.readyForm;

  const existingOwnerIds = new Set(ready.filter((r) => r.item.kind === "owner").map((r) => r.item.owner));
  const existingWfKeys = new Set(ready.filter((r) => r.item.kind === "workflow").map((r) => `${r.item.workspace}/${r.item.workflow}`));

  const candidates = [
    ...division.budgets
      .filter((b) => b.id !== "unassigned" && !existingOwnerIds.has(b.id))
      .map((b) => ({ key: `owner:${b.id}`, label: b.name, item: { kind: "owner", owner: b.id } })),
    ...(state.overview.workflows ?? [])
      .filter((w) => !existingWfKeys.has(`${w.workspace.id}/${w.workflow}`))
      .map((w) => ({
        key: `wf:${w.workspace.id}/${w.workflow}`,
        label: `${w.workflow} (${w.workspace.name})`,
        item: { kind: "workflow", workspace: w.workspace.id, workflow: w.workflow },
      })),
  ];

  const moveReady = (index, delta) => {
    const ids = ready.map((r) => r.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved);
    void runAction({ key: `ready-order-${moved}`, action: "ready.order", payload: { items: ids }, summary: "Ready work order updated" });
  };

  const describeReadyState = (entry) => {
    const poolName = entry.release ? poolNameById(division, entry.release.pool) : "";
    if (entry.state === "not-picked-up") {
      const at = entry.release?.at ? ` at ${formatClockTime(entry.release.at)}` : "";
      const next = entry["next-try-at"] ? `. Next try ${formatClockTime(entry["next-try-at"])}` : "";
      return h("span", { class: "b-state b-warning" }, createIcon(doc, "triangle-alert"), `Not picked up${at}${next}`);
    }
    if (entry.state === "running" && entry.release) {
      return h(
        "span",
        { class: "b-state b-info" },
        createIcon(doc, "hourglass"),
        `Running on ${poolName} since ${formatClockTime(entry.release.at)}. ${round1(entry.release.used)} of ${pct(entry.release.amount)} used`,
      );
    }
    if (entry.state === "released" && entry.release) {
      return h("span", { class: "b-state b-info" }, createIcon(doc, "hourglass"), `Released on ${poolName}`);
    }
    if (entry.state === "next") return h("span", { class: "b-dim" }, "Next");
    return null;
  };

  return renderSection(h, {
    id: "ready",
    title: "Ready work",
    action: btn({
      iconName: "plus",
      text: "Add work",
      focusId: "add-ready-btn",
      disabled: mutationsDisabled() || candidates.length === 0,
      onclick: () => {
        state.readyForm = { choiceKey: candidates[0]?.key ?? "", savingStage: null, pendingChangeId: null, error: null };
        setPendingFocus("ready-select");
        render();
      },
    }),
    children: [
      readyForm
        ? h(
            "form",
            {
              class: "b-place b-inline",
              onkeydown: (e) => {
                if (e.key === "Escape") {
                  state.readyForm = null;
                  setPendingFocus("add-ready-btn");
                  render();
                }
              },
              onsubmit: (e) => {
                e.preventDefault();
                if (!canSendChange()) return;
                const chosen = candidates.find((c) => c.key === readyForm.choiceKey);
                if (!chosen) return;
                state.readyForm = null;
                void runAction({
                  key: `ready-add-${chosen.key}`,
                  action: "ready.add",
                  payload: { item: chosen.item },
                  summary: `${chosen.label}: ready`,
                });
              },
            },
            h(
              "select",
              {
                class: "b-input",
                "data-focus": "ready-select",
                "aria-label": "Budget or workflow",
                value: readyForm.choiceKey,
                onchange: (e) => {
                  readyForm.choiceKey = e.currentTarget.value;
                  render();
                },
              },
              candidates.map((c) => h("option", { value: c.key }, c.label)),
            ),
            h("button", { type: "submit", class: "b-btn b-primary", disabled: !canSendChange() || !readyForm.choiceKey }, "Add"),
            btn({
              kind: "b-ghost",
              text: "Cancel",
              onclick: () => {
                state.readyForm = null;
                setPendingFocus("add-ready-btn");
                render();
              },
            }),
          )
        : null,
      ready.length > 0
        ? h(
            "ol",
            { class: "b-list b-ready" },
            ready.map((entry, idx) =>
              h(
                "li",
                null,
                h("span", { class: "b-order" }, String(idx + 1)),
                h(
                  "span",
                  { class: "b-grow" },
                  h("b", null, entry.name),
                  entry.providers?.length ? h("span", { class: "b-dim" }, entry.providers.map((p) => p.name).join(", ")) : null,
                  describeReadyState(entry),
                ),
                h(
                  "span",
                  { class: "b-tools" },
                  h(
                    "button",
                    {
                      type: "button",
                      class: "b-btn b-ghost b-square",
                      "aria-label": `Move ${entry.name} up`,
                      disabled: idx === 0 || mutationsDisabled(),
                      onclick: () => moveReady(idx, -1),
                    },
                    createIcon(doc, "chevron-up"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "b-btn b-ghost b-square",
                      "aria-label": `Move ${entry.name} down`,
                      disabled: idx === ready.length - 1 || mutationsDisabled(),
                      onclick: () => moveReady(idx, 1),
                    },
                    createIcon(doc, "chevron-down"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      class: "b-btn b-ghost b-square",
                      "aria-label": `Take ${entry.name} out`,
                      disabled: mutationsDisabled(),
                      onclick: () =>
                        void runAction({
                          key: `ready-rm-${entry.id}`,
                          action: "ready.remove",
                          payload: { item: entry.id },
                          summary: `${entry.name}: removed from ready work`,
                        }),
                    },
                    createIcon(doc, "x"),
                  ),
                ),
              ),
            ),
          )
        : h("p", { class: "b-empty" }, "None"),
    ],
  });
}

export function renderResets(ctx) {
  const { doc, h, state } = ctx;
  const resets = state.overview.resets ?? [];
  if (resets.length === 0) return null;
  const division = state.overview.division;
  return renderSection(h, {
    id: "resets",
    title: "Resets to claim",
    children: h(
      "ul",
      { class: "b-list" },
      resets.map((reset) => {
        const label = `${reset.count} ${reset.provider.name} ${reset.count === 1 ? "reset" : "resets"}`;
        const expiry = reset["expires-at"] ? `Expires ${formatDate(reset["expires-at"])}` : "Does not expire";
        const claimText = reset["claim-by"]
          ? reset.because === "runs-out" && reset.pool
            ? `Claim by ${formatLongTime(reset["claim-by"])}, when ${poolNameById(division, reset.pool)} reaches its reserve`
            : `Claim by ${formatLongTime(reset["claim-by"])}`
          : null;
        return h(
          "li",
          null,
          createProviderMark(doc, reset.provider.id, 16),
          h(
            "span",
            { class: "b-grow" },
            h("b", null, label),
            h("span", { class: "b-dim" }, expiry),
            claimText ? h("span", { class: "b-state b-warning" }, createIcon(doc, "ticket"), claimText) : null,
          ),
        );
      }),
    ),
  });
}

export function renderOverrides(ctx) {
  const { doc, h, state, mutationsDisabled, runAction } = ctx;
  const overrides = state.overview.overrides ?? [];
  if (overrides.length === 0) return null;
  const btn = (opts) => createButton(doc, h, opts);
  return renderSection(h, {
    id: "overrides",
    title: "Overrides this week",
    children: h(
      "ul",
      { class: "b-list" },
      overrides.map((ov) => {
        const poolNames = andList(ov.pools.map((p) => p.pool.name));
        const amountLabel = ov.amount === "no-limit" ? `No limit on ${poolNames}` : `${pct(ov.amount)} of ${poolNames}`;
        const usedSummary =
          ov.state === "used"
            ? "All used"
            : ov.state === "withdrawn"
              ? "Withdrawn"
              : ov.state === "ended"
                ? "Ended"
                : ov.pools.every((p) => p.used === 0)
                  ? "None used"
                  : ov.pools.map((p) => `${pct(p.used)} used`).join(", ");
        return h(
          "li",
          null,
          createIcon(doc, "lock-open", "b-dim"),
          h(
            "span",
            { class: "b-grow" },
            h("b", null, `${ov.by}, ${amountLabel}`),
            h("span", { class: "b-dim" }, `${ov.title ?? "Draft"}, in ${ov.budget.name}. ${formatShortTime(ov.at)}`),
          ),
          h("span", { class: "b-dim" }, usedSummary),
          ov.state === "open"
            ? btn({
                text: "Withdraw",
                disabled: mutationsDisabled(),
                onclick: () =>
                  void runAction({
                    key: `withdraw-${ov.id}`,
                    action: "override.withdraw",
                    payload: { override: ov.id },
                    summary: `Override for ${ov.title ?? "thread"} withdrawn`,
                  }),
              })
            : null,
        );
      }),
    ),
  });
}

export function renderPeople(ctx) {
  const { doc, h, state } = ctx;
  const operators = state.overview.operators ?? [];
  const pools = state.overview.division.pools ?? [];
  return renderSection(h, {
    id: "people",
    title: "By person",
    children:
      operators.length > 0
        ? h(
            "table",
            { class: "b-small" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", { scope: "col" }, "Person"),
                pools.map((pool) => h("th", { scope: "col" }, createProviderMark(doc, pool.provider, 14), pool.name)),
              ),
            ),
            h(
              "tbody",
              null,
              operators.map((op) =>
                h(
                  "tr",
                  null,
                  h("th", { scope: "row" }, op.operator ?? "No person set"),
                  pools.map((pool) => {
                    const entry = op.used.find((u) => u.pool === pool.id);
                    return h("td", null, entry && entry.used > 0 ? pct(entry.used) : "–");
                  }),
                ),
              ),
            ),
          )
        : h("p", { class: "b-empty" }, "None"),
  });
}

export function renderModels(ctx) {
  const { h, state } = ctx;
  const models = state.overview.models ?? [];
  if (models.length === 0) return null;
  return renderSection(h, {
    id: "models",
    title: "Models",
    children: h(
      "ul",
      { class: "b-list" },
      models.map((m) => {
        const notes = [];
        if (!m["draws-on-a-pool"]) notes.push("No weekly limit");
        if (!m["has-a-price"]) notes.push("Unpriced");
        return h(
          "li",
          null,
          h("span", { class: "b-grow" }, h("b", null, m.model), h("span", { class: "b-dim" }, notes.join(" · "))),
          h("span", { class: "b-dim b-num" }, `${m.requests} requests`),
        );
      }),
    ),
  });
}

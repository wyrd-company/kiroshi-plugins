// Environments section: joined workspaces, coding-agent hold states, join/repair commands,
// hold/measure toggle (`workspace.hold`), removal (`workspace.remove`), and unjoined keys.
import { createIcon, createProviderMark, renderCopyCommand, renderSection } from "./dom.mjs";
import { formatShortTime, pct } from "./format.mjs";

function renderAgentState(ctx, agent, ws, firstRun) {
  const { doc, h, state, budgetsNotApplied, copyCommand } = ctx;
  const lead = [createProviderMark(doc, agent.provider, 14), h("span", null, agent.name)];
  if (budgetsNotApplied()) {
    return h("li", null, lead, h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied"));
  }
  if (agent.state === "not-asking") {
    const turns = agent["turns-without-asking"];
    const since = agent.since ? ` since ${formatShortTime(agent.since)}` : "";
    const copyId = `agent-${ws.id}-${agent["provider-instance"]}`;
    return h(
      "li",
      null,
      lead,
      h("span", { class: "b-state b-warning" }, createIcon(doc, "triangle-alert"), `${turns} ${turns === 1 ? "turn" : "turns"}${since} without asking`),
      h(
        "div",
        { class: "b-todo" },
        `Run again on ${ws.name}:`,
        renderCopyCommand(doc, h, { text: state.overview["join-command"], copyId, copied: state.copiedKey === copyId, onCopy: copyCommand }),
        agent.provider === "codex" ? h("span", null, "In Codex, approve the hook with /hooks if prompted.") : null,
      ),
    );
  }
  if (agent.state === "waiting") {
    return h("li", null, lead, h("span", { class: "b-state b-muted" }, createIcon(doc, "clock"), "No message yet"));
  }
  return h("li", null, lead, h("span", { class: "b-state b-success" }, createIcon(doc, "circle-check"), firstRun ? "Asks before each turn" : "Held to budgets"));
}

export function renderEnvironments(ctx, firstRun = false) {
  const { doc, h, state, budgetsNotApplied, mutationsDisabled, runAction } = ctx;
  const workspaces = state.overview.workspaces ?? [];
  const unjoined = state.overview.unjoined ?? [];
  const pools = state.overview.division.pools ?? [];
  const notApplied = budgetsNotApplied();

  return renderSection(h, {
    id: "environments",
    title: "Environments",
    children: [
      workspaces.length > 0
        ? h(
            "ul",
            { class: "b-list b-envs" },
            workspaces.map((ws) => {
              const keysText = ws["client-ids"]?.length ? `, Xolotl key ${ws["client-ids"].join(", ")}` : "";
              return h(
                "li",
                { id: `env-${ws.id}` },
                createIcon(doc, "server", "b-dim"),
                h(
                  "div",
                  { class: "b-grow" },
                  h("b", null, ws.name),
                  h("span", { class: "b-dim" }, `T3 Code ${ws.address}${keysText}`),
                  ws["unreachable-since"]
                    ? h("span", { class: "b-state b-warning" }, createIcon(doc, "wifi-off"), `Unreachable since ${formatShortTime(ws["unreachable-since"])}, new turns go ahead`)
                    : null,
                  ws.held
                    ? ws["coding-agents"]?.length
                      ? h("ul", { class: "b-agents", "aria-label": `Coding agents on ${ws.name}` }, ws["coding-agents"].map((a) => renderAgentState(ctx, a, ws, firstRun)))
                      : notApplied
                        ? h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied")
                        : h("span", { class: "b-dim" }, "Held to budgets")
                    : h("span", { class: "b-dim" }, createIcon(doc, "gauge"), "Measured only"),
                  h(
                    "span",
                    { class: "b-links" },
                    h(
                      "button",
                      {
                        type: "button",
                        class: "b-link",
                        disabled: mutationsDisabled(),
                        "data-focus": `ws-hold-${ws.id}`,
                        "aria-label": ws.held ? `Only measure ${ws.name}` : `Hold ${ws.name} to budgets`,
                        onclick: () =>
                          void runAction({
                            key: `ws-hold-${ws.id}`,
                            action: "workspace.hold",
                            payload: { workspace: ws.id, held: !ws.held },
                            summary: `${ws.name}: ${!ws.held ? "held to budgets" : "measured only"}`,
                          }),
                      },
                      ws.held ? "Only measure" : "Hold to budgets",
                    ),
                    h(
                      "button",
                      {
                        type: "button",
                        class: "b-link",
                        disabled: mutationsDisabled(),
                        "data-focus": `ws-rm-${ws.id}`,
                        "aria-label": `Remove ${ws.name}`,
                        onclick: () =>
                          void runAction({
                            key: `ws-rm-${ws.id}`,
                            action: "workspace.remove",
                            payload: { workspace: ws.id },
                            summary: `${ws.name} removed`,
                          }),
                      },
                      "Remove",
                    ),
                  ),
                ),
              );
            }),
          )
        : h("p", { class: "b-empty" }, "None"),
      unjoined.length > 0
        ? h(
            "ul",
            { class: "b-list" },
            unjoined.map((item) =>
              h(
                "li",
                null,
                h("span", { class: "b-grow" }, h("b", null, item["client-id"]), h("span", { class: "b-dim" }, "Not joined, counted in Unassigned")),
                h(
                  "span",
                  { class: "b-uses" },
                  pools.map((pool) => {
                    const u = item.used.find((x) => x.pool === pool.id)?.used ?? 0;
                    return h("span", null, createProviderMark(doc, pool.provider, 14), u > 0 ? pct(u) : "–");
                  }),
                ),
              ),
            ),
          )
        : null,
    ],
  });
}

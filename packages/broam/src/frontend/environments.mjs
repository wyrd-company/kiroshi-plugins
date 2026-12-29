// Environments section: joined workspaces, coding-agent hold states, join/repair commands,
// hold/measure toggle (`workspace.hold`), removal (`workspace.remove`), and unjoined keys.
import { createIcon, createProviderMark, renderCopyCommand, renderSection } from "./dom.mjs";
import { formatShortTime, pct } from "./format.mjs";
import { describeState } from "./status.mjs";

function renderAgentState(ctx, agent, ws, firstRun) {
  const { doc, h, state, getEnforcementMode, copyCommand } = ctx;
  const lead = [createProviderMark(doc, agent.provider, 14), h("span", null, agent.name)];
  const info = describeState("agent", agent, getEnforcementMode(), { firstRun });
  const copyId = `agent-${ws.id}-${agent["provider-instance"]}`;
  return h(
    "li",
    { "aria-label": info.spoken },
    lead,
    h("span", { class: `b-state b-${info.tone}` }, createIcon(doc, info.icon), info.text),
    info.showRepair
      ? h(
          "div",
          { class: "b-todo" },
          `Run again on ${ws.name}:`,
          renderCopyCommand(doc, h, { text: state.overview["join-command"], copyId, copied: state.copiedKey === copyId, onCopy: copyCommand }),
          agent.provider === "codex" ? h("span", null, "In Codex, approve the hook with /hooks if prompted.") : null,
        )
      : null,
  );
}

export function renderEnvironments(ctx, firstRun = false) {
  const { doc, h, state, getEnforcementMode, mutationsDisabled, startPress } = ctx;
  const workspaces = state.overview.workspaces ?? [];
  const unjoined = state.overview.unjoined ?? [];
  const pools = state.overview.division.pools ?? [];
  const mode = getEnforcementMode();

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
                      : mode === "not-applied"
                        ? h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied")
                        : h("span", { class: mode === "unknown" ? "b-state b-muted" : "b-dim" }, "Held to budgets")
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
                        onclick: () => {
                          state.envError = null;
                          void startPress({
                            scopeKey: `ws-hold-${ws.id}`,
                            action: "workspace.hold",
                            payload: { revision: state.overview.division.revision, workspace: ws.id, held: !ws.held },
                            label: `${ws.name}: ${!ws.held ? "held to budgets" : "measured only"}`,
                            summary: `${ws.name}: ${!ws.held ? "held to budgets" : "measured only"}`,
                            onRefused: (refused) => {
                              state.envError = { workspaceId: ws.id, message: refused.message };
                            },
                            onLocalError: (message) => {
                              state.envError = { workspaceId: ws.id, message };
                            },
                          });
                        },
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
                        onclick: () => {
                          state.envError = null;
                          void startPress({
                            scopeKey: `ws-rm-${ws.id}`,
                            action: "workspace.remove",
                            payload: { revision: state.overview.division.revision, workspace: ws.id },
                            label: `${ws.name} removed`,
                            summary: `${ws.name} removed`,
                            onRefused: (refused) => {
                              state.envError = { workspaceId: ws.id, message: refused.message };
                            },
                            onLocalError: (message) => {
                              state.envError = { workspaceId: ws.id, message };
                            },
                          });
                        },
                      },
                      "Remove",
                    ),
                  ),
                  state.envError?.workspaceId === ws.id ? h("p", { class: "b-error", role: "alert" }, state.envError.message) : null,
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

// Environments section: joined workspaces, coding-agent hold states, join/repair commands,
// hold/measure toggle (`workspace.hold`), removal (`workspace.remove`), and unjoined keys.
import { controlIdentityKey, createIcon, createProviderMark, patchChildren, patchWhenChanged, renderCopyCommand, renderSection, reuseButton } from "./dom.mjs";
import { formatShortTime, pct } from "./format.mjs";
import { describeState } from "./status.mjs";

function renderAgentState(ctx, agent, ws, firstRun) {
  const { doc, h, reuseNode, state, getEnforcementMode, copyCommand } = ctx;
  const info = describeState("agent", agent, getEnforcementMode(), { firstRun });
  const key = `${ws.id}:${agent["provider-instance"]}`;
  const copyId = `agent-${ws.id}-${agent["provider-instance"]}`;
  const li = reuseNode(
    `env-agent:${key}`,
    () => {
      const mark = createProviderMark(doc, agent.provider, 14);
      const nameEl = h("span");
      const stateEl = h("span");
      const el = h("li", null, mark, nameEl, stateEl);
      el._els = { mark, nameEl, stateEl };
      return el;
    },
    (el) => {
      if (el.getAttribute("aria-label") !== info.spoken) el.setAttribute("aria-label", info.spoken);
      const { nameEl, stateEl } = el._els;
      if (nameEl.textContent !== agent.name) nameEl.textContent = agent.name;
      const stateSig = `${info.tone}\0${info.icon}\0${info.text}`;
      if (stateEl._sig !== stateSig) {
        stateEl._sig = stateSig;
        stateEl.className = `b-state b-${info.tone}`;
        patchChildren(stateEl, [createIcon(doc, info.icon), doc.createTextNode(info.text)]);
      }
    },
  );
  let todoNode = null;
  if (info.showRepair) {
    todoNode = reuseNode(`env-agent-todo:${key}`, () => {
      const leadText = doc.createTextNode("");
      const codexNote = agent.provider === "codex" ? h("span", null, "In Codex, approve the hook with /hooks if prompted.") : null;
      const div = h("div", { class: "b-todo" }, leadText);
      div._els = { leadText, codexNote };
      return div;
    });
    const leadStr = `Run again on ${ws.name}:`;
    if (todoNode._els.leadText.nodeValue !== leadStr) todoNode._els.leadText.nodeValue = leadStr;
    patchChildren(todoNode, [
      todoNode._els.leadText,
      renderCopyCommand(doc, h, { text: state.overview["join-command"], copyId, copied: state.copiedKey === copyId, onCopy: copyCommand, reuseNode }),
      todoNode._els.codexNote,
    ]);
  }
  patchChildren(li, [li._els.mark, li._els.nameEl, li._els.stateEl, todoNode]);
  return li;
}

export function renderEnvironments(ctx, firstRun = false) {
  const { doc, h, reuseNode, state, getEnforcementMode, mutationsDisabled, startPress, revisionForPress } = ctx;
  const workspaces = state.overview.workspaces ?? [];
  const unjoined = state.overview.unjoined ?? [];
  const pools = state.overview.division.pools ?? [];
  const mode = getEnforcementMode();

  const wsListNode =
    workspaces.length > 0
      ? (() => {
          const ul = reuseNode("env-list", () => h("ul", { class: "b-list b-envs" }));
          const rows = workspaces.map((ws) => {
            const keysText = ws["client-ids"]?.length ? `, Xolotl key ${ws["client-ids"].join(", ")}` : "";
            const holdPayload = { revision: revisionForPress(), workspace: ws.id, held: !ws.held };
            const holdBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("ws-hold", holdPayload), {
              className: "b-link",
              attrs: { "data-action": "ws-hold", "data-workspace-id": ws.id },
              disabled: mutationsDisabled(),
              ariaLabel: ws.held ? `Only measure ${ws.name}` : `Hold ${ws.name} to budgets`,
              text: ws.held ? "Only measure" : "Hold to budgets",
              onclick: () => {
                state.envError = null;
                void startPress({
                  scopeKey: `ws-hold-${ws.id}`,
                  action: "workspace.hold",
                  payload: holdPayload,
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
            });

            const rmPayload = { revision: revisionForPress(), workspace: ws.id };
            const rmBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("ws-rm", rmPayload), {
              className: "b-link",
              attrs: { "data-action": "ws-rm", "data-workspace-id": ws.id },
              disabled: mutationsDisabled(),
              ariaLabel: `Remove ${ws.name}`,
              text: "Remove",
              onclick: () => {
                state.envError = null;
                void startPress({
                  scopeKey: `ws-rm-${ws.id}`,
                  action: "workspace.remove",
                  payload: rmPayload,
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
            });

            const linksSpan = reuseNode(`env-links:${ws.id}`, () => h("span", { class: "b-links" }));
            patchChildren(linksSpan, [holdBtn, rmBtn]);

            let agentsNode;
            if (ws.held) {
              if (ws["coding-agents"]?.length) {
                agentsNode = reuseNode(`env-agents:${ws.id}`, () => h("ul", { class: "b-agents" }), (el) => {
                  const aria = `Coding agents on ${ws.name}`;
                  if (el.getAttribute("aria-label") !== aria) el.setAttribute("aria-label", aria);
                });
                patchChildren(agentsNode, ws["coding-agents"].map((a) => renderAgentState(ctx, a, ws, firstRun)));
              } else if (mode === "not-applied") {
                agentsNode = reuseNode(`env-not-applied:${ws.id}`, () => h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied"));
              } else {
                agentsNode = reuseNode(`env-held-note:${ws.id}`, () => h("span", null, "Held to budgets"), (el) => {
                  el.className = mode === "unknown" ? "b-state b-muted" : "b-dim";
                });
              }
            } else {
              agentsNode = reuseNode(`env-measured-note:${ws.id}`, () => h("span", { class: "b-dim" }, createIcon(doc, "gauge"), "Measured only"));
            }

            const nameEl = reuseNode(`env-name:${ws.id}`, () => h("b"), (el) => {
              if (el.textContent !== ws.name) el.textContent = ws.name;
            });
            const addrEl = reuseNode(`env-addr:${ws.id}`, () => h("span", { class: "b-dim" }), (el) => {
              const text = `T3 Code ${ws.address}${keysText}`;
              if (el.textContent !== text) el.textContent = text;
            });
            const unreachEl = ws["unreachable-since"]
              ? reuseNode(`env-unreach:${ws.id}`, () => h("span", { class: "b-state b-warning" }, createIcon(doc, "wifi-off"), doc.createTextNode("")), (el) => {
                  const text = `Unreachable since ${formatShortTime(ws["unreachable-since"])}, new turns go ahead`;
                  if (el.lastChild.nodeValue !== text) el.lastChild.nodeValue = text;
                })
              : null;
            const errEl = state.envError?.workspaceId === ws.id
              ? reuseNode(`env-err:${ws.id}`, () => h("p", { class: "b-error", role: "alert" }), (el) => {
                  if (el.textContent !== state.envError.message) el.textContent = state.envError.message;
                })
              : null;

            const growDiv = reuseNode(`env-grow:${ws.id}`, () => h("div", { class: "b-grow" }));
            patchChildren(growDiv, [nameEl, addrEl, unreachEl, agentsNode, linksSpan, errEl]);

            const li = reuseNode(`env-row:${ws.id}`, () => h("li", { id: `env-${ws.id}` }, createIcon(doc, "server", "b-dim"), growDiv));
            patchChildren(li, [li.firstChild, growDiv]);
            return li;
          });
          patchChildren(ul, rows);
          return ul;
        })()
      : reuseNode("env-empty", () => h("p", { class: "b-empty" }, "None"));

  const unjoinedNode =
    unjoined.length > 0
      ? patchWhenChanged(
          reuseNode("env-unjoined", () => h("ul", { class: "b-list" })),
          JSON.stringify([pools.map((p) => [p.id, p.provider]), unjoined]),
          () =>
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
      : null;

  return renderSection(h, {
    id: "environments",
    title: "Environments",
    reuseNode,
    children: [wsListNode, unjoinedNode],
  });
}

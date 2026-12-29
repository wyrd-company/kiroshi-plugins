// Lower lists on the budget page: Held threads, Ready work (feature-gated for task 22),
// Resets to claim (shown only when present), Overrides this week (shown only when present),
// By person, and Models.
import { isFeatureHidden } from "./constants.mjs";
import { controlIdentityKey, createIcon, createProviderMark, patchChildren, patchWhenChanged, renderSection, reuseButton, syncSelectOptions } from "./dom.mjs";
import { andList, DIVISION_CHANGED_MESSAGE, formatClockTime, formatDate, formatLongTime, formatShortTime, pct, poolNameById, reconcileChoiceField, round1 } from "./format.mjs";
import { describeState } from "./status.mjs";

export function renderHeldList(ctx, heldThreads, listKey = "page") {
  const { doc, h, host, reuseNode, getEnforcementMode } = ctx;
  const mode = getEnforcementMode();
  const list = reuseNode(`held-list:${listKey}`, () => h("ul", { class: "b-list" }));
  const items = heldThreads
    .map((item) => {
      const info = describeState("held", item, mode);
      if (!info.shown) return null;
      const focusKey = `held-${item.thread.workspace}-${item.thread.thread}`;
      const btn = reuseButton(doc, h, reuseNode, `held-btn:${listKey}:${focusKey}`, {
        className: "b-line-btn",
        focusId: focusKey,
        ariaLabel: info.spoken,
        onclick: () => host.openThread?.({ environmentId: item.thread.workspace, threadId: item.thread.thread }),
        update: (el) => {
          const sig = `${item.pool.provider}\0${item.title || item.thread.thread}\0${info.why}\0${item.need ? `${item.need.low}:${item.need.high}` : ""}\0${info.badge ? `${info.badge.tone}:${info.badge.icon}:${info.badge.text}` : ""}`;
          patchWhenChanged(el, sig, () => [
            createProviderMark(doc, item.pool.provider, 16),
            h("span", { class: "b-grow" }, h("b", null, item.title || item.thread.thread), h("span", { class: "b-dim" }, info.why)),
            item.need ? h("span", { class: "b-needs" }, `Needs ${round1(item.need.low)}–${pct(item.need.high)}`) : null,
            info.badge ? h("span", { class: `b-state b-${info.badge.tone}` }, createIcon(doc, info.badge.icon), info.badge.text) : null,
            createIcon(doc, "chevron-right", "b-dim"),
          ]);
        },
      });
      const li = reuseNode(`held-li:${listKey}:${focusKey}`, () => h("li"));
      patchChildren(li, [btn]);
      return li;
    })
    .filter(Boolean);
  patchChildren(list, items);
  return list;
}

export function renderHeldNow(ctx) {
  const { h, reuseNode, state, getEnforcementMode } = ctx;
  const held = state.overview["held-threads"] ?? [];
  if (held.length === 0 || getEnforcementMode() === "not-applied") return null;
  return renderSection(h, { id: "held", title: `Held threads, ${held.length}`, children: renderHeldList(ctx, held, "page"), reuseNode });
}

export function renderReady(ctx) {
  const { doc, h, reuseNode, state, features, canSendChange, mutationsDisabled, setPendingFocus, render, runAction } = ctx;
  if (isFeatureHidden("ready-work", features)) return null;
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

  const orderForMove = (index, delta) => {
    const ids = ready.map((r) => r.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved);
    return { moved, ids };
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

  const addWorkBtn = reuseButton(doc, h, reuseNode, "add-ready-btn", {
    disabled: mutationsDisabled() || candidates.length === 0,
    iconName: "plus",
    text: "Add work",
    onclick: () => {
      const initialKey = candidates[0]?.key ?? "";
      state.readyForm = { baseChoiceKey: initialKey, choiceKey: initialKey, savingStage: null, pendingChangeId: null, error: null };
      setPendingFocus("ready-select");
      render();
    },
  });

  let formNode = null;
  if (readyForm) {
    const readyRes = reconcileChoiceField({
      current: readyForm.choiceKey,
      saved: readyForm.baseChoiceKey,
      validValues: candidates.map((c) => c.key),
      allowEmpty: candidates.length === 0,
    });
    if (readyRes.conflict) {
      readyForm.choiceKey = readyRes.value;
      readyForm.error = DIVISION_CHANGED_MESSAGE;
    }
    const chosen = candidates.find((c) => c.key === readyForm.choiceKey) ?? null;
    const addPayload = chosen && canSendChange() ? { item: chosen.item } : { disabled: true, choiceKey: readyForm.choiceKey };
    const selectEl = reuseNode(
      "ready-select",
      () => {
        const el = h("select", { class: "b-input", "data-focus": "ready-select", "aria-label": "Budget or workflow" });
        el.addEventListener("change", (e) => el._onChange?.(e));
        return el;
      },
      (el) => {
        syncSelectOptions(
          h,
          el,
          candidates.map((c) => [c.key, c.label]),
          readyForm.choiceKey,
        );
        el._onChange = (e) => {
          readyForm.choiceKey = e.currentTarget.value;
          readyForm.error = null;
          render();
        };
      },
    );
    const submitBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("ready-add", addPayload), {
      type: "submit",
      className: "b-btn b-primary",
      attrs: { "data-action": "ready-add" },
      disabled: !canSendChange() || !chosen,
      payload: chosen ? { item: chosen.item, label: chosen.label, choiceKey: chosen.key } : null,
      text: "Add",
    });
    const cancelBtn = reuseButton(doc, h, reuseNode, "ready-cancel-btn", {
      className: "b-btn b-ghost",
      focusId: null,
      text: "Cancel",
      onclick: () => {
        state.readyForm = null;
        setPendingFocus("add-ready-btn");
        render();
      },
    });
    formNode = reuseNode(
      "ready-form",
      () => {
        const el = h("form", { class: "b-place b-inline" });
        el.addEventListener("keydown", (e) => {
          if (e.key === "Escape") el._onEscape?.();
        });
        el.addEventListener("submit", (e) => el._onSubmit?.(e));
        return el;
      },
      (el) => {
        el._onEscape = () => {
          state.readyForm = null;
          setPendingFocus("add-ready-btn");
          render();
        };
        el._onSubmit = (e) => {
          e.preventDefault();
          if (!canSendChange()) return;
          const submitMeta = e.submitter?._payload ?? (chosen ? { item: chosen.item, label: chosen.label, choiceKey: chosen.key } : null);
          if (!submitMeta) return;
          state.readyForm = null;
          void runAction({
            key: `ready-add-${submitMeta.choiceKey}`,
            action: "ready.add",
            payload: { item: submitMeta.item },
            summary: `${submitMeta.label}: ready`,
          });
        };
      },
    );
    const errEl = readyForm.error
      ? reuseNode("ready-err", () => h("span", { class: "b-error", role: "alert" }), (el) => {
          if (el.textContent !== readyForm.error) el.textContent = readyForm.error;
        })
      : null;
    patchChildren(formNode, [selectEl, submitBtn, cancelBtn, errEl]);
  }

  let listNode;
  if (ready.length > 0) {
    listNode = reuseNode("ready-list", () => h("ol", { class: "b-list b-ready" }));
    const rows = ready.map((entry, idx) => {
      const upMove = idx > 0 ? orderForMove(idx, -1) : null;
      const upPayload = upMove && !mutationsDisabled() ? { items: upMove.ids } : { disabled: true, item: entry.id, dir: -1 };
      const upBtn = reuseButton(doc, h, reuseNode, controlIdentityKey(`ready-order:${entry.id}:up`, upPayload), {
        className: "b-btn b-ghost b-square",
        attrs: { "data-action": "ready-order", "data-ready-id": entry.id, "data-dir": "up" },
        disabled: idx === 0 || mutationsDisabled(),
        ariaLabel: `Move ${entry.name} up`,
        iconName: "chevron-up",
        text: "",
        onclick: () => {
          if (!upMove) return;
          void runAction({ key: `ready-order-${upMove.moved}`, action: "ready.order", payload: { items: upMove.ids }, summary: "Ready work order updated" });
        },
      });

      const downMove = idx < ready.length - 1 ? orderForMove(idx, 1) : null;
      const downPayload = downMove && !mutationsDisabled() ? { items: downMove.ids } : { disabled: true, item: entry.id, dir: 1 };
      const downBtn = reuseButton(doc, h, reuseNode, controlIdentityKey(`ready-order:${entry.id}:down`, downPayload), {
        className: "b-btn b-ghost b-square",
        attrs: { "data-action": "ready-order", "data-ready-id": entry.id, "data-dir": "down" },
        disabled: idx === ready.length - 1 || mutationsDisabled(),
        ariaLabel: `Move ${entry.name} down`,
        iconName: "chevron-down",
        text: "",
        onclick: () => {
          if (!downMove) return;
          void runAction({ key: `ready-order-${downMove.moved}`, action: "ready.order", payload: { items: downMove.ids }, summary: "Ready work order updated" });
        },
      });

      const rmPayload = { item: entry.id };
      const rmBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("ready-remove", rmPayload), {
        className: "b-btn b-ghost b-square",
        attrs: { "data-action": "ready-remove", "data-ready-id": entry.id },
        disabled: mutationsDisabled(),
        ariaLabel: `Take ${entry.name} out`,
        iconName: "x",
        text: "",
        onclick: () =>
          void runAction({
            key: `ready-rm-${entry.id}`,
            action: "ready.remove",
            payload: rmPayload,
            summary: `${entry.name}: removed from ready work`,
          }),
      });

      const tools = reuseNode(`ready-tools:${entry.id}`, () => h("span", { class: "b-tools" }));
      patchChildren(tools, [upBtn, downBtn, rmBtn]);

      const li = reuseNode(`ready-row:${entry.id}`, () => h("li", null, h("span", { class: "b-order" }), h("span", { class: "b-grow" })));
      const orderSpan = li.children[0];
      const growSpan = li.children[1];
      if (orderSpan.textContent !== String(idx + 1)) orderSpan.textContent = String(idx + 1);
      const growSig = JSON.stringify([entry.name, entry.providers?.map((p) => p.name) ?? null, entry.state, entry.release, entry["next-try-at"]]);
      patchWhenChanged(growSpan, growSig, () => [
        h("b", null, entry.name),
        entry.providers?.length ? h("span", { class: "b-dim" }, entry.providers.map((p) => p.name).join(", ")) : null,
        describeReadyState(entry),
      ]);
      patchChildren(li, [orderSpan, growSpan, tools]);
      return li;
    });
    patchChildren(listNode, rows);
  } else {
    listNode = reuseNode("ready-empty", () => h("p", { class: "b-empty" }, "None"));
  }

  return renderSection(h, {
    id: "ready",
    title: "Ready work",
    action: addWorkBtn,
    children: [formNode, listNode],
    reuseNode,
  });
}

export function renderResets(ctx) {
  const { doc, h, reuseNode, state } = ctx;
  const resets = state.overview.resets ?? [];
  if (resets.length === 0) return null;
  const division = state.overview.division;
  const list = reuseNode("resets-list", () => h("ul", { class: "b-list" }));
  patchWhenChanged(list, JSON.stringify(resets.map((r) => [r, r.pool ? poolNameById(division, r.pool) : null])), () =>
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
  );
  return renderSection(h, {
    id: "resets",
    title: "Resets to claim",
    reuseNode,
    children: list,
  });
}

export function renderOverrides(ctx) {
  const { doc, h, reuseNode, state, mutationsDisabled, runAction } = ctx;
  const overrides = state.overview.overrides ?? [];
  if (overrides.length === 0) return null;
  const list = reuseNode("overrides-list", () => h("ul", { class: "b-list" }));
  const rows = overrides.map((ov) => {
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

    let withdrawBtn = null;
    if (ov.state === "open") {
      const withdrawPayload = { override: ov.id };
      const poolIds = (ov.pools ?? []).map((p) => p.pool?.id ?? p.pool);
      withdrawBtn = reuseButton(doc, h, reuseNode, controlIdentityKey("withdraw-override", withdrawPayload, poolIds), {
        attrs: { "data-action": "withdraw-override", "data-override-id": ov.id },
        disabled: mutationsDisabled(),
        text: "Withdraw",
        onclick: () =>
          void runAction({
            key: `withdraw-${ov.id}`,
            action: "override.withdraw",
            payload: withdrawPayload,
            summary: `Override for ${ov.title ?? "thread"} withdrawn`,
          }),
      });
    }

    const row = reuseNode(`override-row:${ov.id}`, () => {
      const icon = createIcon(doc, "lock-open", "b-dim");
      const titleEl = h("b");
      const metaEl = h("span", { class: "b-dim" });
      const growEl = h("span", { class: "b-grow" }, titleEl, metaEl);
      const usedEl = h("span", { class: "b-dim" });
      const li = h("li", null, icon, growEl, usedEl);
      li._els = { icon, titleEl, metaEl, growEl, usedEl };
      return li;
    });
    const { icon, titleEl, metaEl, growEl, usedEl } = row._els;
    const titleText = `${ov.by}, ${amountLabel}`;
    const metaText = `${ov.title ?? "Draft"}, in ${ov.budget.name}. ${formatShortTime(ov.at)}`;
    if (titleEl.textContent !== titleText) titleEl.textContent = titleText;
    if (metaEl.textContent !== metaText) metaEl.textContent = metaText;
    if (usedEl.textContent !== usedSummary) usedEl.textContent = usedSummary;
    patchChildren(row, [icon, growEl, usedEl, withdrawBtn]);
    return row;
  });
  patchChildren(list, rows);
  return renderSection(h, {
    id: "overrides",
    title: "Overrides this week",
    children: list,
    reuseNode,
  });
}

export function renderPeople(ctx) {
  const { doc, h, reuseNode, state } = ctx;
  const operators = state.overview.operators ?? [];
  const pools = state.overview.division.pools ?? [];
  const body =
    operators.length > 0
      ? patchWhenChanged(
          reuseNode("people-table", () => h("table", { class: "b-small" })),
          JSON.stringify([pools.map((p) => [p.id, p.provider, p.name]), operators]),
          () => [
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
          ],
        )
      : reuseNode("people-empty", () => h("p", { class: "b-empty" }, "None"));
  return renderSection(h, {
    id: "people",
    title: "By person",
    reuseNode,
    children: body,
  });
}

export function renderModels(ctx) {
  const { h, reuseNode, state } = ctx;
  const models = state.overview.models ?? [];
  if (models.length === 0) return null;
  const list = patchWhenChanged(
    reuseNode("models-list", () => h("ul", { class: "b-list" })),
    JSON.stringify(models),
    () =>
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
  );
  return renderSection(h, {
    id: "models",
    title: "Models",
    reuseNode,
    children: list,
  });
}

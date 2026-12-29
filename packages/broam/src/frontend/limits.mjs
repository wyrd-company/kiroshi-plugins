// Limits by type of work: desktop tbody and phone card section with its own inline cap editor controller.
import { broamStore, callBroam, submitChange } from "./api.mjs";
import { renderMini } from "./budgets.mjs";
import { createButton, createIcon, createProviderMark } from "./dom.mjs";
import { andList, formatReopens, newChangeId, parsePercentInput, pct, poolNameById, renderEffectLines, workTypeLabel } from "./format.mjs";

export function createLimitsController({ host, signal, win, state, clearToast, setPendingFocus, loadOverview, showToast, render }) {
  let capPreviewController = null;
  let capPreviewTimer = null;

  const clearCapTimer = () => {
    if (capPreviewTimer !== null) clearTimeout(capPreviewTimer);
    capPreviewTimer = null;
  };

  function openCapEdit({ workType = null, poolId = null, text = "" }) {
    capPreviewController?.abort();
    clearCapTimer();
    const existingTypes = new Set((state.overview?.division?.caps ?? []).map((c) => c["work-type"]));
    const available = (state.overview?.["work-types"] ?? []).map((wt) => wt["work-type"]).filter((slug) => !existingTypes.has(slug));
    const defaults = ["building", "review", "orchestration", "dependency-updates"].filter((slug) => !existingTypes.has(slug));
    const choices = [...new Set([...available, ...defaults])];
    state.capEdit = {
      workType,
      selectedType: workType ?? choices[0] ?? "",
      customType: "",
      poolId,
      text: String(text),
      previewing: false,
      effect: null,
      refusal: null,
      parseError: null,
      savingStage: null,
      pendingChangeId: null,
      error: null,
    };
    setPendingFocus(workType ? `cap-input-${workType}-${poolId ?? "all"}` : "cap-input-new");
    if (text !== "") scheduleCapPreview(true);
    render();
  }

  function closeCapEdit() {
    capPreviewController?.abort();
    clearCapTimer();
    state.capEdit = null;
    render();
  }

  function resolvedCapWorkType(cap) {
    if (cap.workType) return cap.workType;
    if (cap.selectedType === "__custom__") return cap.customType.trim().toLowerCase().replace(/\s+/gu, "-");
    return cap.selectedType;
  }

  function scheduleCapPreview(immediate = false) {
    const cap = state.capEdit;
    if (!cap) return;
    capPreviewController?.abort();
    clearCapTimer();
    cap.error = null;
    cap.pendingChangeId = null;
    cap.effect = null;

    const workType = resolvedCapWorkType(cap);
    if (!workType || cap.text.trim() === "") {
      cap.previewing = false;
      cap.refusal = null;
      cap.parseError = null;
      render();
      return;
    }
    const parsed = parsePercentInput(cap.text);
    if (!parsed.ok) {
      cap.previewing = false;
      cap.refusal = null;
      cap.parseError = parsed.message;
      render();
      return;
    }
    cap.parseError = null;
    const changes = [{ target: { kind: "type-cap", "work-type": workType }, pool: cap.poolId, share: parsed.value }];

    const run = async () => {
      const controller = new AbortController();
      capPreviewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      cap.previewing = true;
      cap.refusal = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes }, { signal: combined });
      if (signal?.aborted || controller.signal.aborted || state.capEdit !== cap) return;
      cap.previewing = false;
      if (answer.ok) {
        cap.effect = answer.result;
        cap.refusal = null;
      } else if (answer.kind === "refused") {
        cap.effect = null;
        cap.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        cap.effect = null;
        cap.error = answer.message;
      }
      render();
    };

    if (immediate) void run();
    else {
      cap.previewing = true;
      render();
      capPreviewTimer = setTimeout(() => void run(), 120);
    }
  }

  async function submitCapChange(explicitShare = undefined) {
    const cap = state.capEdit;
    if (!cap || cap.savingStage) return;
    const workType = resolvedCapWorkType(cap);
    if (!workType) return;

    let share = explicitShare;
    if (share === undefined) {
      const parsed = parsePercentInput(cap.text);
      if (!parsed.ok || cap.refusal || cap.previewing) return;
      share = parsed.value;
    }
    const changes = [{ target: { kind: "type-cap", "work-type": workType }, pool: cap.poolId, share }];
    const changeId = cap.pendingChangeId ?? newChangeId(win);
    cap.pendingChangeId = changeId;
    cap.savingStage = "saving";
    cap.error = null;
    clearToast();
    render();

    const answer = await submitChange(host, "shares.save", { changes }, {
      changeId,
      signal,
      win,
      onStage: (stage) => {
        if (state.capEdit === cap) {
          cap.savingStage = stage;
          render();
        }
      },
    });
    if (signal?.aborted) return;

    if (answer.ok) {
      const label =
        share === null && !cap.poolId
          ? `${workTypeLabel(workType)}: limit removed`
          : share === null
            ? `${workTypeLabel(workType)}: same as everywhere on ${poolNameById(state.overview.division, cap.poolId)}`
            : `${workTypeLabel(workType)}: at most ${pct(share)}${cap.poolId ? ` on ${poolNameById(state.overview.division, cap.poolId)}` : ""}`;
      state.capEdit = null;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: label, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      return;
    }

    cap.savingStage = null;
    if (answer.kind === "refused") {
      cap.refusal = answer.refused;
      cap.pendingChangeId = null;
    } else if (answer.kind !== "cancelled") {
      cap.error = answer.message;
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  function dispose() {
    capPreviewController?.abort();
    clearCapTimer();
  }

  return { openCapEdit, closeCapEdit, resolvedCapWorkType, scheduleCapPreview, submitCapChange, dispose };
}

export function renderLimits(ctx, division) {
  const { doc, h, state, budgetsNotApplied, mutationsDisabled, openCapEdit, closeCapEdit, resolvedCapWorkType, scheduleCapPreview, submitCapChange } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const overview = state.overview;
  const pools = division.pools ?? [];
  const caps = division.caps ?? [];
  const cols = pools.length + 2;
  const capEdit = state.capEdit;
  const notApplied = budgetsNotApplied();
  const heldByType = (slug) => (notApplied ? 0 : (overview["held-threads"] ?? []).filter((t) => t["work-type"] === slug).length);

  const makeCapInput = (label, focusId) =>
    h(
      "span",
      { class: "b-field d-field" },
      h("input", {
        type: "text",
        inputmode: "decimal",
        autocomplete: "off",
        "data-focus": focusId,
        "aria-label": label,
        value: capEdit.text,
        "aria-invalid": capEdit.parseError || capEdit.refusal ? "true" : null,
        oninput: (e) => {
          capEdit.text = e.currentTarget.value;
          scheduleCapPreview(false);
        },
        onkeydown: (e) => {
          if (e.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void submitCapChange();
          } else if (e.key === "Escape") {
            e.preventDefault();
            closeCapEdit();
          }
        },
      }),
      h("span", null, "%"),
    );

  const renderCapSays = (existingCap) => {
    if (!capEdit) return null;
    const workType = resolvedCapWorkType(capEdit);
    const wtInfo = (overview["work-types"] ?? []).find((w) => w["work-type"] === workType);
    const lines = [];
    if (capEdit.parseError) {
      lines.push(h("p", { class: "b-error" }, capEdit.parseError));
    } else if (capEdit.refusal) {
      lines.push(h("p", { class: "b-error" }, capEdit.refusal.message));
    } else if (capEdit.effect) {
      const effNodes = renderEffectLines({
        h,
        division: capEdit.effect.division,
        effect: capEdit.effect,
        primaryTargetKey: `cap:${workType}`,
      });
      lines.push(h("p", null, effNodes.length ? effNodes : h("span", { class: "b-dim" }, `At most ${pct(parsePercentInput(capEdit.text).value)}.`)));
    } else if (capEdit.previewing) {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking…"));
    } else if (capEdit.poolId && existingCap) {
      lines.push(h("p", { class: "b-dim" }, `${poolNameById(division, capEdit.poolId)} only. Elsewhere ${pct(existingCap.share)}`));
    } else if (wtInfo?.used?.length) {
      lines.push(h("p", { class: "b-dim" }, `Used ${andList(wtInfo.used.map((u) => `${pct(u.used)} of ${poolNameById(division, u.pool)}`))}`));
    }

    if (capEdit.savingStage === "checking") {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking whether the limit was saved…"));
    } else if (capEdit.error) {
      lines.push(h("p", { class: "b-error", role: "alert" }, capEdit.error));
    }

    const capPool = existingCap && capEdit.poolId ? existingCap.pools.find((p) => p.pool === capEdit.poolId) : null;
    const limit = capEdit.refusal?.limit;
    const primary = limit
      ? btn({
          kind: "b-primary",
          text: `Use ${pct(limit.share)}`,
          onclick: () => {
            capEdit.text = String(limit.share);
            scheduleCapPreview(true);
          },
        })
      : btn({
          kind: "b-primary",
          text: capEdit.savingStage === "checking" ? "Checking…" : capEdit.pendingChangeId && capEdit.error ? "Try again" : existingCap ? "Save" : "Add limit",
          disabled: Boolean(capEdit.savingStage) || capEdit.previewing || !workType || Boolean(capEdit.parseError) || Boolean(capEdit.refusal) || (!capEdit.effect && !capEdit.pendingChangeId),
          onclick: () => void submitCapChange(),
        });

    return h(
      "div",
      { class: "d-says" },
      h("div", { class: "d-lines", role: "status", "aria-live": "polite" }, lines),
      h(
        "div",
        { class: "b-acts" },
        primary,
        capPool?.differs ? btn({ iconName: "undo-2", text: "Same as everywhere", disabled: Boolean(capEdit.savingStage), onclick: () => void submitCapChange(null) }) : null,
        btn({ kind: "b-ghost", text: "Cancel", disabled: Boolean(capEdit.savingStage), onclick: closeCapEdit }),
        existingCap && !capEdit.poolId
          ? btn({ kind: "b-ghost b-danger", iconName: "trash-2", text: "Remove limit", disabled: Boolean(capEdit.savingStage), onclick: () => void submitCapChange(null) })
          : null,
      ),
    );
  };

  const addButton = btn({
    iconName: "plus",
    text: "Add limit",
    focusId: "add-limit-btn",
    disabled: mutationsDisabled(),
    onclick: () => openCapEdit({ workType: null }),
  });

  const newLimitForm = (() => {
    if (!capEdit || capEdit.workType !== null) return null;
    const capped = new Set(caps.map((c) => c["work-type"]));
    const seen = (overview["work-types"] ?? []).map((w) => w["work-type"]).filter((s) => !capped.has(s));
    const defaults = ["building", "review", "orchestration", "dependency-updates"].filter((s) => !capped.has(s));
    const options = [...new Set([...seen, ...defaults])];
    return h(
      "div",
      { class: "b-place b-new-limit" },
      h(
        "div",
        { class: "b-inline" },
        h(
          "select",
          {
            class: "b-input",
            "data-focus": "cap-type-select",
            "aria-label": "Type of work",
            value: capEdit.selectedType,
            onchange: (e) => {
              capEdit.selectedType = e.currentTarget.value;
              scheduleCapPreview(true);
            },
          },
          options.map((slug) => h("option", { value: slug }, workTypeLabel(slug))),
          h("option", { value: "__custom__" }, "Other…"),
        ),
        capEdit.selectedType === "__custom__"
          ? h("input", {
              type: "text",
              class: "b-input",
              "data-focus": "cap-custom-type",
              "aria-label": "Type of work name",
              placeholder: "e.g. testing",
              value: capEdit.customType,
              oninput: (e) => {
                capEdit.customType = e.currentTarget.value;
                scheduleCapPreview(false);
              },
            })
          : null,
        makeCapInput(`Limit for ${workTypeLabel(resolvedCapWorkType(capEdit)) || "type of work"}, in percent`, "cap-input-new"),
      ),
      renderCapSays(null),
    );
  })();

  const capShareControl = (cap) => {
    const label = workTypeLabel(cap["work-type"]);
    if (capEdit?.workType === cap["work-type"] && capEdit.poolId === null) {
      return makeCapInput(`Limit for ${label}, in percent`, `cap-input-${cap["work-type"]}-all`);
    }
    return h(
      "button",
      {
        type: "button",
        class: "d-num",
        disabled: mutationsDisabled(),
        "data-focus": `cap-share-${cap["work-type"]}`,
        "aria-label": `Limit for ${label}: ${pct(cap.share)}. Change`,
        onclick: () => openCapEdit({ workType: cap["work-type"], poolId: null, text: String(cap.share) }),
      },
      pct(cap.share),
    );
  };

  const capCell = (cap, pool) => {
    const cp = cap.pools.find((x) => x.pool === pool.id);
    if (!cp) return null;
    const label = workTypeLabel(cap["work-type"]);
    const typingHere = capEdit?.workType === cap["work-type"] && capEdit.poolId === pool.id;
    const mini = renderMini(h, { used: cp.used, share: cp.share, forecast: null, line: null, borrowed: 0 });
    const status =
      cp.state === "closed"
        ? notApplied
          ? h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied")
          : h("span", { class: "b-state b-warning" }, createIcon(doc, "lock"), `Closed${cp.reopens ? ` until ${formatReopens(cp.reopens)}` : ""}`)
        : null;
    const differsTag = cp.differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null;
    if (typingHere) {
      return h("div", { class: "b-cell b-still" }, makeCapInput(`Limit for ${label} on ${pool.name}, in percent`, `cap-input-${cap["work-type"]}-${pool.id}`), mini, status, differsTag);
    }
    return h(
      "button",
      {
        type: "button",
        class: "b-cell",
        disabled: mutationsDisabled(),
        "data-focus": `cap-cell-${cap["work-type"]}-${pool.id}`,
        "aria-label": `${label} on ${pool.name}: ${pct(cp.used)} used of ${pct(cp.share)}. Change for ${pool.name} only`,
        onclick: () => openCapEdit({ workType: cap["work-type"], poolId: pool.id, text: String(cp.share) }),
      },
      h("span", { class: "b-num" }, pct(cp.used), cp.share !== cap.share ? h("span", { class: "b-dim" }, ` of ${pct(cp.share)}`) : null),
      mini,
      status,
      differsTag,
      createIcon(doc, "pencil", "b-pen"),
    );
  };

  if (state.narrow) {
    return h(
      "section",
      { class: "b-section", id: "limits", "aria-labelledby": "limits-t" },
      h("header", null, h("h2", { id: "limits-t" }, "Limits by type of work"), addButton),
      newLimitForm,
      caps.length > 0
        ? h(
            "ul",
            { class: "c-rows" },
            caps.map((cap) => {
              const count = heldByType(cap["work-type"]);
              return h(
                "li",
                { class: "c-row" },
                h(
                  "div",
                  { class: "c-top" },
                  h("span", { class: "b-plain" }, workTypeLabel(cap["work-type"])),
                  count > 0 ? h("span", { class: "b-count" }, `${count} held`) : null,
                  h("span", { class: "b-end" }, capShareControl(cap)),
                ),
                capEdit?.workType === cap["work-type"] && capEdit.poolId === null ? renderCapSays(cap) : null,
                h(
                  "div",
                  { class: "c-uses" },
                  pools.map((pool) => [
                    h("div", { class: "c-use" }, createProviderMark(doc, pool.provider, 14), capCell(cap, pool)),
                    capEdit?.workType === cap["work-type"] && capEdit.poolId === pool.id ? renderCapSays(cap) : null,
                  ]),
                ),
              );
            }),
          )
        : newLimitForm
          ? null
          : h("p", { class: "b-empty" }, "None"),
    );
  }

  return h(
    "tbody",
    { id: "limits" },
    h("tr", { class: "b-divider" }, h("th", { colspan: String(cols), scope: "colgroup" }, h("span", null, "Limits by type of work"), addButton)),
    newLimitForm ? h("tr", { class: "b-under" }, h("td", { colspan: String(cols) }, newLimitForm)) : null,
    caps.map((cap) => {
      const count = heldByType(cap["work-type"]);
      return [
        h(
          "tr",
          null,
          h("th", { scope: "row" }, h("span", { class: "b-plain" }, workTypeLabel(cap["work-type"])), count > 0 ? h("span", { class: "b-count" }, `${count} held`) : null),
          h("td", { class: "b-share-cell" }, capShareControl(cap)),
          pools.map((pool) => h("td", null, capCell(cap, pool))),
        ),
        capEdit?.workType === cap["work-type"] ? h("tr", { class: "b-under" }, h("td", { colspan: String(cols) }, renderCapSays(cap))) : null,
      ];
    }),
    caps.length === 0 && !newLimitForm ? h("tr", null, h("td", { colspan: String(cols), class: "b-empty" }, "None")) : null,
  );
}

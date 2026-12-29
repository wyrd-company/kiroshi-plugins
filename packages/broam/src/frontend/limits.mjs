// Limits by type of work: desktop tbody and phone card section with its own inline cap editor controller.
import { callBroam } from "./api.mjs";
import { renderMini } from "./budgets.mjs";
import { createButton, createIcon, createProviderMark } from "./dom.mjs";
import { MAX_REVISION_SYNC } from "./forms.mjs";
import { andList, DIVISION_CHANGED_MESSAGE, isUnchangedShare, parsePercentInput, payloadSignature, pct, poolNameById, rebaseField, renderEffectLines, sameShareState, shareFieldState, startingShareOf, workTypeLabel } from "./format.mjs";
import { describeState } from "./status.mjs";

export function createLimitsController({ host, signal, state, canSendChange, hasOpenPress, startPress, revisionForPress, setPendingFocus, loadOverview, render }) {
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
      returnFocusKey: workType ? (poolId ? `cap-cell-${workType}-${poolId}` : `cap-share-${workType}`) : "add-limit-btn",
      selectedType: workType ?? choices[0] ?? "",
      customType: "",
      poolId,
      text: String(text),
      clear: false,
      rowsOverview: state.overview,
      rowsRevision: state.overview?.division?.revision ?? null,
      syncAttempts: 0,
      previewing: false,
      effect: null,
      previewedKey: null,
      previewError: null,
      refusal: null,
      conflictMessage: null,
      rebasePending: false,
      parseError: null,
      error: null,
    };
    setPendingFocus(workType ? `cap-input-${workType}-${poolId ?? "all"}` : "cap-input-new");
    if (text !== "") scheduleCapPreview(true);
    render();
  }

  function closeCapEdit() {
    capPreviewController?.abort();
    clearCapTimer();
    const returnKey = state.capEdit?.returnFocusKey ?? "add-limit-btn";
    state.capEdit = null;
    setPendingFocus(returnKey, "add-limit-btn");
    render();
  }

  function resolvedCapWorkType(cap) {
    if (cap.workType) return cap.workType;
    if (cap.selectedType === "__custom__") return cap.customType.trim().toLowerCase().replace(/\s+/gu, "-");
    return cap.selectedType;
  }

  function buildCapChanges(cap, overview = cap.rowsOverview ?? state.overview) {
    const workType = resolvedCapWorkType(cap);
    if (!workType) return { ok: false, workType: null, changes: null, parseError: null };
    const starting = startingShareOf(overview?.division, { kind: "type-cap", "work-type": workType }, cap.poolId);
    if (cap.clear) {
      if (isUnchangedShare(starting, { clear: true }, cap.poolId)) return { ok: false, workType, changes: null, parseError: null };
      return { ok: true, workType, share: null, changes: [{ target: { kind: "type-cap", "work-type": workType }, pool: cap.poolId, share: null }], parseError: null };
    }
    if (cap.text.trim() === "") return { ok: false, workType, changes: null, parseError: null };
    const parsed = parsePercentInput(cap.text);
    if (!parsed.ok) return { ok: false, workType, changes: null, parseError: parsed.message };
    if (isUnchangedShare(starting, { share: parsed.value, clear: false }, cap.poolId)) {
      return { ok: false, workType, changes: null, parseError: null };
    }
    return {
      ok: true,
      workType,
      share: parsed.value,
      changes: [{ target: { kind: "type-cap", "work-type": workType }, pool: cap.poolId, share: parsed.value }],
      parseError: null,
    };
  }

  function rebaseCapEdit(cap, nextOverview) {
    const prevOverview = cap.rowsOverview ?? nextOverview;
    const workType = resolvedCapWorkType(cap);
    if (workType) {
      const target = { kind: "type-cap", "work-type": workType };
      const prevBase = startingShareOf(prevOverview?.division, target, cap.poolId);
      const nextBase = startingShareOf(nextOverview?.division, target, cap.poolId);
      const current = shareFieldState(prevBase, { text: cap.text, clear: cap.clear }, cap.poolId);
      const res = rebaseField({ prevBase, nextBase, current, same: sameShareState });
      if (!sameShareState(prevBase, nextBase)) {
        cap.clear = false;
        cap.text = nextBase.exists && nextBase.share !== null ? String(nextBase.share) : "";
        if (res.conflict) cap.conflictMessage = DIVISION_CHANGED_MESSAGE;
      }
    }
    cap.rowsOverview = nextOverview;
    cap.rowsRevision = nextOverview?.division?.revision ?? null;
  }

  function scheduleCapPreview(immediate = false, { keepConflict = false, resetSync = true } = {}) {
    const cap = state.capEdit;
    if (!cap) return;
    capPreviewController?.abort();
    clearCapTimer();
    if (resetSync) cap.syncAttempts = 0;
    if (!keepConflict) cap.conflictMessage = null;
    rebaseCapEdit(cap, state.overview);
    cap.error = null;
    cap.previewError = null;
    cap.previewedKey = null;
    cap.rebasePending = false;
    cap.effect = null;

    const built = buildCapChanges(cap);
    cap.parseError = built.parseError;
    if (!built.ok) {
      cap.previewing = false;
      cap.refusal = null;
      render();
      return;
    }

    const sig = payloadSignature({ changes: built.changes });
    const requestedRevision = cap.rowsRevision;
    const run = async () => {
      const controller = new AbortController();
      capPreviewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      cap.previewing = true;
      cap.refusal = null;
      cap.previewError = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes: built.changes }, { signal: combined, viewSignal: signal });
      if (signal?.aborted || controller.signal.aborted || state.capEdit !== cap || answer.kind === "session_changed") return;
      if (answer.ok) {
        if (requestedRevision !== null && answer.result.division.revision !== requestedRevision) {
          cap.effect = null;
          cap.previewedKey = null;
          if (cap.syncAttempts < MAX_REVISION_SYNC) {
            cap.syncAttempts += 1;
            cap.rebasePending = true;
            cap.previewing = true;
            render();
            void loadOverview({ silent: true });
            return;
          }
          cap.previewing = false;
          cap.previewError = "The division of the week changed since you saw it.";
          render();
          return;
        }
        cap.syncAttempts = 0;
        cap.previewing = false;
        cap.effect = answer.result;
        cap.previewedKey = sig;
        cap.previewError = null;
        cap.refusal = null;
      } else if (answer.kind === "refused") {
        cap.previewing = false;
        cap.effect = null;
        cap.previewedKey = null;
        cap.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        cap.previewing = false;
        cap.effect = null;
        cap.previewedKey = null;
        cap.previewError = answer.message;
      } else {
        cap.previewing = false;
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

  function canSaveCap(cap = state.capEdit) {
    if (!canSendChange() || !cap || cap.previewing || cap.refusal || cap.parseError || !cap.effect) return false;
    if (cap.rowsRevision === null || cap.effect.division.revision !== cap.rowsRevision) return false;
    const built = buildCapChanges(cap);
    if (!built.ok || hasOpenPress(`cap:${built.workType}`)) return false;
    return cap.previewedKey === payloadSignature({ changes: built.changes });
  }

  function previewCapClear() {
    const cap = state.capEdit;
    if (!cap) return;
    cap.clear = true;
    scheduleCapPreview(true);
  }

  async function submitCapChange() {
    const cap = state.capEdit;
    if (!canSaveCap(cap)) return;
    const built = buildCapChanges(cap);
    const { workType, share, changes } = built;
    const scopeKey = `cap:${workType}`;
    const label =
      share === null && !cap.poolId
        ? `${workTypeLabel(workType)}: limit removed`
        : share === null
          ? `${workTypeLabel(workType)}: same as everywhere on ${poolNameById((cap.rowsOverview ?? state.overview).division, cap.poolId)}`
          : `${workTypeLabel(workType)}: at most ${pct(share)}${cap.poolId ? ` on ${poolNameById((cap.rowsOverview ?? state.overview).division, cap.poolId)}` : ""}`;
    cap.error = null;
    cap.conflictMessage = null;

    await startPress({
      scopeKey,
      action: "shares.save",
      payload: { revision: revisionForPress(cap), changes },
      label,
      summary: label,
      onRefused: (refused) => {
        if (state.capEdit === cap) {
          cap.effect = null;
          cap.previewedKey = null;
          if (refused.code === "division-changed") {
            cap.conflictMessage = refused.message;
            cap.refusal = null;
            cap.rebasePending = true;
          } else {
            cap.conflictMessage = null;
            cap.refusal = refused;
          }
        }
      },
      onLocalError: (message) => {
        if (state.capEdit === cap) cap.error = message;
      },
    });
  }

  function dispose() {
    capPreviewController?.abort();
    clearCapTimer();
  }

  return { openCapEdit, closeCapEdit, resolvedCapWorkType, scheduleCapPreview, canSaveCap, previewCapClear, submitCapChange, dispose };
}

export function renderLimits(ctx, division) {
  const { doc, h, state, getPress, getEnforcementMode, mutationsDisabled, openCapEdit, closeCapEdit, resolvedCapWorkType, scheduleCapPreview, canSaveCap, previewCapClear, submitCapChange } = ctx;
  const btn = (opts) => createButton(doc, h, opts);
  const overview = state.overview;
  const pools = division.pools ?? [];
  const caps = division.caps ?? [];
  const cols = pools.length + 2;
  const capEdit = state.capEdit;
  const mode = getEnforcementMode();
  const countCls = mode === "unknown" ? "b-count b-muted" : "b-count";
  const heldByType = (slug) => (mode === "not-applied" ? 0 : (overview["held-threads"] ?? []).filter((t) => t["work-type"] === slug).length);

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
          capEdit.clear = false;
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
    if (capEdit.conflictMessage) {
      lines.push(h("p", { class: "b-error", role: "alert" }, capEdit.conflictMessage));
    }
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
      lines.push(
        h(
          "p",
          null,
          effNodes.length
            ? effNodes
            : h("span", { class: "b-dim" }, capEdit.clear ? (capEdit.poolId ? "Same as everywhere." : "Limit removed.") : `At most ${pct(parsePercentInput(capEdit.text).value)}.`),
        ),
      );
    } else if (capEdit.previewing) {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking…"));
    } else if (capEdit.poolId && existingCap) {
      lines.push(h("p", { class: "b-dim" }, `${poolNameById(division, capEdit.poolId)} only. Elsewhere ${pct(existingCap.share)}`));
    } else if (wtInfo?.used?.length) {
      lines.push(h("p", { class: "b-dim" }, `Used ${andList(wtInfo.used.map((u) => `${pct(u.used)} of ${poolNameById(division, u.pool)}`))}`));
    }

    const capPress = workType ? getPress(`cap:${workType}`) : null;
    const capBusy = capPress?.stage === "saving" || capPress?.stage === "checking";
    if (capPress?.stage === "checking") {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking whether the limit was saved…"));
    } else if (capEdit.previewError) {
      lines.push(h("p", { class: "b-error", role: "alert" }, capEdit.previewError));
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
            capEdit.clear = false;
            capEdit.text = String(limit.share);
            scheduleCapPreview(true);
          },
        })
      : capEdit.previewError
        ? btn({
            kind: "b-primary",
            focusId: "retry-cap-preview-btn",
            iconName: "refresh-cw",
            text: "Retry preview",
            disabled: Boolean(capPress) || capEdit.previewing,
            onclick: () => scheduleCapPreview(true),
          })
        : btn({
            kind: "b-primary",
            text: capPress?.stage === "checking" ? "Checking…" : capPress?.stage === "saving" ? "Saving…" : existingCap ? "Save" : "Add limit",
            disabled: !canSaveCap(capEdit),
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
        capPool?.differs && !capEdit.clear ? btn({ iconName: "undo-2", text: "Same as everywhere", disabled: mutationsDisabled() || Boolean(capPress), onclick: previewCapClear }) : null,
        btn({ kind: "b-ghost", text: "Cancel", disabled: capBusy, onclick: closeCapEdit }),
        existingCap && !capEdit.poolId && !capEdit.clear
          ? btn({ kind: "b-ghost b-danger", iconName: "trash-2", text: "Remove limit", disabled: mutationsDisabled() || Boolean(capPress), onclick: previewCapClear })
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
    const limitState = describeState("limit", cp, mode);
    const status = limitState.badge
      ? h("span", { class: `b-state b-${limitState.badge.tone}` }, createIcon(doc, limitState.badge.icon), limitState.badge.text)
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
        "aria-label": `${label} on ${pool.name}: ${limitState.spoken}. Change for ${pool.name} only`,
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
                  count > 0 ? h("span", { class: countCls }, `${count} held`) : null,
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
          h("th", { scope: "row" }, h("span", { class: "b-plain" }, workTypeLabel(cap["work-type"])), count > 0 ? h("span", { class: countCls }, `${count} held`) : null),
          h("td", { class: "b-share-cell" }, capShareControl(cap)),
          pools.map((pool) => h("td", null, capCell(cap, pool))),
        ),
        capEdit?.workType === cap["work-type"] ? h("tr", { class: "b-under" }, h("td", { colspan: String(cols) }, renderCapSays(cap))) : null,
      ];
    }),
    caps.length === 0 && !newLimitForm ? h("tr", null, h("td", { colspan: String(cols), class: "b-empty" }, "None")) : null,
  );
}

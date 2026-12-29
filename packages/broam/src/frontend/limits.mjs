// Limits by type of work: desktop tbody and phone card section with its own inline cap editor controller.
import { callBroam } from "./api.mjs";
import { renderMini } from "./budgets.mjs";
import { controlIdentityKey, createIcon, createProviderMark, patchChildren, patchWhenChanged, reuseButton, syncInputValue, syncSelectOptions } from "./dom.mjs";
import { MAX_REVISION_SYNC } from "./forms.mjs";
import { andList, DIVISION_CHANGED_MESSAGE, isUnchangedShare, parsePercentInput, payloadSignature, pct, poolNameById, rebaseField, reconcileChoiceField, renderEffectLines, sameShareState, shareFieldState, startingShareOf, workTypeLabel } from "./format.mjs";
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
    const initialType = workType ?? choices[0] ?? "__custom__";
    state.capEdit = {
      workType,
      returnFocusKey: workType ? (poolId ? `cap-cell-${workType}-${poolId}` : `cap-share-${workType}`) : "add-limit-btn",
      baseSelectedType: initialType,
      selectedType: initialType,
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

  function availableNewCapTypes(overview) {
    const capped = new Set((overview?.division?.caps ?? []).map((c) => c["work-type"]));
    const seen = (overview?.["work-types"] ?? []).map((w) => w["work-type"]).filter((s) => !capped.has(s));
    const defaults = ["building", "review", "orchestration", "dependency-updates"].filter((s) => !capped.has(s));
    return [...new Set([...seen, ...defaults])];
  }

  function reconcileCapSelectOnOverview(nextOverview) {
    const cap = state.capEdit;
    if (!cap || cap.workType !== null) return false;
    const choices = [...availableNewCapTypes(nextOverview), "__custom__"];
    const res = reconcileChoiceField({
      current: cap.selectedType,
      saved: cap.baseSelectedType,
      validValues: choices,
      allowEmpty: false,
    });
    if (!res.conflict) return false;
    capPreviewController?.abort();
    clearCapTimer();
    cap.selectedType = res.value;
    cap.text = "";
    cap.clear = false;
    cap.effect = null;
    cap.previewedKey = null;
    cap.previewing = false;
    cap.refusal = null;
    cap.parseError = null;
    cap.conflictMessage = DIVISION_CHANGED_MESSAGE;
    cap.rowsOverview = nextOverview;
    cap.rowsRevision = nextOverview?.division?.revision ?? null;
    return true;
  }

  function rebaseCapEdit(cap, nextOverview) {
    const prevOverview = cap.rowsOverview ?? nextOverview;
    if (cap.workType === null) {
      const choices = [...availableNewCapTypes(nextOverview), "__custom__"];
      const res = reconcileChoiceField({
        current: cap.selectedType,
        saved: cap.baseSelectedType,
        validValues: choices,
        allowEmpty: false,
      });
      if (res.conflict) {
        cap.selectedType = res.value;
        cap.text = "";
        cap.clear = false;
        cap.conflictMessage = DIVISION_CHANGED_MESSAGE;
        cap.rowsOverview = nextOverview;
        cap.rowsRevision = nextOverview?.division?.revision ?? null;
        return;
      }
    }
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

  function buildCapSavePayload(cap = state.capEdit) {
    if (!cap) return null;
    const built = buildCapChanges(cap);
    if (!built.ok) return null;
    return { revision: revisionForPress(cap), changes: built.changes };
  }

  async function submitCapChange(expectedPayload = null) {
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
      payload: expectedPayload ?? { revision: revisionForPress(cap), changes },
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

  return { openCapEdit, closeCapEdit, resolvedCapWorkType, buildCapSavePayload, reconcileCapSelectOnOverview, scheduleCapPreview, canSaveCap, previewCapClear, submitCapChange, dispose };
}

export function renderLimits(ctx, division) {
  const { doc, h, root, reuseNode, state, getPress, getEnforcementMode, mutationsDisabled, openCapEdit, closeCapEdit, resolvedCapWorkType, buildCapSavePayload, scheduleCapPreview, canSaveCap, previewCapClear, submitCapChange, revisionForPress } = ctx;
  const overview = state.overview;
  const pools = division.pools ?? [];
  const caps = division.caps ?? [];
  const cols = pools.length + 2;
  const capEdit = state.capEdit;
  const mode = getEnforcementMode();
  const countCls = mode === "unknown" ? "b-count b-muted" : "b-count";
  const heldByType = (slug) => (mode === "not-applied" ? 0 : (overview["held-threads"] ?? []).filter((t) => t["work-type"] === slug).length);

  const makeCapInput = (label, focusId) => {
    const inp = reuseNode(
      focusId,
      () => {
        const el = h("input", {
          type: "text",
          inputmode: "decimal",
          autocomplete: "off",
          "data-focus": focusId,
        });
        el.addEventListener("input", (e) => el._onInput?.(e));
        el.addEventListener("keydown", (e) => el._onKeyDown?.(e));
        return el;
      },
      (el) => {
        if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
        syncInputValue(root, el, capEdit.text);
        if (capEdit.parseError || capEdit.refusal) el.setAttribute("aria-invalid", "true");
        else el.removeAttribute("aria-invalid");
        el._onInput = (e) => {
          capEdit.clear = false;
          capEdit.text = e.currentTarget.value;
          scheduleCapPreview(false);
        };
        el._onKeyDown = (e) => {
          if (e.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            void submitCapChange();
          } else if (e.key === "Escape") {
            e.preventDefault();
            closeCapEdit();
          }
        };
      },
    );
    const wrap = reuseNode(`cap-field:${focusId}`, () => h("span", { class: "b-field d-field" }, inp, h("span", null, "%")));
    patchChildren(wrap, [inp, wrap.lastChild]);
    return wrap;
  };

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
    const capCanSend = canSaveCap(capEdit);
    const capPayload = buildCapSavePayload(capEdit);
    const capKeyPayload =
      capCanSend && capPayload
        ? capPayload
        : {
            disabled: true,
            revision: revisionForPress(capEdit),
            workType: workType ?? "",
            poolId: capEdit.poolId,
            text: capEdit.text,
            clear: Boolean(capEdit.clear),
          };
    const capSaveKey = controlIdentityKey("cap-save", capKeyPayload);

    const saysKey = existingCap ? existingCap["work-type"] : "new";
    const primary = limit
      ? reuseButton(doc, h, reuseNode, `cap-use-limit:${saysKey}`, {
          className: "b-btn b-primary",
          focusId: null,
          text: `Use ${pct(limit.share)}`,
          onclick: () => {
            capEdit.clear = false;
            capEdit.text = String(limit.share);
            scheduleCapPreview(true);
          },
        })
      : capEdit.previewError
        ? reuseButton(doc, h, reuseNode, "retry-cap-preview-btn", {
            className: "b-btn b-primary",
            disabled: Boolean(capPress) || capEdit.previewing,
            iconName: "refresh-cw",
            text: "Retry preview",
            onclick: () => scheduleCapPreview(true),
          })
        : reuseButton(doc, h, reuseNode, capSaveKey, {
            className: "b-btn b-primary",
            attrs: { "data-action": "cap-save" },
            disabled: !capCanSend,
            iconName: capBusy ? "loader-circle" : null,
            iconCls: capBusy ? "spin" : "",
            text: capPress?.stage === "checking" ? "Checking…" : capPress?.stage === "saving" ? "Saving…" : existingCap ? "Save" : "Add limit",
            onclick: () => void submitCapChange(capPayload),
          });

    const linesSig = JSON.stringify([
      capEdit.conflictMessage,
      capEdit.parseError,
      capEdit.refusal?.message ?? null,
      capEdit.effect ?? null,
      capEdit.previewing,
      capEdit.poolId,
      existingCap?.share ?? null,
      wtInfo?.used ?? null,
      capEdit.clear,
      capEdit.text,
      capPress?.stage ?? null,
      capEdit.previewError,
      capEdit.error,
    ]);
    const linesEl = patchWhenChanged(
      reuseNode(`cap-says-lines:${saysKey}`, () => h("div", { class: "d-lines", role: "status", "aria-live": "polite" })),
      linesSig,
      () => lines,
    );

    const cancelBtn = reuseButton(doc, h, reuseNode, `cap-cancel:${saysKey}`, {
      className: "b-btn b-ghost",
      focusId: null,
      disabled: capBusy,
      text: "Cancel",
      onclick: closeCapEdit,
    });

    const actsEl = reuseNode(`cap-says-acts:${saysKey}`, () => h("div", { class: "b-acts" }));
    patchChildren(actsEl, [
      primary,
      capPool?.differs && !capEdit.clear
        ? reuseButton(doc, h, reuseNode, `cap-same-everywhere:${saysKey}`, {
            focusId: null,
            iconName: "undo-2",
            text: "Same as everywhere",
            disabled: mutationsDisabled() || Boolean(capPress),
            onclick: previewCapClear,
          })
        : null,
      cancelBtn,
      existingCap && !capEdit.poolId && !capEdit.clear
        ? reuseButton(doc, h, reuseNode, `cap-remove-limit:${saysKey}`, {
            className: "b-btn b-ghost b-danger",
            focusId: null,
            iconName: "trash-2",
            text: "Remove limit",
            disabled: mutationsDisabled() || Boolean(capPress),
            onclick: previewCapClear,
          })
        : null,
    ]);

    const saysEl = reuseNode(`cap-says:${saysKey}`, () => h("div", { class: "d-says" }));
    patchChildren(saysEl, [linesEl, actsEl]);
    return saysEl;
  };

  const addButton = reuseButton(doc, h, reuseNode, "add-limit-btn", {
    iconName: "plus",
    text: "Add limit",
    disabled: mutationsDisabled(),
    onclick: () => openCapEdit({ workType: null }),
  });

  const newLimitForm = (() => {
    if (!capEdit || capEdit.workType !== null) return null;
    const capped = new Set(caps.map((c) => c["work-type"]));
    const seen = (overview["work-types"] ?? []).map((w) => w["work-type"]).filter((s) => !capped.has(s));
    const defaults = ["building", "review", "orchestration", "dependency-updates"].filter((s) => !capped.has(s));
    const options = [...new Set([...seen, ...defaults])];

    const typeSel = reuseNode(
      "cap-type-select",
      () => {
        const el = h("select", { class: "b-input", "data-focus": "cap-type-select", "aria-label": "Type of work" });
        el.addEventListener("change", (e) => el._onChange?.(e));
        return el;
      },
      (el) => {
        syncSelectOptions(
          h,
          el,
          [...options.map((slug) => [slug, workTypeLabel(slug)]), ["__custom__", "Other…"]],
          capEdit.selectedType,
        );
        el._onChange = (e) => {
          capEdit.selectedType = e.currentTarget.value;
          scheduleCapPreview(true);
        };
      },
    );

    const customInput =
      capEdit.selectedType === "__custom__"
        ? reuseNode(
            "cap-custom-type",
            () => {
              const el = h("input", {
                type: "text",
                class: "b-input",
                "data-focus": "cap-custom-type",
                "aria-label": "Type of work name",
                placeholder: "e.g. testing",
              });
              el.addEventListener("input", (e) => el._onInput?.(e));
              return el;
            },
            (el) => {
              syncInputValue(root, el, capEdit.customType);
              el._onInput = (e) => {
                capEdit.customType = e.currentTarget.value;
                scheduleCapPreview(false);
              };
            },
          )
        : null;

    const inlineRow = reuseNode("cap-new-inline", () => h("div", { class: "b-inline" }));
    patchChildren(inlineRow, [
      typeSel,
      customInput,
      makeCapInput(`Limit for ${workTypeLabel(resolvedCapWorkType(capEdit)) || "type of work"}, in percent`, "cap-input-new"),
    ]);

    const box = reuseNode("cap-new-form", () => h("div", { class: "b-place b-new-limit" }));
    patchChildren(box, [inlineRow, renderCapSays(null)]);
    return box;
  })();

  const capShareControl = (cap) => {
    const label = workTypeLabel(cap["work-type"]);
    if (capEdit?.workType === cap["work-type"] && capEdit.poolId === null) {
      return makeCapInput(`Limit for ${label}, in percent`, `cap-input-${cap["work-type"]}-all`);
    }
    return reuseButton(doc, h, reuseNode, `cap-share-${cap["work-type"]}`, {
      className: "d-num",
      disabled: mutationsDisabled(),
      ariaLabel: `Limit for ${label}: ${pct(cap.share)}. Change`,
      text: pct(cap.share),
      onclick: () => openCapEdit({ workType: cap["work-type"], poolId: null, text: String(cap.share) }),
    });
  };

  const capCell = (cap, pool) => {
    const cp = cap.pools.find((x) => x.pool === pool.id);
    if (!cp) return null;
    const label = workTypeLabel(cap["work-type"]);
    const typingHere = capEdit?.workType === cap["work-type"] && capEdit.poolId === pool.id;
    const limitState = describeState("limit", cp, mode);
    const cellSig = JSON.stringify([cp.used, cp.share, cap.share, cp.differs, limitState.badge?.tone ?? null, limitState.badge?.text ?? null]);
    const buildVisuals = () => [
      renderMini(h, { used: cp.used, share: cp.share, forecast: null, line: null, borrowed: 0 }),
      limitState.badge ? h("span", { class: `b-state b-${limitState.badge.tone}` }, createIcon(doc, limitState.badge.icon), limitState.badge.text) : null,
      cp.differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null,
    ];
    if (typingHere) {
      const cellEl = reuseNode(`cap-cell-typing:${cap["work-type"]}:${pool.id}`, () => h("div", { class: "b-cell b-still" }));
      if (cellEl._metaSig !== cellSig) {
        cellEl._metaSig = cellSig;
        cellEl._metaNodes = buildVisuals();
      }
      patchChildren(cellEl, [makeCapInput(`Limit for ${label} on ${pool.name}, in percent`, `cap-input-${cap["work-type"]}-${pool.id}`), ...cellEl._metaNodes]);
      return cellEl;
    }
    const cellKey = `cap-cell-${cap["work-type"]}-${pool.id}`;
    return reuseButton(doc, h, reuseNode, cellKey, {
      className: "b-cell",
      disabled: mutationsDisabled(),
      ariaLabel: `${label} on ${pool.name}: ${limitState.spoken}. Change for ${pool.name} only`,
      onclick: () => openCapEdit({ workType: cap["work-type"], poolId: pool.id, text: String(cp.share) }),
      update: (btn) =>
        patchWhenChanged(btn, cellSig, () => [
          h("span", { class: "b-num" }, pct(cp.used), cp.share !== cap.share ? h("span", { class: "b-dim" }, ` of ${pct(cp.share)}`) : null),
          ...buildVisuals(),
          createIcon(doc, "pencil", "b-pen"),
        ]),
    });
  };

  const makeCapHeadingNodes = (wt, count) => [
    reuseNode(`cap-plain:${wt}`, () => h("span", { class: "b-plain" }), (el) => {
      const text = workTypeLabel(wt);
      if (el.textContent !== text) el.textContent = text;
    }),
    count > 0
      ? reuseNode(`cap-count:${wt}`, () => h("span"), (el) => {
          if (el.className !== countCls) el.className = countCls;
          const text = `${count} held`;
          if (el.textContent !== text) el.textContent = text;
        })
      : null,
  ];

  if (state.narrow) {
    const head = reuseNode("section-head:limits", () => h("h2", { id: "limits-t", tabindex: "-1", "data-focus": "section-limits-head" }, "Limits by type of work"));
    const header = reuseNode("section-header:limits", () => h("header"));
    patchChildren(header, [head, addButton]);

    let bodyNode = null;
    if (caps.length > 0) {
      const list = reuseNode("limits-narrow-list", () => h("ul", { class: "c-rows" }));
      const items = caps.map((cap) => {
        const wt = cap["work-type"];
        const count = heldByType(wt);
        const endSpan = reuseNode(`cap-c-end:${wt}`, () => h("span", { class: "b-end" }));
        patchChildren(endSpan, [capShareControl(cap)]);
        const topDiv = reuseNode(`cap-c-top:${wt}`, () => h("div", { class: "c-top" }));
        patchChildren(topDiv, [...makeCapHeadingNodes(wt, count), endSpan]);
        const usesDiv = reuseNode(`cap-c-uses:${wt}`, () => h("div", { class: "c-uses" }));
        const useChildren = [];
        for (const pool of pools) {
          const useRow = reuseNode(`cap-c-use:${wt}:${pool.id}`, () => h("div", { class: "c-use" }, createProviderMark(doc, pool.provider, 14)));
          patchChildren(useRow, [useRow.firstChild, capCell(cap, pool)]);
          useChildren.push(useRow);
          if (capEdit?.workType === wt && capEdit.poolId === pool.id) useChildren.push(renderCapSays(cap));
        }
        patchChildren(usesDiv, useChildren);
        const li = reuseNode(`cap-narrow-row:${wt}`, () => h("li", { class: "c-row" }));
        patchChildren(li, [topDiv, capEdit?.workType === wt && capEdit.poolId === null ? renderCapSays(cap) : null, usesDiv]);
        return li;
      });
      patchChildren(list, items);
      bodyNode = list;
    } else if (!newLimitForm) {
      bodyNode = reuseNode("limits-narrow-empty", () => h("p", { class: "b-empty" }, "None"));
    }

    const section = reuseNode("limits-section-narrow", () => h("section", { class: "b-section", id: "limits", "aria-labelledby": "limits-t" }));
    patchChildren(section, [header, newLimitForm, bodyNode]);
    return section;
  }

  const headSpan = reuseNode("section-head:limits-desktop", () => h("span", { tabindex: "-1", "data-focus": "section-limits-head" }, "Limits by type of work"));
  const divTh = reuseNode(
    "limits-divider-th",
    () => h("th", { scope: "colgroup" }),
    (el) => el.setAttribute("colspan", String(cols)),
  );
  patchChildren(divTh, [headSpan, addButton]);
  const divTr = reuseNode("limits-divider-tr", () => h("tr", { class: "b-divider" }));
  patchChildren(divTr, [divTh]);

  const rows = [divTr];
  if (newLimitForm) {
    const newTd = reuseNode(
      "limits-new-td",
      () => h("td"),
      (el) => el.setAttribute("colspan", String(cols)),
    );
    patchChildren(newTd, [newLimitForm]);
    const newTr = reuseNode("limits-new-tr", () => h("tr", { class: "b-under" }));
    patchChildren(newTr, [newTd]);
    rows.push(newTr);
  }

  for (const cap of caps) {
    const wt = cap["work-type"];
    const count = heldByType(wt);
    const rowTh = reuseNode(`cap-th:${wt}`, () => h("th", { scope: "row" }));
    patchChildren(rowTh, makeCapHeadingNodes(wt, count));
    const shareTd = reuseNode(`cap-share-td:${wt}`, () => h("td", { class: "b-share-cell" }));
    patchChildren(shareTd, [capShareControl(cap)]);
    const poolTds = pools.map((pool) => {
      const td = reuseNode(`cap-pool-td:${wt}:${pool.id}`, () => h("td"));
      patchChildren(td, [capCell(cap, pool)]);
      return td;
    });
    const tr = reuseNode(`cap-row:${wt}`, () => h("tr"));
    patchChildren(tr, [rowTh, shareTd, ...poolTds]);
    rows.push(tr);

    if (capEdit?.workType === wt) {
      const underTd = reuseNode(
        `cap-under-td:${wt}`,
        () => h("td"),
        (el) => el.setAttribute("colspan", String(cols)),
      );
      patchChildren(underTd, [renderCapSays(cap)]);
      const underTr = reuseNode(`cap-under-tr:${wt}`, () => h("tr", { class: "b-under" }));
      patchChildren(underTr, [underTd]);
      rows.push(underTr);
    }
  }

  if (caps.length === 0 && !newLimitForm) {
    const emptyTd = reuseNode(
      "limits-empty-td",
      () => h("td", { class: "b-empty" }, "None"),
      (el) => el.setAttribute("colspan", String(cols)),
    );
    const emptyTr = reuseNode("limits-empty-tr", () => h("tr"));
    patchChildren(emptyTr, [emptyTd]);
    rows.push(emptyTr);
  }

  const tbody = reuseNode("limits-tbody-desktop", () => h("tbody", { id: "limits" }));
  patchChildren(tbody, rows);
  return tbody;
}

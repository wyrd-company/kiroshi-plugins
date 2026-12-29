// The Budget page (`sidebar-page` contribution for `wyrd.broam`).
// Displays Broam's overview, sends every action through Broam's Controller connection,
// previews share/budget changes via Broam (`shares.preview`, `budget.preview`), and never
// duplicates Broam's rules locally. Everything opens in place with no dialogs.
import { broamStore, callBroam, submitChange } from "./api.mjs";
import { renderBar, renderProviderTabs, renderShareControl, renderStrip } from "./bar.mjs";
import { renderCovers } from "./covers.mjs";
import { captureFocus, createElements, createIcon, createProviderMark, createRoot, focusByKey, restoreFocus } from "./dom.mjs";
import {
  andList,
  describeCovers,
  formatAge,
  formatClockTime,
  formatDate,
  formatDurationUntil,
  formatLongTime,
  formatReopens,
  formatShortDay,
  formatShortTime,
  newChangeId,
  pct,
  poolNameById,
  round1,
  targetKey,
  targetName,
  workTypeLabel,
} from "./format.mjs";
import { STYLES } from "./styles.mjs";

const NARROW_BREAKPOINT = 720;
const REFRESH_INTERVAL_MS = 30_000;
const TOAST_MS = 8_000;

function parsePercentInput(raw) {
  const cleaned = String(raw ?? "").trim().replace(/%$/u, "").trim();
  if (cleaned === "") return { ok: false, message: "Enter a number." };
  const value = Number(cleaned);
  if (!Number.isFinite(value)) return { ok: false, message: "Not a number." };
  if (value < 0 || value > 100) return { ok: false, message: "0% to 100%." };
  return { ok: true, value: round1(value) };
}

function poolOutlook(pool) {
  if (pool["began-at"] === null) return { tone: "muted", icon: "circle-dashed", text: "Week not begun" };
  if (pool.estimated) {
    const readText = pool["read-at"] ? `Estimated, last read ${formatClockTime(pool["read-at"])}` : "Estimated";
    return { tone: "muted", icon: "clock", text: readText };
  }
  if (pool.forecast === null) return { tone: "muted", icon: "clock", text: "Not enough data" };
  if (pool["reaches-reserve-at"]) {
    return { tone: "warning", icon: "triangle-alert", text: `Reaches its reserve ${formatLongTime(pool["reaches-reserve-at"])}` };
  }
  const above = pool["above-reserve"];
  if (above !== null && above >= 5) {
    return { tone: "info", icon: "hourglass", text: `${pct(Math.round(above))} would go unused` };
  }
  if (above !== null && above < -2) {
    return { tone: "warning", icon: "triangle-alert", text: `${pct(Math.round(-above))} into the reserve` };
  }
  return { tone: "success", icon: "circle-check", text: `Lands at ${pct(Math.round(pool.forecast))}` };
}

function noteText(division, note) {
  const pool = poolNameById(division, note.pool);
  if (note.kind === "less") return `${pct(note.share)} on ${pool}, all that is left.`;
  if (note.kind === "more") return `${pct(note.share)} on ${pool}, for its epics.`;
  if (note.kind === "keeps") return `Stays ${pct(note.share)} on ${pool}.`;
  return `${pct(note.share)} on ${pool}.`;
}

function renderEffectLines({ h, division, effect, primaryTargetKey = null }) {
  const nodes = [];
  if (effect.notes?.length) {
    for (const note of effect.notes) {
      nodes.push(h("span", null, `${noteText(division, note)} `));
    }
  }
  const groupByTarget = (items) => {
    const map = new Map();
    for (const item of items ?? []) {
      const k = targetKey(item.target);
      const list = map.get(k) ?? { target: item.target, items: [] };
      list.items.push(item);
      map.set(k, list);
    }
    return [...map.values()];
  };
  for (const group of groupByTarget(effect.opens)) {
    const same = primaryTargetKey && targetKey(group.target) === primaryTargetKey;
    const pools = andList(group.items.map((item) => poolNameById(division, item.pool)));
    nodes.push(h("span", { class: "b-success" }, `Opens ${same ? "" : `${targetName(division, group.target)} `}on ${pools}. `));
  }
  for (const group of groupByTarget(effect.closes)) {
    const same = primaryTargetKey && targetKey(group.target) === primaryTargetKey;
    const pools = andList(
      group.items.map((item) => {
        const name = poolNameById(division, item.pool);
        return item.until ? `${name} until ${formatReopens(item.until)}` : name;
      }),
    );
    nodes.push(h("span", { class: "b-warning" }, `Closes ${same ? "" : `${targetName(division, group.target)} `}on ${pools}. `));
  }
  return nodes;
}

function defaultPromotionUntilIso() {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export function mountBudgetPage({ element, host, signal }) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const root = createRoot(element, STYLES);
  const h = createElements(doc);
  const shell = h("div", { class: "broam" });
  root.append(shell);

  broamStore.syncSession(host);

  const state = {
    overview: broamStore.overview,
    loading: broamStore.overview === null,
    transport: null, // { kind: "denied"|"unauthenticated"|"unreachable"|"refused", code, message }
    narrow: (element.getBoundingClientRect?.().width || win?.innerWidth || 1280) <= NARROW_BREAKPOINT,
    selectedPoolId: null,
    drag: null, // { key, target, value }
    draft: null, // { poolId, entries: Map<key, { target, text, clear?: boolean }>, typing, previewing, effect, refusal, parseErrors: Map, savingStage, pendingChangeId, saveError }
    openedBudgetId: null,
    editForm: null, // { budgetId, name, covers, query, tried, savingStage, pendingChangeId, error }
    addForm: null, // { key, name, product, owner, shareText, reserveText, exceptions, covers, query, first, tried, previewing, effect, refusal, savingStage, pendingChangeId, error }
    capEdit: null, // { workType, selectedType, customType, poolId, text, previewing, effect, refusal, parseError, savingStage, pendingChangeId, error }
    promoForm: null, // { poolId, factor, untilDate, savingStage, pendingChangeId, error }
    readyForm: null, // { choiceKey, savingStage, pendingChangeId, error }
    pendingAction: null, // { key, stage: "saving"|"checking"|"failed", changeId, action, payload, summary, error }
    toast: null, // { text, undoChangeId, undoUntil, isError, busy, pendingUndoId }
    copiedKey: null,
  };

  let overviewController = null;
  let previewController = null;
  let previewTimer = null;
  let addPreviewController = null;
  let addPreviewTimer = null;
  let capPreviewController = null;
  let capPreviewTimer = null;
  let toastTimer = null;
  let copyTimer = null;
  let refreshInterval = null;
  let pendingFocusKey = null;

  const isUnreachable = () => state.transport?.kind === "unreachable";
  const mutationsDisabled = () => state.loading || Boolean(state.transport) || state.pendingAction?.stage === "saving" || state.pendingAction?.stage === "checking";

  function clearTimer(id) {
    if (id !== null) clearTimeout(id);
    return null;
  }

  function showToast({ text, undoChangeId = null, undoUntil = null, isError = false }) {
    toastTimer = clearTimer(toastTimer);
    state.toast = { text, undoChangeId, undoUntil, isError, busy: false, pendingUndoId: null };
    if (!isError) {
      const remaining = undoUntil ? Math.max(TOAST_MS, Math.min(60_000, Date.parse(undoUntil) - Date.now())) : TOAST_MS;
      toastTimer = setTimeout(() => {
        if (state.toast && !state.toast.busy) {
          state.toast = null;
          render();
        }
      }, remaining);
    }
    render();
  }

  function isUndoStillValid(toast) {
    if (!toast?.undoChangeId || !toast.undoUntil) return false;
    const until = Date.parse(toast.undoUntil);
    return Number.isFinite(until) && until > Date.now();
  }

  async function loadOverview({ silent = false } = {}) {
    broamStore.syncSession(host);
    overviewController?.abort();
    const controller = new AbortController();
    overviewController = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    if (!silent && !state.overview) {
      state.loading = true;
      render();
    }
    const answer = await callBroam(host, "overview", {}, { signal: combined });
    if (signal?.aborted || controller.signal.aborted) return;

    state.loading = false;
    if (answer.ok) {
      state.overview = answer.result;
      state.transport = null;
      broamStore.setOverview(answer.result);
      // If selected pool no longer exists, reset to Every provider.
      if (state.selectedPoolId && !answer.result.division.pools.some((p) => p.id === state.selectedPoolId)) {
        state.selectedPoolId = null;
      }
      if (state.openedBudgetId && !answer.result.division.budgets.some((b) => b.id === state.openedBudgetId)) {
        state.openedBudgetId = null;
        state.editForm = null;
      }
    } else if (answer.kind === "refused") {
      state.transport = { kind: "refused", code: answer.refused.code, message: answer.refused.message };
    } else if (answer.kind !== "cancelled") {
      state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  // ---- Share draft (bar + table cells) ---------------------------------------------------------------

  function ensureDraft(poolId) {
    if (!state.draft || state.draft.poolId !== poolId) {
      previewController?.abort();
      previewTimer = clearTimer(previewTimer);
      state.draft = {
        poolId,
        entries: new Map(),
        typing: null,
        previewing: false,
        effect: null,
        refusal: null,
        parseErrors: new Map(),
        savingStage: null,
        pendingChangeId: null,
        saveError: null,
      };
    }
    return state.draft;
  }

  function clearDraft() {
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    state.draft = null;
    state.drag = null;
    render();
  }

  function buildShareChanges(draft) {
    const changes = [];
    const parseErrors = new Map();
    for (const [key, entry] of draft.entries.entries()) {
      if (entry.clear) {
        changes.push({ target: entry.target, pool: draft.poolId, share: null });
        continue;
      }
      const parsed = parsePercentInput(entry.text);
      if (!parsed.ok) {
        parseErrors.set(key, parsed.message);
      } else {
        changes.push({ target: entry.target, pool: draft.poolId, share: parsed.value });
      }
    }
    return { changes, parseErrors };
  }

  function scheduleDraftPreview(immediate = false) {
    const draft = state.draft;
    if (!draft) return;
    previewController?.abort();
    previewTimer = clearTimer(previewTimer);
    draft.saveError = null;
    draft.pendingChangeId = null;

    const { changes, parseErrors } = buildShareChanges(draft);
    draft.parseErrors = parseErrors;
    if (changes.length === 0 || parseErrors.size > 0) {
      draft.previewing = false;
      draft.effect = null;
      draft.refusal = null;
      render();
      return;
    }

    const run = async () => {
      const controller = new AbortController();
      previewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      draft.previewing = true;
      draft.refusal = null;
      render();
      const answer = await callBroam(host, "shares.preview", { changes }, { signal: combined });
      if (signal?.aborted || controller.signal.aborted || state.draft !== draft) return;
      draft.previewing = false;
      if (answer.ok) {
        draft.effect = answer.result;
        draft.refusal = null;
        state.transport = null;
      } else if (answer.kind === "refused") {
        draft.effect = null;
        draft.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        draft.effect = null;
        draft.saveError = answer.message;
        if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
      }
      render();
    };

    if (immediate) void run();
    else {
      draft.previewing = true;
      render();
      previewTimer = setTimeout(() => void run(), 120);
    }
  }

  function setDraftEntry(target, text, poolId, { immediate = false, clear = false } = {}) {
    const draft = ensureDraft(poolId);
    const key = targetKey(target);
    draft.entries.set(key, { target, text, clear });
    scheduleDraftPreview(immediate);
  }

  function startTypingShare(target, at, poolId, initialText) {
    const draft = ensureDraft(poolId);
    const key = targetKey(target);
    draft.typing = { key, target, at, poolId };
    if (initialText !== undefined) {
      draft.entries.set(key, { target, text: String(initialText), clear: false });
      scheduleDraftPreview(true);
    } else {
      render();
    }
    const focusPrefix = at === "bar" ? `bar-share-${key}` : poolId ? `cell-share-${key}-${poolId}` : `row-share-${key}`;
    pendingFocusKey = `${focusPrefix}-input`;
    render();
  }

  async function saveDraft(explicitChanges = null, summaryText = null) {
    const draft = state.draft;
    if (!draft && !explicitChanges) return;
    if (draft?.savingStage) return;

    const changes = explicitChanges ?? buildShareChanges(draft).changes;
    if (!explicitChanges && (changes.length === 0 || draft.parseErrors.size > 0 || draft.refusal || draft.previewing)) return;

    const activeDraft = draft ?? ensureDraft(state.selectedPoolId);
    const division = activeDraft.effect?.division ?? state.overview?.division;
    const poolId = activeDraft.poolId;
    const changeId = activeDraft.pendingChangeId ?? newChangeId(win);
    activeDraft.pendingChangeId = changeId;
    activeDraft.saveError = null;
    activeDraft.savingStage = "saving";
    render();

    const answer = await submitChange(
      host,
      "shares.save",
      { changes },
      {
        changeId,
        signal,
        win,
        onStage: (stage) => {
          if (state.draft === activeDraft) {
            activeDraft.savingStage = stage;
            render();
          }
        },
      },
    );
    if (signal?.aborted) return;

    if (answer.ok) {
      const label =
        summaryText ??
        `${andList(changes.map((c) => `${targetName(division, c.target)} ${c.share === null ? "reset" : pct(c.share)}`))}${poolId ? ` on ${poolNameById(division, poolId)}` : ""}`;
      state.draft = null;
      state.transport = null;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: label, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      return;
    }

    activeDraft.savingStage = null;
    if (answer.kind === "refused") {
      activeDraft.refusal = answer.refused;
      activeDraft.pendingChangeId = null;
      await loadOverview({ silent: true });
    } else if (answer.kind !== "cancelled") {
      // Keep activeDraft.pendingChangeId so "Try again" sends the exact same change-id.
      activeDraft.saveError = answer.message;
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  // ---- Add budget form -------------------------------------------------------------------------------

  function openAddForm({ key, name = "", product = null, owner = null, shareText = "", covers = [], first = false, plan = null }) {
    clearDraft();
    state.selectedPoolId = null;
    addPreviewController?.abort();
    addPreviewTimer = clearTimer(addPreviewTimer);
    const defaultReserve = state.overview?.division?.reserve?.share ?? 10;
    state.addForm = {
      key,
      name,
      product,
      owner,
      plan,
      shareText: shareText !== null && shareText !== undefined ? String(shareText) : "",
      reserveText: String(defaultReserve),
      exceptions: [],
      covers: [...covers],
      query: "",
      first,
      tried: false,
      previewing: false,
      effect: null,
      refusal: null,
      savingStage: null,
      pendingChangeId: null,
      error: null,
    };
    pendingFocusKey = plan || key.startsWith("project:") ? "af-share" : "af-name";
    scheduleAddPreview(true);
    render();
  }

  function closeAddForm() {
    addPreviewController?.abort();
    addPreviewTimer = clearTimer(addPreviewTimer);
    state.addForm = null;
    pendingFocusKey = "add-budget-btn";
    render();
  }

  function buildNewBudgetPayload(form) {
    const shareParsed = parsePercentInput(form.shareText);
    if (!shareParsed.ok) return { ok: false, shareError: shareParsed.message };
    const payload = {
      name: form.name.trim() || "This budget",
      product: form.owner ? null : form.product || null,
      ...(form.owner ? { owner: form.owner } : {}),
      share: shareParsed.value,
      ...(form.exceptions.length ? { exceptions: form.exceptions } : {}),
      covers: form.covers,
    };
    if (form.first) {
      const reserveParsed = parsePercentInput(form.reserveText);
      if (!reserveParsed.ok) return { ok: false, reserveError: reserveParsed.message };
      payload.reserve = reserveParsed.value;
    }
    return { ok: true, budget: payload };
  }

  function scheduleAddPreview(immediate = false) {
    const form = state.addForm;
    if (!form) return;
    addPreviewController?.abort();
    addPreviewTimer = clearTimer(addPreviewTimer);
    form.error = null;
    form.pendingChangeId = null;

    if (form.shareText.trim() === "") {
      form.previewing = false;
      form.effect = null;
      form.refusal = null;
      render();
      return;
    }

    const built = buildNewBudgetPayload(form);
    if (!built.ok) {
      form.previewing = false;
      form.effect = null;
      form.refusal = null;
      render();
      return;
    }

    const run = async () => {
      const controller = new AbortController();
      addPreviewController = controller;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      form.previewing = true;
      form.refusal = null;
      render();
      const answer = await callBroam(host, "budget.preview", { budget: built.budget }, { signal: combined });
      if (signal?.aborted || controller.signal.aborted || state.addForm !== form) return;
      form.previewing = false;
      if (answer.ok) {
        form.effect = answer.result;
        form.refusal = null;
      } else if (answer.kind === "refused") {
        form.effect = null;
        form.refusal = answer.refused;
      } else if (answer.kind !== "cancelled") {
        form.effect = null;
        form.error = answer.message;
      }
      render();
    };

    if (immediate) void run();
    else {
      form.previewing = true;
      render();
      addPreviewTimer = setTimeout(() => void run(), 150);
    }
  }

  async function submitAddForm() {
    const form = state.addForm;
    if (!form || form.savingStage) return;
    form.tried = true;
    const isEpic = Boolean(form.product || (form.owner && form.owner.includes("/")));
    const built = buildNewBudgetPayload(form);
    if (!form.name.trim()) {
      pendingFocusKey = "af-name";
      render();
      return;
    }
    if (!built.ok || form.refusal) {
      pendingFocusKey = built.reserveError ? "af-res" : "af-share";
      render();
      return;
    }
    if (!isEpic && form.covers.length === 0) {
      pendingFocusKey = "add-cov-search";
      render();
      return;
    }

    const changeId = form.pendingChangeId ?? newChangeId(win);
    form.pendingChangeId = changeId;
    form.savingStage = "saving";
    form.error = null;
    render();

    const answer = await submitChange(
      host,
      "budget.add",
      { budget: built.budget },
      {
        changeId,
        signal,
        win,
        onStage: (stage) => {
          if (state.addForm === form) {
            form.savingStage = stage;
            render();
          }
        },
      },
    );
    if (signal?.aborted) return;

    if (answer.ok) {
      const addedName = built.budget.name;
      const addedShare = built.budget.share;
      const addedId = answer.result.budget;
      state.addForm = null;
      pendingFocusKey = `twist-${addedId}`;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: `${addedName} added, ${pct(addedShare)}`, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      return;
    }

    form.savingStage = null;
    if (answer.kind === "refused") {
      form.refusal = answer.refused;
      form.pendingChangeId = null;
      await loadOverview({ silent: true });
    } else if (answer.kind !== "cancelled") {
      form.error = answer.message;
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  // ---- Edit budget form ------------------------------------------------------------------------------

  function openEditForm(budget) {
    state.editForm = {
      budgetId: budget.id,
      name: budget.name,
      covers: [...(budget.covers ?? [])],
      query: "",
      tried: false,
      savingStage: null,
      pendingChangeId: null,
      error: null,
    };
    pendingFocusKey = `ef-name-${budget.id}`;
    render();
  }

  async function submitEditForm() {
    const form = state.editForm;
    const budget = state.overview?.division?.budgets.find((b) => b.id === form?.budgetId);
    if (!form || !budget || form.savingStage) return;
    form.tried = true;
    const isEpic = Boolean(budget.product || budget.id.includes("/"));
    if (!form.name.trim()) {
      pendingFocusKey = `ef-name-${budget.id}`;
      render();
      return;
    }
    if (!isEpic && form.covers.length === 0) {
      pendingFocusKey = `edit-${budget.id}-search`;
      render();
      return;
    }

    const changeId = form.pendingChangeId ?? newChangeId(win);
    form.pendingChangeId = changeId;
    form.savingStage = "saving";
    form.error = null;
    render();

    const answer = await submitChange(
      host,
      "budget.edit",
      { budget: budget.id, name: form.name.trim(), covers: form.covers },
      {
        changeId,
        signal,
        win,
        onStage: (stage) => {
          if (state.editForm === form) {
            form.savingStage = stage;
            render();
          }
        },
      },
    );
    if (signal?.aborted) return;

    if (answer.ok) {
      const savedName = form.name.trim();
      state.editForm = null;
      pendingFocusKey = `edit-btn-${budget.id}`;
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: `${savedName} saved`, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      return;
    }

    form.savingStage = null;
    if (answer.kind === "refused") {
      form.error = answer.refused.message;
      form.pendingChangeId = null;
    } else if (answer.kind !== "cancelled") {
      form.error = answer.message;
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
    }
    render();
  }

  // ---- Type cap editor -------------------------------------------------------------------------------

  function openCapEdit({ workType = null, poolId = null, text = "" }) {
    capPreviewController?.abort();
    capPreviewTimer = clearTimer(capPreviewTimer);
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
    pendingFocusKey = workType ? `cap-input-${workType}-${poolId ?? "all"}` : "cap-input-new";
    if (text !== "") scheduleCapPreview(true);
    render();
  }

  function closeCapEdit() {
    capPreviewController?.abort();
    capPreviewTimer = clearTimer(capPreviewTimer);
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
    capPreviewTimer = clearTimer(capPreviewTimer);
    cap.error = null;
    cap.pendingChangeId = null;

    const workType = resolvedCapWorkType(cap);
    if (!workType || cap.text.trim() === "") {
      cap.previewing = false;
      cap.effect = null;
      cap.refusal = null;
      cap.parseError = null;
      render();
      return;
    }
    const parsed = parsePercentInput(cap.text);
    if (!parsed.ok) {
      cap.previewing = false;
      cap.effect = null;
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
    render();

    const answer = await submitChange(
      host,
      "shares.save",
      { changes },
      {
        changeId,
        signal,
        win,
        onStage: (stage) => {
          if (state.capEdit === cap) {
            cap.savingStage = stage;
            render();
          }
        },
      },
    );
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

  // ---- Generic single-press action with lost-answer retry --------------------------------------------

  async function runAction({ key, action, payload, summary, afterSuccess, existingChangeId = null }) {
    if (state.pendingAction?.stage === "saving" || state.pendingAction?.stage === "checking") return;
    const changeId = existingChangeId ?? newChangeId(win);
    state.pendingAction = { key, stage: "saving", changeId, action, payload, summary, error: null };
    render();

    const answer = await submitChange(host, action, payload, {
      changeId,
      signal,
      win,
      onStage: (stage) => {
        if (state.pendingAction?.key === key) {
          state.pendingAction.stage = stage;
          render();
        }
      },
    });
    if (signal?.aborted) return;

    if (answer.ok) {
      state.pendingAction = null;
      const toastText = typeof summary === "function" ? summary(answer.result) : summary;
      afterSuccess?.(answer.result);
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: toastText, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] ?? null });
      return;
    }

    if (answer.kind === "refused") {
      state.pendingAction = null;
      await loadOverview({ silent: true });
      showToast({ text: answer.refused.message, isError: true });
    } else if (answer.kind !== "cancelled") {
      state.pendingAction = { key, stage: "failed", changeId, action, payload, summary, error: answer.message };
      if (answer.kind === "unreachable") state.transport = { kind: answer.kind, code: answer.code, message: answer.message };
      render();
    }
  }

  async function runUndo() {
    const toast = state.toast;
    if (!toast || toast.busy || !isUndoStillValid(toast)) return;
    const changeId = toast.pendingUndoId ?? newChangeId(win);
    toast.pendingUndoId = changeId;
    toast.busy = true;
    render();

    const answer = await submitChange(host, "change.undo", { undo: toast.undoChangeId }, { changeId, signal, win });
    if (signal?.aborted) return;

    if (answer.ok) {
      await loadOverview({ silent: true });
      broamStore.notify("change");
      showToast({ text: "Undone." });
      return;
    }
    toast.busy = false;
    if (answer.kind === "refused") {
      showToast({ text: answer.refused.message, isError: true });
    } else if (answer.kind !== "cancelled") {
      showToast({ text: answer.message, isError: true });
    }
  }

  // ---- Render helpers --------------------------------------------------------------------------------

  function btn({ kind = "", iconName = null, text, disabled = false, focusId = null, ariaLabel = null, type = "button", onclick }) {
    return h(
      "button",
      {
        type,
        class: `b-btn ${kind}`.trim(),
        disabled,
        "data-focus": focusId,
        "aria-label": ariaLabel,
        onclick,
      },
      iconName ? createIcon(doc, iconName) : null,
      text,
    );
  }

  function renderCopy(text, copyId) {
    const copied = state.copiedKey === copyId;
    return h(
      "span",
      { class: "b-code" },
      h("code", null, text),
      h(
        "button",
        {
          type: "button",
          class: "b-btn b-ghost b-square",
          "data-focus": `copy-${copyId}`,
          "aria-label": copied ? "Copied" : "Copy the command",
          onclick: () => {
            win?.navigator?.clipboard?.writeText?.(text).catch(() => {});
            state.copiedKey = copyId;
            copyTimer = clearTimer(copyTimer);
            copyTimer = setTimeout(() => {
              state.copiedKey = null;
              render();
            }, 1500);
            render();
          },
        },
        createIcon(doc, copied ? "check" : "copy"),
      ),
    );
  }

  function renderWeekBar(pool, division) {
    const reservePool = division.reserve.pools.find((rp) => rp.pool === pool.id);
    const reserveShare = reservePool?.share ?? division.reserve.share;
    const reserveLeft = reservePool?.left ?? null;
    const notBegun = pool["began-at"] === null;
    const usedVal = pool.used;
    const evenPace = pool["even-pace"];
    const forecast = pool.forecast;

    const summary = notBegun
      ? "week not begun"
      : usedVal === null
        ? "no reading"
        : `${pool.estimated ? "about " : ""}${pct(usedVal)} used${evenPace !== null ? `, even pace ${pct(evenPace)}` : ""}${
            forecast === null ? "" : forecast >= 100 ? ", forecast to run out" : `, forecast ${pct(Math.round(forecast))}`
          }`;

    const tipItems = [
      h("strong", null, usedVal === null ? "No reading" : `${pool.estimated ? "About " : ""}${pct(usedVal)} used`),
      !notBegun && evenPace !== null ? h("span", null, `Even pace ${pct(evenPace)}`) : null,
      forecast !== null ? h("span", null, `Forecast ${forecast >= 100 ? "100%" : pct(Math.round(forecast))}`) : null,
      h("span", null, reserveShare ? `Reserve ${reserveLeft !== null ? `${pct(reserveLeft)} of ` : ""}${pct(reserveShare)}` : "No reserve"),
      pool["not-divided"] > 0 ? h("span", null, `${pct(pool["not-divided"])} not divided yet`) : null,
      !notBegun && pool["resets-at"] ? h("span", null, `Resets in ${formatDurationUntil(pool["resets-at"], Date.parse(state.overview.at))}`) : null,
    ];

    return h(
      "div",
      { class: "b-week", role: "img", tabindex: "0", "aria-label": `${pool.name}: ${summary}` },
      h("i", { class: "b-track" }),
      reserveShare > 0 ? h("i", { class: "b-reserve", style: `inline-size:${Math.min(100, reserveShare)}%` }) : null,
      forecast !== null ? h("i", { class: "b-forecast", style: `inline-size:${Math.min(100, forecast)}%` }) : null,
      usedVal !== null
        ? h("i", {
            class: `b-used${pool.estimated ? " b-guess" : ""}`,
            style: `inline-size:max(${Math.min(100, usedVal)}%, ${notBegun || usedVal === 0 ? 0 : 3}px)`,
          })
        : null,
      !notBegun && evenPace !== null
        ? h("b", { style: `inset-inline-start:clamp(1px, ${Math.min(100, evenPace)}%, calc(100% - 1px))` })
        : null,
      h("span", { class: "b-tip", role: "tooltip" }, tipItems),
    );
  }

  function renderPromotion(pool) {
    const promo = state.promoForm?.poolId === pool.id ? state.promoForm : null;
    if (!promo) {
      return h(
        "button",
        {
          type: "button",
          class: "b-link",
          disabled: mutationsDisabled(),
          "data-focus": `promo-btn-${pool.id}`,
          onclick: () => {
            state.promoForm = {
              poolId: pool.id,
              factor: String(pool.promotion?.factor ?? 2),
              untilDate: pool.promotion?.until ? pool.promotion.until.slice(0, 10) : defaultPromotionUntilIso(),
              savingStage: null,
              pendingChangeId: null,
              error: null,
            };
            pendingFocusKey = `promo-factor-${pool.id}`;
            render();
          },
        },
        pool.promotion ? `${pool.promotion.factor}× until ${formatDate(pool.promotion.until)}` : "Add promotion",
      );
    }

    const savePromo = async (event) => {
      event.preventDefault();
      if (promo.savingStage) return;
      const factor = Number(promo.factor);
      const untilIso = promo.untilDate ? `${promo.untilDate}T00:00:00Z` : "";
      if (!Number.isFinite(factor) || factor <= 1 || Number.isNaN(Date.parse(untilIso))) {
        promo.error = "Enter a multiplier above 1 and an end date.";
        render();
        return;
      }
      const changeId = promo.pendingChangeId ?? newChangeId(win);
      promo.pendingChangeId = changeId;
      promo.savingStage = "saving";
      promo.error = null;
      render();
      const answer = await submitChange(
        host,
        "promotion.save",
        { pool: pool.id, promotion: { factor, until: untilIso } },
        {
          changeId,
          signal,
          win,
          onStage: (stage) => {
            if (state.promoForm === promo) {
              promo.savingStage = stage;
              render();
            }
          },
        },
      );
      if (signal?.aborted) return;
      if (answer.ok) {
        state.promoForm = null;
        pendingFocusKey = `promo-btn-${pool.id}`;
        await loadOverview({ silent: true });
        showToast({ text: `${pool.name}: ${factor}× until ${formatDate(untilIso)}`, undoChangeId: answer.changeId, undoUntil: answer.result["undo-until"] });
      } else {
        promo.savingStage = null;
        if (answer.kind === "refused") {
          promo.error = answer.refused.message;
          promo.pendingChangeId = null;
        } else if (answer.kind !== "cancelled") {
          promo.error = answer.message;
        }
        render();
      }
    };

    return h(
      "form",
      {
        class: "b-promo",
        onsubmit: (e) => void savePromo(e),
        onkeydown: (e) => {
          if (e.key === "Escape") {
            state.promoForm = null;
            pendingFocusKey = `promo-btn-${pool.id}`;
            render();
          }
        },
      },
      h(
        "div",
        { class: "b-inline" },
        h(
          "select",
          {
            class: "b-input",
            "data-focus": `promo-factor-${pool.id}`,
            "aria-label": `${pool.name}’s limit multiplier`,
            value: promo.factor,
            onchange: (e) => {
              promo.factor = e.currentTarget.value;
              render();
            },
          },
          h("option", { value: "1.5" }, "1.5× limit"),
          h("option", { value: "2" }, "2× limit"),
          h("option", { value: "3" }, "3× limit"),
        ),
        h("span", null, "until"),
        h("input", {
          type: "date",
          class: "b-input",
          "data-focus": `promo-until-${pool.id}`,
          "aria-label": "Until date",
          value: promo.untilDate,
          oninput: (e) => {
            promo.untilDate = e.currentTarget.value;
          },
        }),
      ),
      promo.error ? h("span", { class: "b-error", role: "alert" }, promo.error) : null,
      h(
        "div",
        { class: "b-acts" },
        h(
          "button",
          { type: "submit", class: "b-btn b-primary", disabled: Boolean(promo.savingStage) },
          promo.savingStage ? createIcon(doc, "loader-circle", "spin") : null,
          promo.savingStage === "checking" ? "Checking…" : promo.pendingChangeId && promo.error ? "Try again" : "Save",
        ),
        btn({
          kind: "b-ghost",
          text: "Cancel",
          onclick: () => {
            state.promoForm = null;
            pendingFocusKey = `promo-btn-${pool.id}`;
            render();
          },
        }),
        pool.promotion
          ? btn({
              kind: "b-ghost b-danger",
              text: "Remove",
              disabled: Boolean(promo.savingStage),
              onclick: () => {
                state.promoForm = null;
                void runAction({
                  key: `promo-rm-${pool.id}`,
                  action: "promotion.remove",
                  payload: { pool: pool.id },
                  summary: `${pool.name}: promotion removed`,
                });
              },
            })
          : null,
      ),
    );
  }

  function renderPoolHead(pool, division, firstRun) {
    const topRight =
      pool.used === null
        ? h("span", { class: "b-num b-dim" }, "No reading")
        : h("span", { class: "b-num" }, `${pool.estimated ? "about " : ""}${pct(pool.used)} used`);
    const outlook = poolOutlook(pool);
    const shortLines = (pool.short ?? []).map((w) => `${w.name} ${w.used === null ? "–" : `${pct(w.used)} used`}`);

    return h(
      "div",
      { class: "b-pool" },
      h("div", { class: "b-pool-top" }, createProviderMark(doc, pool.provider, 16), h("b", null, pool.name), topRight),
      renderWeekBar(pool, division),
      h("span", { class: `b-note b-${outlook.tone}` }, createIcon(doc, outlook.icon), outlook.text),
      pool["began-at"] !== null || shortLines.length > 0
        ? h(
            "span",
            { class: "b-sub" },
            pool["began-at"] !== null && pool["resets-at"] ? `Resets ${formatLongTime(pool["resets-at"])}` : null,
            shortLines.map((line, i) => [pool["began-at"] !== null || i > 0 ? h("br") : null, line]),
          )
        : null,
      pool["has-models"] === false ? h("span", { class: "b-sub b-warning" }, `No models match ${pool.window}`) : null,
      pool["is-new"] ? h("span", { class: "b-sub b-info" }, "New") : firstRun ? null : renderPromotion(pool),
    );
  }

  function renderMini({ used, share, forecast, line, borrowed }) {
    const widthPct = (value) => (share > 0 ? Math.min(100, (100 * value) / share) : value > 0 ? 100 : 0);
    return h(
      "span",
      { class: "b-mini" },
      forecast !== null && forecast !== undefined ? h("i", { class: "b-mini-f", style: `inline-size:${widthPct(forecast)}%` }) : null,
      h("i", { style: `inline-size:${widthPct(used)}%` }),
      line !== null && line !== undefined && share > 0
        ? h("b", { style: `inset-inline-start:clamp(1px, ${Math.min(100, (100 * line) / share)}%, calc(100% - 1px))` })
        : null,
      borrowed > 0 && share > 0 ? h("u", { style: `inline-size:max(5px, ${(100 * borrowed) / share}%)` }) : null,
    );
  }

  function renderSliceStatus(slice) {
    if (!slice || (slice.share === 0 && slice.used === 0)) return null;
    if (slice.state === "closed") {
      if (isUnreachable()) return h("span", { class: "b-state b-muted" }, createIcon(doc, "lock-open"), "Not applied");
      const until = slice.reopens ? ` until ${formatReopens(slice.reopens)}` : "";
      return h("span", { class: "b-state b-warning" }, createIcon(doc, "lock"), `Closed${until}`);
    }
    if (isUnreachable()) return null;
    if (slice.state === "narrowed") return h("span", { class: "b-state b-warning" }, createIcon(doc, "gauge"), "One at a time");
    if (slice.loan && slice.loan.borrowed > 0) {
      return h("span", { class: "b-state b-info" }, createIcon(doc, "arrow-right", "b-in"), `Borrowed ${pct(slice.loan.borrowed)}`);
    }
    if (slice["runs-out-at"]) {
      return h("span", { class: "b-state b-muted" }, createIcon(doc, "clock"), `Runs out ${formatShortTime(slice["runs-out-at"])}`);
    }
    if (slice.lent > 0) return h("span", { class: "b-state b-muted" }, createIcon(doc, "arrow-right"), `Lent ${pct(slice.lent)}`);
    return null;
  }

  function spokenSlice(slice) {
    const parts = [`${pct(slice.used)} used of ${pct(slice.share)}`];
    if (slice.line !== null && slice.line !== undefined) parts.push(`even pace ${pct(slice.line)}`);
    if (slice.forecast !== null && slice.forecast !== undefined) parts.push(`forecast ${pct(slice.forecast)}`);
    if (slice.loan?.borrowed > 0) parts.push(`${pct(slice.loan.borrowed)} borrowed`);
    if (slice.lent > 0) parts.push(`${pct(slice.lent)} lent`);
    if (slice["runs-out-at"]) parts.push(`runs out ${formatShortTime(slice["runs-out-at"])}`);
    if (slice.state === "closed" && slice.reopens) parts.push(`closed until ${formatReopens(slice.reopens)}`);
    return parts.join(", ");
  }

  // ---- Says (share preview & save bar) ---------------------------------------------------------------

  function renderSays({ baseDivision, hint = null, target = null, extra = null }) {
    const draft = state.draft;
    const poolId = draft ? draft.poolId : state.selectedPoolId;
    const hasChanges = Boolean(draft && draft.entries.size > 0);

    const canResetTarget = (() => {
      if (!target || !poolId) return false;
      if (target.kind === "reserve") return Boolean(baseDivision.reserve.pools.find((rp) => rp.pool === poolId)?.differs);
      if (target.kind === "budget") {
        return Boolean(baseDivision.budgets.find((b) => b.id === target.budget)?.pools.find((bp) => bp.pool === poolId)?.differs);
      }
      return false;
    })();

    const commonShareText = (() => {
      if (!target) return "";
      if (target.kind === "reserve") return pct(baseDivision.reserve.share);
      const b = baseDivision.budgets.find((x) => x.id === target.budget);
      return b ? pct(b.share) : "";
    })();

    const resetOne = () => {
      if (!target || !poolId) return;
      void saveDraft([{ target, pool: poolId, share: null }], `${targetName(baseDivision, target)} same as everywhere on ${poolNameById(baseDivision, poolId)}`);
    };

    if (!hasChanges) {
      return h(
        "div",
        { class: "d-says" },
        hint ? h("p", { class: "b-dim" }, hint) : null,
        target
          ? h(
              "div",
              { class: "b-acts" },
              canResetTarget ? btn({ iconName: "undo-2", text: `Same as everywhere, ${commonShareText}`, disabled: mutationsDisabled(), onclick: resetOne }) : null,
              btn({ kind: "b-ghost", text: "Cancel", onclick: clearDraft }),
            )
          : extra,
      );
    }

    const activeDivision = draft.effect?.division ?? baseDivision;
    const lines = [];

    if (draft.parseErrors.size > 0) {
      for (const [key, message] of draft.parseErrors.entries()) {
        const entry = draft.entries.get(key);
        lines.push(h("p", { class: "b-error" }, h("b", null, `${targetName(baseDivision, entry.target)}: `), message));
      }
    } else if (draft.refusal) {
      lines.push(h("p", { class: "b-error" }, draft.refusal.message));
    } else if (draft.effect) {
      const changes = draft.effect.changes ?? [];
      const effectExtras = renderEffectLines({ h, division: activeDivision, effect: draft.effect, primaryTargetKey: changes.length === 1 ? targetKey(changes[0].target) : null });
      changes.forEach((ch, idx) => {
        const name = targetName(activeDivision, ch.target);
        const where = ch.pool ? ` on ${poolNameById(activeDivision, ch.pool)}` : "";
        const leftText = idx === changes.length - 1 && ch.left ? `${pct(ch.left.share)} left in ${ch.left.budget.name}${where}.` : null;
        lines.push(
          h(
            "p",
            null,
            h("b", null, `${name}${where}`),
            " ",
            h("span", { class: "b-num" }, ch.from !== null ? pct(ch.from) : "–", " ", h("span", { "aria-hidden": "true" }, "→"), h("span", { class: "b-sr" }, "to"), " ", h("b", null, ch.to !== null ? pct(ch.to) : "none")),
            ". ",
            idx === changes.length - 1 ? effectExtras : null,
            leftText,
          ),
        );
      });
    } else if (draft.previewing) {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking…"));
    }

    if (draft.savingStage === "checking") {
      lines.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking whether the change was saved…"));
    } else if (draft.saveError) {
      lines.push(h("p", { class: "b-error", role: "alert" }, draft.saveError));
    }

    const limit = draft.refusal?.limit;
    const primaryBtn = limit
      ? btn({
          kind: "b-primary",
          focusId: "use-limit-btn",
          text: `Use ${pct(limit.share)}`,
          onclick: () => setDraftEntry(limit.target, String(limit.share), limit.pool, { immediate: true }),
        })
      : btn({
          kind: "b-primary",
          focusId: "save-shares-btn",
          iconName: draft.savingStage ? "loader-circle" : null,
          text: draft.savingStage === "checking" ? "Checking…" : draft.savingStage === "saving" ? "Saving…" : draft.pendingChangeId && draft.saveError ? "Try again" : "Save",
          disabled: Boolean(draft.savingStage) || draft.previewing || draft.parseErrors.size > 0 || Boolean(draft.refusal) || (!draft.effect && !draft.pendingChangeId),
          onclick: () => void saveDraft(),
        });

    if (draft.savingStage && primaryBtn.querySelector("svg")) {
      primaryBtn.querySelector("svg").classList.add("spin");
    }

    return h(
      "div",
      { class: "d-says" },
      h("div", { class: "d-lines", role: "status", "aria-live": "polite" }, lines),
      h(
        "div",
        { class: "b-acts" },
        primaryBtn,
        canResetTarget ? btn({ iconName: "undo-2", text: "Same as everywhere", disabled: Boolean(draft.savingStage), onclick: resetOne }) : null,
        btn({ kind: "b-ghost", focusId: "cancel-shares-btn", text: "Cancel", disabled: Boolean(draft.savingStage), onclick: clearDraft }),
      ),
    );
  }

  // ---- Divided bar section ---------------------------------------------------------------------------

  function renderDivided({ baseDivision, displayDivision, freshBudgetId = null, action = null, disableEditing = false }) {
    const poolId = state.draft ? state.draft.poolId : state.selectedPoolId;
    const hasNamedBudgets = baseDivision.budgets.some((b) => b.id !== "unassigned");
    const differingTargets = poolId
      ? [
          ...(baseDivision.reserve.pools.find((rp) => rp.pool === poolId)?.differs ? [{ kind: "reserve" }] : []),
          ...baseDivision.budgets.filter((b) => b.pools.find((bp) => bp.pool === poolId)?.differs).map((b) => ({ kind: "budget", budget: b.id })),
        ]
      : [];

    const resetPool = () => {
      if (!poolId || differingTargets.length === 0) return;
      const changes = differingTargets.map((target) => ({ target, pool: poolId, share: null }));
      void saveDraft(changes, `${poolNameById(baseDivision, poolId)}: same as everywhere`);
    };

    const texts = {};
    const badKeys = [];
    if (state.draft) {
      for (const [k, entry] of state.draft.entries.entries()) texts[k] = entry.text;
      for (const k of state.draft.parseErrors.keys()) badKeys.push(k);
      if (state.draft.refusal?.limit?.target) badKeys.push(targetKey(state.draft.refusal.limit.target));
    }

    return h(
      "section",
      { class: "d-wrap", "aria-labelledby": "divide-t" },
      h(
        "header",
        null,
        h("h2", { id: "divide-t" }, "Shares"),
        hasNamedBudgets && !state.loading && !state.addForm
          ? renderProviderTabs({
              doc,
              h,
              division: baseDivision,
              selectedPoolId: poolId,
              onSelect: (nextPoolId) => {
                state.selectedPoolId = nextPoolId;
                clearDraft();
              },
            })
          : null,
        action,
      ),
      state.loading
        ? h("i", { class: "b-skel", style: "block-size:76px" })
        : renderBar({
            h,
            division: displayDivision,
            poolId,
            vertical: state.narrow,
            typing: state.draft?.typing ?? null,
            texts,
            badKeys,
            disabled: mutationsDisabled() || disableEditing || Boolean(state.addForm),
            freshBudgetId,
            dragState: state.drag,
            onDragLive: (nextDrag) => {
              state.drag = nextDrag;
              render();
            },
            onDragCommit: (target, value, targetPoolId) => {
              setDraftEntry(target, String(value), targetPoolId, { immediate: true });
            },
            onType: (target, at, targetPoolId) => startTypingShare(target, at, targetPoolId),
            onText: (target, text, targetPoolId) => setDraftEntry(target, text, targetPoolId),
            onSave: () => void saveDraft(),
            onCancel: clearDraft,
          }),
      !state.loading && !isUnreachable() && !state.addForm && hasNamedBudgets && state.draft?.typing?.at !== "row"
        ? renderSays({
            baseDivision,
            target: state.draft?.typing?.target ?? null,
            hint: !poolId
              ? null
              : differingTargets.length > 0
                ? `Differs: ${andList(differingTargets.map((t) => targetName(baseDivision, t)))}`
                : "Same as everywhere",
            extra:
              poolId && differingTargets.length > 0
                ? btn({ iconName: "undo-2", text: "Same as everywhere", disabled: mutationsDisabled(), onclick: resetPool })
                : null,
          })
        : null,
    );
  }

  // ---- AddBudget form --------------------------------------------------------------------------------

  function renderAddBudget() {
    const form = state.addForm;
    const overview = state.overview;
    if (!form || !overview) return null;
    const baseDivision = overview.division;
    const displayDivision = form.effect?.division ?? baseDivision;
    const products = baseDivision.budgets.filter((b) => b.product === null && b.id !== "unassigned");
    const isEpic = Boolean(form.product || (form.owner && form.owner.includes("/")));
    const shareParsed = form.shareText.trim() === "" ? null : parsePercentInput(form.shareText);
    const shareInvalid = Boolean((form.tried && form.shareText.trim() === "") || (shareParsed && !shareParsed.ok) || form.refusal);
    const coversWrong = form.tried && !isEpic && form.covers.length === 0;

    const roomBudget = form.product ? baseDivision.budgets.find((b) => b.id === form.product) : baseDivision.budgets.find((b) => b.id === "unassigned");
    const roomValue = form.product ? roomBudget?.["share-beside-epics"] ?? 0 : roomBudget?.share ?? 0;

    const saysNodes = [];
    if (form.plan?.estimate?.pools?.length) {
      const estList = andList(form.plan.estimate.pools.map((ep) => `${pct(ep.estimated)} of ${poolNameById(baseDivision, ep.pool)}`));
      const shortPools =
        shareParsed?.ok && !form.refusal
          ? form.plan.estimate.pools.filter((ep) => ep.needs > shareParsed.value)
          : [];
      saysNodes.push(
        h(
          "p",
          null,
          `Estimate ${estList}. `,
          shareParsed?.ok && !form.refusal
            ? shortPools.length > 0
              ? h("span", { class: "b-warning" }, `${andList(shortPools.map((ep) => `${pct(ep.needs - shareParsed.value)} short on ${poolNameById(baseDivision, ep.pool)}`))}.`)
              : h("span", { class: "b-success" }, "Covered.")
            : null,
        ),
      );
    }

    if (form.shareText.trim() === "" && !form.tried) {
      saysNodes.push(h("p", { class: "b-dim" }, `${pct(roomValue)} free`));
    } else if (form.shareText.trim() === "" && form.tried) {
      saysNodes.push(h("p", { class: "b-error" }, "Enter a share."));
    } else if (shareParsed && !shareParsed.ok) {
      saysNodes.push(h("p", { class: "b-error" }, shareParsed.message));
    } else if (form.refusal) {
      const limit = form.refusal.limit;
      saysNodes.push(
        h(
          "p",
          { class: "b-error" },
          form.refusal.message,
          limit
            ? [
                " ",
                h(
                  "button",
                  {
                    type: "button",
                    class: "b-link b-strong",
                    onclick: () => {
                      form.shareText = String(limit.share);
                      scheduleAddPreview(true);
                    },
                  },
                  `Use ${pct(limit.share)}`,
                ),
              ]
            : null,
        ),
      );
    } else if (form.effect) {
      const ch = form.effect.changes?.[0];
      const leftText = ch?.left ? `${pct(ch.left.share)} left in ${ch.left.budget.name}.` : null;
      const lines = renderEffectLines({ h, division: displayDivision, effect: form.effect, primaryTargetKey: form.effect.budget ? `budget:${form.effect.budget}` : null });
      saysNodes.push(h("p", null, lines, leftText));

      for (const offer of form.effect.offers ?? []) {
        const poolName = poolNameById(displayDivision, offer.pool);
        saysNodes.push(
          h(
            "p",
            { class: "b-info" },
            `To keep open on ${poolName}: `,
            h(
              "button",
              {
                type: "button",
                class: "b-link b-strong",
                onclick: () => {
                  form.exceptions = [...form.exceptions.filter((ex) => ex.pool !== offer.pool), { pool: offer.pool, share: offer.share }];
                  scheduleAddPreview(true);
                },
              },
              `${pct(offer.share)} on ${poolName}`,
            ),
          ),
        );
      }
      for (const ex of form.exceptions) {
        const poolName = poolNameById(displayDivision, ex.pool);
        saysNodes.push(
          h(
            "p",
            { class: "b-info" },
            `${pct(ex.share)} on ${poolName}. `,
            h(
              "button",
              {
                type: "button",
                class: "b-link b-strong",
                onclick: () => {
                  form.exceptions = form.exceptions.filter((item) => item.pool !== ex.pool);
                  scheduleAddPreview(true);
                },
              },
              "Same as everywhere",
            ),
          ),
        );
      }
    } else if (form.previewing) {
      saysNodes.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking…"));
    }

    if (form.savingStage === "checking") {
      saysNodes.push(h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking whether the budget was added…"));
    } else if (form.error) {
      saysNodes.push(h("p", { class: "b-error", role: "alert" }, form.error));
    }

    return h(
      "form",
      {
        class: "b-place",
        "aria-label": "Add a budget",
        novalidate: true,
        onkeydown: (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            closeAddForm();
          }
        },
        onsubmit: (e) => {
          e.preventDefault();
          void submitAddForm();
        },
      },
      h(
        "div",
        { class: "b-place-grid" },
        h(
          "div",
          { class: "b-fields" },
          h(
            "div",
            { class: "b-f" },
            h("label", { for: "af-name" }, "Name"),
            h("input", {
              id: "af-name",
              "data-focus": "af-name",
              class: "b-input",
              value: form.name,
              maxlength: "100",
              "aria-invalid": form.tried && !form.name.trim() ? "true" : null,
              oninput: (e) => {
                form.name = e.currentTarget.value;
                scheduleAddPreview(false);
              },
            }),
            form.tried && !form.name.trim() ? h("span", { class: "b-error b-line", role: "alert" }, createIcon(doc, "circle-alert"), "Name missing") : null,
          ),
          !form.first && !form.owner
            ? h(
                "div",
                { class: "b-f" },
                h("label", { for: "af-in" }, "Part of"),
                h(
                  "select",
                  {
                    id: "af-in",
                    "data-focus": "af-in",
                    class: "b-input",
                    value: form.product ?? "",
                    onchange: (e) => {
                      form.product = e.currentTarget.value || null;
                      scheduleAddPreview(true);
                    },
                  },
                  h("option", { value: "" }, "None"),
                  products.map((prod) => h("option", { value: prod.id }, prod.name)),
                ),
              )
            : null,
          h(
            "div",
            { class: "b-f" },
            h("label", { for: "af-share" }, "Share"),
            h(
              "div",
              { class: "b-share-line" },
              h(
                "span",
                { class: "b-field" },
                h("input", {
                  id: "af-share",
                  "data-focus": "af-share",
                  type: "text",
                  inputmode: "decimal",
                  autocomplete: "off",
                  value: form.shareText,
                  "aria-describedby": "af-says",
                  "aria-invalid": shareInvalid ? "true" : null,
                  oninput: (e) => {
                    form.shareText = e.currentTarget.value;
                    scheduleAddPreview(false);
                  },
                }),
                h("span", null, "%"),
              ),
              h("span", { class: "b-dim" }, "of every provider’s week"),
            ),
            renderStrip({ h, division: displayDivision, freshBudgetId: form.effect?.budget ?? null }),
            h("div", { id: "af-says", role: "status", "aria-live": "polite", class: "b-says" }, saysNodes),
          ),
          form.first
            ? h(
                "div",
                { class: "b-f" },
                h("label", { for: "af-res" }, "Reserve"),
                h(
                  "div",
                  { class: "b-share-line" },
                  h(
                    "span",
                    { class: "b-field" },
                    h("input", {
                      id: "af-res",
                      "data-focus": "af-res",
                      type: "text",
                      inputmode: "decimal",
                      autocomplete: "off",
                      value: form.reserveText,
                      oninput: (e) => {
                        form.reserveText = e.currentTarget.value;
                        scheduleAddPreview(false);
                      },
                    }),
                    h("span", null, "%"),
                  ),
                  h("span", { class: "b-dim" }, "of every provider’s week"),
                ),
              )
            : null,
        ),
        renderCovers({
          doc,
          h,
          overview,
          value: form.covers,
          onChange: (next) => {
            form.covers = next;
            scheduleAddPreview(true);
          },
          epic: isEpic,
          wrong: coversWrong,
          query: form.query,
          onQueryChange: (q) => {
            form.query = q;
            render();
          },
          idPrefix: "add-cov",
        }),
      ),
      h(
        "footer",
        { class: "b-acts" },
        h(
          "button",
          { type: "submit", class: "b-btn b-primary", disabled: Boolean(form.savingStage) || form.previewing },
          form.savingStage ? createIcon(doc, "loader-circle", "spin") : null,
          form.savingStage === "checking" ? "Checking…" : form.savingStage === "saving" ? "Adding…" : form.pendingChangeId && form.error ? "Try again" : "Add budget",
        ),
        btn({ kind: "b-ghost", text: "Cancel", disabled: Boolean(form.savingStage), onclick: closeAddForm }),
      ),
    );
  }

  // ---- Course & Budget Detail ------------------------------------------------------------------------

  function renderCourse(budget, division) {
    const pools = division.pools ?? [];
    const estimate = budget.estimate;
    const entries = pools.map((pool) => {
      const bp = budget.pools.find((x) => x.pool === pool.id);
      const estPool = estimate?.pools.find((ep) => ep.pool === pool.id) ?? null;
      return { pool, bp, slice: bp?.own, estPool };
    });

    const maxScale = Math.max(
      1,
      ...entries.map(({ slice, estPool }) => {
        if (!slice) return 1;
        const heading = estPool ? Math.max(slice.used + estPool["still-needs"], estPool.estimated) : slice.forecast ?? slice.used;
        return Math.max(slice.share, slice.used, Math.min(heading, Math.max(slice.share * 1.5, slice.used)));
      }),
    ) * 1.02;
    const widthOf = (n) => `${Math.min(100, (100 * Math.max(0, n)) / maxScale)}%`;
    const budgetNameById = (id) => division.budgets.find((b) => b.id === id)?.name ?? id;

    const nodes = [];
    if (estimate) {
      const tasksText = estimate.tasks !== null ? `${estimate["finished-tasks"]} of ${estimate.tasks} tasks done` : null;
      const offer = estimate["offers-share"];
      if (tasksText || offer !== null) {
        nodes.push(
          h(
            "p",
            { class: "b-inline" },
            tasksText ? h("span", null, tasksText) : null,
            offer !== null
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "b-link b-strong",
                    disabled: mutationsDisabled(),
                    onclick: () => startTypingShare({ kind: "budget", budget: budget.id }, "row", null, String(offer)),
                  },
                  `Raise to ${pct(offer)}`,
                )
              : null,
          ),
        );
      }
    }

    for (const { pool, slice, estPool } of entries) {
      if (!slice) continue;
      const nowSummary = (() => {
        if (estPool) {
          const base = slice.used > 0 ? `Needs ${pct(estPool.needs)}` : `Estimate ${pct(estPool.estimated)}`;
          return slice.used > 0 && estPool.estimated !== estPool.needs ? `${base}, estimate ${pct(estPool.estimated)}` : base;
        }
        if (slice.forecast === null) return null;
        if (slice["runs-out-at"]) return `Runs out ${formatShortTime(slice["runs-out-at"])}`;
        if (slice.state === "closed") return null;
        if (slice.leaves !== null && slice.leaves > 0) return `Leaves ${pct(Math.round(slice.leaves))}`;
        return null;
      })();

      const loanParts = [];
      if (slice.loan) {
        if (slice.loan.borrowed > 0) {
          if (slice.loan.from?.length > 0) {
            const fromText = andList(slice.loan.from.map((f) => `${budgetNameById(f.budget)} ${pct(f.lent)}`));
            loanParts.push(`Borrowed ${pct(slice.loan.borrowed)}: ${fromText}`);
          } else {
            loanParts.push(`Borrowed ${pct(slice.loan.borrowed)}`);
          }
        }
        if (slice.loan["open-now"] > 0 || slice.loan["by-the-reset"] > 0) {
          const resetDay = pool["resets-at"] ? formatShortDay(pool["resets-at"]) : "reset";
          loanParts.push(`${pct(slice.loan["open-now"])} open now, about ${pct(slice.loan["by-the-reset"])} by ${resetDay}`);
        }
      }
      if (slice.lent > 0) loanParts.push(`Lent ${pct(slice.lent)}`);
      if (slice["back-from-reserve"] > 0 && slice["runs-out-at"]) {
        loanParts.push(`Reserve covers ${pct(slice["back-from-reserve"])}`);
      }

      const workParts = estPool?.used?.length ? estPool.used : null;
      const forecastExtra = estPool ? estPool["still-needs"] : slice.forecast !== null && slice.forecast > slice.used ? Math.min(slice.forecast, maxScale) - slice.used : 0;

      nodes.push(
        h(
          "div",
          { class: "b-est" },
          h(
            "div",
            { class: "b-est-top" },
            createProviderMark(doc, pool.provider, 16),
            h("b", null, pool.name),
            h("span", { class: "b-num" }, `${round1(slice.used)} of ${pct(slice.share)}`),
            nowSummary ? h("span", { class: "b-dim" }, nowSummary) : null,
            slice.state === "closed" || slice.state === "narrowed" ? renderSliceStatus(slice) : null,
          ),
          h(
            "div",
            {
              class: "b-est-bar",
              role: "img",
              "aria-label": `${pool.name}: ${spokenSlice(slice)}`,
              title: slice.line !== null ? `Even pace ${pct(slice.line)}` : null,
            },
            h("i", { class: "b-est-track", style: `inline-size:${widthOf(slice.share)}` }),
            workParts
              ? workParts.map((part, idx) => h("i", { class: `b-p${Math.min(idx + 1, 3)}`, style: `inline-size:${widthOf(part.used)}`, title: `${workTypeLabel(part["work-type"])} ${pct(part.used)}` }))
              : h("i", { class: "b-p1", style: `inline-size:${widthOf(slice.used)}` }),
            forecastExtra > 0 ? h("i", { class: "b-p4", style: `inline-size:${widthOf(forecastExtra)}` }) : null,
            slice.line !== null ? h("b", { style: `inset-inline-start:max(1px, ${widthOf(slice.line)})` }) : null,
            h("s", { style: `inset-inline-start:${widthOf(slice.share)}` }),
          ),
          workParts
            ? h(
                "ul",
                { class: "b-key" },
                workParts.map((part, idx) => h("li", null, h("i", { class: `b-p${Math.min(idx + 1, 3)}` }), `${workTypeLabel(part["work-type"])} `, h("b", null, pct(part.used)))),
                estPool["still-needs"] > 0 ? h("li", null, h("i", { class: "b-p4" }), "Still needed ", h("b", null, pct(estPool["still-needs"]))) : null,
              )
            : null,
          loanParts.length > 0 ? h("p", { class: "b-loan" }, loanParts.map((text) => h("span", null, text))) : null,
        ),
      );
    }
    return h("div", { class: "b-course" }, nodes);
  }

  function renderLendsSwitch(budget) {
    const busy = state.pendingAction?.key === `lends-${budget.id}`;
    return h(
      "button",
      {
        type: "button",
        class: "b-switch",
        role: "switch",
        "data-focus": `lends-${budget.id}`,
        "aria-checked": String(Boolean(budget.lends)),
        disabled: mutationsDisabled() || busy,
        onclick: () => {
          const next = !budget.lends;
          void runAction({
            key: `lends-${budget.id}`,
            action: "lending.save",
            payload: { budget: budget.id, lends: next },
            summary: `${budget.name}: ${next ? "lends unused share" : "keeps its share"}`,
          });
        },
      },
      h("i"),
      "Lends unused share",
    );
  }

  function renderDetail(budget, division) {
    const overview = state.overview;
    const editing = state.editForm?.budgetId === budget.id ? state.editForm : null;
    if (editing) {
      const isEpic = Boolean(budget.product || budget.id.includes("/"));
      const coversWrong = editing.tried && !isEpic && editing.covers.length === 0;
      return h(
        "form",
        {
          class: "b-detail",
          "aria-label": `Edit ${budget.name}`,
          novalidate: true,
          onkeydown: (e) => {
            if (e.key === "Escape") {
              state.editForm = null;
              pendingFocusKey = `edit-btn-${budget.id}`;
              render();
            }
          },
          onsubmit: (e) => {
            e.preventDefault();
            void submitEditForm();
          },
        },
        h(
          "div",
          { class: "b-place-grid" },
          h(
            "div",
            { class: "b-fields" },
            h(
              "div",
              { class: "b-f" },
              h("label", { for: `ef-${budget.id}` }, "Name"),
              h("input", {
                id: `ef-${budget.id}`,
                "data-focus": `ef-name-${budget.id}`,
                class: "b-input",
                value: editing.name,
                maxlength: "100",
                "aria-invalid": editing.tried && !editing.name.trim() ? "true" : null,
                oninput: (e) => {
                  editing.name = e.currentTarget.value;
                },
              }),
              editing.tried && !editing.name.trim() ? h("span", { class: "b-error b-line", role: "alert" }, createIcon(doc, "circle-alert"), "Name missing") : null,
            ),
            editing.savingStage === "checking" ? h("p", { class: "b-dim b-line" }, createIcon(doc, "loader-circle", "spin"), "Checking whether changes were saved…") : null,
            editing.error ? h("p", { class: "b-error", role: "alert" }, editing.error) : null,
          ),
          renderCovers({
            doc,
            h,
            overview,
            value: editing.covers,
            onChange: (next) => {
              editing.covers = next;
              render();
            },
            selfId: budget.id,
            epic: isEpic,
            wrong: coversWrong,
            query: editing.query,
            onQueryChange: (q) => {
              editing.query = q;
              render();
            },
            idPrefix: `edit-${budget.id}`,
          }),
        ),
        h(
          "footer",
          { class: "b-acts" },
          h(
            "button",
            { type: "submit", class: "b-btn b-primary", disabled: Boolean(editing.savingStage) },
            editing.savingStage ? createIcon(doc, "loader-circle", "spin") : null,
            editing.savingStage === "checking" ? "Checking…" : editing.pendingChangeId && editing.error ? "Try again" : "Save",
          ),
          btn({
            kind: "b-ghost",
            text: "Cancel",
            disabled: Boolean(editing.savingStage),
            onclick: () => {
              state.editForm = null;
              pendingFocusKey = `edit-btn-${budget.id}`;
              render();
            },
          }),
          btn({
            kind: "b-ghost b-danger b-end",
            iconName: "trash-2",
            text: "Remove budget",
            disabled: Boolean(editing.savingStage) || mutationsDisabled(),
            onclick: () => {
              state.openedBudgetId = null;
              state.editForm = null;
              void runAction({
                key: `rm-budget-${budget.id}`,
                action: "budget.remove",
                payload: { budget: budget.id },
                summary: (res) => `${budget.name} removed. Its use counts in ${res["counts-in"]?.name ?? "Unassigned"}`,
              });
            },
          }),
        ),
      );
    }

    const parent = budget.product ? division.budgets.find((b) => b.id === budget.product) : null;
    const coversWords = describeCovers(budget.covers, overview);
    const narrowedPools = division.pools.filter((p) => budget.pools.find((bp) => bp.pool === p.id)?.own?.state === "narrowed");
    const hasEpics = division.budgets.some((b) => b.product === budget.id);
    const held = (overview["held-threads"] ?? []).filter((t) => t.budget === budget.id);

    return h(
      "div",
      { class: "b-detail" },
      h(
        "div",
        { class: "b-detail-top" },
        h("p", { class: "b-dim" }, parent ? `In ${parent.name}. ` : null, coversWords ? `Covers ${coversWords}` : null),
        h(
          "div",
          { class: "b-acts" },
          renderLendsSwitch(budget),
          btn({
            iconName: "pencil",
            text: "Edit budget",
            focusId: `edit-btn-${budget.id}`,
            disabled: mutationsDisabled(),
            onclick: () => openEditForm(budget),
          }),
        ),
      ),
      narrowedPools.length > 0
        ? h("p", { class: "b-line b-warning" }, createIcon(doc, "gauge"), h("span", null, `${andList(narrowedPools.map((p) => p.name))}: furthest ahead of its line, automation one at a time`))
        : null,
      !hasEpics ? renderCourse(budget, division) : null,
      held.length > 0 ? h("div", null, h("h3", null, "Held"), renderHeldList(held)) : null,
    );
  }

  function renderProjectRow(ws, project, firstRun) {
    const key = `project:${ws.id}/${project.id}`;
    if (state.addForm?.key === key) {
      return h("li", { class: "b-adding" }, renderAddBudget());
    }
    const pools = state.overview.division.pools;
    const usedOn = (poolId) => project.used.find((u) => u.pool === poolId)?.used ?? 0;
    return h(
      "li",
      null,
      h("span", { class: "b-grow" }, h("b", null, project.name), h("span", { class: "b-dim" }, `on ${ws.name}`)),
      h(
        "span",
        { class: "b-uses" },
        pools.map((pool) => h("span", null, createProviderMark(doc, pool.provider, 14), usedOn(pool.id) > 0 ? pct(usedOn(pool.id)) : "–")),
      ),
      btn({
        text: "Add budget",
        disabled: mutationsDisabled(),
        ariaLabel: `Add a budget for ${project.name}`,
        focusId: `add-proj-${ws.id}-${project.id}`,
        onclick: () =>
          openAddForm({
            key,
            name: project.name,
            covers: [{ kind: "project", workspace: ws.id, project: project.id }],
            first: firstRun,
          }),
      }),
    );
  }

  function renderLoose(unassignedBudget) {
    const workspaces = state.overview?.workspaces ?? [];
    const looseProjects = [];
    for (const ws of workspaces) {
      if (ws["covered-by"]) continue;
      for (const proj of ws.projects ?? []) {
        if (!proj["covered-by"]) looseProjects.push({ ws, proj });
      }
    }
    return [
      h("div", { class: "b-detail b-loose" }, h("div", { class: "b-detail-top" }, h("span"), renderLendsSwitch(unassignedBudget))),
      looseProjects.length > 0
        ? h("ul", { class: "b-list b-projects b-nest" }, looseProjects.map(({ ws, proj }) => renderProjectRow(ws, proj, false)))
        : h("p", { class: "b-empty b-nest" }, "No uncovered projects"),
    ];
  }

  // ---- Budgets table / mobile cards ------------------------------------------------------------------

  function renderBudgetCell({ budget, pool, bp, slice, baseDivision, editable, wholeRow = false }) {
    const target = { kind: "budget", budget: budget.id };
    const key = targetKey(target);
    const isTyping = state.draft?.typing?.at === "row" && state.draft.typing.key === key && state.draft.typing.poolId === pool.id;
    const rowShare = budget.share;
    const cellShare = wholeRow ? bp.share : slice.share;
    const cellUsed = wholeRow ? bp.used : slice.used;
    const differs = editable && bp.differs;
    const showOf = cellShare !== rowShare || isTyping;

    const numberLine = h("span", { class: "b-num" }, pct(cellUsed), showOf ? h("span", { class: "b-dim" }, ` of ${isTyping ? "" : pct(cellShare)}`) : null);
    const mini = renderMini({
      used: cellUsed,
      share: cellShare,
      forecast: wholeRow ? bp.forecast : slice.forecast,
      line: wholeRow ? null : slice.line,
      borrowed: wholeRow ? 0 : slice.loan?.borrowed ?? 0,
    });
    const status = wholeRow ? null : renderSliceStatus(slice);
    const differsTag = differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null;

    if (isTyping) {
      return h(
        "div",
        { class: "b-cell b-still b-typing" },
        h(
          "span",
          { class: "b-inline" },
          numberLine,
          renderShareControl({
            h,
            focusId: `cell-share-${key}-${pool.id}`,
            name: budget.name,
            label: `${budget.name}’s share of ${pool.name}, in percent`,
            value: cellShare,
            text: state.draft.entries.get(key)?.text,
            typing: true,
            bad: state.draft.parseErrors.has(key) || (state.draft.refusal?.limit?.target && targetKey(state.draft.refusal.limit.target) === key),
            onText: (t) => setDraftEntry(target, t, pool.id),
            onSave: () => void saveDraft(),
            onCancel: clearDraft,
          }),
        ),
        mini,
        status,
        differsTag,
      );
    }

    if (!editable) {
      return h("div", { class: "b-cell b-still" }, numberLine, mini, status, differsTag);
    }

    return h(
      "button",
      {
        type: "button",
        class: "b-cell",
        disabled: mutationsDisabled(),
        "data-focus": `cell-${key}-${pool.id}`,
        "aria-label": `${budget.name} on ${pool.name}: ${spokenSlice(slice)}. Change for ${pool.name} only`,
        onclick: () => startTypingShare(target, "row", pool.id),
      },
      numberLine,
      mini,
      status,
      differsTag,
      createIcon(doc, "pencil", "b-pen"),
    );
  }

  function renderRows({ baseDivision, displayDivision }) {
    const pools = displayDivision.pools ?? [];
    const cols = pools.length + 2;
    const heldCount = (id) => (state.loading || isUnreachable() ? 0 : (state.overview["held-threads"] ?? []).filter((t) => t.budget === id).length);
    const out = [];

    const emitRow = ({ id, name, target = null, sub = false, dim = false, title = null, shareValue = null, twist = false, keeps = false, count = 0, renderCell, detailNode = null }) => {
      const key = target ? targetKey(target) : null;
      const typing = key && state.draft?.typing?.at === "row" && state.draft.typing.key === key ? state.draft.typing : null;
      const open = twist && state.openedBudgetId === id;

      const labelNode = twist
        ? h(
            "button",
            {
              type: "button",
              class: "b-name b-twist",
              "data-focus": `twist-${id}`,
              "aria-expanded": String(open),
              onclick: () => {
                state.openedBudgetId = open ? null : id;
                state.editForm = null;
                render();
              },
            },
            createIcon(doc, open ? "chevron-down" : "chevron-right"),
            name,
          )
        : h("span", { class: "b-plain", title }, name);

      const shareNode =
        shareValue === null
          ? null
          : state.loading
            ? h("i", { class: "b-skel", style: "inline-size:36px" })
            : target
              ? renderShareControl({
                  h,
                  focusId: `row-share-${key}`,
                  name,
                  value: shareValue,
                  text: state.draft?.entries.get(key)?.text,
                  typing: Boolean(typing && typing.poolId === null),
                  disabled: mutationsDisabled(),
                  bad: Boolean(state.draft?.parseErrors.has(key) || (state.draft?.refusal?.limit?.target && targetKey(state.draft.refusal.limit.target) === key)),
                  onType: () => startTypingShare(target, "row", null),
                  onText: (t) => setDraftEntry(target, t, null),
                  onSave: () => void saveDraft(),
                  onCancel: clearDraft,
                })
              : h("span", { class: "d-num d-still" }, pct(shareValue));

      const saysNode = typing
        ? renderSays({
            baseDivision,
            target,
            hint: typing.poolId
              ? `${poolNameById(baseDivision, typing.poolId)} only. Elsewhere ${
                  target.kind === "reserve"
                    ? pct(baseDivision.reserve.share)
                    : pct(baseDivision.budgets.find((b) => b.id === target.budget)?.share ?? 0)
                }`
              : null,
          })
        : null;

      const cls = `${sub ? "b-sub-row" : ""}${dim ? " b-dim" : ""}`.trim();

      if (state.narrow) {
        out.push(
          h(
            "li",
            { id: `row-${id}`, class: `c-row ${cls}`.trim() },
            h(
              "div",
              { class: "c-top" },
              labelNode,
              keeps ? h("span", { class: "b-tag" }, "Keeps") : null,
              count > 0 ? h("span", { class: "b-count" }, `${count} held`) : null,
              h("span", { class: "b-end" }, shareNode),
            ),
            typing && !typing.poolId ? saysNode : null,
            h(
              "div",
              { class: "c-uses" },
              pools.map((pool) => [
                h("div", { class: "c-use" }, createProviderMark(doc, pool.provider, 14), renderCell(pool)),
                typing?.poolId === pool.id ? saysNode : null,
              ]),
            ),
            detailNode,
          ),
        );
      } else {
        out.push(
          h(
            "tr",
            { id: `row-${id}`, class: open || typing ? "b-opened" : null },
            h(
              "th",
              { scope: "row", class: cls || null },
              labelNode,
              keeps ? h("span", { class: "b-tag" }, "Keeps") : null,
              count > 0 ? h("span", { class: "b-count" }, `${count} held`) : null,
            ),
            h("td", { class: "b-share-cell" }, shareNode),
            pools.map((pool) => h("td", null, renderCell(pool))),
          ),
        );
        if (saysNode) out.push(h("tr", { class: "b-under" }, h("td", { colspan: String(cols) }, saysNode)));
        if (detailNode) out.push(h("tr", { class: "b-under" }, h("td", { colspan: String(cols) }, detailNode)));
      }
    };

    const budgets = displayDivision.budgets;
    for (const b of budgets) {
      if (b.id === "unassigned" || b.product !== null) continue;
      const epics = budgets.filter((e) => e.product === b.id);
      const hasEpics = epics.length > 0;
      emitRow({
        id: b.id,
        name: b.name,
        target: { kind: "budget", budget: b.id },
        shareValue: b.share,
        twist: true,
        keeps: !b.lends,
        count: hasEpics ? 0 : heldCount(b.id),
        renderCell: (pool) => {
          const bp = b.pools.find((x) => x.pool === pool.id);
          return bp ? renderBudgetCell({ budget: b, pool, bp, slice: bp.own, baseDivision, editable: true, wholeRow: hasEpics }) : null;
        },
        detailNode: state.openedBudgetId === b.id ? renderDetail(b, displayDivision) : null,
      });

      for (const epic of epics) {
        emitRow({
          id: epic.id,
          name: epic.name,
          target: { kind: "budget", budget: epic.id },
          sub: true,
          shareValue: epic.share,
          twist: true,
          keeps: !epic.lends,
          count: heldCount(epic.id),
          renderCell: (pool) => {
            const bp = epic.pools.find((x) => x.pool === pool.id);
            return bp ? renderBudgetCell({ budget: epic, pool, bp, slice: bp.own, baseDivision, editable: true }) : null;
          },
          detailNode: state.openedBudgetId === epic.id ? renderDetail(epic, displayDivision) : null,
        });
      }

      if (hasEpics) {
        emitRow({
          id: `${b.id}-rest`,
          name: "Everything else",
          sub: true,
          dim: true,
          shareValue: b["share-beside-epics"],
          count: heldCount(b.id),
          renderCell: (pool) => {
            const bp = b.pools.find((x) => x.pool === pool.id);
            return bp
              ? renderBudgetCell({
                  budget: { ...b, share: b["share-beside-epics"] },
                  pool,
                  bp: { ...bp, share: bp.own.share, differs: false },
                  slice: bp.own,
                  baseDivision,
                  editable: false,
                })
              : null;
          },
        });
      }
    }

    const unassigned = budgets.find((b) => b.id === "unassigned");
    if (unassigned) {
      emitRow({
        id: "unassigned",
        name: unassigned.name,
        shareValue: unassigned.share,
        twist: true,
        keeps: !unassigned.lends,
        count: heldCount("unassigned"),
        renderCell: (pool) => {
          const bp = unassigned.pools.find((x) => x.pool === pool.id);
          return bp ? renderBudgetCell({ budget: unassigned, pool, bp, slice: bp.own, baseDivision, editable: false }) : null;
        },
        detailNode: state.openedBudgetId === "unassigned" ? renderLoose(unassigned) : null,
      });
    }

    // Reserve row
    const reserveTarget = { kind: "reserve" };
    emitRow({
      id: "reserve",
      name: "Reserve",
      title: "For overrides",
      target: reserveTarget,
      shareValue: displayDivision.reserve.share,
      renderCell: (pool) => {
        const rp = displayDivision.reserve.pools.find((x) => x.pool === pool.id);
        const typingHere = state.draft?.typing?.at === "row" && state.draft.typing.key === "reserve" && state.draft.typing.poolId === pool.id;
        if (!rp) return null;
        if (typingHere) {
          return h(
            "div",
            { class: "b-cell b-still b-typing" },
            renderShareControl({
              h,
              focusId: `cell-share-reserve-${pool.id}`,
              name: "Reserve",
              label: `Reserve on ${pool.name}, in percent`,
              value: rp.share,
              text: state.draft.entries.get("reserve")?.text,
              typing: true,
              bad: state.draft.parseErrors.has("reserve") || state.draft.refusal?.limit?.target?.kind === "reserve",
              onText: (t) => setDraftEntry(reserveTarget, t, pool.id),
              onSave: () => void saveDraft(),
              onCancel: clearDraft,
            }),
            rp.differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null,
          );
        }
        return h(
          "button",
          {
            type: "button",
            class: "b-cell",
            disabled: mutationsDisabled(),
            "data-focus": `cell-reserve-${pool.id}`,
            "aria-label": `Reserve on ${pool.name}: ${rp.left !== null ? `${pct(rp.left)} left` : pct(rp.share)}. Change for ${pool.name} only`,
            onclick: () => startTypingShare(reserveTarget, "row", pool.id),
          },
          h("span", { class: "b-num" }, rp.left !== null ? [pct(rp.left), " ", h("span", { class: "b-dim" }, "left")] : pct(rp.share)),
          rp.differs ? h("span", { class: "b-state b-info" }, createIcon(doc, "unlink"), "Differs here") : null,
          createIcon(doc, "pencil", "b-pen"),
        );
      },
    });

    // Used elsewhere / before measuring / not divided
    const hasOutsideRow =
      !state.narrow ||
      pools.some((p) => (p.outside ?? 0) > 0 || (p["before-measuring"] ?? 0) > 0 || (p["not-divided"] ?? 0) > 0);
    if (hasOutsideRow) {
      emitRow({
        id: "outside",
        name: "Used elsewhere",
        dim: true,
        title: "Outside your environments",
        renderCell: (pool) =>
          h(
            "div",
            { class: "b-cell b-still" },
            h(
              "span",
              { class: "b-num b-dim" },
              state.narrow ? [createProviderMark(doc, pool.provider, 14), " "] : null,
              pool.outside === null ? "Not known yet" : pct(pool.outside),
            ),
            pool["before-measuring"] > 0 ? h("span", { class: "b-sub" }, `Before measuring ${pct(pool["before-measuring"])}`) : null,
            pool["not-divided"] > 0 ? h("span", { class: "b-sub" }, `Not divided yet ${pct(pool["not-divided"])}`) : null,
          ),
      });
    }

    return out;
  }

  // ---- Limits by type of work ------------------------------------------------------------------------

  function renderLimits(division) {
    const overview = state.overview;
    const pools = division.pools ?? [];
    const caps = division.caps ?? [];
    const cols = pools.length + 2;
    const capEdit = state.capEdit;
    const heldByType = (slug) => (isUnreachable() ? 0 : (overview["held-threads"] ?? []).filter((t) => t["work-type"] === slug).length);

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
      const mini = renderMini({ used: cp.used, share: cp.share, forecast: null, line: null, borrowed: 0 });
      const status =
        cp.state === "closed"
          ? isUnreachable()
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

  // ---- Lower sections --------------------------------------------------------------------------------

  function renderSection({ id, title, action = null, children }) {
    return h(
      "section",
      { class: "b-section", id, "aria-labelledby": `${id}-t` },
      h("header", null, h("h2", { id: `${id}-t` }, title), action),
      children,
    );
  }

  function renderHeldList(heldThreads) {
    return h(
      "ul",
      { class: "b-list" },
      heldThreads.map((item) => {
        const needsPerson = item.state === "needs-person";
        const why = needsPerson ? "Waiting for a person to continue" : item.reasons.map((r) => r.text).join(" · ");
        return h(
          "li",
          null,
          h(
            "button",
            {
              type: "button",
              class: "b-line-btn",
              "data-focus": `held-${item.thread.workspace}-${item.thread.thread}`,
              onclick: () => host.openThread?.({ environmentId: item.thread.workspace, threadId: item.thread.thread }),
            },
            createProviderMark(doc, item.pool.provider, 16),
            h("span", { class: "b-grow" }, h("b", null, item.title || item.thread.thread), h("span", { class: "b-dim" }, why)),
            item.need ? h("span", { class: "b-needs" }, `Needs ${round1(item.need.low)}–${pct(item.need.high)}`) : null,
            needsPerson
              ? h("span", { class: "b-state b-warning" }, createIcon(doc, "hand"), "Needs a person")
              : item.reopens
                ? h("span", { class: "b-state b-warning" }, createIcon(doc, "lock"), `Until ${formatReopens(item.reopens)}`)
                : null,
            createIcon(doc, "chevron-right", "b-dim"),
          ),
        );
      }),
    );
  }

  function renderHeldNow() {
    const held = state.overview["held-threads"] ?? [];
    if (held.length === 0 || isUnreachable()) return null;
    return renderSection({ id: "held", title: `Held threads, ${held.length}`, children: renderHeldList(held) });
  }

  function renderReady() {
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

    return renderSection({
      id: "ready",
      title: "Ready work",
      action: btn({
        iconName: "plus",
        text: "Add work",
        focusId: "add-ready-btn",
        disabled: mutationsDisabled() || candidates.length === 0,
        onclick: () => {
          state.readyForm = { choiceKey: candidates[0]?.key ?? "", savingStage: null, pendingChangeId: null, error: null };
          pendingFocusKey = "ready-select";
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
                    render();
                  }
                },
                onsubmit: (e) => {
                  e.preventDefault();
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
              h("button", { type: "submit", class: "b-btn b-primary", disabled: !readyForm.choiceKey }, "Add"),
              btn({ kind: "b-ghost", text: "Cancel", onclick: () => { state.readyForm = null; render(); } }),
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

  function renderResets() {
    const resets = state.overview.resets ?? [];
    const division = state.overview.division;
    return renderSection({
      id: "resets",
      title: "Resets to claim",
      children:
        resets.length > 0
          ? h(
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
            )
          : h("p", { class: "b-empty" }, "None"),
    });
  }

  function renderOverrides() {
    const overrides = state.overview.overrides ?? [];
    return renderSection({
      id: "overrides",
      title: "Overrides this week",
      children:
        overrides.length > 0
          ? h(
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
            )
          : h("p", { class: "b-empty" }, "None"),
    });
  }

  function renderPeople() {
    const operators = state.overview.operators ?? [];
    const pools = state.overview.division.pools ?? [];
    return renderSection({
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

  function renderAgentState(agent, ws, firstRun) {
    const lead = [createProviderMark(doc, agent.provider, 14), h("span", null, agent.name)];
    if (agent.state === "not-asking") {
      const turns = agent["turns-without-asking"];
      const since = agent.since ? ` since ${formatShortTime(agent.since)}` : "";
      return h(
        "li",
        null,
        lead,
        h("span", { class: "b-state b-warning" }, createIcon(doc, "triangle-alert"), `${turns} ${turns === 1 ? "turn" : "turns"}${since} without asking`),
        h(
          "div",
          { class: "b-todo" },
          `Run again on ${ws.name}:`,
          renderCopy(state.overview["join-command"], `agent-${ws.id}-${agent["provider-instance"]}`),
          agent.provider === "codex" ? h("span", null, "In Codex, approve the hook with /hooks if prompted.") : null,
        ),
      );
    }
    if (agent.state === "waiting") {
      return h("li", null, lead, h("span", { class: "b-state b-muted" }, createIcon(doc, "clock"), "No message yet"));
    }
    return h("li", null, lead, h("span", { class: "b-state b-success" }, createIcon(doc, "circle-check"), firstRun ? "Asks before each turn" : "Held to budgets"));
  }

  function renderEnvironments(firstRun = false) {
    const workspaces = state.overview.workspaces ?? [];
    const unjoined = state.overview.unjoined ?? [];
    const pools = state.overview.division.pools ?? [];
    return renderSection({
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
                        ? h("ul", { class: "b-agents", "aria-label": `Coding agents on ${ws.name}` }, ws["coding-agents"].map((a) => renderAgentState(a, ws, firstRun)))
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

  function renderModels() {
    const models = state.overview.models ?? [];
    if (models.length === 0) return null;
    return renderSection({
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

  function renderOtherWindows(division) {
    const windows = division["other-windows"] ?? [];
    if (windows.length === 0) return null;
    return renderSection({
      id: "other-windows",
      title: "Other limits",
      children: h(
        "ul",
        { class: "b-list" },
        windows.map((w) =>
          h(
            "li",
            null,
            h("span", { class: "b-grow" }, h("b", null, w.name), w["resets-at"] ? h("span", { class: "b-dim" }, `Resets ${formatLongTime(w["resets-at"])}`) : null),
            h("span", { class: "b-num" }, w.used === null ? "No reading" : `${pct(w.used)} used`),
          ),
        ),
      ),
    });
  }

  // ---- First run view --------------------------------------------------------------------------------

  function renderFirstRun() {
    const overview = state.overview;
    const division = overview.division;
    const pools = division.pools ?? [];
    const workspaces = overview.workspaces ?? [];
    const joined = workspaces.length > 0;
    const hasBefore = pools.some((p) => p["before-measuring"] > 0);
    const hasOutside = pools.some((p) => (p.outside ?? 0) > 0) || (overview.unjoined?.length ?? 0) > 0 || workspaces.some((ws) => (ws["without-thread"]?.length ?? 0) > 0);
    const hasNotDivided = pools.some((p) => p["not-divided"] > 0);

    const projectRows = [];
    for (const ws of workspaces) {
      for (const proj of ws.projects ?? []) {
        projectRows.push(renderProjectRow(ws, proj, true));
      }
    }

    const extraLine = (title, sub, valueOf) =>
      h(
        "li",
        null,
        h("span", { class: "b-grow" }, h("b", null, title), sub ? h("span", { class: "b-dim" }, sub) : null),
        h(
          "span",
          { class: "b-uses" },
          pools.map((pool) => {
            const val = valueOf(pool);
            return h("span", null, createProviderMark(doc, pool.provider, 14), val !== null && val > 0 ? pct(val) : "–");
          }),
        ),
        h("span", { class: "b-gap" }),
      );

    return h(
      "div",
      { class: "b-first" },
      h("p", { class: "b-lead" }, "No budgets"),
      joined && state.addForm?.effect
        ? renderDivided({ baseDivision: division, displayDivision: state.addForm.effect.division, freshBudgetId: state.addForm.effect.budget, disableEditing: true })
        : null,
      state.addForm && !state.addForm.key.startsWith("project:") ? renderAddBudget() : null,
      pools.length > 0
        ? h("div", { class: "b-pools", style: `--cols:${Math.max(1, pools.length)}` }, pools.map((p) => renderPoolHead(p, division, true)))
        : null,
      renderOtherWindows(division),
      joined
        ? [
            renderSection({
              id: "sofar",
              title: "This week so far",
              action: btn({
                kind: "b-primary",
                iconName: "plus",
                text: "Add budget",
                focusId: "add-budget-btn",
                disabled: mutationsDisabled() || state.addForm?.key === "new",
                onclick: () => openAddForm({ key: "new", first: true }),
              }),
              children: h(
                "ul",
                { class: "b-list b-projects" },
                projectRows,
                hasBefore ? extraLine("Before measuring", "Before Broam began measuring", (p) => p["before-measuring"]) : null,
                hasOutside
                  ? extraLine("Used elsewhere", "Outside your environments and threads", (p) => {
                      const unjoinedSum = (overview.unjoined ?? []).reduce((n, u) => n + (u.used.find((x) => x.pool === p.id)?.used ?? 0), 0);
                      const terminalSum = workspaces.reduce((n, ws) => n + (ws["without-thread"]?.find((x) => x.pool === p.id)?.used ?? 0), 0);
                      return round1((p.outside ?? 0) + unjoinedSum + terminalSum);
                    })
                  : null,
                hasNotDivided ? extraLine("Not divided yet", "Last few minutes", (p) => p["not-divided"]) : null,
              ),
            }),
            renderEnvironments(true),
          ]
        : renderSection({
            id: "join",
            title: "No environment has joined",
            children: h("div", { class: "b-join" }, h("p", null, "Run in each environment:"), renderCopy(overview["join-command"], "join-cmd")),
          }),
    );
  }

  // ---- Top banners -----------------------------------------------------------------------------------

  function renderBanners() {
    const out = [];
    const overview = state.overview;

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
      const age = overview?.at ? ` Figures from ${formatClockTime(overview.at)} (${formatAge(overview.at)}).` : "";
      out.push(
        h(
          "div",
          { class: "b-alert", role: "status" },
          createIcon(doc, "wifi-off"),
          h("p", null, h("b", null, "Broam can’t be reached. "), "Budgets not applied. Held threads free within 15 seconds.", age),
          btn({ iconName: "refresh-cw", text: "Retry", focusId: "retry-overview-btn", onclick: () => void loadOverview() }),
        ),
      );
    }

    if (state.pendingAction?.stage === "checking") {
      out.push(
        h(
          "div",
          { class: "b-alert b-plan", role: "status" },
          createIcon(doc, "loader-circle", "spin"),
          h("p", null, "Checking whether the last change was saved…"),
        ),
      );
    } else if (state.pendingAction?.stage === "failed") {
      const pending = state.pendingAction;
      out.push(
        h(
          "div",
          { class: "b-alert b-alert-error", role: "alert" },
          createIcon(doc, "circle-alert"),
          h("p", null, pending.error),
          btn({
            kind: "b-primary",
            text: "Try again",
            onclick: () => void runAction({ ...pending, existingChangeId: pending.changeId }),
          }),
          btn({ kind: "b-ghost", text: "Dismiss", onclick: () => { state.pendingAction = null; render(); } }),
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
      const parts = overview["accounts-left-out"].map((entry) => `${entry.accounts} other ${entry.provider.name} ${entry.accounts === 1 ? "account" : "accounts"}`);
      out.push(
        h(
          "div",
          { class: "b-alert b-plan", role: "status" },
          createIcon(doc, "info"),
          h("p", null, h("b", null, "Other accounts not measured. "), `${andList(parts)} used this week and left out of these figures.`),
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

  // ---- Loading skeleton ------------------------------------------------------------------------------

  function renderLoadingSkeleton() {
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
        "section",
        { class: "d-wrap", "aria-busy": "true", "aria-label": "Loading budgets" },
        h("header", null, h("h2", null, "Shares")),
        h("i", { class: "b-skel", style: "block-size:76px" }),
      ),
      h("div", { class: "b-pools", style: "--cols:3" }, skelPools),
      h(
        "div",
        { style: "display:grid;gap:12px;margin-block-start:20px" },
        [0, 1, 2, 3].map(() => h("i", { class: "b-skel", style: "block-size:28px;inline-size:100%" })),
      ),
    ];
  }

  // ---- Main render -----------------------------------------------------------------------------------

  function render() {
    const savedFocus = pendingFocusKey ? { key: pendingFocusKey, byId: false, start: null, end: null } : captureFocus(root);
    pendingFocusKey = null;

    const overview = state.overview;
    const children = [...renderBanners()];

    if (state.loading && !overview) {
      children.push(...renderLoadingSkeleton());
    } else if (overview) {
      const baseDivision = overview.division;
      const displayDivision = state.addForm?.effect?.division ?? state.draft?.effect?.division ?? baseDivision;
      const pools = displayDivision.pools ?? [];
      const firstRun = !overview["limits-set"] && baseDivision.budgets.every((b) => b.id === "unassigned");

      if (firstRun) {
        children.push(renderFirstRun());
      } else {
        const addBtn = btn({
          kind: "b-primary b-end",
          iconName: "plus",
          text: "Add budget",
          focusId: "add-budget-btn",
          disabled: mutationsDisabled() || state.addForm?.key === "new",
          onclick: () => openAddForm({ key: "new", first: false }),
        });

        children.push(
          renderDivided({
            baseDivision,
            displayDivision,
            freshBudgetId: state.addForm?.effect?.budget ?? null,
            action: addBtn,
          }),
        );
        if (state.addForm && !state.addForm.key.startsWith("project:")) {
          children.push(renderAddBudget());
        }

        const timeLabel = formatLongTime(overview.at);
        const ageLabel = isUnreachable() ? `Figures from ${formatClockTime(overview.at)} (${formatAge(overview.at)})` : null;

        if (state.narrow) {
          children.push(
            pools.length > 0
              ? h("div", { class: "b-pools", style: `--cols:${Math.max(1, pools.length)}` }, pools.map((p) => renderPoolHead(p, displayDivision, false)))
              : null,
            renderSection({
              id: "budgets-list",
              title: "Budgets",
              action: h("span", { class: "b-dim" }, ageLabel ?? timeLabel),
              children: h("ul", { class: "c-rows" }, renderRows({ baseDivision, displayDivision })),
            }),
            renderLimits(displayDivision),
          );
        } else {
          children.push(
            h(
              "table",
              { class: "b-table" },
              h("colgroup", null, h("col", { style: "inline-size:21%" }), h("col", { style: "inline-size:88px" }), pools.map(() => h("col"))),
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("td", { class: "b-corner" }, h("span", null, timeLabel), ageLabel ? h("span", { class: "b-dim" }, ageLabel) : null),
                  h("th", { scope: "col", class: "b-share-head" }, "Share"),
                  pools.map((p) => h("th", { scope: "col" }, renderPoolHead(p, displayDivision, false))),
                ),
              ),
              h("tbody", null, renderRows({ baseDivision, displayDivision })),
              renderLimits(displayDivision),
            ),
          );
        }

        children.push(renderOtherWindows(displayDivision));
        children.push(
          h(
            "div",
            { class: "b-more" },
            h("div", null, renderHeldNow(), renderReady()),
            h("div", null, renderResets(), renderOverrides(), renderPeople(), renderEnvironments(false), renderModels()),
          ),
        );
      }
    }

    if (state.toast) {
      const canUndo = !state.toast.isError && isUndoStillValid(state.toast);
      children.push(
        h(
          "div",
          { class: `b-toast${state.toast.isError ? " b-toast-error" : ""}`, role: state.toast.isError ? "alert" : "status" },
          createIcon(doc, state.toast.isError ? "circle-alert" : "circle-check"),
          h("span", null, state.toast.text),
          canUndo
            ? btn({
                iconName: state.toast.busy ? "loader-circle" : "undo-2",
                text: state.toast.busy ? "Undoing…" : "Undo",
                focusId: "toast-undo",
                disabled: state.toast.busy || isUnreachable(),
                onclick: () => void runUndo(),
              })
            : null,
          state.toast.isError
            ? h(
                "button",
                {
                  type: "button",
                  class: "b-btn b-ghost b-square",
                  "aria-label": "Dismiss",
                  onclick: () => {
                    state.toast = null;
                    render();
                  },
                },
                createIcon(doc, "x"),
              )
            : null,
        ),
      );
    }

    shell.replaceChildren(...children.flat().filter(Boolean));
    restoreFocus(root, savedFocus);
  }

  // Observe container width for desktop table vs phone card layout.
  let resizeObserver = null;
  if (win && typeof win.ResizeObserver === "function") {
    resizeObserver = new win.ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width;
      if (!width) return;
      const nextNarrow = width <= NARROW_BREAKPOINT;
      if (nextNarrow !== state.narrow) {
        state.narrow = nextNarrow;
        render();
      }
    });
    resizeObserver.observe(element);
  }

  // Refresh periodically when idle (never interrupting an active form or draft).
  refreshInterval = setInterval(() => {
    if (signal?.aborted) return;
    if (state.draft || state.addForm || state.editForm || state.capEdit || state.promoForm || state.pendingAction) return;
    void loadOverview({ silent: true });
  }, REFRESH_INTERVAL_MS);

  const dispose = () => {
    overviewController?.abort();
    previewController?.abort();
    addPreviewController?.abort();
    capPreviewController?.abort();
    previewTimer = clearTimer(previewTimer);
    addPreviewTimer = clearTimer(addPreviewTimer);
    capPreviewTimer = clearTimer(capPreviewTimer);
    toastTimer = clearTimer(toastTimer);
    copyTimer = clearTimer(copyTimer);
    if (refreshInterval !== null) {
      clearInterval(refreshInterval);
      refreshInterval = null;
    }
    resizeObserver?.disconnect();
    resizeObserver = null;
  };
  signal?.addEventListener("abort", dispose, { once: true });

  render();
  void loadOverview();

  return {
    update: () => {
      if (state.transport) void loadOverview();
    },
    focus: () => {
      if (!focusByKey(root, "add-budget-btn", "open-settings-btn", "retry-overview-btn")) {
        shell.querySelector("button, input, select, [tabindex='0']")?.focus();
      }
    },
    dispose,
  };
}

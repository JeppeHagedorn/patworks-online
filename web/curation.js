// Curation: which samples and ranges are left out of the model. Deciding,
// logging, taking back, following what another tab decided, and the check
// that what is left out is what the log says.

import { nearestIndex, keptRanges } from "./analysis.js";
import { isPressed, released, whenReleased } from "./press.js";
import { curationRecords, hasTest, info, operations, outdated, placeOf, putOperations, refreshBusy, result, splitBusy, state, study } from "./page-state.js";
import { MAX_ID, cleanReason, cleanTime, copiedSize, fullKeyOf, mergeCurationLogs, nextSeq, provenanceText, replayCuration, sameRange, secret, seenExposures, shortTime, signEntry } from "./log-entries.js";
import { ELSEWHERE, combine, commitNow, generations, hasLocks, heldRecord, holdRecord, holdWrites, isElsewhere, putRefusedForSpace, putUnstored, readRecord, saveLogs, unstoredOwn, withStudyLock, writeMerged } from "./records.js";
import { heldBack, testHidden } from "./locked-model.js";
import { curationDrawn, kB, logList, logPage, putCurationDrawn, showStorageWarning, updateBlind } from "./log-views.js";

/** What this module uses of the page; app.js hands it over before it starts. (Only what never changes: see page-state.js.) */
let $, MIN_WINDOW_COLUMNS, ROWS_CHANGING, axisRange, batchShortage, chainOf, compute, curationWaits, displayed, extent, familyAudit, familySeen, hideOutcomes, idList, modelKey, modelText, selectById, splitLogText, update, updateSelection;
export const connectCuration = (page) => ({ $, MIN_WINDOW_COLUMNS, ROWS_CHANGING, axisRange, batchShortage, chainOf, compute, curationWaits, displayed, extent, familyAudit, familySeen, hideOutcomes, idList, modelKey, modelText, selectById, splitLogText, update, updateSelection } = page);

/** The exclusions of the last fit asked for, to know whether the model on screen (or coming) follows the log. */
export let requestedCuration = null;
export const curationKey = (excluded, ranges) => JSON.stringify([excludedIdsOf(excluded ?? []), (ranges ?? []).map((r) => r.join("-")).sort()]);
/** Refit when the exclusions in use differ from those of the model on screen (or the fit under way). */
export function modelFollowsLog() {
  if (!result || holdWrites) return;
  if (curationKey(state.excluded, state.excludedRanges) !== requestedCuration) compute();
}

/** The page's exclusions become the replay of the log (the only way they change). */
export function followLog(where) {
  Object.assign(state, replayCuration(state.curationLog));
  checkInvariant(where);
}

/**
 * The invariant of curation: what the page uses (the exclusions in its
 * settings) is the replay of this study's own entries. Checked after every
 * operation that can change either; a break is reported as an error.
 */
export function checkInvariant(where) {
  if (!study?.info) return true;
  const replay = replayCuration(state.curationLog);
  const key = (excluded, ranges) => JSON.stringify([excludedIdsOf(excluded), ranges.map((r) => r.join("-")).sort()]);
  const ok = key(replay.excluded, replay.excludedRanges) === key(state.excluded, state.excludedRanges);
  if (!ok) console.error(`PATworks curation invariant broken after ${where}: the page uses ${key(state.excluded, state.excludedRanges)}, the log replays to ${key(replay.excluded, replay.excludedRanges)}.`);
  invariantChecks++;
  return ok;
}
export let invariantChecks = 0;

/** The model on screen, once it is the latest fit, was fitted with the exclusions the log replays to. */
export function checkShownModel(where) {
  const replay = replayCuration(state.curationLog);
  const shown = result?.request;
  if (!shown) return true;
  const ok = curationKey(shown.excluded, shown.excludedRanges) === curationKey(replay.excluded, replay.excludedRanges);
  if (!ok) {
    console.error(`PATworks curation invariant broken after ${where}: the model on screen was fitted with ${curationKey(shown.excluded, shown.excludedRanges)}, the log replays to ${curationKey(replay.excluded, replay.excludedRanges)}.`);
  }
  return ok;
}

/** Current exclusions from a file: known calibration ids, once each. */
export function cleanExcluded(list, ignored = []) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const id = typeof entry?.id === "string" ? entry.id : null;
    if (id === null || id.length > MAX_ID || !study.cal.ids.includes(id) || out.some((e) => e.id === id)) {
      ignored.push(id ?? "?");
      continue;
    }
    out.push({ id, reason: cleanReason(entry.reason), at: cleanTime(entry.at) });
  }
  return out;
}

/** Excluded ids in study (calibration) order. */
export function excludedIdsOf(list) {
  const set = new Set(list.map((entry) => entry.id));
  return study.cal.ids.filter((id) => set.has(id));
}
export const exclusionOf = (id, list = state.excluded) => list.find((entry) => entry.id === id) ?? null;

/** The stored curation log of a study. */
const readCuration = (studyKey = study.info.key) => {
  const record = readRecord(studyKey);
  return record ? { log: record.curation } : null;
};
const saveCuration = saveLogs;

/** Restore the curation of the study on screen (on start, when switching studies, and when another tab changes it). */
export function loadCuration() {
  const stored = readRecord();
  const memory = curationRecords.get(info().key);
  const held = { ...heldRecord(), generation: memory?.generation ?? generations.get(info().key) ?? 0, curation: mergeCurationLogs(memory?.log) };
  const record = combine(stored, held);
  generations.set(info().key, record.generation);
  state.curationLog = record.curation;
  followLog("loading the curation");
}

/**
 * Have test results of this study, with the roles it has now, been shown: on
 * screen now, or this browser's own blind-mode log (this tab's, or the one
 * another tab stored) has an entry? Copied entries never count. (What a
 * decision asks is familySeen: also before, and with other roles.)
 */
export const testSeen = () => hasTest() && (!testHidden() || seenExposures().length > 0 || seenExposures(readRecord()?.exposures ?? []).length > 0 || readRecord()?.revealed === true);

const CURATION_HOW = { excluded: "sample excluded", restored: "sample restored", "variables excluded": "variables excluded", "variables restored": "variables restored" };

/** The model a decision is made with, for the blind-mode log. A decision can be made while none is on screen (a study being opened, or one that cannot be fitted yet): then the settings are named, under a key that is no model's. */
export const decisionModel = () =>
  result
    ? { text: modelText(), key: modelKey() }
    : { text: `no model on screen (${chainOf(state).text}, ${axisRange(state.from, state.to)})`, key: "no-model" };

/** The signed entries of a curation decision: its curation entry, and its blind-mode entry when test results (of these roles of the file, or others: a split chosen and left) have been seen while the log runs, for the file or a split of it. */
export function curationEntries(entry, words, { seen = familySeen(), audit = familyAudit(), seqs = {} } = {}) {
  const at = new Date().toISOString();
  const stored = readRecord();
  const stamped = signEntry({ ...entry, at, seq: seqs.curation ?? nextSeq(state.curationLog, stored?.curation), testSeen: seen });
  if (!stamped?.mac) return { curation: null, exposure: null };
  const model = decisionModel();
  const blind =
    seen && audit
      ? signEntry({ at, seq: seqs.exposures ?? nextSeq(state.exposures, stored?.exposures), how: `${CURATION_HOW[entry.action]} after test results were seen`, model: `${model.text}; ${words}`.slice(0, 300), key: `${model.key}|${entry.action}:${entry.id ?? entry.range.join("-")}`.slice(0, 300) })
      : null;
  return { curation: stamped, exposure: blind };
}

export let decidedHere = 0; // curation decisions recorded by this page itself
/**
 * Record a curation decision: its curation entry and, once test results
 * have been seen while the blind-mode log runs (here or in another tab), its
 * blind-mode entry, so a calibration changed after looking at the test set
 * is on record. Both go in one write (commitLogs). `refusal`: why the
 * decision cannot be made with given exclusions, or "": asked again once the
 * lock is held, as another tab may have made the same decision (or one that
 * leaves too little for this one) while this one waited. Resolves true, or
 * that refusal, or false (not stored): then the decision is not to be made.
 */
function logCuration(entry, words, refusal) {
  const studyKey = info().key;
  // A new decision is refused once the page is outdated; one already under
  // way when it turned outdated is completed (stored, see writeRecord).
  if (outdated) return Promise.resolve(false);
  const logged = withStudyLock(studyKey, () => {
    if (isElsewhere(studyKey)) return `Not recorded (${words}): ${ELSEWHERE}`;
    // Without a stored secret nothing can be signed: the decision is refused.
    if (!secret({ create: true })) {
      putRefusedForSpace(true);
      showStorageWarning();
      return false;
    }
    // The latest stored log first (another tab may have decided meanwhile).
    const stored = readRecord(studyKey, { fresh: true });
    if (stored) holdRecord(combine(stored, heldRecord()));
    const refused = refusal(replayCuration(state.curationLog));
    if (refused) return refused;
    const { curation, exposure } = curationEntries(entry, words);
    if (!curation) return false;
    const ok = commitNow({ curation: [curation], exposures: exposure ? [exposure] : [], audit: state.audit || Boolean(exposure) });
    if (ok) decidedHere++;
    if (ok && exposure) whenReleased(updateBlind);
    return ok;
  });
  // What the page then says and fits waits for the end of a press (with the lock given back).
  return logged.then(async (outcome) => {
    if (!isPressed()) return outcome;
    putOperations(operations + 1);
    refreshBusy();
    await released();
    putOperations(operations - 1);
    refreshBusy();
    return outcome;
  });
}

export const NOT_STORED = "this browser's storage is full or unavailable, so the decision could not be recorded in its logs (see the warning); nothing changed.";
export const OUTDATED = "this page was updated in another tab — reload to continue. Nothing changed.";
/** Why a decision was not stored. */
export const notStored = () => (outdated ? OUTDATED : NOT_STORED);

export const quoted = (reason) => (reason ? ` (“${reason.length > 60 ? `${reason.slice(0, 59)}…` : reason}”)` : "");

/** Calibration rows left for the model if `ids` were excluded, and the least the design needs; `batches`: why the batches left are too few, or "". */
function remainingRows(ids) {
  const remaining = study.cal.ids.length - new Set(ids).size;
  const needed = Math.max(6, state.cvMethod === "loo" ? 0 : state.folds);
  const left = new Set(ids);
  return { remaining, needed, batches: info().batches ? batchShortage(study.cal.groups.filter((_, i) => !left.has(study.cal.ids[i]))) : "" };
}

export function curationStatus(text) {
  $("curation-status").textContent = text;
  updateCuration();
}

/** Keep the keyboard where the person is: `target` (an element or id) once the panel is drawn. */
export function focusLater(target) {
  const element = typeof target === "string" ? $(target) : target;
  if (element && !element.hidden) element.focus({ preventScroll: false });
}

// Samples (study key and id) and ranges whose exclusion or restore is being
// recorded, with which: a second request for the same one meanwhile (a double tap,
// or two buttons) is refused with a word, so that one decision gives one log
// entry.
const curationPending = new Map();
// A decision refused while a split was being applied or left: said again once the other roles are on screen (switchStudy empties the line).
export let refusedInSplit = "";
async function once(id, what, decide) {
  // A split takes the exclusions it was asked for with it: a decision made meanwhile would stay with the roles being left.
  if (splitBusy) {
    refusedInSplit = `Not recorded (${what} of ${id}): ${ROWS_CHANGING}; try again in a moment. Nothing changed.`;
    curationStatus(refusedInSplit);
    return false;
  }
  const key = `${info().key}\n${id}`;
  if (curationPending.has(key)) {
    curationStatus(`Still recording ${id}'s ${curationPending.get(key)}…`);
    return false;
  }
  curationPending.set(key, what);
  try {
    return await decide();
  } finally {
    curationPending.delete(key);
  }
}

export function excludeSample(index, reasonText, options) {
  const id = study.cal.ids[index];
  return id === undefined ? Promise.resolve(false) : once(id, "exclusion", () => excludeSampleNow(index, reasonText, options));
}

export function restoreSample(id, options) {
  return once(id, "restore", () => restoreSampleNow(id, options));
}

async function excludeSampleNow(index, reasonText, { focus = "restore-sample" } = {}) {
  const id = study.cal.ids[index];
  if (id.length > MAX_ID) {
    curationStatus(`${id.slice(0, 40)}… was not excluded: its id has ${id.length} characters, and the curation log records ids of at most ${MAX_ID}. Give it a shorter id in the file.`);
    return false;
  }
  const refusal = ({ excluded }) => {
    if (exclusionOf(id, excluded)) return `${id} is already excluded.`;
    const { remaining, needed, batches } = remainingRows([...excluded.map((e) => e.id), id]);
    if (remaining < needed) return `${id} was not excluded: ${remaining} calibration ${remaining === 1 ? info().noun : info().nouns} would be left, and this cross-validation needs at least ${needed}.`;
    return batches ? `${id} was not excluded: ${batches}.` : "";
  };
  const reason = cleanReason(reasonText);
  const logged = refusal(state) || (await logCuration({ action: "excluded", id, reason }, `excluded ${id}${quoted(reason)}`, refusal));
  if (logged !== true) {
    curationStatus(logged || `${id} was not excluded: ${notStored()}`);
    return false;
  }
  followLog("an exclusion");
  curationStatus(`${id} excluded from calibration; it is now predicted as a new sample.`);
  curationWaits();
  updateSelection();
  if (focus) focusLater(focus);
  modelFollowsLog();
  return true;
}

async function restoreSampleNow(id, { focus = null } = {}) {
  if (!exclusionOf(id)) return false;
  const logged = await logCuration({ action: "restored", id, reason: "" }, `restored ${id}`, ({ excluded }) => (exclusionOf(id, excluded) ? "" : `${id} is already back in the calibration.`));
  if (logged !== true) {
    curationStatus(logged || `${id} was not restored: ${notStored()}`);
    return false;
  }
  followLog("a restore");
  curationStatus(`${id} is back in the calibration.`);
  curationWaits();
  updateSelection();
  if (focus) focusLater(focus);
  modelFollowsLog();
  return true;
}

/** Exclude the variables from `a` to `b` (axis units, snapped to the axis) inside the window. */
export async function excludeRange(a, b) {
  if (state.recipe) {
    curationStatus(`Not excluded: the recipe in use has its own choice of variables. Narrow the window, or use the controls instead (under ${placeOf("Preprocessing")}).`);
    return false;
  }
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    curationStatus("Give both ends of the range to exclude.");
    return false;
  }
  const i = nearestIndex(study.axis, a);
  const j = nearestIndex(study.axis, b);
  const range = [Math.min(study.axis[i], study.axis[j]), Math.max(study.axis[i], study.axis[j])];
  const text = axisRange(range[0], range[1]);
  return once(text, "exclusion", () => excludeRangeNow(range, text));
}

async function excludeRangeNow(range, text) {
  const refusal = ({ excludedRanges }) => {
    const windowAxis = study.axis.slice(nearestIndex(study.axis, state.from), nearestIndex(study.axis, state.to) + 1);
    const kept = keptRanges(windowAxis, [...excludedRanges, range]);
    const keptCount = kept ? windowAxis.filter((v) => kept.some(([lo, hi]) => v >= lo && v <= hi)).length : windowAxis.length;
    // Only a range that takes variables out of the model is a decision.
    if (JSON.stringify(keptRanges(windowAxis, excludedRanges)) === JSON.stringify(kept)) {
      const [lo, hi] = extent([windowAxis]);
      return range[1] < lo || range[0] > hi ? `${text} lies outside the window; nothing was excluded.` : `${text} is already excluded; nothing changed.`;
    }
    return keptCount < MIN_WINDOW_COLUMNS ? `${text} was not excluded: ${keptCount} variable${keptCount === 1 ? "" : "s"} of the window would be left, and the model needs at least ${MIN_WINDOW_COLUMNS}.` : "";
  };
  const logged = refusal(state) || (await logCuration({ action: "variables excluded", range, reason: "" }, `excluded ${text}`, refusal));
  if (logged !== true) {
    curationStatus(logged || `${text} was not excluded: ${notStored()}`);
    return false;
  }
  followLog("an excluded range");
  curationStatus(`${text} excluded from the model (after the preprocessing).`);
  curationWaits();
  modelFollowsLog();
  return true;
}

function restoreRange(range) {
  const text = axisRange(range[0], range[1]);
  return once(text, "restore", () => restoreRangeNow(range, text));
}

async function restoreRangeNow(range, text) {
  const held = ({ excludedRanges }) => excludedRanges.some((r) => sameRange(r, range));
  if (!held(state)) return;
  const logged = await logCuration({ action: "variables restored", range, reason: "" }, `restored ${text}`, (now) => (held(now) ? "" : `${text} is already back in the model.`));
  if (logged !== true) {
    curationStatus(logged || `${text} was not restored: ${notStored()}`);
    return;
  }
  followLog("a restored range");
  curationStatus(`${text} is back in the model.`);
  curationWaits();
  modelFollowsLog();
}

export let storageChangedWhileOpening = false;
/**
 * Another tab wrote this study's record (or a tab of an earlier build its
 * own keys): take its entries; write back, in this study's lock, any this
 * page holds that the stored record lacks (keeping the stored blind state),
 * so no entry is lost while any tab has it; a newer generation (a removal
 * or summary) replaces what this page holds. Then follow the log.
 */
export function followStorage() {
  const studyKey = info().key;
  const stored = readRecord(studyKey);
  if (!stored) return;
  const before = curationKey(state.excluded, state.excludedRanges);
  const wasHeld = heldBack();
  holdRecord(combine(stored, heldRecord(), { storedBlind: true }));
  // Another tab showed the model whose test results are held back here: so does this one.
  if (result && wasHeld !== heldBack()) {
    if (!wasHeld) hideOutcomes();
    queueMicrotask(() => result && update());
  }
  const there = new Set([...stored.exposures, ...stored.curation].map(fullKeyOf));
  const lacking = stored.merged || [...state.exposures, ...state.curationLog].some((entry) => !there.has(fullKeyOf(entry)));
  if (lacking) {
    withStudyLock(studyKey, () => {
      if (isElsewhere(studyKey)) return;
      const written = writeMerged((latest) => combine(latest, heldRecord(), { storedBlind: true }));
      if (written) holdRecord(written);
      else putUnstored(unstoredOwn(state.exposures).length > 0);
      showStorageWarning();
    });
  }
  showStorageWarning();
  curationFromStorage(before);
  updateBlind();
}

/**
 * Another tab changed the stored curation (or blind-mode log): take its
 * decisions, and refit if the exclusions changed.
 */
function curationFromStorage(before = curationKey(state.excluded, state.excludedRanges)) {
  if (!study?.info) return;
  loadCuration();
  const after = curationKey(state.excluded, state.excludedRanges);
  if (before !== after) $("curation-status").textContent = "The exclusions were changed in another tab of this browser; this page follows them.";
  modelFollowsLog();
  updateCuration();
}

/** "C12 excluded (“drift”), 12/17/26, 11:26; test results had been seen", with where it came from. */
export function curationLogText(entry, time) {
  if (entry.split) return splitLogText(entry, time);
  if (entry.action === "summary") {
    const ids = entry.excluded.map((e) => e.id);
    const now = [...(ids.length ? [`${idList(ids)} excluded`] : []), ...entry.ranges.map(([a, b]) => `${axisRange(a, b)} excluded`)];
    return (
      `Summary of ${entry.covers.count} earlier entr${entry.covers.count === 1 ? "y" : "ies"}${entry.file ? `, kept in full in ${entry.file}` : ""}: ${now.length ? now.join("; ") : "nothing excluded"}, ${time(entry.at)}` +
      `${entry.testSeen ? "; test results had been seen" : ""}${provenanceText(entry)}`
    );
  }
  const what = entry.id ?? axisRange(entry.range[0], entry.range[1]);
  const action = entry.action.startsWith("variables") ? entry.action.replace("variables ", "") : entry.action;
  return (
    `${what} ${action}${quoted(entry.reason)}${entry.file ? ` by opening ${entry.file}` : ""}, ${time(entry.at)}` +
    `${entry.testSeen ? "; test results had been seen" : ""}${provenanceText(entry)}`
  );
}

/** Give a select these options: one after the other, as a list as long as the data must not be the arguments of a call (tools/check_long_data.mjs). */
export function setOptions(select, options) {
  const all = document.createDocumentFragment();
  for (const option of options) all.append(option);
  select.replaceChildren(all);
}

/** The curation panel: what is excluded now, with Restore, and the log. */
export function updateCuration() {
  const list = $("curation-list");
  const shown = displayed();
  // Shown once there is something to show, so an uncurated page keeps its layout.
  $("curation").hidden = !state.excluded.length && !state.excludedRanges.length && !state.curationLog.length && !$("curation-status").textContent && !copiedSize(state.exposures, state.curationLog);
  // Keep the keyboard on the control it was on, across the rebuild.
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const focusedIndex = focused ? [...list.querySelectorAll("button[data-key]")].findIndex((b) => b.dataset.key === focused) : -1;
  list.replaceChildren();
  const time = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "");
  const n = state.excluded.length;
  const lead = document.createElement("strong");
  lead.textContent = n
    ? `${n} calibration ${n > 1 ? info().nouns : info().noun} excluded${state.excludedRanges.length ? `, and ${state.excludedRanges.length} variable range${state.excludedRanges.length > 1 ? "s" : ""}` : ""}.`
    : state.excludedRanges.length
      ? `${state.excludedRanges.length} variable range${state.excludedRanges.length > 1 ? "s" : ""} excluded.`
      : "Nothing excluded.";
  const summary = [lead];
  if (n) summary.push(` Left out of the fit and the cross-validation, predicted as new samples by the model of the others, drawn hollow and grey.`);
  if (state.excludedRanges.length) summary.push(` Excluded variables are taken out after the preprocessing (the hatched bands in Spectra).`);
  if (!n && !state.excludedRanges.length) summary.push(` Select a calibration ${info().noun} to exclude it, choose Drag: Exclude in Spectra to exclude variables, or use Exclude by id or range (beside the selection).`);
  $("curation-summary").replaceChildren(...summary);
  const ordered = [...state.excluded].sort((a, b) => study.cal.ids.indexOf(a.id) - study.cal.ids.indexOf(b.id));
  const button = (label, aria, key, action, className = "") => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.className = className;
    element.dataset.key = key;
    element.setAttribute("aria-label", aria);
    element.addEventListener("click", action);
    return element;
  };
  const restoreFromList = (key, action) => () => {
    const index = [...list.querySelectorAll("button.restore")].findIndex((b) => b.dataset.key === key);
    action();
    // Focus the next entry's Restore, or the panel's heading.
    const buttons = [...list.querySelectorAll("button.restore")];
    focusLater(buttons[Math.min(index, buttons.length - 1)] ?? $("curation-title"));
  };
  for (const entry of ordered) {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.className = "curation-reason";
    text.textContent = `${entry.reason ? `“${entry.reason}”` : "no reason given"}${entry.at ? `, ${time(entry.at)}` : ""}`;
    item.append(
      button(entry.id, `Select ${entry.id}`, `select:${entry.id}`, () => selectById(entry.id), "row-id"),
      text,
      button("Restore", `Restore ${entry.id} to the calibration`, `restore:${entry.id}`, restoreFromList(`restore:${entry.id}`, () => restoreSample(entry.id)), "restore"),
    );
    list.append(item);
  }
  const lo = Math.min(shown.from, shown.to);
  const hi = Math.max(shown.from, shown.to);
  for (const range of state.excludedRanges) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.className = "range-name";
    name.textContent = axisRange(range[0], range[1]);
    const text = document.createElement("span");
    text.className = "curation-reason";
    text.textContent = range[1] < lo || range[0] > hi ? "variables, outside the window (no effect now)" : "variables";
    const key = `range:${range.join("-")}`;
    item.append(name, text, button("Restore", `Restore ${axisRange(range[0], range[1])} to the model`, key, restoreFromList(key, () => restoreRange(range)), "restore"));
    list.append(item);
  }
  list.hidden = !list.children.length;
  // Long lists scroll inside the panel, so the plots stay where they are.
  list.classList.toggle("long", list.children.length > 3);
  if (focused) {
    const again = [...list.querySelectorAll("button[data-key]")].find((b) => b.dataset.key === focused);
    if (again) again.focus();
    else if (focusedIndex >= 0) focusLater([...list.querySelectorAll("button.restore")][0] ?? $("curation-title"));
  }
  if (curationDrawn?.[0] !== state.curationLog || curationDrawn?.[1] !== logPage.curation) {
    putCurationDrawn([state.curationLog, logPage.curation]);
    $("curation-log").replaceChildren(...logList(state.curationLog, (entry) => curationLogText(entry, shortTime), "curation"));
  }
  const count = state.curationLog.length;
  const copied = copiedSize(state.exposures, state.curationLog);
  $("remove-copied").hidden = !copied || !hasLocks();
  $("remove-copied").textContent = `Remove copied entries (${kB(copied)})`;
  $("curation-log-title").textContent = `Curation log, ${count} entr${count === 1 ? "y" : "ies"}`;
  $("curation-log-panel").hidden = !count;
  // Keyboard route: the calibration ids not yet excluded.
  const select = $("exclude-id");
  const ids = study.cal.ids.filter((id) => !exclusionOf(id));
  const current = select.value;
  if (select.options.length !== ids.length + 1 || [...select.options].slice(1).some((o, k) => o.value !== ids[k])) {
    setOptions(select, [new Option(`Calibration ${info().noun}…`, ""), ...ids.map((id) => new Option(id, id))]);
    select.value = ids.includes(current) ? current : "";
  }
  $("curation-form-axis").textContent = info().axisUnit ? `(${info().axisUnit})` : "";
  const unit = info().axisUnit ? ` (${info().axisUnit})` : "";
  $("range-from").setAttribute("aria-label", `Exclude variables from${unit}`);
  $("range-to").setAttribute("aria-label", `Exclude variables to${unit}`);
}

// What other modules set (see page-state.js).
export const putRequestedCuration = (value) => (requestedCuration = value);
export const putStorageChangedWhileOpening = (value) => (storageChangedWhileOpening = value);
export const putRefusedInSplit = (value) => (refusedInSplit = value);

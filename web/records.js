// The record of one study in this browser's storage: its blind state and
// both logs. Keys and versions, reading, writing and merging, the locks
// between tabs, and what could not be stored yet or is owed. log-entries.js
// has the entries, log-views.js the lists and the storage warning.

import { curationRecords, info, operations, outdated, putOperations, putOutdated, refreshBusy, result, state, study, studyRecords } from "./page-state.js";
import { SHOWN_HOW, SUMMARY_KINDS, cleanCurationEntry, cleanEntry, cleanTime, coveredUpTo, curationIdentity, exposureIdentity, fullKeyOf, isOwn, isSplitKey, mergeCurationLogs, mergeLogs, orderOf, readJson, readRaw } from "./log-entries.js";
import { showStorageWarning } from "./log-views.js";
import { followLog, modelFollowsLog } from "./curation.js";

/** What this module uses of the page; app.js hands it over before it starts. (Only what never changes: see page-state.js.) */
let $, showBlindState, snapshot, update;
export const connectRecords = (page) => ({ $, showBlindState, snapshot, update } = page);

// ------------------------------------------------------------ storage
//
// One stored record per study holds the blind state and both logs
// (`…:logs:v3`), so that a decision, its curation entry and its blind-mode
// entry, is one write: other tabs see all of it or none of it. Writes are
// unions of what is stored and what the page holds. `generation` counts
// deliberate removals (copied entries, or the whole record after saving):
// a record of a newer generation replaces what a page holds instead of
// being merged with it. Earlier builds' keys (`…:exposures`, the live
// page's, and `…:exposures:v2`, `…:curation:v2`, `…:curation`) are read to
// move their logs over; a tab of an earlier version left open writes
// `…:exposures`, and entries it adds there are taken as this browser's own,
// once each by time, model and kind.
export const recordKey = (studyKey) => `patworks-online:${studyKey}:logs:v4`;
// The record format this page understands. A record (or another tab's
// message) with a newer one means this page is an earlier build left open:
// it stops writing and asks to be reloaded. Earlier builds of the record
// (…:logs:v3, which an open tab of such a build may still write) are read,
// never written: entries they add are taken, once each.
// 5: records carry blindGen (see resolveBlind); a tab of an earlier build,
// which would drop it and write its own stale blind state, takes itself as
// outdated on reading one and stops writing. Records of schema 4 are read
// as before (their blindGen counts as 0).
export const RECORD_SCHEMA = 5;
// How far above RECORD_SCHEMA another tab's "build" message may be and still be taken as a newer build on its word (see the BroadcastChannel).
export const NEWER_SCHEMA_STEP = 3;
// A split chosen in the page keeps its logs in a record one schema above the
// files' (6; 5 before blindGen): entries a page of an earlier build cannot
// read (it would drop them when it rewrote the record), so such a page,
// finding one, takes itself as outdated and never writes over it (see the
// split section of app.js).
const schemaFor = (studyKey) => (isSplitKey(studyKey) ? 6 : RECORD_SCHEMA);
// A summary in the previous build's record (…:logs:v3) is never taken as
// this browser's own: its own entries replay from this build's summaries
// only, so one written by a test build of other rules cannot set the
// exclusions. It is kept as a copied entry (shown, never replayed).
const PREVIOUS_BUILD = "an earlier test build of this page";
function fromPreviousBuild(record) {
  if (!record || typeof record !== "object") return null;
  const mark = (entry, summary) => (entry && typeof entry === "object" && summary && entry.imported === undefined ? { ...entry, imported: PREVIOUS_BUILD } : entry);
  return {
    ...record,
    exposures: Array.isArray(record.exposures) ? record.exposures.map((e) => mark(e, SUMMARY_KINDS.has(e?.how))) : record.exposures,
    curation: Array.isArray(record.curation) ? record.curation.map((e) => mark(e, e?.action === "summary")) : record.curation,
  };
}
export function markOutdated() {
  if (outdated) return;
  putOutdated(true);
  const box = $("outdated");
  if (box) box.hidden = false;
  // Every other action could need a log entry this page may not write: the
  // Reload bar (inside #app) stays, and Save analysis (it writes a file, not
  // storage, and keeps entries the page could not store).
  // (The wrappers of the settings and of the cards hold it and the rest: what is in them is stopped, not they; nor the way to another stage.)
  for (const element of document.querySelectorAll("#app > :not(.side, .cards), .side > *, .cards > *, .file-actions > :not(a)")) if (element !== box && element.id !== "analysis-save") element.inert = true;
  if (result) update();
  // Entries already owed (results shown, a decision under way) are still stored.
  if (holdingUnstored()) saveLogs();
  updateOutdated();
}
/** Does this page hold own entries that are not stored? */
const holdingUnstored = () => Boolean(study?.info) && (unstored || heldElsewhere.size > 0 || unstoredOwn(state.exposures).length > 0 || unstoredOwn(state.curationLog).length > 0);
/** The outdated bar: Reload, and Save analysis first while entries of models shown here are only on this page. */
export function updateOutdated() {
  if (!outdated || !study?.info) return;
  $("outdated-save").hidden = !holdingUnstored();
}
export const legacyKey = (studyKey, kind) => `patworks-online:${studyKey}:${kind}`;
export const generations = new Map(); // study key -> generation this page holds

const REVEALS = new Set(["locked", "blind mode switched off"]); // what a person does to see the test results
export const recordCache = new Map(); // study key -> { raw, legacy, record }
/** The stored record of a study (this one by default): { generation, resetAt, audit, blind, revealed, exposures, curation }, or null. */
export function readRecord(studyKey = info().key, { fresh = false } = {}) {
  // What this page last read or wrote stays valid until another tab writes
  // (a storage event clears it): no re-reading of a large record per question.
  const cached = recordCache.get(studyKey);
  if (cached?.trusted && !fresh) return cached.record;
  const raw = readRaw(recordKey(studyKey));
  const legacyRaw = readRaw(legacyKey(studyKey, "exposures"));
  const v3Raw = readRaw(legacyKey(studyKey, "logs:v3"));
  const asideRaw = readRaw(asideKey(studyKey));
  if (cached && cached.raw === raw && cached.legacy === legacyRaw && cached.v3 === v3Raw && cached.aside === asideRaw) {
    cached.trusted = true;
    return cached.record;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(raw ?? "null");
  } catch {
    parsed = null;
  }
  const legacy = (() => {
    try {
      return JSON.parse(legacyRaw ?? "null");
    } catch {
      return null;
    }
  })();
  let v3 = null;
  try {
    v3 = fromPreviousBuild(JSON.parse(v3Raw ?? "null"));
  } catch {
    v3 = null;
  }
  if (parsed && typeof parsed === "object" && Number.isSafeInteger(parsed.schema) && parsed.schema > schemaFor(studyKey)) markOutdated();
  // Moved over from the record of the previous build when there is no current one.
  const migrating = !(parsed && typeof parsed === "object");
  if (migrating && v3 && typeof v3 === "object") parsed = v3;
  let record = null;
  if (parsed && typeof parsed === "object") {
    record = {
      name: typeof parsed.name === "string" ? parsed.name.slice(0, 200) : null,
      generation: Number.isSafeInteger(parsed.generation) ? parsed.generation : 0,
      version: Number.isSafeInteger(parsed.version) ? parsed.version : 0,
      resetAt: cleanTime(parsed.resetAt),
      // (The log runs once blind mode was on: a record that says blind without audit, as an earlier build could write, is read so.)
      audit: parsed.audit === true || parsed.blind === true,
      blind: parsed.blind === true,
      revealed: parsed.revealed === true,
      // Bumped by every write that changes blind or revealed (none before this build: 0).
      blindGen: Number.isSafeInteger(parsed.blindGen) && parsed.blindGen >= 0 ? parsed.blindGen : 0,
      // A record written by an earlier build has no blindGen (see resolveBlind).
      hasBlindGen: Number.isSafeInteger(parsed.blindGen) && parsed.blindGen >= 0,
      exposures: mergeLogs(parsed.exposures),
      curation: mergeCurationLogs(parsed.curation),
    };
  } else {
    const v2 = readJson(legacyKey(studyKey, "exposures:v2"));
    const curations = [readJson(legacyKey(studyKey, "curation:v2"))?.log, readJson(legacyKey(studyKey, "curation"))?.log];
    const base = v2 ?? legacy;
    if (base || curations.some(Array.isArray)) {
      record = { generation: 0, resetAt: null, audit: base?.audit === true || base?.blind === true, blind: base?.blind === true, revealed: base?.revealed === true, exposures: mergeLogs(v2?.exposures), curation: mergeCurationLogs(...curations) };
    }
  }
  if (legacy && Array.isArray(legacy.exposures)) {
    record ??= { generation: 0, resetAt: null, audit: legacy.audit === true || legacy.blind === true, blind: legacy.blind === true, revealed: legacy.revealed === true, exposures: [], curation: [] };
    const known = new Set(record.exposures.map(exposureIdentity));
    const resetAt = record.resetAt ?? "";
    const fromLegacy = mergeLogs(legacy.exposures.map((e) => ({ at: e?.at, how: e?.how, model: e?.model, key: e?.key }))).filter((e) => !known.has(exposureIdentity(e)) && e.at > resetAt);
    if (fromLegacy.length) record = { ...record, merged: true, exposures: mergeLogs(record.exposures, fromLegacy) };
  }
  // Entries a tab of the previous build adds to its record, and those an
  // outdated tab of this build kept aside: taken once each, except own
  // entries a summary already covers.
  const extra = (log, clean, identity, held) => {
    const known = new Set(held.map(identity));
    const covered = coveredUpTo(held);
    return (Array.isArray(log) ? log : []).map(clean).filter((e) => e && !known.has(identity(e)) && !(isOwn(e) && orderOf(e) <= covered) && e.at > (record.resetAt ?? ""));
  };
  let aside = null;
  try {
    aside = JSON.parse(asideRaw ?? "null");
  } catch {
    aside = null;
  }
  // (Kept aside before there was any record: a first Lock, say, whose write never got its lock. See keepUnstored.)
  if (!record && [aside?.exposures, aside?.curation].some((log) => Array.isArray(log) && log.length)) {
    record = { generation: 0, version: 0, resetAt: null, audit: true, blind: false, revealed: false, blindGen: 0, hasBlindGen: true, exposures: [], curation: [] };
  }
  for (const more of [v3 !== parsed ? v3 : null, aside]) {
    if (!record || !more || typeof more !== "object") continue;
    const moreExposures = extra(more.exposures, cleanEntry, exposureIdentity, record.exposures);
    const moreCuration = extra(more.curation, cleanCurationEntry, curationIdentity, record.curation);
    // Of a Lock, or blind mode off, only the entry was kept, not that blind mode was on before it: the study is hidden, as it
    // is when the record says so itself, until Lock is pressed again. (A tab that still owes the change has it: resolveBlind.)
    if (more === aside && !record.blind && moreExposures.some((e) => isOwn(e) && REVEALS.has(e.how))) record = { ...record, audit: true, blind: true, revealed: false };
    if (moreExposures.length || moreCuration.length) record = { ...record, merged: true, exposures: mergeLogs(record.exposures, moreExposures), curation: mergeCurationLogs(record.curation, moreCuration) };
  }
  // Taken from an earlier build's keys: not yet in this build's record.
  if (record && migrating) record = { ...record, merged: true };
  recordCache.set(studyKey, { raw, legacy: legacyRaw, v3: v3Raw, aside: asideRaw, record, trusted: true });
  rememberStored(studyKey, record);
  return record;
}
// Entries this page has seen in storage, per study: an own entry not among
// them has never been stored (storage was full), and survives a removal made
// in another tab.
const storedKeys = new Map();
function rememberStored(studyKey, record) {
  let set = storedKeys.get(studyKey);
  if (!set) storedKeys.set(studyKey, (set = new Set()));
  for (const entry of record?.exposures ?? []) set.add(fullKeyOf(entry));
  for (const entry of record?.curation ?? []) set.add(fullKeyOf(entry));
}
export const unstoredOwn = (log, studyKey = info().key) => log.filter((entry) => isOwn(entry) && !storedKeys.get(studyKey)?.has(fullKeyOf(entry)));

export const readStore = (studyKey) => readRecord(studyKey);

/** What this page holds for the study on screen, as a record. */
export const heldRecord = () => ({
  generation: generations.get(info().key) ?? 0,
  resetAt: null,
  audit: state.audit,
  blind: state.blind,
  revealed: state.revealed,
  exposures: state.exposures,
  curation: state.curationLog,
});

/**
 * The stored record and the page's combined: a union, with the page's
 * blind state (or the stored one, `storedBlind`). A stored record of a newer
 * generation (a removal or summary made in another tab) replaces the page's,
 * except the page's own entries that were never stored, which it adds.
 */
export function combine(stored, held, { storedBlind = false, studyKey = info().key } = {}) {
  if (!stored) return held;
  if (stored.generation > held.generation) {
    return { ...stored, exposures: mergeLogs(stored.exposures, unstoredOwn(held.exposures, studyKey)), curation: mergeCurationLogs(stored.curation, unstoredOwn(held.curation, studyKey)) };
  }
  if (stored.generation < held.generation) return { ...held, version: stored.version, blindGen: stored.blindGen ?? 0, ...(storedBlind ? { blind: stored.blind, revealed: stored.revealed } : {}) };
  const blind = storedBlind ? stored : held;
  return {
    generation: held.generation,
    version: stored.version,
    blindGen: stored.blindGen ?? 0,
    resetAt: stored.resetAt,
    audit: held.audit || stored.audit,
    blind: blind.blind,
    revealed: blind.revealed,
    exposures: mergeLogs(stored.exposures, held.exposures),
    curation: mergeCurationLogs(stored.curation, held.curation),
  };
}

/** Make a stored record what this page holds. */
export function holdRecord(record) {
  // The page shows the record's blind state with this page's owed changes (resolveBlind): another tab's Lock or Blind again is taken on.
  showBlindState(resolveBlind(info().key, record));
  generations.set(info().key, record.generation);
  state.exposures = record.exposures;
  const changed = state.curationLog !== record.curation;
  state.curationLog = record.curation;
  state.audit = state.audit || record.audit;
  curationRecords.set(info().key, { log: record.curation.slice(), generation: record.generation });
  rememberStored(info().key, record);
  // The exclusions, and the model, follow the log at once (while a file is
  // opened, it does so itself once its changes are stored).
  // (With no model on screen too: the first one drawn is then fitted with them, see compute.)
  if (changed && !holdWrites) {
    followLog("taking the stored log");
    modelFollowsLog();
  }
}

/** Write a study's record (one setItem: other tabs see all of it or none); what is written is what this page then reads. */
function writeRecord(record, studyKey = info().key) {
  // An outdated page still stores the own entries it already owes (results
  // shown, a decision under way), but never over a newer build's record:
  // beside it, in the list a newer build takes in (keepAside).
  if (outdated && newerRecordStored(studyKey)) {
    const ok = keepAside(record, studyKey);
    if (ok) rememberStored(studyKey, record);
    return ok;
  }
  // (A split's record is named as such, so storage warnings tell it from its file's.)
  const name = studyKey === info().key ? (info().recordName ?? info().name) : record.name ?? null;
  const { hasBlindGen: _derived, ...plain } = record; // (derived on reading, never stored)
  const raw = JSON.stringify({ v: 4, schema: schemaFor(studyKey), name, ...plain, ...(name ? { name } : {}) });
  const ok = writeStore(recordKey(studyKey), raw, studyKey === info().key ? "logs" : `logs of ${studyKey}`, { raw: true });
  if (ok) {
    // (As readRecord would give it back: with hasBlindGen.)
    const cached = { ...record, hasBlindGen: Number.isSafeInteger(record.blindGen) && record.blindGen >= 0 };
    recordCache.set(studyKey, { raw, legacy: readRaw(legacyKey(studyKey, "exposures")), v3: readRaw(legacyKey(studyKey, "logs:v3")), aside: readRaw(asideKey(studyKey)), record: cached, trusted: true });
    rememberStored(studyKey, record);
  }
  return ok;
}

// Own entries an outdated page could not write into a newer build's record:
// kept beside it, under this build's format, for a newer build (and this
// one) to take in as own, once each, like the entries of …:logs:v3.
export const asideKey = (studyKey) => `patworks-online:${studyKey}:held:v4`;
function newerRecordStored(studyKey) {
  try {
    const schema = JSON.parse(readRaw(recordKey(studyKey)) ?? "null")?.schema;
    return Number.isSafeInteger(schema) && schema > schemaFor(studyKey);
  } catch {
    return false;
  }
}
function keepAside(record, studyKey) {
  const aside = readJson(asideKey(studyKey)) ?? {};
  const exposures = mergeLogs(aside.exposures, record.exposures.filter(isOwn));
  const curation = mergeCurationLogs(aside.curation, record.curation.filter(isOwn));
  return writeStore(asideKey(studyKey), JSON.stringify({ v: 4, schema: schemaFor(studyKey), exposures, curation }), "logs", { raw: true });
}

/**
 * Build a record from the stored one and write it, re-reading just before
 * the write: if another tab wrote meanwhile, build again from what it
 * wrote (a page never writes over a record it has not read). Returns the
 * record written, or null when it could not be stored.
 */
export function writeMerged(build, studyKey = info().key) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = readRaw(recordKey(studyKey));
    const stored = readRecord(studyKey, { fresh: true });
    const owed = owedBlind.get(studyKey)?.length ?? 0;
    const built = build(stored);
    if (!built) return null;
    // The blind state is decided here, for every write: the stored one with this page's owed changes (resolveBlind).
    const next = withBlindState(studyKey, stored, built);
    next.version = (stored?.version ?? 0) + 1;
    if (readRaw(recordKey(studyKey)) !== before) continue;
    if (!writeRecord(next, studyKey)) return null;
    // (An outdated page beside a newer build's record stores only its entries, aside: its blind changes stay owed, and the page as it shows them.)
    if (!(outdated && newerRecordStored(studyKey))) {
      settleBlind(studyKey, owed);
      forgetHiddenOnOpening(studyKey); // (the record says it itself now)
    }
    return next;
  }
  return null;
}

// Writes wait while a saved analysis is being opened: what it changes is
// stored together, or not at all (openAnalysis).
export let holdWrites = false;
// Entries this page holds that could not be stored (shown in the warning).
export let unstored = false;
// A decision or file refused for want of storage (the warning stays until a write succeeds).
export let refusedForSpace = false;

/** Is `next` what is stored already (same generation, entries and blind state)? */
const sameAsStored = (stored, next) =>
  Boolean(stored) &&
  !stored.merged &&
  stored.generation === next.generation &&
  stored.exposures.length === next.exposures.length &&
  stored.curation.length === next.curation.length &&
  stored.blind === next.blind &&
  stored.revealed === next.revealed &&
  (stored.blindGen ?? 0) === (next.blindGen ?? 0) &&
  stored.audit === next.audit;

/**
 * Store the blind state and both logs: the stored record merged with what
 * the page holds, so another tab can add to them but never shorten them.
 * Nothing is written when storage holds it all already.
 */
/**
 * Run `fn` (which reads, merges and writes a study's record) holding that
 * study's Web Lock, so no other tab of this browser reads or writes the
 * record meanwhile. Where Web Locks are missing the write still re-reads
 * the record just before writing (writeMerged).
 */
export async function withStudyLock(studyKey, fn) {
  putOperations(operations + 1);
  refreshBusy();
  try {
    if (navigator.locks?.request) return await navigator.locks.request(`patworks-online:${studyKey}`, async () => fn());
    return await fn();
  } finally {
    putOperations(operations - 1);
    refreshBusy();
  }
}

/**
 * What a lock is waited for is decided for the study on screen before the
 * wait. If another one is on screen once the lock is held, nothing of it is
 * stored: every log is its own study's, and what the page holds is by then
 * the other study's. (A result shown or a Lock is stored all the same, from
 * what saveLogs took with it.)
 */
export const isElsewhere = (studyKey) => study?.info?.key !== studyKey;
export const ELSEWHERE = "another study was opened before it could be stored. Nothing changed.";

/**
 * Without Web Locks a write can still race another tab's; a union of
 * entries survives that (the next write of either tab puts back what the
 * other lacks), a new generation (summary, removal of copied entries) does
 * not, so those are not offered then.
 */
export const hasLocks = () => Boolean(navigator.locks?.request);
export const NO_LOCKS = "This browser lacks Web Locks; summarising and removing copied entries are unavailable here (without them another tab's entries could be lost).";

// ---- The blind state of a record, decided the same way everywhere.
//
// A blind change made in this page (Lock, blind mode on or off, Blind
// again, ?blind=1) is owed to its study's record until a write of that
// record has decided it (owedBlind, in the order made). Every write takes
// the stored blind state and applies the owed changes in order:
//   1. a change that hides (the target state is blind and not revealed)
//      always applies, whatever was written since;
//   2. a change that reveals (Lock, blind off) applies only if no other page
//      changed the stored blind state since the change was made: the record's
//      blindGen, bumped only by writes that change blind or revealed (never by
//      log entries), is still the one the page knew then (a missing record or
//      field counts as 0). This page's own earlier changes of the queue are
//      applied in the same write, so they never cancel its later ones.
// What the page shows follows the same rule (holdRecord, switchStudy,
// recordHidden): remembered state never reveals what the store hides.
// So in doubt the stored state is the more cautious one: a hide is never
// lost (also one whose write failed: it stays owed), a reveal only when it
// is the latest change of the blind state.
export const owedBlind = new Map(); // study key -> [{ target: { blind, revealed }, baseGen, baseVersion }]
export const isHiddenState = (s) => Boolean(s?.blind && !s?.revealed);
/**
 * May an owed reveal still apply over `latest`? Only if no other page made a
 * blind change since it was made: blindGen is still its base. A record
 * without blindGen was written by an earlier build, which neither keeps nor
 * bumps it; then only if nobody wrote the record at all since (same version).
 */
function revealStands(change, latest) {
  if (!latest) return change.baseGen === 0;
  if (!latest.hasBlindGen) return change.baseGen === 0 && latest.version === change.baseVersion;
  return change.baseGen === latest.blindGen;
}
// The version of the page before this one stored a locked study that opened with another model as hidden, as Blind again
// does, and beside it the newest own entry of that moment. The study counts as locked still, unless an entry since
// then shows test results: then the person has hidden them afterwards. The key goes with the next write, or Blind again.
const hiddenOnOpeningKey = (studyKey) => `patworks-online:${studyKey}:hidden-on-opening:v1`;
function hiddenOnOpening(studyKey, record) {
  const mark = readJson(hiddenOnOpeningKey(studyKey));
  if (!mark || !(mark.seq === null || Number.isSafeInteger(mark.seq))) return false;
  const seq = mark.seq ?? 0;
  // (A summary may cover a later entry than that one: then no one can tell.)
  return !record.exposures.some((e) => isOwn(e) && (SHOWN_HOW.has(e.how) ? (e.seq ?? 0) > seq : SUMMARY_KINDS.has(e.how) && !(Number(e.key.split("|")[2]) <= seq)));
}
function forgetHiddenOnOpening(studyKey) {
  try {
    localStorage.removeItem(hiddenOnOpeningKey(studyKey));
  } catch {
    // (no storage: nothing is kept there)
  }
}
/** The blind state a record of `studyKey` holds: `latest` (stored; null: none, then `fallback`, the page's own) with the owed changes applied. */
export function resolveBlind(studyKey, latest, fallback = null) {
  let state_ = latest ? { blind: latest.blind === true, revealed: latest.revealed === true } : { blind: fallback?.blind === true, revealed: fallback?.revealed === true };
  if (isHiddenState(latest) && hiddenOnOpening(studyKey, latest)) state_.revealed = true;
  for (const change of owedBlind.get(studyKey) ?? []) {
    if (isHiddenState(change.target) || revealStands(change, latest)) state_ = { ...change.target };
  }
  return state_;
}
/**
 * `next` with the blind state resolveBlind gives, and blindGen bumped when
 * this write decides owed blind changes (even when the net state is the
 * stored one: a hide over a hidden record, an off and on that cancel) or
 * changes the stored state; a write of log entries alone keeps it. The
 * blind-mode log runs from the first of these on (audit), also when the
 * change is all that a reload left of it (flushOwedBlind, roomFreed).
 */
function withBlindState(studyKey, stored, next) {
  const resolved = resolveBlind(studyKey, stored, next);
  const before = stored ? { blind: stored.blind === true, revealed: stored.revealed === true } : { blind: false, revealed: false };
  const gen = stored?.blindGen ?? 0;
  const decides = (owedBlind.get(studyKey)?.length ?? 0) > 0 || resolved.blind !== before.blind || resolved.revealed !== before.revealed;
  if (decides || resolved.blind) next = { ...next, audit: true };
  // A record without blindGen (an earlier build's) keeps it absent until this build writes a blind decision,
  // so that the version rule of revealStands still applies to it after a write of log entries alone.
  if (stored && !stored.hasBlindGen && !decides) return { ...next, ...resolved, blindGen: undefined };
  return { ...next, ...resolved, blindGen: decides ? gen + 1 : gen };
}
/** The first `count` owed changes of a study are decided (its record was written, or already held their outcome). */
function settleBlind(studyKey, count) {
  const list = owedBlind.get(studyKey);
  if (!list || !count) return;
  list.splice(0, count);
  if (!list.length) owedBlind.delete(studyKey);
  keepOwedBlind();
}
/** Owe a study's record a blind change just made here: its target is the page's state now. Returns the entry. */
export function oweBlind(studyKey) {
  const list = owedBlind.get(studyKey) ?? [];
  const known = readRecord(studyKey, { fresh: true });
  const entry = { target: { blind: state.blind, revealed: state.revealed }, baseGen: known?.blindGen ?? 0, baseVersion: known?.version ?? 0 };
  if (isHiddenState(entry.target)) forgetHiddenOnOpening(studyKey);
  list.push(entry);
  owedBlind.set(studyKey, list);
  keepOwedBlind();
  return entry;
}
/** Forget an owed change that did not happen after all (a file whose opening was refused). */
export function dropOwedBlind(studyKey, entry) {
  const list = owedBlind.get(studyKey);
  const at = list?.indexOf(entry) ?? -1;
  if (at < 0) return;
  list.splice(at, 1);
  if (!list.length) owedBlind.delete(studyKey);
  keepOwedBlind();
}
// The owed changes are kept in this tab's sessionStorage too (a quota of its
// own), so a hide whose write failed survives a reload of the tab; closing
// the tab forgets them. When even that write fails, the page keeps them in
// memory and the storage warning says that closing or reloading forgets them.
const OWED_KEY = "patworks-online:owed-blind:v1";
export let owedKept = true;
function keepOwedBlind() {
  // Hides only: a reveal (Lock, blind off) lost on a reload is pressed again, safely; restored, it would come back
  // without its log entry. A duplicated tab, which copies sessionStorage, can so only hide again.
  const hides = [...owedBlind].map(([key, list]) => [key, list.filter((c) => isHiddenState(c.target))]).filter(([, list]) => list.length);
  try {
    if (hides.length) sessionStorage.setItem(OWED_KEY, JSON.stringify(Object.fromEntries(hides)));
    else sessionStorage.removeItem(OWED_KEY);
    owedKept = true;
  } catch {
    owedKept = false;
  }
}
/** The owed changes a reload of this tab left in its sessionStorage (well-formed entries only). */
function restoreOwedBlind() {
  let raw = null;
  try {
    raw = JSON.parse(sessionStorage.getItem(OWED_KEY) ?? "null");
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") return;
  const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  for (const [key, list] of Object.entries(raw)) {
    if (typeof key !== "string" || !Array.isArray(list)) continue;
    const entries = list
      .filter((e) => e && typeof e === "object" && e.target && typeof e.target === "object" && isHiddenState(e.target))
      .map((e) => ({ target: { blind: e.target.blind === true, revealed: e.target.revealed === true }, baseGen: int(e.baseGen), baseVersion: int(e.baseVersion) }));
    if (entries.length) owedBlind.set(key, entries);
  }
}
/** Write the records this tab owes blind changes (after a reload): the one on screen as always, the others from what is stored. */
export function flushOwedBlind() {
  for (const studyKey of [...owedBlind.keys()]) {
    if (studyKey === study?.info?.key) saveLogs();
    else {
      withStudyLock(studyKey, () =>
        writeMerged((latest) => latest ?? { generation: 0, resetAt: null, audit: true, blind: false, revealed: false, exposures: [], curation: [] }, studyKey),
      );
    }
  }
}
/** Hides owed to records (their write failed so far), for the storage warning. */
export const owedHides = () =>
  [...owedBlind.keys()].filter((key) => {
    const stored = readRecord(key);
    return isHiddenState(resolveBlind(key, stored, studyRecords.get(key))) && !isHiddenState(stored);
  });
restoreOwedBlind();
/**
 * As the page is hidden or closed: own blind-mode entries whose write still
 * waits for a lock (another tab holds it) are kept beside their study's record,
 * which needs no lock: every tab, and the next start, take them in from there,
 * once each. The blind change itself is not kept: a Lock lost so is pressed again.
 */
export function keepUnstored() {
  const logs = new Map([...studyRecords].map(([key, record]) => [key, record.exposures ?? []]));
  if (study?.info) logs.set(info().key, state.exposures);
  for (const [key, log] of logs) {
    const own = unstoredOwn(log, key);
    if (!own.length) continue;
    const said = failedWrites.has(asideKey(key));
    // (No room for them either: the storage warning is about the record, which is tried again.)
    if (!keepAside({ exposures: own, curation: [] }, key) && !said) failedWrites.delete(asideKey(key));
  }
}

/**
 * saveNow, in its turn. What is to be stored is taken when this is called:
 * if another study is on screen by the time the study's lock is held (a
 * switch right after a Lock, an exclusion or a result shown), that record
 * is still stored, under its own key (saveHeld), never dropped.
 * `blindChanged`: a change of the blind state was just made here; it is
 * owed to the record (oweBlind) until a write decides it.
 */
export function saveLogs({ blindChanged = false } = {}) {
  if (blindChanged && study?.info) oweBlind(info().key);
  if (holdWrites || !study?.info) return Promise.resolve(false);
  const studyKey = info().key;
  const capture = {
    held: { ...heldRecord(), exposures: state.exposures.slice(), curation: state.curationLog.slice() },
    name: info().recordName ?? info().name ?? null,
  };
  return withStudyLock(studyKey, () => (study?.info?.key === studyKey ? saveNow() : saveHeld(studyKey, capture)));
}

// Records of studies no longer on screen that could not be stored (storage
// full): study key -> the latest capture. Said in the storage warning (their
// entries are only on this page), tried again before the page is hidden, and
// forgotten once that study's record is stored. (Their blind changes stay
// owed in owedBlind.)
export const heldElsewhere = new Map();

/**
 * Store a study's record as this page held it when its write was asked for,
 * once another study is on screen: merged with what is stored (a union of
 * entries, as saveNow), under that study's key, with the blind state
 * resolveBlind decides (writeMerged). (Opening a saved analysis holds the
 * writes of the study it opens, not of one left before.) Call with that
 * study's lock held.
 */
function saveHeld(studyKey, { held, name }) {
  const build = (latest) => ({ ...combine(latest, held, { studyKey, storedBlind: true }), ...(name ? { name } : {}) });
  const stored = readRecord(studyKey, { fresh: true });
  const owed = owedBlind.get(studyKey)?.length ?? 0;
  let done = !outdated && sameAsStored(stored, withBlindState(studyKey, stored, build(stored)));
  if (done) settleBlind(studyKey, owed);
  else done = Boolean(writeMerged(build, studyKey));
  if (done) heldElsewhere.delete(studyKey);
  else heldElsewhere.set(studyKey, { held, name });
  showStorageWarning();
  return done;
}
/** Try again to store the records of studies left whose write failed (in each one's lock). */
export function retryHeldElsewhere() {
  const left = [...heldElsewhere].filter(([studyKey]) => studyKey !== study?.info?.key);
  return Promise.all(left.map(([studyKey, capture]) => withStudyLock(studyKey, () => (study?.info?.key === studyKey ? saveNow() : saveHeld(studyKey, heldElsewhere.get(studyKey) ?? capture)))));
}
/** Writes of other studies that failed earlier (this page's memory of them): again, now. */
export function writeOthersAgain() {
  for (const key of [...failedWrites.keys()]) {
    const studyKey = /^patworks-online:(.+):logs:v4$/.exec(key)?.[1];
    if (!studyKey || studyKey === info().key) continue;
    // (What was held as the study was left, or logged beside it: with its curation, and never what another tab has removed.)
    if (heldElsewhere.has(studyKey)) {
      saveHeld(studyKey, heldElsewhere.get(studyKey));
      continue;
    }
    const memory = studyRecords.get(studyKey);
    const stored = readRecord(studyKey, { fresh: true });
    if (!memory?.exposures?.length) {
      failedWrites.delete(key);
      continue;
    }
    // A removal or summary made in another tab stands, as in combine(): then only this page's own entries that were never stored are added.
    const removed = (stored?.generation ?? 0) > (generations.get(studyKey) ?? 0);
    const mine = removed ? unstoredOwn(memory.exposures, studyKey) : memory.exposures;
    // (Lock-free, as before; the blind state is decided as for every write.)
    const base = { ...(stored ?? { generation: 0, resetAt: null, audit: true, blind: memory.blind === true, revealed: memory.revealed === true, curation: [] }), exposures: mergeLogs(stored?.exposures, mine), version: (stored?.version ?? 0) + 1 };
    const owed = owedBlind.get(studyKey)?.length ?? 0;
    if (writeRecord(withBlindState(studyKey, stored, base), studyKey)) settleBlind(studyKey, owed);
  }
}
/** Try again all that found no room, before anything but the logs takes it. Resolves once it was tried. */
export async function storeAgain() {
  await saveLogs();
  await retryHeldElsewhere();
  writeOthersAgain();
  showStorageWarning();
}

export function saveNow() {
  if (holdWrites || !study?.info) return false;
  // (Read afresh: the blind state is decided against what is stored now, not a cache a storage event has not yet cleared.)
  const stored = readRecord(info().key, { fresh: true });
  const owed = owedBlind.get(info().key)?.length ?? 0;
  const candidate = withBlindState(info().key, stored, combine(stored, heldRecord(), { storedBlind: true }));
  // (An outdated page always writes: what is stored may be a newer build's record.)
  if (!outdated && sameAsStored(stored, candidate)) {
    settleBlind(info().key, owed);
    holdRecord(candidate);
    unstored = false;
    // All this page holds is stored: an earlier failed write of it no longer matters.
    failedWrites.delete(recordKey(info().key));
    heldElsewhere.delete(info().key);
    showStorageWarning();
    return true;
  }
  const next = writeMerged((latest) => combine(latest, heldRecord(), { storedBlind: true }));
  if (next) {
    holdRecord(next);
    unstored = false;
    heldElsewhere.delete(info().key);
  } else unstored = unstoredOwn(state.exposures).length > 0 || unstoredOwn(state.curationLog).length > 0;
  showStorageWarning();
  snapshot();
  return Boolean(next);
}
export const saveExposures = saveLogs;

/** commitNow, in its turn (a promise of true or false). */
export function commitLogs(entries) {
  const studyKey = info().key;
  // Started before the page turned outdated, it is completed: its entries are owed.
  return withStudyLock(studyKey, () => {
    if (isElsewhere(studyKey)) return false;
    const resolved = typeof entries === "function" ? entries() : entries;
    return resolved ? commitNow(resolved) : false;
  });
}

/**
 * Store new entries together with what is held, in one write; only once
 * stored do they enter the page's logs. False: not stored (the warning says
 * why), and nothing changed. Call with the study's lock held.
 */
export function commitNow({ curation = [], exposures = [], audit = state.audit, blind = null }) {
  const next = writeMerged((stored) => {
    const base = combine(stored, heldRecord());
    return {
      ...base,
      audit: audit || base.audit,
      ...(blind ?? {}),
      exposures: exposures.length ? mergeLogs(base.exposures, exposures) : base.exposures,
      curation: curation.length ? mergeCurationLogs(base.curation, curation) : base.curation,
    };
  });
  if (!next) {
    refusedForSpace = true;
    showStorageWarning();
    return false;
  }
  holdRecord(next);
  refusedForSpace = false;
  unstored = false;
  showStorageWarning();
  snapshot();
  return true;
}

/**
 * Write one stored record. A write that fails (storage full, or none in
 * this browsing mode) is said plainly and stays said until a later write of
 * that record succeeds.
 */
export const failedWrites = new Map(); // storage key -> what it holds
function writeStore(key, value, what, { raw = false } = {}) {
  try {
    localStorage.setItem(key, raw ? value : JSON.stringify(value));
    failedWrites.delete(key);
    return true;
  } catch {
    failedWrites.set(key, what);
    return false;
  }
}

/** Bytes in words: "7.9 MB", "640 kB". */
export const megabytes = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);
// A file refused for want of room (its name): the warning then offers what makes room.
export let roomWanted = null;

// This site's storage: the page's own records and everything else on the
// same address (nothing else is served at patworks.wouh.me; a copy hosted
// elsewhere can share its address with other pages).
export const QUOTA_CHARS = 5242880; // what Chromium and Safari give an origin's localStorage
export function storageSituation() {
  let total = 0;
  let ours = 0;
  const studies = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      const value = localStorage.getItem(key) ?? "";
      const size = key.length + value.length;
      total += size;
      if (key.startsWith("patworks-online:")) ours += size;
      const match = /^patworks-online:(.+):logs:v4$/.exec(key);
      if (match) studies.push({ study: match[1], key, size, name: /"name":"((?:[^"\\]|\\.){1,200})"/.exec(value.slice(0, 600))?.[1] ?? null });
    }
  } catch {
    // no storage
  }
  return { total, ours, others: total - ours, studies: studies.sort((a, b) => b.size - a.size) };
}

// What other modules set (see page-state.js).
export const putRefusedForSpace = (value) => (refusedForSpace = value);
export const putRoomWanted = (value) => (roomWanted = value);
export const putUnstored = (value) => (unstored = value);
export const putHoldWrites = (value) => (holdWrites = value);

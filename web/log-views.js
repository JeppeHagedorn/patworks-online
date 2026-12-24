// The two log lists and their CSV files, the storage warning, and what makes
// room: removing copied entries, or a summary in the place of a long log.

import { isPressed, whenReleased } from "./press.js";
import { curationRecords, info, outdated, result, state, study, studyRecords } from "./page-state.js";
import { SUMMARY_HOW, baseKeyOf, copiedSize, fullKeyOf, isOwn, lockedHere, mergeLogs, nextSeq, orderOf, provenanceText, readRaw, replayCuration, sameModelKey, secret, shortTime, signEntry } from "./log-entries.js";
import { ELSEWHERE, NO_LOCKS, combine, failedWrites, generations, hasLocks, heldElsewhere, heldRecord, holdRecord, isElsewhere, owedBlind, owedHides, owedKept, putRefusedForSpace, putRoomWanted, readRecord, refusedForSpace, roomWanted, saveNow, settleBlind, storageSituation, unstored, updateOutdated, withBlindState, withStudyLock, writeMerged, writeRecord } from "./records.js";
import { HELD_SHOWN, WHY_LONGEST, heldText, holding, keepWaiting, lockAmong, shownEntries, testHidden } from "./locked-model.js";

/** What this module uses of the page; app.js hands it over before it starts. (Only what never changes: see page-state.js.) */
let $, capital, compute, csvCell, curationKey, curationLogText, curationStatus, download, familySeen, followLog, notStored, readNotes, saveAnalysis, slug, splitSubject, updateCuration;
export const connectLogViews = (page) => ({ $, capital, compute, csvCell, curationKey, curationLogText, curationStatus, download, familySeen, followLog, notStored, readNotes, saveAnalysis, slug, splitSubject, updateCuration } = page);

export const kB = (characters) => `${Math.max(1, Math.round((2 * characters) / 1000))} kB`;
const studyName = (studyKey, name = null) => (studyKey === info().key ? info().name : name ?? (studyKey === "beer" ? "beer" : `another study (${studyKey})`));
export const sizeOf = (log) => log.reduce((t, e) => t + fullKeyOf(e).length + 1, 0);
// What a summary of a record frees: its own entries less the summaries that
// replace them (about 260 and 340 characters, and the exclusions kept).
export const summaryGain = (record) => {
  const ownCuration = (record?.curation ?? []).filter(isOwn);
  const kept = JSON.stringify(replayCuration(ownCuration, null)).length;
  const ownBlind = (record?.exposures ?? []).filter(isOwn);
  return sizeOf(ownBlind) + sizeOf(ownCuration) - (260 + kept) - (ownBlind.length ? 340 : 0);
};

let warningWaits = false;
export function showStorageWarning() {
  if (isPressed()) {
    if (!warningWaits) whenReleased(() => ((warningWaits = false), showStorageWarning()));
    warningWaits = true;
    return;
  }
  updateOutdated();
  const box = $("storage-warning");
  if (!box) return;
  const full = failedWrites.size > 0 || refusedForSpace || unstored || heldElsewhere.size > 0;
  const show = full || roomWanted !== null;
  box.hidden = !show;
  if (!show) return;
  const strong = document.createElement("strong");
  strong.textContent = full
    ? "This browser's storage for this site is full (or unavailable), so this page's blind-mode and curation logs could not be stored."
    : `There is not room in this browser's storage for this site to open ${roomWanted}.`;
  const site = storageSituation();
  const own = site.studies.find((u) => u.study === info().key);
  const others = site.studies.filter((u) => u.study !== info().key);
  const copied = copiedSize(state.exposures, state.curationLog);
  const held = { exposures: state.exposures, curation: state.curationLog };
  const parts = [
    strong,
    !full
      ? " Nothing was changed."
      : unstored
        ? " Entries of models shown since are only on this page, and a reload would lose them; Save analysis keeps them (the file holds both logs and the exclusions)."
        : heldElsewhere.size
          ? ""
          : " Nothing was lost: what could not be stored was refused.",
    // A hide that could not be stored yet: this tab keeps it (sessionStorage, across a reload), until a write stores it.
    full && owedHides().length
      ? ` ${owedHides().map((key) => capital(studyName(key, studyRecords.get(key)?.name ?? null))).join(", ")}: the test set is kept hidden in this tab, but that is not stored yet${owedKept ? "; a reload keeps it, closing the tab forgets it" : ", and closing or reloading the tab forgets it"}.`
      : "",
    // Entries of a study left (a Lock, then another file at once) that could not be stored.
    full && heldElsewhere.size
      ? ` Entries of ${[...heldElsewhere].map(([key, c]) => studyName(key, c.name)).join(", ")}, which this page left, are only on this page, and closing or reloading it would lose them: go back to ${heldElsewhere.size > 1 ? "each" : "it"} (stored then, once there is room) and Save analysis there.`
      : "",
    full ? " Until there is room, exclusions and restores, and opening a saved analysis that would change the curation or add to the logs, are refused." : "",
    ` This site's storage holds ${kB(site.total)}: this study's logs ${own ? kB(own.size) : "nothing yet"}${copied ? ` (${kB(copied)} of them copied from saved analyses)` : ""}` +
      `${others.length ? `, other studies' logs ${others.slice(0, 4).map((u) => `${studyName(u.study, u.name)} ${kB(u.size)}`).join(", ")}` : ""}` +
      `, and ${kB(site.others)} that other pages on the same address keep.`,
  ];
  const actions = document.createElement("span");
  actions.className = "storage-actions";
  const button = (label, action) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.addEventListener("click", action);
    actions.append(element);
  };
  // Only what frees this site's storage, and only with Web Locks (see hasLocks).
  if (hasLocks()) {
    if (summaryGain(held) > 500) button(`Save analysis, then summarise this study's logs (frees about ${kB(summaryGain(held))})`, compactLogs);
    if (copied) button(`Remove copied entries (${kB(copied)})`, removeCopiedEntries);
    for (const other of others.slice(0, 4)) {
      const record = readRecord(other.study);
      if (summaryGain(record) > 500) button(`Save the history of ${studyName(other.study, other.name)}, then summarise its logs (frees about ${kB(summaryGain(record))})`, () => summariseOtherStudy(other));
    }
  }
  if (!hasLocks()) {
    parts.push(` ${NO_LOCKS} Save analysis keeps the record; clearing this site's data in the browser's settings (after saving) frees room.`);
  } else if (site.others > site.ours) {
    parts.push(
      ` Most of it is kept by other pages on this address (such as other project pages on the same github.io account), which this page cannot free: after Save analysis, clear this site's data in the browser's settings, or use this page from another address.`,
    );
  } else if (!actions.children.length) {
    parts.push(" Nothing this page keeps can be made smaller: Save analysis keeps the record; clearing this site's data in the browser's settings (after saving) frees it all.");
  }
  if (actions.children.length) parts.push(" To make room:");
  box.replaceChildren(...parts, actions);
}

/** An in-page question (no blocking dialog: other tabs' writes keep arriving meanwhile). Resolves true or false. */
export function ask(text, yes = "Yes", no = "Cancel") {
  const dialog = $("ask");
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  return new Promise((resolve) => {
    const done = (answer) => {
      $("ask-yes").onclick = null;
      $("ask-no").onclick = null;
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    $("ask-yes").onclick = () => done(true);
    $("ask-no").onclick = () => done(false);
    dialog.oncancel = (event) => {
      event.preventDefault();
      done(false);
    };
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    $("ask-no").focus();
  });
}

/** After a remedy freed room: store what the page held only in memory, and say so truthfully. */
function roomFreed(message) {
  putRefusedForSpace(false);
  putRoomWanted(null);
  saveNow();
  // Writes of other studies that failed earlier (this page's memory of them): again, now.
  for (const key of [...failedWrites.keys()]) {
    const studyKey = /^patworks-online:(.+):logs:v4$/.exec(key)?.[1];
    if (!studyKey || studyKey === info().key) continue;
    const memory = studyRecords.get(studyKey);
    const stored = readRecord(studyKey, { fresh: true });
    if (!memory?.exposures?.length) {
      failedWrites.delete(key);
      continue;
    }
    // (Lock-free, as before; the blind state is decided as for every write.)
    const base = { ...(stored ?? { generation: 0, resetAt: null, audit: true, blind: memory.blind === true, revealed: memory.revealed === true, curation: [] }), exposures: mergeLogs(stored?.exposures, memory.exposures), version: (stored?.version ?? 0) + 1 };
    const owed = owedBlind.get(studyKey)?.length ?? 0;
    if (writeRecord(withBlindState(studyKey, stored, base), studyKey)) settleBlind(studyKey, owed);
  }
  keepWaiting(); // (last: what the logs need of the room is theirs)
  showStorageWarning();
  updateBlind();
  curationStatus(message);
}

/** Remove the copied entries of this study from storage (they stay in their files): a new generation. */
export async function removeCopiedEntries() {
  const copied = copiedSize(state.exposures, state.curationLog);
  if (!copied || !hasLocks() || outdated) return;
  const studyKey = info().key; // (the one the question names)
  if (!(await ask(`Remove the ${kB(copied)} of entries copied from saved analyses from this browser's logs for ${info().name}? They stay in the files they came from; this browser's own entries are kept.`, "Remove copied entries"))) return;
  const done = await withStudyLock(studyKey, () => {
    if (isElsewhere(studyKey) || outdated) return false;
    // Read inside the lock: nothing written by another tab meanwhile is lost.
    const next = writeMerged((stored) => {
      const held = combine(stored, heldRecord());
      return { ...held, generation: held.generation + 1, resetAt: new Date().toISOString(), exposures: held.exposures.filter(isOwn), curation: held.curation.filter(isOwn) };
    });
    if (!next) return false;
    holdRecord(next);
    followLog("removing copied entries");
    roomFreed("Copied entries removed from this browser's logs; they remain in the files they came from.");
    return true;
  });
  if (done) return; // (it was, whatever is on screen by now)
  if (isElsewhere(studyKey)) curationStatus(`No copied entries were removed: ${ELSEWHERE}`);
  else {
    putRefusedForSpace(true);
    showStorageWarning();
  }
}

/** Had test results of a study not on screen been seen, by its curation entries (marked when each was made) or by the file's notes of what was shown? */
const seenBefore = (studyKey, ownCuration) => ownCuration.some((entry) => entry.testSeen) || readNotes(baseKeyOf(studyKey)).shown.length > 0;

/**
 * A summary's key with the models of `log` that say what the study opens with (modelToOpen): the one locked last and the last
 * one shown, each if the key stays short enough to be kept (cleanEntry). In the key, as the entries themselves would be
 * dropped when logs are next merged, by an older page too: a summary covers them. Older pages read only its beginning.
 */
function withModels(key, log) {
  const shown = shownEntries(log); // (of any study: this is not always the one on screen)
  const lock = lockAmong(log, shown);
  const last = shown.at(-1);
  for (const [name, entry] of [["lock", lock], ["seen", last && !(lock && sameModelKey(last.key, lock.key)) ? last : null]]) {
    if (entry && key.length + name.length + entry.key.length + 2 <= 300) key += `|${name}=${entry.key}`;
  }
  return key;
}

/**
 * A record with its own entries replaced by two signed summaries (what is
 * excluded, with reasons; whether this browser had locked and seen test
 * results), copied entries kept or not: a new generation.
 */
function summarised(held, studyKey, fileName, keepCopied, at, { downloaded = false } = {}) {
  const ownCuration = held.curation.filter(isOwn);
  const ownBlind = held.exposures.filter(isOwn);
  const now = replayCuration(held.curation, studyKey === info().key ? study.cal.ids : null);
  const top = (log) => log.reduce((m, e) => Math.max(m, orderOf(e) || 0), 0);
  const curationSummary = signEntry(
    {
      at, seq: nextSeq(held.curation), action: "summary", excluded: now.excluded, ranges: now.excludedRanges,
      covers: { seq: top(ownCuration), count: ownCuration.length }, reason: "",
      testSeen: ownBlind.length > 0 || held.revealed === true || seenBefore(studyKey, ownCuration) || (studyKey === info().key && familySeen()), file: fileName,
    },
    { studyKey },
  );
  const blindSummary = ownBlind.length
    ? signEntry(
        {
          at, seq: nextSeq(held.exposures), how: downloaded ? "earlier entries summarised (kept in full in a downloaded log file)" : SUMMARY_HOW,
          model: `${ownBlind.length} entries, ${shortTime(ownBlind[0].at)} to ${shortTime(ownBlind[ownBlind.length - 1].at)}, kept in full in ${fileName}`.slice(0, 300),
          key: withModels(`summary|${lockedHere(held.exposures) ? "locked" : "unlocked"}|${top(ownBlind)}|${ownBlind.length}`, ownBlind),
        },
        { studyKey },
      )
    : null;
  if (!curationSummary?.mac || (blindSummary && !blindSummary.mac)) return null;
  return {
    ...held, generation: held.generation + 1, resetAt: at,
    exposures: [...(keepCopied ? held.exposures.filter((e) => !isOwn(e)) : []), ...(blindSummary ? [blindSummary] : [])],
    // This browser's split entries stay as they are: they say which split is in use (see the split section).
    curation: [...(keepCopied ? held.curation.filter((e) => !isOwn(e)) : []), ...ownCuration.filter((e) => e.split), curationSummary],
  };
}

/**
 * Save the analysis, then replace this study's own entries by a summary.
 * The full history stays in the saved file; nothing in effect changes. The
 * record is read after the answer, inside the study's lock.
 */
async function compactLogs() {
  if (!result || !hasLocks() || outdated) return;
  const studyKey = info().key; // (the one the question names)
  if (!(await ask(`Save the analysis, with both logs in full, and then replace this browser's own log entries for ${info().name} by a summary? What is excluded, the lock and the blind state stay as they are; the full history is in the saved file (keep it).`, "Save and summarise"))) return;
  let fileName = null;
  const done = await withStudyLock(studyKey, async () => {
    if (isElsewhere(studyKey) || outdated || !secret({ create: true })) return false;
    // Saved now, in the lock, from the latest log: everything the summary covers is in the file.
    const fresh = readRecord(studyKey, { fresh: true });
    if (fresh) holdRecord(combine(fresh, heldRecord()));
    // The file's model is the one its log replays to (refitted first if another tab changed it).
    for (let tries = 0; tries < 3 && result && curationKey(result.request?.excluded, result.request?.excludedRanges) !== curationKey(state.excluded, state.excludedRanges); tries++) await compute();
    if (isElsewhere(studyKey) || outdated || !result) return false;
    fileName = saveAnalysis();
    const at = new Date().toISOString();
    // Copied entries are kept if there is room for them.
    const next =
      writeMerged((stored) => summarised(combine(stored, heldRecord()), studyKey, fileName, true, at)) ??
      writeMerged((stored) => summarised(combine(stored, heldRecord()), studyKey, fileName, false, at));
    if (!next) return false;
    holdRecord(next);
    followLog("summarising the logs");
    roomFreed(`This study's own log entries are summarised; the full history is in ${fileName}. What is excluded did not change.`);
    return true;
  });
  if (done) return;
  if (isElsewhere(studyKey)) curationStatus(`Nothing was summarised: ${ELSEWHERE}`);
  else {
    putRefusedForSpace(true);
    showStorageWarning();
    curationStatus(`Nothing was summarised: ${notStored()}`);
  }
}

/** Download another study's full logs, then (once confirmed) summarise them there: its exclusions and blind state are kept. */
async function summariseOtherStudy(other) {
  if (!hasLocks() || outdated) return;
  const name = studyName(other.study, other.name);
  const fileName = `patworks-${slug(other.name ?? other.study)}-logs.json`;
  if (!(await ask(`Download the full logs of ${name} as ${fileName} (a record to keep; the page does not open it), and then replace that study's own log entries in this browser by a summary? Its exclusions, lock and blind state stay as they are.`, "Download and summarise"))) return;
  const done = await withStudyLock(other.study, () => {
    // Downloaded now, in the lock: everything the summary covers is in the file.
    const raw = readRaw(other.key);
    // (On screen by now, the page itself holds its entries: then compactLogs is the way.)
    if (raw === null || outdated || !isElsewhere(other.study)) return false;
    download(fileName, raw + "\n", "application/json");
    const next = writeMerged((stored) => (stored ? summarised(stored, other.study, fileName, true, new Date().toISOString(), { downloaded: true }) : null), other.study);
    if (!next) return false;
    // This page's memory of that study is replaced by the record.
    studyRecords.delete(other.study);
    curationRecords.delete(other.study);
    generations.set(other.study, next.generation);
    roomFreed(`The logs of ${name} are summarised; their full history is in ${fileName}.`);
    return true;
  });
  if (done) return;
  if (!isElsewhere(other.study)) curationStatus(`The logs of ${name} were not summarised: it was opened before it could be stored. Nothing changed.`);
  else {
    putRefusedForSpace(true);
    showStorageWarning();
  }
}

export function updateBlind() {
  const hidden = testHidden();
  $("blind").checked = state.blind;
  // Outdated: no Lock (it would need a log entry), only Reload.
  // (While test results are held back it keeps its place: the next result must not bring or take it, nor move what is below.)
  const holds = holding && state.blind && state.revealed && !outdated;
  $("reveal").hidden = !(hidden || holds) || outdated;
  $("reveal").style.visibility = hidden ? "" : "hidden";
  $("reblind").hidden = !(state.blind && state.revealed) || outdated;
  const status = $("blind-status");
  status.hidden = !state.audit;
  if (!state.audit) return;
  status.classList.toggle("active", hidden);
  const lead = document.createElement("strong");
  lead.textContent = hidden
    ? "Blind: test outcomes are hidden."
    : state.blind
      ? "Unblinded."
      : "Blind mode is off.";
  const parts = [lead];
  const words = !hidden ? (holds ? HELD_SHOWN : "") : holds ? ` ${heldText()}` : " Choose the model on the calibration data, then Lock and show test results.";
  if (words) parts.push(words);
  // For the same reason the box has the room of the longest sentence it can say.
  if (holds) {
    const said = document.createElement("span");
    said.append(...parts.splice(0));
    const room = document.createElement("i");
    room.dataset.lead = "Blind: test outcomes are hidden.";
    room.dataset.room = ` ${heldText(WHY_LONGEST)}`;
    const both = document.createElement("span");
    both.className = "room";
    both.append(said, room);
    parts.push(both);
  }
  // Rebuilt only when something it shows changed; long logs show their latest entries.
  const signature = [hidden, words, holds, state.blind, state.revealed, state.exposures, logPage.blind];
  if (blindDrawn && blindDrawn.every((value, i) => value === signature[i])) return;
  blindDrawn = signature;
  if (state.exposures.length) {
    parts.push(` Exposure log, ${state.exposures.length} entr${state.exposures.length > 1 ? "ies" : "y"}:`);
    parts.push(...logList(state.exposures, blindLogText, "blind"));
  } else {
    parts.push(familySeen() ? " Test results of this study were on screen in this browser before; what is excluded or restored now is logged as decided after seeing them." : " No test results seen yet.");
  }
  status.replaceChildren(...parts);
  // The list keeps its height (style.css), so an entry added by a result moves nothing: its latest entries are in view.
  const list = $("blind-log-list");
  if (list && logPage.blind === null) list.scrollTop = list.scrollHeight;
}

export const blindLogText = (entry) => `${entry.model}: ${entry.how}, ${shortTime(entry.at)}${provenanceText(entry)}`;

// Long logs are shown a page of LOG_SHOWN entries at a time (the latest
// first), each entry in full; every entry is reachable with Earlier and
// Later, and the whole log downloads as a CSV file. The page never draws
// more than one page, so it does not slow down with the log.
const LOG_SHOWN = 200;
export const logPage = { blind: null, curation: null }; // index of the first entry shown; null: the latest page
let blindDrawn = null;
export let curationDrawn = null;
export function logList(log, text, which) {
  const total = log.length;
  const latest = Math.max(0, total - LOG_SHOWN);
  const from = logPage[which] === null ? latest : Math.max(0, Math.min(logPage[which], latest));
  const to = Math.min(total, from + LOG_SHOWN);
  const list = document.createElement("ol");
  list.start = from + 1;
  list.id = `${which}-log-list`;
  list.tabIndex = -1;
  for (let i = from; i < to; i++) {
    const item = document.createElement("li");
    item.setAttribute("aria-setsize", String(total));
    item.setAttribute("aria-posinset", String(i + 1));
    item.textContent = text(log[i]);
    list.append(item);
  }
  if (total <= LOG_SHOWN) return [list];
  const pages = document.createElement("div");
  pages.className = "log-pages";
  const button = (label, id, target, disabled) => {
    const element = document.createElement("button");
    element.type = "button";
    element.id = id;
    element.textContent = label;
    element.disabled = disabled;
    element.addEventListener("click", () => {
      logPage[which] = target;
      if (which === "blind") {
        blindDrawn = null;
        updateBlind();
      } else {
        curationDrawn = null;
        updateCuration();
      }
      // Keep the focus on the pager: on this button, or (when it is now
      // disabled) on the nearest enabled one, or on the list itself.
      const order = [id, ...[`${which}-later`, `${which}-earlier`, `${which}-latest`].filter((other) => other !== id)];
      const next = order.map((other) => $(other)).find((element) => element && !element.disabled);
      (next ?? $(`${which}-log-list`))?.focus();
    });
    return element;
  };
  const where = document.createElement("span");
  where.className = "hint";
  where.textContent = `Entries ${from + 1}–${to} of ${total}.`;
  const download = document.createElement("button");
  download.type = "button";
  download.textContent = "Download the log (CSV)";
  download.addEventListener("click", () => downloadLog(which));
  pages.append(
    where,
    button("Earlier entries", `${which}-earlier`, Math.max(0, from - LOG_SHOWN), from === 0),
    button("Later entries", `${which}-later`, to >= total ? null : to, to >= total),
    button("Latest", `${which}-latest`, null, from === latest),
    download,
  );
  return [pages, list];
}

/** A log as CSV: one row per entry, the columns as the README lists them. */
export function logCsv(which) {
  const header = ["n", "time", "kind", "subject", "reason", "test_seen", "by_opening", "saved_in", "recorded", "from_file", "notes"];
  const rows =
    which === "blind"
      ? state.exposures.map((e, i) => [
          i + 1, e.at, csvCell(e.how), csvCell(e.model), "", "", "", "", e.imported ? "copied" : "own", csvCell(e.imported ?? ""), csvCell(provenanceText(e).replace(/^ \(|\)$/g, "")),
        ])
      : state.curationLog.map((e, i) => {
          const summary = e.action === "summary";
          return [
            i + 1, e.at, e.action,
            csvCell(summary ? curationLogText(e, shortTime) : e.split ? splitSubject(e) : e.id ?? `${e.range[0]}-${e.range[1]}`),
            csvCell(e.reason), e.testSeen ? "1" : "0",
            // A summary's file is where the entries it covers are kept; another entry's, the file whose opening made the change.
            summary ? "" : csvCell(e.file ?? ""), summary ? csvCell(e.file ?? "") : "",
            e.imported ? "copied" : "own", csvCell(e.imported ?? ""), csvCell(provenanceText(e).replace(/^ \(|\)$/g, "")),
          ];
        });
  return [header.join(","), ...rows.map((r) => r.join(","))].join("\n") + "\n";
}
function downloadLog(which) {
  download(`patworks-${slug(info().name)}-${which === "blind" ? "blind-mode" : "curation"}-log.csv`, logCsv(which), "text/csv");
}

// What other modules set (see page-state.js).
export const putCurationDrawn = (value) => (curationDrawn = value);

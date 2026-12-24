// What this browser keeps of the models it showed or locked (cross-validation
// designs, recipes), the model with which a study locked here opens, and what
// the page may show of an opened file until its own model is locked.

import { NOISE_REMOVED, beforeCorrection, changedNumbers, recipeCounts, nearestIndex, keptRanges } from "./analysis.js";
import { BATCH_UNITS, batchDigest } from "./batches.js";
import { beforeBatches, hasTest, info, outdated, putBeforeBatches, result, state, study } from "./page-state.js";
import { SHOWN_HOW, SUMMARY_KINDS, cleanReason, cleanTime, lockedHere, ownExposures, readJson, readRaw, sameModelKey, shortTime } from "./log-entries.js";
import { failedWrites, storeAgain } from "./records.js";

/** What this module uses of the page; app.js hands it over before it starts. (Only what never changes: see page-state.js.) */
let $, BATCH_DEFAULTS, MAX_FOLDS, MAX_LOO_BATCHES, RECIPE, UNIT_LABELS, batchSituation, designSignature, displayed, dividesOwnBatches, keptForGiven, keptRecipe, keyOf, modelKey, modelRow, sameSetting, settingsOfKey, settingsWords, splitBase, stepWithoutBatches, typedReason, unitOf;
export const connectLockedModel = (page) => ({ $, BATCH_DEFAULTS, MAX_FOLDS, MAX_LOO_BATCHES, RECIPE, UNIT_LABELS, batchSituation, designSignature, displayed, dividesOwnBatches, keptForGiven, keptRecipe, keyOf, modelKey, modelRow, sameSetting, settingsOfKey, settingsWords, splitBase, stepWithoutBatches, typedReason, unitOf } = page);

// A locked study can open with a model whose test results were not seen here (openShownModel). From then until a lock,
// a model shows its test results only if this browser's log says that they were seen. The record knows nothing of it.
export let holding = false;
/** While that lasts: are the test results of the model with this key held back? (Also of one no longer on screen, that a card still shows a result of.) */
export const isHeldBack = (key) => holding && state.blind && !shownModel(key);
let heldFor = []; // [result, log, answer]
export function heldBack() {
  if (!holding || !state.blind) return false;
  if (!result) return true;
  if (heldFor[0] !== result || heldFor[1] !== state.exposures) heldFor = [result, state.exposures, isHeldBack(modelKey())];
  return heldFor[2];
}
// An outdated page (a newer build runs in another tab) shows no test results: it could not log them.
export const testHidden = () => outdated || (state.blind && !state.revealed) || heldBack();

// How this browser has cross-validated a file with batches, beside its logs: `since`, when a page that
// checks batches first fitted it (what its logs hold from before then has the row-wise design of that
// time); `whole`, whether its batches were ever kept whole; and `rows`, the designs by row it was fitted
// with (the latest last), which a model's key does not tell apart: { for: designSignature(), source, unit,
// reason, and unitOlder: its unit came with an older design, no one chose it }. Every split of the file is in the same list (a signature names its study).
const designsKey = (baseKey) => `patworks-online:${baseKey}:batch-designs:v1`;
const MAX_KEPT_DESIGNS = 50;
const heldDesigns = new Map(); // base study key -> what could not be stored (storage full or missing)
export function readDesigns() {
  const baseKey = splitBase().info.key;
  const raw = heldDesigns.get(baseKey) ?? readJson(designsKey(baseKey));
  const rows = (Array.isArray(raw?.rows) ? raw.rows : [])
    .filter((d) => d && typeof d.for === "string" && d.for.length <= 1000 && ["column", "none"].includes(d.source) && BATCH_UNITS.includes(d.unit))
    .map((d) => ({ for: d.for, source: d.source, unit: d.unit, reason: cleanReason(d.reason) || null, ...(d.unitOlder === true ? { unitOlder: true } : {}) }));
  return { since: cleanTime(raw?.since), whole: raw?.whole === true, rows };
}
/** The design by row last fitted here for one of these signatures, or null. */
export const keptDesign = (...signatures) => {
  const rows = readDesigns().rows.filter((d) => signatures.includes(d.for));
  // (An old file opened since does not outrank a design that has its own reason.)
  return rows.findLast((d) => !d.reason || typedReason(d.reason)) ?? rows.at(-1) ?? null;
};
/** Keep the design just fitted (before its test results are shown and logged). An old file with the same design does not replace a typed reason, nor the unit chosen with it. */
export function keepDesign({ kind, whole, reason, settings }) {
  const baseKey = splitBase().info.key;
  const held = readDesigns();
  if (reason && !typedReason(reason) && held.rows.some((d) => d.for === designSignature() && typedReason(d.reason))) return;
  // Batches of one row each are the designs by row themselves: only `since` is kept (a file that was given them
  // opens without them: openShownModel), unless there is a reason: for a design that divides the file's own column.
  const plain = kind === "single" && !reason;
  const mine = { for: designSignature(), source: settings.batchSource, unit: settings.batchUnit, reason, ...(settings.batchUnitOf === designSignature() ? { unitOlder: true } : {}) };
  const next = { since: held.since ?? new Date().toISOString(), whole: held.whole || whole, rows: whole || plain ? held.rows : [...held.rows.filter((d) => d.for !== mine.for), mine].slice(-MAX_KEPT_DESIGNS) };
  if (JSON.stringify(next) === JSON.stringify(held)) return;
  try {
    localStorage.setItem(designsKey(baseKey), JSON.stringify(next));
    heldDesigns.delete(baseKey);
  } catch {
    heldDesigns.set(baseKey, next); // kept as long as this page
  }
}

/** The whole-batch design of a study that has none yet: one batch at a time up to 20 batches, else every k-th. */
export const firstDesign = (count) => ({ cvMethod: count <= MAX_LOO_BATCHES ? "loo" : "venetian", folds: Math.max(2, Math.min(state.folds, MAX_FOLDS)) });

/** Those entries, each with the key of a model; also one for each model that a summary names, with `before` (only the time of the summary is known). */
export const shownEntries = (log) =>
  ownExposures(log).flatMap((entry) => {
    const named = SUMMARY_KINDS.has(entry.how)
      ? [...entry.key.matchAll(/\|(lock|seen)=(.*?)(?=\|seen=|$)/g)].map(([, name, key]) => ({ ...entry, key, how: name === "lock" ? "locked" : "seen after locking", before: true }))
      : SHOWN_HOW.has(entry.how) ? [entry] : [];
    // (The key of a decision or of a transfer made with a model is not the model's; one that was too long to be kept is empty.)
    return named.filter(({ key }) => key.split("|").length > 6 && key.split("|").slice(7).every((part) => /^(x\d+|r|m|c|s|b|p):/.test(part)));
  });
/** The models of the study on screen whose test results this browser showed, by its log: { entry, settings }, oldest first. */
const shownModels = (log = state.exposures) =>
  shownEntries(log).flatMap((entry) => {
    const settings = settingsOfKey(entry.key);
    return settings ? [{ entry: entry.before ? { ...entry, model: settingsWords(settings, entry.key) } : entry, settings }] : [];
  });
/** The latest of them with this key, or null. */
const shownModel = (key, shown = shownModels()) => shown.findLast(({ entry }) => sameModelKey(entry.key, key)) ?? null;
/** The entry of the last lock here, which can be a summary; and the same of `shown`, the entries that name a model. */
const lockEntry = (log) => ownExposures(log).findLast((e) => e.how === "locked" || (SUMMARY_KINDS.has(e.how) && e.key.startsWith("summary|locked|"))) ?? null;
export const lockAmong = (log, shown) => ((last) => (last && shown.findLast((e) => e.how === "locked" && e.at === last.at && e.seq === last.seq)) ?? null)(lockEntry(log));
/** The model locked last here, or null: never locked, or the log no longer says which (lockUnread). */
function lastLock(shown = shownModels()) {
  const entry = lockAmong(state.exposures, shown.map((model) => model.entry));
  return shown.find((model) => model.entry === entry) ?? null;
}
/** Why the log does not say which model was locked last here, or "". */
function lockUnread() {
  const last = lockEntry(state.exposures);
  if (!last || lastLock()) return "";
  const named = lockAmong(state.exposures, shownEntries(state.exposures)); // (a summary names the key of its lock)
  if (named?.key.startsWith(`${RECIPE}|`) && !recipeOfKey(named.key)) return `it was made with a ${/^recipe .*?\)(?=, )/.exec(named.model)?.[0] ?? "recipe"}, which this browser no longer has: open the recipe file again to get it back`;
  return last.how === "locked" ? "that entry cannot be read" : "its entries were summarised";
}

/** The key a logged model's settings give now: with the exclusions, the split and the batches the study has. */
function keyNow({ entry, settings }) {
  const [a, b] = [settings.from, settings.to].map((value) => nearestIndex(study.axis, value));
  const whole = settings.whole && Boolean(study.cal.groups);
  const kept = study.cal.ids.filter(modelRow());
  const labels = whole ? new Set(study.cal.groups.filter(modelRow())).size : 0;
  const folds = settings.cvMethod === "loo" ? (whole ? labels : kept.length) : Number(entry.key.split("|")[4]);
  return keyOf(
    {
      ...settings, from: study.axis[a], to: study.axis[b], excluded: state.excluded, ranges: keptRanges(study.axis.slice(a, b + 1), state.excludedRanges),
      batch: whole ? { whole, digest: batchDigest(study.cal.groups) } : null,
    },
    whole && settings.cvMethod !== "loo" ? Math.min(folds, labels) : folds,
    settings.lv,
  );
}
/**
 * Is this the design by row of a model that had batches given in the page, in a study whose own batches it divides? (A key does not
 * name the batches of a model by row.) No reason was given for that, so it cannot come back.
 */
function hadGivenBatches({ settings }) {
  if (settings.whole) return false;
  const was = { ...state };
  const { cvMethod, folds = state.folds, seed = state.seed } = settings;
  Object.assign(state, BATCH_DEFAULTS, { cvMethod, folds, seed, batchWhole: false });
  const answer = batchSituation()?.kind === "batches" && !keptDesign(designSignature({ source: "column" }), designSignature({ source: "none" })) && keptForGiven() && dividesOwnBatches();
  Object.assign(state, was);
  return answer;
}
/** Do its settings still give the very same model? */
const isStill = (model) => sameModelKey(model.entry.key, keyNow(model)) && !stepWithoutBatches(model.settings.recipe) && !hadGivenBatches(model);
/**
 * The model a locked study opens with: the one locked last, if it can still be built. Else, as the exclusions or the batches
 * are others now, those settings without what is excluded now, if that model was seen here too (with the same count, or
 * with the one it was seen with); else the last one seen that can be built; else the settings that were locked, whose test
 * results are then held back (checkOpening). Not simply the last one seen: earlier versions of this page showed, and logged, their
 * default at every reload of a locked study. Null: the log names none.
 */
export function modelToOpen() {
  const shown = shownModels();
  const lock = lastLock(shown);
  if (!lock) return shown.findLast(isStill) ?? shown.findLast(canFit) ?? null;
  if (isStill(lock)) return lock;
  if (!hadGivenBatches(lock)) {
    const now = keyNow(lock);
    const same = shownModel(now, shown) ?? shown.findLast(({ entry }) => sameModelKey(withoutCount(entry.key), withoutCount(now)));
    if (same) return same;
  }
  return shown.findLast(isStill) ?? (canFit(lock) ? lock : null);
}
/** Whether the settings of a logged model can be fitted at all: a recipe takes no excluded variables, and its steps may need batches. */
export const canFit = ({ settings }) => {
  if (!settings.recipe) return true;
  if (stepWithoutBatches(settings.recipe)) return false;
  const [a, b] = [settings.from, settings.to].map((value) => nearestIndex(study.axis, value));
  return keptRanges(study.axis.slice(Math.min(a, b), Math.max(a, b) + 1), state.excludedRanges) === null;
};
const withoutCount = (key) => key.split("|").filter((_, i) => i !== 6).join("|");

// What the key of the model locked last does not say, beside the log (an entry with more fields would be another entry to older pages, which
// would then hold it twice): how its number of components was chosen, the unit in which the errors of its batches were given, and how many
// components its recipe goes up to. Used only for that very key.
const lockedHowKey = () => `patworks-online:${info().key}:locked-how:v1`;
export function keepHow() {
  const { lv, kept, batch, recipe } = displayed();
  try {
    localStorage.setItem(lockedHowKey(), JSON.stringify({ key: modelKey(), ...(kept ? {} : { lv }), ...(batch?.kind === "batches" ? { unit: batch.unit } : {}), ...(recipe ? { upTo: recipeCounts(recipe) } : {}) }));
  } catch {
    // (No room: the study opens with the count itself, and says the unit.)
  }
}
/** { rule: "auto" or "vandervoet", or `byHand`; unit }: what is known of a logged model. */
function howOf({ entry }) {
  const kept = readJson(lockedHowKey());
  if (!kept || kept.key !== entry.key) return {};
  return { ...(["auto", "vandervoet"].includes(kept.lv) ? { rule: kept.lv } : {}), byHand: Number.isInteger(kept.lv), ...(BATCH_UNITS.includes(kept.unit) ? { unit: kept.unit } : {}) };
}

// The recipes of the models in this study's log, beside it: a key has only the digest of the steps, and a locked study must open
// with the model that was locked. The latest last. The digest leaves out the number of components a recipe goes up to, so the same
// steps with another number are kept beside it. When they take too much room, that of the last lock stays, then the latest ones that
// fit (of a locked one that does not fit, the page says that the recipe has to be opened again).
const recipesKey = () => `patworks-online:${info().key}:recipes:v1`;
const RECIPES_ROOM = { count: 20, characters: 500000 };
// Read, and each checked against its digest, once per stored text: every logged model asks for its recipe at every redraw.
// `whole`: recipe -> whether it is what it says; `tried`: the recipe that was found to be too large (keepAgain).
let recipesRead = { text: null, kept: [], whole: new Map(), tried: null };
function storedRecipes() {
  const text = readRaw(recipesKey());
  if (text !== recipesRead.text) {
    const kept = readJson(recipesKey());
    recipesRead = { text, kept: Array.isArray(kept) ? kept.filter((recipe) => recipe?.model) : [], whole: new Map(), tried: null };
  }
  return recipesRead;
}
/** Are the steps of a stored recipe those of its digest? */
function isWhole(recipe) {
  const { whole } = recipesRead;
  if (!whole.has(recipe)) whole.set(recipe, keptRecipe(recipe) !== null);
  return whole.get(recipe);
}
const sameRecipe = (a, b) => a.digest === b.digest && recipeCounts(a) === recipeCounts(b);
let recipeWaits = null; // a recipe that would be kept if this browser's storage had room: tried again at every redraw, and by keepWaiting()
/** Keep the recipe of the model on screen, which is about to be logged (`how`), or is in the log already. False: it is too large to be kept, beside the locked one. */
export function keepRecipe(how = null) {
  const recipe = result?.request?.recipe;
  if (!recipe) return true;
  const all = [...storedRecipes().kept.filter((other) => !sameRecipe(other, recipe)), recipe];
  const lock = how === "locked" ? recipe : recipeOfKey(lockAmong(state.exposures, shownEntries(state.exposures))?.key);
  const isLock = (one) => lock !== null && sameRecipe(one, lock);
  const texts = new Map();
  let room = RECIPES_ROOM.characters - 1; // (the brackets, less the comma the last one does not have)
  for (const one of [...all.filter(isLock), ...all.filter((other) => !isLock(other)).reverse()]) {
    const text = JSON.stringify(one);
    if (texts.size === RECIPES_ROOM.count || text.length + 1 > room) continue;
    texts.set(one, text);
    room -= text.length + 1;
  }
  try {
    localStorage.setItem(recipesKey(), `[${all.filter((one) => texts.has(one)).map((one) => texts.get(one)).join(",")}]`);
    recipeWaits = null;
  } catch {
    recipeWaits = texts.has(recipe) ? recipe : null;
  }
  return texts.has(recipe);
}
/** Try again to keep the recipe on screen that the storage had no room for. */
export function keepWaiting() {
  if (recipeWaits && recipeWaits === result?.request?.recipe) keepRecipe();
}
/** A model that is in the log already logs nothing new: its recipe is kept again here if this browser had lost it (its file was opened again). */
export function keepAgain() {
  const recipe = result?.request?.recipe;
  if (!recipe) return;
  const { kept, tried } = storedRecipes();
  if (tried === recipe || kept.some((other) => sameRecipe(other, recipe) && isWhole(other))) return;
  const keep = () => {
    if (result?.request?.recipe === recipe) storedRecipes().tried = keepRecipe() ? null : recipe;
  };
  if (!failedWrites.size) return keep();
  // Log entries that found no room come first (another tab may have made some since).
  recipeWaits = recipe;
  storeAgain().then(keep);
}
/**
 * The recipe of a logged model, by its key: the one in use, or one kept beside the log; null when this browser has it no more. It must
 * go up to the number of components in the key; for the model locked last, the one that was locked comes before others with its steps.
 */
export function recipeOfKey(key) {
  const [preprocess, , , , , , lv, ...rest] = String(key ?? "").split("|");
  const digest = rest.find((part) => part.startsWith("p:"))?.slice(2);
  if (preprocess !== RECIPE || !digest) return null;
  const how = readJson(lockedHowKey());
  const upTo = how?.key === key && Number.isInteger(how.upTo) ? how.upTo : null;
  const fits = (recipe) => recipe?.digest === digest && recipeCounts(recipe) >= Number(lv || 1);
  const asLocked = (recipe) => upTo === null || recipeCounts(recipe) === upTo;
  const own = [result?.request?.recipe, state.recipe].filter(fits);
  if (own.some(asLocked)) return own.find(asLocked);
  const kept = storedRecipes().kept.filter(fits).reverse();
  return kept.find((recipe) => asLocked(recipe) && isWhole(recipe)) ?? own[0] ?? kept.find(isWhole) ?? null;
}

// How the locked study on screen opened: { pick: modelToOpen(), rule, unit, linked: the address names a model, own: a reload that
// brings its own settings, failed: its first fit did, key: of its first model, seen: the logged model that was }; null for a study never locked here.
export let opened = null;
export let opening = false; // until the first result of a study whose test results may have to be held back (checkOpening)
export let openedKey = null; // the model it opened with, while that is on screen, if it was seen here before
export let keptCount = null; // the number of components that came from the log without its rule: neither chosen by a rule nor by the person
/** The number of components (or its rule) of a logged model, for this study only. */
export function bringCount(lv, kept) {
  putBeforeBatches(beforeBatches ?? { design: {}, replaced: [] });
  const brought = beforeBatches.replaced.find(([key]) => key === "lv");
  const was = brought && brought[2] === state.lv ? brought[1] : state.lv;
  state.lv = lv;
  keptCount = kept ? lv : null;
  beforeBatches.replaced = [...beforeBatches.replaced.filter(([key]) => key !== "lv"), ...(was === lv ? [] : [["lv", was, lv]])];
}
/** Before the first fit of a study: if a model was locked here and test results are shown, the settings of modelToOpen(). A study never locked here starts with those it has; `kept`: its number of components came from the log already. */
export function openShownModel({ linked = false, own = false, kept = false } = {}) {
  opened = null;
  openedKey = null;
  keptCount = kept ? state.lv : null;
  holding = false;
  opening = false;
  if (!hasTest() || testHidden()) return;
  if (!lockedHere()) {
    // (Its test results were shown by a saved analysis, say. With batches it can open with another model than those seen.)
    opening = state.blind && Boolean(info().batches || readDesigns().since);
    return;
  }
  opening = true;
  const pick = modelToOpen();
  opened = { pick, linked, own, key: null, seen: null, ...(pick ? howOf(pick) : {}) };
  if (linked || own || !pick) return;
  if (info().batches) {
    // (openBatchDesign has set the model.)
    if (opened.unit && opened.unit !== state.batchUnit) Object.assign(state, { batchUnit: opened.unit, batchUnitOf: null });
  } else {
    const { whole: _whole, ...settings } = pick.settings;
    const was = Object.fromEntries(Object.keys(settings).filter((key) => key !== "from" && key !== "to").map((key) => [key, state[key]]));
    Object.assign(state, settings);
    putBeforeBatches({ design: {}, replaced: Object.keys(was).filter((key) => !sameSetting(state[key], was[key])).map((key) => [key, was[key], state[key]]) });
  }
  bringCount(opened.rule ?? pick.settings.lv, !opened.rule && !opened.byHand);
}
/**
 * The first result of a study that opens, before anything of it is drawn: seen here before (then nothing is logged), or its test results are
 * held back. False: the locked count is to be fitted, as its rule gives another one here than it did then.
 */
export function checkOpening() {
  if (!opening) return true;
  const key = modelKey();
  const seen = shownModel(key);
  const { pick, rule, linked, own } = opened ?? {};
  if (!seen && rule && !linked && !own && state.lv === rule && sameModelKey(withoutCount(key), withoutCount(pick.entry.key)) && result.pls.numComponents !== pick.settings.lv) {
    bringCount(pick.settings.lv, true);
    return false;
  }
  opening = false;
  if (opened) Object.assign(opened, { key, seen });
  if (seen) openedKey = opened && key;
  else if (state.blind) {
    holding = true;
    if (state.selected?.set === "test") state.selected = null;
  }
  return true;
}

export const HELD_SHOWN = " Models whose test results were not seen here stay hidden until you lock one.";
const WHY = {
  address: "the address of the page names this one",
  given: "that one had batches that were given in the page",
  batches: "that one had other batches",
  exclusions: "the exclusions were changed since",
  unfitted: "that one could not be fitted when it was opened",
  unbuilt: "that one cannot be built here any more",
  chosen: "another one was chosen",
};
export const WHY_LONGEST = Object.values(WHY).reduce((a, b) => (b.length > a.length ? b : a));
/** Why the model on screen is not the one locked last (`lock`). */
function whyNotLocked(lock) {
  const first = opened?.key != null && sameModelKey(opened.key, modelKey());
  if (first && opened.linked) return WHY.address;
  if (isStill(lock)) return first && opened.failed ? WHY.unfitted : WHY.chosen;
  if ((lock.settings.whole && !info().batches) || stepWithoutBatches(lock.settings.recipe) || hadGivenBatches(lock)) return WHY.given;
  const curation = (key) => key.split("|").filter((part) => /^(x\d+|r):/.test(part)).join("|");
  if (curation(lock.entry.key) !== curation(keyNow(lock))) return WHY.exclusions;
  return lock.settings.whole ? WHY.batches : WHY.unbuilt;
}
/** "on 23 Dec, 14:36", or "before …" when a summary names it. */
const whenLogged = ({ entry }) => `${entry.before ? "before" : "on"} ${shortTime(entry.at)}`;
/** Why test results are held back, in the blind mode box. */
export function heldText(why = null) {
  const lock = lastLock();
  if (lock) return `This is not the model locked here ${whenLogged(lock)} (${lock.entry.model}): ${why ?? whyNotLocked(lock)}. Its test results were not seen here; lock it to see them.`;
  const unread = lockUnread();
  const said = unread.startsWith("it was made with") ? `The model locked here cannot be built again: ${unread}. ` : `The log no longer says which model was locked here (${unread}). `;
  return `${unread ? said : ""}Test results of the model on screen were not seen here; lock it to see them.`;
}
let openedSaid = ""; // what openedText said last, for a change of the calibration and test rows, which takes it away
/** What opening a study says of the model it opened with. In the past tense: it stays when another model is chosen. "" for one never locked here. */
export function openedText(study_ = "It") {
  openedSaid = "";
  if (!result || !(opened || holding)) return "";
  const said = [];
  if (heldBack()) said.push("It opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why.");
  else if (opened?.seen) {
    const { seen } = opened;
    const lock = lastLock();
    const unread = lockUnread();
    if (lock && sameModelKey(lock.entry.key, seen.entry.key)) {
      said.push(`It opened with the model locked here ${whenLogged(lock)}: ${lock.entry.model}. Its test results were seen then; opening it showed nothing new.`);
    } else {
      if (unread) said.push(unread.startsWith("it was made with") ? `The model locked here cannot be built again: ${unread}.` : `The log no longer says which model was locked here (${unread}).`);
      else if (lock) said.push(`It did not open with the model locked here ${whenLogged(lock)} (${lock.entry.model}): ${whyNotLocked(lock)}.`);
      said.push(`It opened with a model whose test results were seen here ${whenLogged(seen)}: ${seen.entry.model}. Opening it showed nothing new.`);
    }
    const { recipe, preprocess } = seen.settings;
    if (beforeCorrection(seen.entry.at) && changedNumbers(preprocess, recipe && [...recipe.steps, recipe.model]) === NOISE_REMOVED) {
      said.push("Since then a rounding fault after a linear baseline was corrected, so its test result can differ a little from the one you saw.");
    }
    if (result.request.batch?.whole && result.units && !howOf(seen).unit) said.push(`Its errors are given with ${UNIT_LABELS[unitOf()]}; the log's own words say how they were given then.`);
  } else if (opened) {
    // (With blind mode off nothing is held back: another model is on screen, with its test results.)
    const unread = lockUnread();
    if (unread.startsWith("it was made with")) said.push(`The model locked here cannot be built again: ${unread}.`);
  }
  if (!said.length) return "";
  openedSaid = ` ${said.join(" ").replace(/\bIt (opened|did not open)/, `${study_} $1`)}`;
  return openedSaid;
}

/** The status line of the file no longer says how the roles just left had opened. */
export function leaveOpenedText() {
  const status = $("file-status");
  if (openedSaid && status.textContent.includes(openedSaid.trim())) status.textContent = status.textContent.replace(openedSaid.trim(), "").trim();
}

// What other modules set (see page-state.js).
export const putHolding = (value) => (holding = value);
export const putOpenedKey = (value) => (openedKey = value);
export const putKeptCount = (value) => (keptCount = value);

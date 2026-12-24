// PATworks Online: page logic. Numerical work happens in analysis.js, which
// calls the WebAssembly module; this file owns the controls, the linked
// charts, the selected beer, the tables and the code panel. patworks.js is
// the public API the code panel writes against.

import * as wasm from "./pkg/patworks_wasm.js";
import * as pw from "./patworks.js";
import { canonicalStep, declared } from "./contract.js";
import { RECIPE_MODELS, capitalised, isClassifier, isRecipeModel, recipeCounts, recipeModelWords, oneLine, analyze, VAN_DER_VOET, prepareStudy, studyFromDataset, nearestIndex, keptRanges, parsePreprocess, preprocessToken, isPreprocessToken, canonicalPreprocess, describePreprocess, preprocessCalls, isFirstGrammarToken, isFirstCardToken, preprocessAxisProblem, isModelKind, parseClasses, canonicalClasses, thresholdRanges, MAX_CUTS, compareClasses, classLabelsOf } from "./analysis.js";
import { attachPreprocessingCard, showPreprocessing } from "./prep-card.js";
import { fitNumberFields } from "./analysis.js";
// The minus sign U+2212 in numeric fields (see acceptMinusSign).
import { asciiMinus, acceptMinusSign } from "./analysis.js";
import { BATCH_UNITS, batchCodes, batchDigest, batchSummary, batchTable, batchesFromPattern, batchesFromRuns, batchesFromTable, digest32, errorsOf, leakedBatches, sharedBatches, suggestPattern, wholeBatchFolds } from "./batches.js";
import { readBatchTable } from "./csv.js";
import { Chart as BaseChart, marker, padded, rampColor, rampGradient, readTheme } from "./plot.js";
import { isPressed, released, watchPresses, whenReleased } from "./press.js";
import { attachScriptCell, runShownCode } from "./script-cell.js";
import { LIMITS as JCAMP_LIMITS } from "./jcamp.js";
import { LIMITS as SPC_LIMITS } from "./spc.js";
import { LIMITS as OPUS_LIMITS } from "./opus.js";
import { LIMITS as MRSPECTRA_LIMITS } from "./mrspectra.js";

const MAX_COMPONENTS = 10;
const PCA_COMPONENTS = 6;
const MIN_WINDOW_COLUMNS = 10;
const CV_LABELS = { venetian: "venetian blinds", contiguous: "contiguous blocks", kfold: "shuffled k-fold", loo: "leave-one-out" };

const $ = (id) => document.getElementById(id);

const state = {
  preprocess: "snv",
  recipe: null, // steps that the controls cannot show, in the place of the preprocessing (which then keeps what the hidden controls have) and of the model's options: see chainOf
  model: "pls", // the model: "pls" or "pcr" (regression), "plsda" (classification; analysis.js MODELS)
  classes: null, // PLS-DA's class definition: null, "column" or "cut:a,b,..." (analysis.js parseClasses)
  from: 400,
  to: 2250,
  cvMethod: "venetian",
  folds: 5,
  seed: 7201,
  lv: "auto",
  pcX: 1,
  pcY: 2,
  view: "raw",
  showTest: true,
  selected: null, // { set: "cal" | "test", index }: follows one beer through every plot
  // Blind mode: test outcomes stay hidden until the model is locked. Every
  // model whose test results were then seen is logged in `exposures`, which
  // survives "Blind again", reloads and further edits.
  blind: false,
  revealed: false,
  exposures: [], // { at, how: "locked" | "seen after locking" | "blind mode switched off", model, key }
  audit: false, // true from the first time blind mode is switched on: from then on every exposure is logged
  script: "", // the script cell's text
  // Curation, kept per study: calibration samples left out of the model
  // (predicted as new samples) and variable ranges left out after the
  // preprocessing, with a log of every decision that only grows.
  excluded: [], // { id, reason, at }
  excludedRanges: [], // [low, high] in axis units, inclusive
  curationLog: [], // { at, action, id | range, reason, testSeen }
  dragMode: "window", // what a drag across the spectra does: "window" | "exclude"
  // A study with batches (see the batches section); unused by any other.
  batchSource: "column", // the batches in use: "column" (the study's: its file's column, or those given in their place), or "none" (set aside: designs and scores by row)
  batchWhole: true, // keep batches whole in the cross-validation
  batchUnit: "batch", // the error's unit: "batch", "row" or "mean" (batches.js BATCH_UNITS)
  batchReason: null, // { text, for }: why a design may split batches, and the design it was typed for
  batchUnitOf: null, // the older design by row (designSignature) that brought "row" as its unit; null: the unit is the default, or a person's choice
};

let study = null;
let result = null;
let hover = null; // { set: "cal" | "test", index, column? }
let hoverLv = null;
let hoverCoef = null;
let extractRange = [0, 1];
let buildId = "";
let studyDataset = null; // the same study as a patworks.js Dataset, for the recipe
const charts = {};
let diagnosticsCard = null; // the Sample diagnostics card (diagnostics-card.js)

// ---------------------------------------------------------------- helpers

const fixed = (value, digits = 3) => (Number.isFinite(value) ? value.toFixed(digits) : "–");
/** The same for a number that can be negative (R²), with a true minus sign. */
const minusFixed = (value, digits = 3) => fixed(value, digits).replace(/^-/, "−");
/** An RPD for the page: two decimals, ∞ for a zero error. */
const rpdText = (value) => (value === Infinity ? "∞" : fixed(value, 2));
const signed = (value, digits = 3) => (value >= 0 ? "+" : "−") + Math.abs(value).toFixed(digits);
const setName = (set) => (set === "cal" ? "Calibration" : "Test");
// Stable ids: role letter and one-based source row (the source has no names).
const idOf = (set, index) => study[set].ids[index];
const beerName = (set, index) => `${setName(set)} ${study.info.noun} ${idOf(set, index)}`;
// The study on screen: the bundled beer, or spectra opened from a file.
const info = () => study.info;
const U = () => study.info.unit;
const withUnit = (value) => (U() ? `${value} ${U()}` : String(value));
const inUnit = (label) => (U() ? `${label} (${U()})` : label);
const axisValue = (value) => (study.info.axisUnit ? `${value} ${study.info.axisUnit}` : String(value));
const axisRange = (from, to) => `${from}–${to}${study.info.axisUnit ? ` ${study.info.axisUnit}` : ""}`;
const capital = capitalised;
const hasTest = () => study.test.y.length > 0;
/** The intensity plotted in the model view for a preprocessing token: what the last step of the chain gives. */
function processedSignal(token) {
  const parsed = parsePreprocess(token);
  if (parsed?.scaling) return parsed.scaling.method === "autoscale" ? "Autoscaled value" : "Pareto-scaled value";
  const f = parsed?.filter;
  if (f && (f.method === "nw" || f.derivative)) return `${f.derivative === 1 ? "1st" : "2nd"} derivative`;
  const base =
    { snv: "SNV intensity", msc: "MSC-corrected intensity", emsc: "EMSC-corrected intensity", rnv: "RNV intensity", band: "Normalised intensity", peak: "Normalised intensity", vector: "Normalised intensity", range: "Normalised intensity" }[parsed?.scatter?.method] ??
    (parsed?.baseline ? "Baseline-corrected intensity" : parsed?.spikes ? "Despiked intensity" : null);
  if (f) return base ? `Smoothed ${base.charAt(0).toLowerCase()}${base.slice(1)}` : "Smoothed intensity";
  return base;
}
/** An option value as the generated code writes it: 1e5 for lambdas, lists in brackets. */
const codeValue = (value) =>
  Array.isArray(value) ? `[${value.map(codeValue).join(", ")}]` : typeof value === "number" && value >= 1000 && Number.isInteger(Math.log10(value)) ? `1e${Math.log10(value)}` : JSON.stringify(value);
/** Steps of the public API for a preprocessing token (code, recipe, Run it here); see analysis.js preprocessCalls. */
function apiSteps(token, ranges = null) {
  return preprocessCalls(token, ranges).map(({ fn, options }) => ({
    code: options ? `pw.${fn}({ ${Object.entries(options).map(([key, value]) => `${key}: ${codeValue(value)}`).join(", ")} })` : `pw.${fn}()`,
    step: () => (options ? pw[fn](structuredClone(options)) : pw[fn]()),
  }));
}
/** The model step of the public API, as code and as a step. */
function apiModel(kind, lv) {
  if (kind === "plsda") return { code: `pw.plsda({ components: ${lv}, scale: false, algorithm: 1 })`, step: () => pw.plsda({ components: lv, scale: false, algorithm: 1 }) };
  return kind === "pcr"
    ? { code: `pw.pcr({ components: ${lv}, scale: false, fitIntercept: true })`, step: () => pw.pcr({ components: lv, scale: false, fitIntercept: true }) }
    : { code: `pw.pls({ components: ${lv}, scale: false })`, step: () => pw.pls({ components: lv, scale: false }) };
}

/** The word for the preprocessing of a recipe that the controls cannot show, where a token would be. It is no token: a place that does not know recipes cannot take the hidden controls for it. */
const RECIPE = "recipe";
/**
 * The pipeline of a model with these settings (a fit's request, or the state). Every part of the page that shows, runs, names or
 * saves the preprocessing asks here, as the controls may not be what was fitted. `token`: the preprocessing token, or RECIPE;
 * `text`: in words; `slug`: in a file name; `raw`: no preprocessing; `signal`: what the preprocessed values are; `steps(ranges)`:
 * the steps, [{ code, step() }], with the kept variables (a recipe keeps its own); `model(count)`: the model, { code, step() }.
 */
function chainOf(shown = displayed()) {
  const { recipe } = shown;
  if (!recipe) {
    const token = shown.preprocess;
    return {
      recipe: null, token, text: describePreprocess(token), slug: slug(token), raw: token === "none", signal: processedSignal(token),
      steps: (ranges = null) => apiSteps(token, ranges), model: (count) => apiModel(shown.model, count),
    };
  }
  const step = (options) => ({ code: JSON.stringify(options), step: () => structuredClone(options) });
  return {
    recipe, token: RECIPE, text: recipe.text, slug: `recipe-${recipe.digest.slice(0, 8)}`, raw: !recipe.steps.length, signal: recipe.steps.length ? "Preprocessed value" : null,
    steps: () => recipe.steps.map(step),
    // (In the code the count may be a name. A model without a count to choose is as the recipe has it.)
    model: (count) => isRecipeModel(recipe.kind) ? step(recipe.model) : ({ ...step({ ...recipe.model, components: count }), code: JSON.stringify({ ...recipe.model, components: 0 }).replace('"components":0', () => `"components":${count}`) }),
  };
}
/** SHA-256 (16 hex digits) of the steps of a recipe and its model without the number of components (which a key has a field for, where there is one to choose), whatever the spelling of the steps and the order of their options. */
function recipeDigest(steps, whole) {
  const { components: _, ...counted } = whole;
  const model = isRecipeModel(whole.op) ? whole : counted;
  const plain = steps.map((step) => {
    const { ddof, ...options } = canonicalStep(step);
    return options.op === "SNV" ? options : { ...options, ...(ddof === undefined ? {} : { ddof }) };
  });
  const sorted = (_key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
  return hexOf(sha256Sync(new TextEncoder().encode(JSON.stringify([...plain, model], sorted)))).slice(0, 16);
}
/** A recipe that this browser kept (recipe-card.js recipeFrom made it), or null: its digest must be that of its steps. */
function keptRecipe(kept, digest = kept?.digest) {
  try {
    const count = kept.model.components;
    const whole = ["name", "text", "why"].every((key) => typeof kept[key] === "string") && Array.isArray(kept.words) && ({ pls1: "pls", pcr: "pcr", plsda: "plsda" }[kept.model.op] === kept.kind ? Number.isInteger(count) && count >= 1 : isRecipeModel(kept.kind) && kept.model.op === kept.kind);
    return whole && typeof digest === "string" && recipeDigest(kept.steps, kept.model) === digest ? kept : null;
  } catch {
    return null;
  }
}
/** The step of a recipe that needs the batch of every sample, in a study without batches: { op, name: "step 1 (GroupCenter)" }, or null. */
function stepWithoutBatches(recipe, of = study) {
  const k = recipe && !of.cal.groups ? recipe.steps.findIndex((step) => declared(step).rows.length > 0) : -1;
  return k < 0 ? null : { op: recipe.steps[k].op, name: `step ${k + 1} (${recipe.steps[k].op})` };
}
/** The same setting? A recipe is known by its digest (it may have been copied). */
const sameSetting = (a, b) => a === b || (typeof a?.digest === "string" && a.digest === b?.digest);

// ---------------------------------------------------------------- classification (PLS-DA)
//
// The classification view lives in classify.js, loaded the first time a
// PLS-DA model is fitted (compute() awaits it before asking for the fit, so
// it is there whenever a PLS-DA result is drawn). Classes come from the
// study's class column (CSV or reference table) or from thresholds on the
// numeric response (state.classes, see analysis.js parseClasses).
let classView = null;
let classViewLoading = null;
const classMode = () => isClassifier(result?.pls?.model) && Boolean(classView);
/** The study has a numeric response (a study of class labels alone has none). */
const hasResponse = () => study.cal.y.some(Number.isFinite);
/** Whether a class definition can be used with the study on screen. */
function classesUsable(token) {
  const def = parseClasses(token);
  return Boolean(def) && (def.kind === "column" ? Boolean(study.cal.classes) : hasResponse());
}
function loadClassView() {
  if (classView) return Promise.resolve(classView);
  classViewLoading ??= import("./classify.js")
    .then(({ attachClassView }) => (classView = attachClassView(classHost())))
    .finally(() => (classViewLoading = null));
  return classViewLoading;
}
// What the page shows of a model that only a recipe brings (analysis.js RECIPE_MODELS), and the Stop of a long fit with a
// recipe, are in recipe-views.js, loaded when first needed (compute() awaits it before such a fit).
let recipeViews = null;
let recipeViewsLoading = null;
function loadRecipeViews() {
  if (recipeViews) return Promise.resolve(recipeViews);
  recipeViewsLoading ??= import("./recipe-views.js")
    .then(({ attachRecipeViews }) => (recipeViews = attachRecipeViews({ $, result: () => result, recipe: () => displayed().recipe, noun: (plural = false) => (plural ? info().nouns : info().noun), hasTest, hasResponse, testHidden, visibleSets })))
    .finally(() => (recipeViewsLoading = null));
  return recipeViewsLoading;
}
/** Cut points that split the calibration references in three about equally (3 significant digits), as a token. */
function defaultCuts() {
  const values = Array.from(study.cal.y).filter(Number.isFinite).sort((a, b) => a - b);
  const at = (q) => Number(values[Math.min(values.length - 1, Math.floor(q * values.length))].toPrecision(3));
  const cuts = [...new Set([at(1 / 3), at(2 / 3)])].filter((cut) => cut > values[0]);
  return canonicalClasses(`cut:${(cuts.length ? cuts : [Number(values[Math.floor(values.length / 2)].toPrecision(3))]).join(",")}`);
}
/** The class counts of the calibration rows (never the test rows'), in words. */
function classCounts(token) {
  const def = parseClasses(token);
  if (!def) return "";
  if (def.kind === "column") {
    const counts = new Map();
    for (const label of study.cal.classes) counts.set(label, (counts.get(label) ?? 0) + 1);
    const names = [...counts.keys()].sort(compareClasses);
    const list = names.slice(0, 8).map((name) => `${name} (${counts.get(name)})`).join(", ") + (names.length > 8 ? `, and ${names.length - 8} more` : "");
    return `${names.length} class${names.length === 1 ? "" : "es"} in the column "${info().className ?? "class"}", calibration ${info().nouns}: ${list}.`;
  }
  const ranges = thresholdRanges(def.cuts);
  const counts = ranges.map(({ low, high }) => Array.from(study.cal.y).filter((v) => (low === null || v >= low) && (high === null || v < high)).length);
  const text = ranges.map(({ name, low, high }, k) => `${name} ${low === null ? `< ${high}` : high === null ? `≥ ${low}` : `${low}–${high}`} (${counts[k]})`).join(", ");
  return `${ranges.length} classes of ${info().responseName}${U() ? ` (${U()})` : ""}, calibration ${info().nouns}: ${text}. A value on a cut point goes to the class above.`;
}
/** The model on screen ("pls", "pcr" or "plsda"; result.pls holds it) and its words. */
const modelOf = () => result?.pls?.model ?? state.model;
const MODEL_NAMES = { pls: "PLS", pcr: "PCR", plsda: "PLS-DA", ...Object.fromEntries(Object.entries(RECIPE_MODELS).map(([kind, { name }]) => [kind, name])) };
/** "4 latent variables", "1 principal component"; the model's name where there is no number to choose. */
const components = (count, kind = modelOf()) => isRecipeModel(kind) ? MODEL_NAMES[kind] : `${count} ${kind === "pcr" ? "principal component" : "latent variable"}${count === 1 ? "" : "s"}`;
/** "4 LV", "4 PCs"; with `hyphen`, "4-LV", "4-PC". */
const short = (count, kind = modelOf(), hyphen = false) => isRecipeModel(kind) ? MODEL_NAMES[kind] : (kind === "pcr" ? `${count}${hyphen ? "-" : " "}PC${hyphen || count === 1 ? "" : "s"}` : `${count}${hyphen ? "-" : " "}LV`);

const slug = (text) => String(text ?? "").replace(/\.[a-z]+$/i, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "study";
/**
 * A text cell of an exported CSV file (ids, reasons): a cell that a
 * spreadsheet would read as a formula (starting with =, +, -, @, a tab or a
 * carriage return) gets a leading apostrophe, as OWASP's CSV-injection
 * guidance says, then RFC 4180 quoting. Numbers are never written through
 * this, so they stay numbers.
 */
const csvCell = (value) => {
  const raw = String(value);
  // A plain number with its sign (-3, +0.5, -1e3) is no formula; anything
  // else starting with these characters may be one (-1+2, -SUM(A1), =…, @…).
  const plainNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw);
  // A cell that starts with an apostrophe gets one more, so that removing
  // the first apostrophe before any of these characters always gives it back.
  const text = (/^[=+\-@\t\r]/.test(raw) && !plainNumber) || raw.startsWith("'") ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const sameBeer = (a, b) => Boolean(a && b && a.set === b.set && a.index === b.index);
// A locked study can open with a model whose test results were not seen here (openShownModel). From then until a lock,
// a model shows its test results only if this browser's log says that they were seen. The record knows nothing of it.
let holding = false;
/** While that lasts: are the test results of the model with this key held back? (Also of one no longer on screen, that a card still shows a result of.) */
const isHeldBack = (key) => holding && state.blind && !shownModel(key);
let heldFor = []; // [result, log, answer]
function heldBack() {
  if (!holding || !state.blind) return false;
  if (!result) return true;
  if (heldFor[0] !== result || heldFor[1] !== state.exposures) heldFor = [result, state.exposures, isHeldBack(modelKey())];
  return heldFor[2];
}
// An outdated page (a newer build runs in another tab) shows no test results: it could not log them.
const testHidden = () => outdated || (state.blind && !state.revealed) || heldBack();
/** Session snapshot (hot reload): the state, and which study it belongs to. (Of a file, the settings that its batches or its locked model replaced, not theirs: the page starts with beer.) */
const snapshot = () => window.claude?.hot?.snapshot?.(() => ({ ...state, ...(info().bundled && !info().batches ? {} : settingsBefore()), keptCount, studyKey: study?.info?.key ?? "beer" }));
/**
 * The settings of the model on screen. While a newer fit is pending, `state`
 * already holds the new settings; everything that describes, saves or
 * reproduces the displayed numbers reads these instead.
 */
const displayed = () => result?.request ?? state;
// Sets whose reference values (outcomes) may be shown.
const outcomeSets = () => (testHidden() ? ["cal"] : ["cal", "test"]);
const extractOf = (set, index) => (set === "cal" ? study.cal.y[index] : testHidden() ? NaN : study.test.y[index]);
const extractFraction = (value) => (value - extractRange[0]) / (extractRange[1] - extractRange[0]);
const extractText = (set, index) => (classMode() ? classView.classText(set, index) : Number.isFinite(extractOf(set, index)) ? withUnit(extractOf(set, index).toFixed(2)) : "hidden (blind)");
/** What samples are coloured by: the response, or (PLS-DA) the true class. */
const outcomeName = () => (classMode() ? "True class" : capital(info().responseName));
/** Colour by original extract (PLS-DA: by true class); grey where it is hidden. */
const extractColour = (set, index, theme) => {
  if (classMode()) return classView.colour(set, index, theme);
  const value = extractOf(set, index);
  return Number.isFinite(value) ? rampColor(extractFraction(value), theme.dark) : theme.ink2;
};
// Stored state is kept per study: beer keeps the keys it always had.
const storeKey = (kind) => `patworks-online:${study.info.key}:${kind}`;
const visibleSets = () => (state.showTest ? ["cal", "test"] : ["cal"]);

function showError(title, detail, action = null) {
  const box = $("error");
  if (!title) {
    box.hidden = true;
    return;
  }
  box.replaceChildren();
  const strong = document.createElement("strong");
  strong.textContent = title;
  const text = document.createElement("span");
  text.textContent = detail;
  box.append(strong, text);
  // An action the message offers (a button), such as fitting again.
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.id = action.id;
    button.textContent = action.label;
    button.addEventListener("click", action.run);
    box.append(" ", button);
  }
  box.hidden = false;
}

const tooltip = $("tooltip");

/** rows: [label, value, keyColour?]. Text only: labels never become HTML. */
function showTip(position, title, rows) {
  tooltip.replaceChildren();
  const head = document.createElement("div");
  head.className = "tip-title";
  head.textContent = title;
  tooltip.append(head);
  for (const [label, value, colour] of rows) {
    const row = document.createElement("div");
    row.className = "tip-row";
    const name = document.createElement("span");
    if (colour) {
      const key = document.createElement("i");
      key.className = "tip-key";
      key.style.background = colour;
      name.append(key);
    }
    name.append(label);
    const strong = document.createElement("strong");
    strong.textContent = value;
    row.append(name, strong);
    tooltip.append(row);
  }
  tooltip.hidden = false;
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  let left = position.clientX + 14;
  let top = position.clientY + 14;
  if (left + width > window.innerWidth - 8) left = position.clientX - width - 14;
  if (top + height > window.innerHeight - 8) top = position.clientY - height - 14;
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${Math.max(8, top)}px`;
}

function hideTip() {
  tooltip.hidden = true;
}

function setHover(next) {
  hover = next;
  for (const chart of Object.values(charts)) chart.paint();
}

function clearHover() {
  hideTip();
  hoverLv = null;
  hoverCoef = null;
  setHover(null);
}

/** Select a beer (or clear with null); selecting it again clears it. */
function select(item) {
  // Ignore taps on what an earlier study left on screen while a new one loads.
  if (item && (!result || !(item.index >= 0 && item.index < study[item.set].y.length))) return;
  state.selected = item && !sameBeer(item, state.selected) ? { set: item.set, index: item.index } : null;
  snapshot();
  if (state.selected?.set === "test" && !state.showTest) {
    // Selecting a test beer shows the test set: redraw everything.
    state.showTest = true;
    update();
    return;
  }
  updateSelection();
  for (const chart of Object.values(charts)) chart.paint();
}

// ---------------------------------------------------------------- blind mode

/** The curation of the model on screen: excluded ids in study order, and the kept ranges (null: the whole window). */
function shownCuration() {
  const shown = displayed();
  return { ids: excludedIdsOf(shown.excluded ?? []), ranges: shown.ranges ?? null, excludedRanges: shown.excludedRanges ?? [] };
}

const modelKey = () => keyOf(displayed(), result.cv.numFolds, result.pls.numComponents);
/** The key of a model with these settings (as a fit's request has them), folds and components. */
function keyOf(shown, numFolds, count) {
  const ids = excludedIdsOf(shown.excluded ?? []);
  const ranges = shown.ranges ?? null;
  // Uncurated models keep the key they always had.
  const curation = [...(ids.length ? [`x${ids.length}:${digest32(ids.join("\n"))}`] : []), ...(ranges ? [`r:${digest32(JSON.stringify(ranges))}`] : [])];
  // PLS models keep the key they always had; PCR adds "m:pcr", PLS-DA "m:plsda" and its classes ("c:cut:10.6,11.5", "c:column").
  const model = (shown.model ?? "pls") === "pls" ? [] : isClassifier(shown.model) ? [`m:${shown.model}`, `c:${shown.classes}`] : [`m:${shown.model}`];
  // A split chosen in the page adds "s:" and its test ids' digest (its logs are its own record too).
  const split = info().split ? [`s:${info().split.key.slice(-16)}`] : [];
  // Folds of whole batches add "b:" and a digest of which rows share a batch (not of their names). The
  // unit and the reason change no fitted number, so they are not in the key.
  const batches = shown.batch?.whole ? [`b:${shown.batch.digest}`] : [];
  // A recipe that the controls cannot show: "recipe" for the preprocessing, and "p:" with a digest of its steps last.
  const recipe = shown.recipe ? [`p:${shown.recipe.digest}`] : [];
  // (A model without a number of components to choose leaves its field empty.)
  return [shown.recipe ? RECIPE : shown.preprocess, shown.from, shown.to, shown.cvMethod, numFolds, shown.cvMethod === "kfold" ? shown.seed : "", isRecipeModel(shown.model) ? "" : count, ...curation, ...model, ...split, ...batches, ...recipe].join("|");
}

/** "C12, C30", or "14 calibration beers (C1, C2, C3, …)" when long. */
function idList(ids, noun = `calibration ${ids.length > 1 ? info().nouns : info().noun}`) {
  const text = ids.join(", ");
  return text.length <= 60 ? text : `${ids.length} ${noun} (${ids.slice(0, 3).join(", ")}, …)`;
}

/** The excluded variable ranges inside the window, in words: "1330–1400 nm and 1900–1950 nm". */
function rangesText(excludedRanges, from, to) {
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const inside = excludedRanges.filter(([a, b]) => Math.max(a, b) >= lo && Math.min(a, b) <= hi);
  return listed(inside.map(([a, b]) => axisRange(Math.max(Math.min(a, b), lo), Math.min(Math.max(a, b), hi))));
}

function modelText() {
  const shown = displayed();
  const lv = result.pls.numComponents;
  const { ids, ranges, excludedRanges } = shownCuration();
  const variables = ranges ? ` without ${rangesText(excludedRanges, shown.from, shown.to)}` : "";
  const samples = ids.length ? `, without ${idList(ids)}` : "";
  // Log entries hold at most 300 characters.
  const model =
    (shown.model ?? "pls") === "pls"
      ? `${lv} LV`
      : isRecipeModel(shown.model)
        ? `${recipeModelWords(shown.recipe.model)}${isClassifier(shown.model) ? `, classes ${classView?.definitionText(shown.classes) ?? shown.classes}` : ""}`
        : shown.model === "plsda"
        ? `PLS-DA with ${lv} LV, classes ${classView?.definitionText(shown.classes) ?? shown.classes}`
        : `${MODEL_NAMES[shown.model]} with ${components(lv, shown.model)}`;
  const split = info().split ? `, ${SPLIT_NAMES[info().split.method]} split (${info().split.testIds.length} test)` : "";
  const text = `${chainOf(shown).text}, ${axisRange(shown.from, shown.to)}${variables}, ${model}, `;
  const design = `${designWords(shown)}${split}`;
  // With batches, a long text is cut before the design: how the batches were held out is never what is lost.
  if (shown.batch && text.length + design.length > 300) return `${text.slice(0, 297 - design.length)}…, ${design}`.slice(0, 300);
  return `${text}${design}${samples}`.slice(0, 300);
}

/** Range of the extract colour scale: calibration only while the test set is blind. */
function outcomeRange() {
  return extent(testHidden() ? [study.cal.y] : [study.cal.y, study.test.y]);
}

const EXPOSURE_KINDS = new Set([
  "locked",
  "seen after locking",
  "seen without locking",
  "blind mode switched off",
  "script run while blind (a script can read test results)",
  "shown by opening a saved analysis",
  // Curation decided once test results had been seen (shown now, or earlier).
  "sample excluded after test results were seen",
  "sample restored after test results were seen",
  "variables excluded after test results were seen",
  "variables restored after test results were seen",
  // A summary of earlier entries, which are kept in full in a saved analysis
  // (this study, Save analysis) or a downloaded log file (another study).
  "earlier entries summarised (kept in full in a saved analysis)",
  "earlier entries summarised (kept in full in a downloaded log file)",
  // A calibration/test split chosen (or left) in the page once test results
  // of the file had been seen; only in a split's own record (see the split section).
  "split changed after test results were seen",
]);
const SUMMARY_HOW = "earlier entries summarised (kept in full in a saved analysis)";
const SUMMARY_KINDS = new Set([SUMMARY_HOW, "earlier entries summarised (kept in full in a downloaded log file)"]);
/** Did this browser lock (an own "locked" entry, or a summary that says so)? */
const lockedHere = (log = state.exposures) => log.some((e) => isOwn(e) && (e.how === "locked" || (SUMMARY_KINDS.has(e.how) && e.key.startsWith("summary|locked|"))));
// A file's entries dated more than this ahead of this device's clock are
// marked so (a colleague's clock may run fast); they are taken all the same.
const FUTURE_SLACK_MS = 24 * 3600 * 1000;
// Ids up to this length are logged (and so can be excluded).
const MAX_ID = 300;
// Copied entries (from saved analyses) this browser keeps per study, in
// characters of storage; a file that would go beyond is refused. Its own
// entries have no limit.
const COPIED_BUDGET = 500000;

// ------------------------------------------------------------ entry integrity
//
// Every entry this browser records is signed: HMAC-SHA256 under a secret of
// 32 random bytes kept in this browser's storage and never written into any
// file. An entry that a file brings back counts as this browser's own only
// if its signature verifies; any edit, or an entry made elsewhere, is a
// copied entry, and copied entries never decide what is excluded, the order
// of entries, whether test results were seen, or what this browser logs.
let secretBytes = null;
/**
 * This browser's secret, or null. With `create`, one is made and stored if
 * there is none; if it cannot be stored, none is used (an entry signed with
 * a key no later page has would never verify again).
 */
function secret({ create = false } = {}) {
  if (secretBytes) return secretBytes;
  const stored = readRaw("patworks-online:secret");
  if (/^[0-9a-f]{64}$/.test(stored ?? "")) {
    secretBytes = Uint8Array.from(stored.match(/../g), (h) => parseInt(h, 16));
    return secretBytes;
  }
  if (!create) return null;
  const fresh = hexOf(crypto.getRandomValues(new Uint8Array(32)));
  try {
    localStorage.setItem("patworks-online:secret", fresh);
  } catch {
    return null;
  }
  secretBytes = Uint8Array.from(fresh.match(/../g), (h) => parseInt(h, 16));
  return secretBytes;
}

/** HMAC-SHA256 (RFC 2104) of a text under a key, in hex. */
function hmacHex(text, keyBytes) {
  const key = new Uint8Array(64);
  key.set(keyBytes);
  const message = new TextEncoder().encode(text);
  const inner = new Uint8Array(64 + message.length);
  for (let i = 0; i < 64; i++) inner[i] = key[i] ^ 0x36;
  inner.set(message, 64);
  const outer = new Uint8Array(96);
  for (let i = 0; i < 64; i++) outer[i] = key[i] ^ 0x5c;
  outer.set(sha256Sync(inner), 64);
  return hexOf(sha256Sync(outer));
}

/** What a signature covers: the study and every field that means something, in a fixed order. */
const canonical = (entry, studyKey) =>
  JSON.stringify(
    entry.how !== undefined
      ? ["exposure", studyKey, entry.at, entry.seq ?? null, entry.how, entry.model, entry.key]
      : entry.split !== undefined
        ? // A split chosen in the page (its own tag: no other entry has these fields; see the split section).
          ["split", studyKey, entry.at, entry.seq ?? null, entry.action, entry.reason, entry.testSeen, entry.file ?? null, entry.split, entry.to ?? null, entry.previewed ?? null, entry.chosenAgain ?? null]
        : [
          "curation", studyKey, entry.at, entry.seq ?? null, entry.action, entry.id ?? null, entry.range ?? null, entry.reason, entry.testSeen, entry.file ?? null,
          entry.excluded ?? null, entry.ranges ?? null, entry.covers ?? null,
        ],
  );
/**
 * A new entry of this browser, cleaned as it will be stored and then
 * signed (so it verifies again whenever it comes back); unsigned when no
 * secret can be stored. Null when it is malformed.
 */
function signEntry(entry, { studyKey = info().key } = {}) {
  const clean = entry.how !== undefined ? cleanEntry(entry) : cleanCurationEntry(entry);
  if (!clean) return null;
  const key = secret({ create: true });
  if (!key) return clean;
  const out = { ...clean, mac: hmacHex(canonical(clean, studyKey), key) };
  cleaned.add(out);
  return out;
}
/** Does an entry carry this browser's signature, for this study? */
function verifies(entry, studyKey = info().key) {
  const key = secret();
  return Boolean(key) && typeof entry.mac === "string" && entry.mac === hmacHex(canonical(entry, studyKey), key);
}

const cleanTime = (at) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : null);

/**
 * Where a log entry came from, kept with it: `imported` names the saved
 * analysis it was copied from (absent: recorded in this browser), `conflict`
 * marks a copied entry whose time and subject match an entry this browser
 * holds but whose content differs, `ahead` one dated more than a day ahead
 * of this device's clock; `mac` is the signature of the browser that made it.
 */
function withProvenance(clean, entry) {
  // Any string marks a copied entry, even an empty one (a file without a name).
  if (typeof entry.imported === "string" || entry.imported === true) clean.imported = (typeof entry.imported === "string" && cleanReason(entry.imported)) || "a file without a name";
  if (clean.imported && entry.conflict === true) clean.conflict = true;
  if (clean.imported && entry.ahead === true) clean.ahead = true;
  if (Number.isSafeInteger(entry.seq) && entry.seq > 0) clean.seq = entry.seq;
  if (typeof entry.mac === "string" && /^[0-9a-f]{64}$/.test(entry.mac)) clean.mac = entry.mac;
  return clean;
}

/** Where an entry sorts: an own entry by its sequence number, a copied one (and an old own one) by its time. */
const orderOf = (entry) => (entry.imported ? Date.parse(entry.at) : (entry.seq ?? Date.parse(entry.at)));
const byOrder = (a, b) => orderOf(a) - orderOf(b) || a.at.localeCompare(b.at);
const isOwn = (entry) => !entry.imported;

/**
 * A sequence number for a new entry of this browser: after every own entry
 * it holds, even if the clock has gone back, so the exclusions replay in the
 * order the decisions were made. Copied entries never count.
 */
function nextSeq(...logs) {
  let held = 0;
  for (const log of logs) for (const entry of log ?? []) if (isOwn(entry) && Number.isSafeInteger(orderOf(entry))) held = Math.max(held, orderOf(entry));
  const next = Math.max(Date.now(), held + 1);
  return Number.isSafeInteger(next) ? next : Date.now();
}

const dateFormat = new Intl.DateTimeFormat([], { dateStyle: "short", timeStyle: "short" });
const shortTime = (iso) => (iso ? dateFormat.format(new Date(iso)) : "");

const provenanceText = (entry) =>
  entry.imported
    ? ` (from ${entry.imported}` +
      `${entry.mac ? "; recorded by another browser, or by this one before its storage was cleared, or changed since" : ""}` +
      `${entry.ahead ? "; dated ahead of this device's clock" : ""}` +
      `${entry.conflict ? "; differs from this browser's entry of the same time, which is kept" : ""})`
    : "";

/** A log entry as stored, or null when it is malformed. */
function cleanEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const at = cleanTime(entry.at);
  const how = typeof entry.how === "string" && EXPOSURE_KINDS.has(entry.how) ? entry.how : null;
  const model = typeof entry.model === "string" && entry.model.length <= 300 ? entry.model : null;
  const key = typeof entry.key === "string" && entry.key.length <= 300 ? entry.key : "";
  return at && how && model ? withProvenance({ at, how, model, key }, entry) : null;
}

/** Entries without where they came from: two copies of one record compare equal. */
const contentKeys = new WeakMap();
const contentOf = (entry) => {
  let key = contentKeys.get(entry);
  if (key === undefined) {
    const { imported, conflict, ahead, ...rest } = entry;
    key = JSON.stringify(rest);
    contentKeys.set(entry, key);
  }
  return key;
};
const fullKeys = new WeakMap();
const fullKeyOf = (entry) => {
  let key = fullKeys.get(entry);
  if (key === undefined) {
    key = JSON.stringify(entry);
    fullKeys.set(entry, key);
  }
  return key;
};

/**
 * Logs held in this browser (storage, other tabs, memory) merged: every
 * entry once, oldest first. Nothing is dropped. Entries already cleaned
 * (from this page) are not cleaned again.
 */
const cleaned = new WeakSet();
function mergeHeld(logs, clean) {
  const byContent = new Map();
  for (const log of logs) {
    for (const raw of Array.isArray(log) ? log : []) {
      let entry = raw;
      if (!cleaned.has(raw)) {
        entry = clean(raw);
        if (!entry) continue;
        cleaned.add(entry);
      }
      const key = fullKeyOf(entry);
      if (!byContent.has(key)) byContent.set(key, entry);
    }
  }
  return [...byContent.values()].sort(byOrder);
}

/** The union of exposure logs held in this browser, oldest first. */
const mergeLogs = (...logs) => mergeHeld(logs, cleanEntry);

/**
 * The signatures among a file's entries that verify as this browser's own
 * for the study on screen, found without blocking the page: entries whose
 * content is already held need no check, the rest are checked with
 * WebCrypto's HMAC (native, asynchronous), or in chunks that yield when it
 * is missing.
 */
async function ownSignatures(incoming, clean, held) {
  const key = secret();
  const out = new Set();
  if (!key || !Array.isArray(incoming)) return out;
  const contents = new Set(held.map(contentOf));
  const candidates = [];
  for (const raw of incoming) {
    if (!raw || typeof raw !== "object" || typeof raw.mac !== "string") continue;
    const entry = clean({ ...raw, imported: undefined, conflict: undefined, ahead: undefined });
    if (entry?.mac && !contents.has(contentOf(entry))) candidates.push(entry);
  }
  const studyKey = info().key;
  let cryptoKey = null;
  try {
    cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    cryptoKey = null;
  }
  const encoder = new TextEncoder();
  for (let start = 0; start < candidates.length; start += 2000) {
    const chunk = candidates.slice(start, start + 2000);
    if (cryptoKey) {
      const macs = await Promise.all(chunk.map((entry) => crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(canonical(entry, studyKey)))));
      chunk.forEach((entry, i) => hexOf(new Uint8Array(macs[i])) === entry.mac && out.add(entry.mac));
    } else {
      chunk.forEach((entry) => verifies(entry, studyKey) && out.add(entry.mac));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return out;
}

/**
 * Add a saved analysis's log to the log this browser holds. Held entries
 * never change. A file entry whose signature verifies under this browser's
 * secret is its own again (restored as it was recorded). Every other entry
 * is a copied entry, named after the file: added beside a held entry with
 * the same time and subject but other content (marked as a conflict),
 * marked when dated more than a day ahead of this device's clock. A log with
 * an entry this page cannot read is refused (`problem`).
 */
function importLog(held, incoming, { clean, identity, from, what, ownMacs = null }) {
  const out = held.slice();
  const contents = new Set(held.map(contentOf));
  const identities = new Set(held.filter(isOwn).map(identity));
  const now = Date.now();
  const added = [];
  const covered = coveredUpTo(held);
  if (incoming !== undefined && incoming !== null && !Array.isArray(incoming)) return { problem: `its ${what} is not a list` };
  for (const raw of incoming ?? []) {
    const entry = raw && typeof raw === "object" ? clean({ ...raw, imported: undefined, conflict: undefined, ahead: undefined }) : null;
    if (!entry) return { problem: `its ${what} holds an entry this page cannot read` };
    const content = contentOf(entry);
    if (contents.has(content)) continue;
    contents.add(content);
    let kept;
    if (ownMacs ? ownMacs.has(entry.mac) : verifies(entry)) {
      // This browser's own; already summarised (not after its latest summary): kept in the file only.
      if (orderOf(entry) <= covered) continue;
      kept = entry;
    } else {
      const conflict = identities.has(identity(entry));
      kept = { ...entry, imported: from, ...(conflict ? { conflict: true } : {}), ...(Date.parse(entry.at) > now + FUTURE_SLACK_MS ? { ahead: true } : {}) };
    }
    out.push(kept);
    added.push(kept);
  }
  out.sort(byOrder);
  return { log: out, added };
}
const exposureIdentity = (entry) => `${entry.at}|${entry.key}|${entry.how}`;
const curationIdentity = (entry) => `${entry.at}|${entry.action}|${entry.id ?? entry.range?.join("-") ?? entry.covers?.seq ?? (entry.split ? splitDigest(entry.split.testIds) : undefined)}`;

/** The sequence number up to which this browser's own entries of a log are summarised (0: none). */
function coveredUpTo(log) {
  let upTo = 0;
  for (const entry of log) {
    if (!isOwn(entry)) continue;
    if (entry.action === "summary") upTo = Math.max(upTo, entry.covers.seq);
    else if (SUMMARY_KINDS.has(entry.how)) upTo = Math.max(upTo, Number(/^summary\|\w+\|(\d+)\|/.exec(entry.key)?.[1] ?? 0));
  }
  return upTo;
}

/** Characters of storage the copied entries of these logs take. */
const copiedSize = (...logs) => logs.reduce((total, log) => total + log.reduce((t, e) => t + (e.imported ? fullKeyOf(e).length + 1 : 0), 0), 0);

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
const recordKey = (studyKey) => `patworks-online:${studyKey}:logs:v4`;
// The record format this page understands. A record (or another tab's
// message) with a newer one means this page is an earlier build left open:
// it stops writing and asks to be reloaded. Earlier builds of the record
// (…:logs:v3, which an open tab of such a build may still write) are read,
// never written: entries they add are taken, once each.
// 5: records carry blindGen (see resolveBlind); a tab of an earlier build,
// which would drop it and write its own stale blind state, takes itself as
// outdated on reading one and stops writing. Records of schema 4 are read
// as before (their blindGen counts as 0).
const RECORD_SCHEMA = 5;
// How far above RECORD_SCHEMA another tab's "build" message may be and still be taken as a newer build on its word (see the BroadcastChannel).
const NEWER_SCHEMA_STEP = 3;
// A split chosen in the page keeps its logs in a record one schema above the
// files' (6; 5 before blindGen): entries a page of an earlier build cannot
// read (it would drop them when it rewrote the record), so such a page,
// finding one, takes itself as outdated and never writes over it (see the
// split section).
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
let outdated = false;
function markOutdated() {
  if (outdated) return;
  outdated = true;
  const box = $("outdated");
  if (box) box.hidden = false;
  // Every other action could need a log entry this page may not write: the
  // Reload bar (inside #app) stays, and Save analysis (it writes a file, not
  // storage, and keeps entries the page could not store).
  for (const element of document.querySelectorAll("#app > *, .file-actions > *")) if (element !== box && element.id !== "analysis-save") element.inert = true;
  if (result) update();
  // Entries already owed (results shown, a decision under way) are still stored.
  if (holdingUnstored()) saveLogs();
  updateOutdated();
}
/** Does this page hold own entries that are not stored? */
const holdingUnstored = () => Boolean(study?.info) && (unstored || heldElsewhere.size > 0 || unstoredOwn(state.exposures).length > 0 || unstoredOwn(state.curationLog).length > 0);
/** The outdated bar: Reload, and Save analysis first while entries of models shown here are only on this page. */
function updateOutdated() {
  if (!outdated || !study?.info) return;
  $("outdated-save").hidden = !holdingUnstored();
}
const legacyKey = (studyKey, kind) => `patworks-online:${studyKey}:${kind}`;
const generations = new Map(); // study key -> generation this page holds
function readJson(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
const readRaw = (key) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const REVEALS = new Set(["locked", "blind mode switched off"]); // what a person does to see the test results
const recordCache = new Map(); // study key -> { raw, legacy, record }
/** The stored record of a study (this one by default): { generation, resetAt, audit, blind, revealed, exposures, curation }, or null. */
function readRecord(studyKey = info().key, { fresh = false } = {}) {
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
const unstoredOwn = (log, studyKey = info().key) => log.filter((entry) => isOwn(entry) && !storedKeys.get(studyKey)?.has(fullKeyOf(entry)));

const readStore = (studyKey) => readRecord(studyKey);

/** What this page holds for the study on screen, as a record. */
const heldRecord = () => ({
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
function combine(stored, held, { storedBlind = false, studyKey = info().key } = {}) {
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
function holdRecord(record) {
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

/** Make the page's blind state `next` (from storage, with this page's owed changes); hiding clears what showed test outcomes. */
function showBlindState(next) {
  const blind = hasTest() && next.blind;
  const revealed = blind && next.revealed;
  if (state.blind === blind && state.revealed === revealed) return;
  const hiding = !testHidden() && blind && !revealed;
  state.blind = blind;
  state.revealed = revealed;
  if (blind) state.audit = true;
  if (hiding) {
    if (state.selected?.set === "test") state.selected = null;
    concealOutputs();
  }
  if (result && !holdWrites) queueMicrotask(() => whenReleased(() => result && update()));
}

/** The exclusions of the last fit asked for, to know whether the model on screen (or coming) follows the log. */
let requestedCuration = null;
const curationKey = (excluded, ranges) => JSON.stringify([excludedIdsOf(excluded ?? []), (ranges ?? []).map((r) => r.join("-")).sort()]);
/** Refit when the exclusions in use differ from those of the model on screen (or the fit under way). */
function modelFollowsLog() {
  if (!result || holdWrites) return;
  if (curationKey(state.excluded, state.excludedRanges) !== requestedCuration) compute();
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
const asideKey = (studyKey) => `patworks-online:${studyKey}:held:v4`;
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
function writeMerged(build, studyKey = info().key) {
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
let holdWrites = false;
// Entries this page holds that could not be stored (shown in the warning).
let unstored = false;
// A decision or file refused for want of storage (the warning stays until a write succeeds).
let refusedForSpace = false;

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
async function withStudyLock(studyKey, fn) {
  operations++;
  refreshBusy();
  try {
    if (navigator.locks?.request) return await navigator.locks.request(`patworks-online:${studyKey}`, async () => fn());
    return await fn();
  } finally {
    operations--;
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
const isElsewhere = (studyKey) => study?.info?.key !== studyKey;
const ELSEWHERE = "another study was opened before it could be stored. Nothing changed.";

/**
 * Without Web Locks a write can still race another tab's; a union of
 * entries survives that (the next write of either tab puts back what the
 * other lacks), a new generation (summary, removal of copied entries) does
 * not, so those are not offered then.
 */
const hasLocks = () => Boolean(navigator.locks?.request);
const NO_LOCKS = "This browser lacks Web Locks; summarising and removing copied entries are unavailable here (without them another tab's entries could be lost).";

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
const owedBlind = new Map(); // study key -> [{ target: { blind, revealed }, baseGen, baseVersion }]
const isHiddenState = (s) => Boolean(s?.blind && !s?.revealed);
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
function resolveBlind(studyKey, latest, fallback = null) {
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
function oweBlind(studyKey) {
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
function dropOwedBlind(studyKey, entry) {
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
let owedKept = true;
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
function flushOwedBlind() {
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
const owedHides = () =>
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
function keepUnstored() {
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
function saveLogs({ blindChanged = false } = {}) {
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
const heldElsewhere = new Map();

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
function retryHeldElsewhere() {
  for (const [studyKey, capture] of heldElsewhere) {
    if (studyKey !== study?.info?.key) withStudyLock(studyKey, () => (study?.info?.key === studyKey ? saveNow() : saveHeld(studyKey, heldElsewhere.get(studyKey) ?? capture)));
  }
}

function saveNow() {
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
const saveExposures = saveLogs;

/** commitNow, in its turn (a promise of true or false). */
function commitLogs(entries) {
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
function commitNow({ curation = [], exposures = [], audit = state.audit, blind = null }) {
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
const failedWrites = new Map(); // storage key -> what it holds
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
const megabytes = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);
// A file refused for want of room (its name): the warning then offers what makes room.
let roomWanted = null;

// This site's storage: the page's own records and everything else on the
// same address (other project pages of one github.io account share it).
const QUOTA_CHARS = 5242880; // what Chromium and Safari give an origin's localStorage
function storageSituation() {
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
const kB = (characters) => `${Math.max(1, Math.round((2 * characters) / 1000))} kB`;
const studyName = (studyKey, name = null) => (studyKey === info().key ? info().name : name ?? (studyKey === "beer" ? "beer" : `another study (${studyKey})`));
const sizeOf = (log) => log.reduce((t, e) => t + fullKeyOf(e).length + 1, 0);
// What a summary of a record frees: its own entries less the summaries that
// replace them (about 260 and 340 characters, and the exclusions kept).
const summaryGain = (record) => {
  const ownCuration = (record?.curation ?? []).filter(isOwn);
  const kept = JSON.stringify(replayCuration(ownCuration, null)).length;
  const ownBlind = (record?.exposures ?? []).filter(isOwn);
  return sizeOf(ownBlind) + sizeOf(ownCuration) - (260 + kept) - (ownBlind.length ? 340 : 0);
};

let warningWaits = false;
function showStorageWarning() {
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
function ask(text, yes = "Yes", no = "Cancel") {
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
  refusedForSpace = false;
  roomWanted = null;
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
async function removeCopiedEntries() {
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
    refusedForSpace = true;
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
    refusedForSpace = true;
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
    refusedForSpace = true;
    showStorageWarning();
  }
}

/** The page's exclusions become the replay of the log (the only way they change). */
function followLog(where) {
  Object.assign(state, replayCuration(state.curationLog));
  checkInvariant(where);
}

/**
 * The invariant of curation: what the page uses (the exclusions in its
 * settings) is the replay of this study's own entries. Checked after every
 * operation that can change either; a break is reported as an error.
 */
function checkInvariant(where) {
  if (!study?.info) return true;
  const replay = replayCuration(state.curationLog);
  const key = (excluded, ranges) => JSON.stringify([excludedIdsOf(excluded), ranges.map((r) => r.join("-")).sort()]);
  const ok = key(replay.excluded, replay.excludedRanges) === key(state.excluded, state.excludedRanges);
  if (!ok) console.error(`PATworks curation invariant broken after ${where}: the page uses ${key(state.excluded, state.excludedRanges)}, the log replays to ${key(replay.excluded, replay.excludedRanges)}.`);
  invariantChecks++;
  return ok;
}
let invariantChecks = 0;

/** The model on screen, once it is the latest fit, was fitted with the exclusions the log replays to. */
function checkShownModel(where) {
  const replay = replayCuration(state.curationLog);
  const shown = result?.request;
  if (!shown) return true;
  const ok = curationKey(shown.excluded, shown.excludedRanges) === curationKey(replay.excluded, replay.excludedRanges);
  if (!ok) {
    console.error(`PATworks curation invariant broken after ${where}: the model on screen was fitted with ${curationKey(shown.excluded, shown.excludedRanges)}, the log replays to ${curationKey(replay.excluded, replay.excludedRanges)}.`);
  }
  return ok;
}

function logExposure(how, { blindChanged = false } = {}) {
  if (outdated) return Promise.resolve(false); // this page may not log
  const model = decisionModel();
  keepRecipe(how);
  state.exposures = [...state.exposures, signEntry({ at: new Date().toISOString(), seq: nextSeq(state.exposures, readRecord()?.exposures), how, model: model.text, key: model.key })];
  return saveExposures({ blindChanged });
}

/**
 * Whether two blind-mode keys name the same model: equal once their
 * preprocessing token (the first field) is spelt canonically. An entry an
 * earlier page logged for a link such as ?pre=sg(015,2,1) matches the same
 * model now keyed "sg(15,2,1)|…".
 */
function sameModelKey(a, b) {
  const canonical = (key) => {
    const [token, ...rest] = String(key ?? "").split("|");
    return [canonicalPreprocess(token) ?? token, ...rest].join("|");
  };
  return a === b || canonical(a) === canonical(b);
}

/** Once a blind session has begun, log every model whose test results are shown. */
const exposureReasons = new Map(); // revision -> why its result was shown

function recordExposure() {
  // The model the study opened with, seen here before: nothing new is shown, until it is hidden again.
  if (testHidden()) openedKey = null;
  if (!state.audit || testHidden() || !hasTest()) return;
  if (openedKey !== null && sameModelKey(openedKey, modelKey())) return keepAgain();
  openedKey = null;
  // Only this browser's own newest entry counts: one copied from a file
  // (even for the same model) is not a record of what was shown here.
  // (Entries of the Calibration transfer card, keyed "…|transfer:…", are not the model's own.)
  const last = state.exposures.findLast((entry) => !entry.imported && !isTransferKey(entry.key));
  if (last && sameModelKey(last.key, modelKey())) return keepAgain();
  const reason = exposureReasons.get(result.request?.revision);
  // Locked here: this browser's own entries only (a file's "locked" is someone else's).
  logExposure(reason ?? (lockedHere() ? "seen after locking" : "seen without locking"));
}

/** Once a model of beer is locked, its address has done its part: a reload (an iPad reloads a tab it had put aside) then opens the locked model. */
function leaveAddress() {
  const url = new URL(location.href);
  for (const key of ["pre", "model", "classes", "from", "to", "cv", "folds", "seed", "lv", "blind"]) url.searchParams.delete(key);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}

function lockAndReveal() {
  if (outdated) return;
  if (!result) {
    $("file-status").textContent = "Not locked: no model is on screen yet. Lock once it is fitted.";
    return;
  }
  // The entry names the model on screen, which is the one the person just left.
  if (computing) {
    $("file-status").textContent = "Not locked: the model for the last change is still being fitted. Lock once it is on screen.";
    return;
  }
  const wasHidden = testHidden();
  state.revealed = true;
  holding = false;
  openedKey = null;
  const { key, bundled } = info();
  const logged = logExposure("locked", { blindChanged: true });
  keepHow();
  // (Not before the lock is stored: a page loaded again until then is hidden, and still needs its settings.)
  if (bundled) logged.then((stored) => stored && !isHiddenState(readRecord(key)) && leaveAddress());
  update();
  if (wasHidden) resumeSplitLater(); // split section
}

/** Test results that were on screen are hidden again: the selected test sample, and outputs that can hold some. */
function hideOutcomes() {
  if (state.selected?.set === "test") state.selected = null;
  concealOutputs();
}

/**
 * Entering the hidden state: clear what earlier script runs and API checks
 * printed, since it can hold test outcomes.
 */
function concealOutputs() {
  scriptCell?.clear("Output cleared: the test set is blind.");
  $("code-status").textContent = "";
  $("code-status").className = "code-status";
}

function setBlind(on) {
  // As for Lock: its entry names the model on screen, and while a fit is under way there is none yet, or the one just left.
  if (!on && computing && testHidden()) {
    $("file-status").textContent = result
      ? "Blind mode is still on: the model for the last change is still being fitted. Switch it off once it is on screen."
      : "Blind mode is still on: no model is on screen yet. Switch it off once it is fitted.";
    updateBlind();
    return;
  }
  let wasHidden = false;
  if (on) {
    state.blind = true;
    state.audit = true;
    state.revealed = false;
    holding = false;
    if (state.selected?.set === "test") state.selected = null;
    saveExposures({ blindChanged: true });
    concealOutputs();
  } else {
    // Only a change that unblinds (logged here) can bring back a split that waited for it.
    wasHidden = testHidden();
    if (wasHidden) logExposure("blind mode switched off");
    state.blind = false;
    holding = false;
    saveExposures({ blindChanged: true });
  }
  update();
  if (wasHidden) resumeSplitLater(); // split section
}

function updateBlind() {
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

const blindLogText = (entry) => `${entry.model}: ${entry.how}, ${shortTime(entry.at)}${provenanceText(entry)}`;

// Long logs are shown a page of LOG_SHOWN entries at a time (the latest
// first), each entry in full; every entry is reachable with Earlier and
// Later, and the whole log downloads as a CSV file. The page never draws
// more than one page, so it does not slow down with the log.
const LOG_SHOWN = 200;
const logPage = { blind: null, curation: null }; // index of the first entry shown; null: the latest page
let blindDrawn = null;
let curationDrawn = null;
function logList(log, text, which) {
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
function logCsv(which) {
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

// ---------------------------------------------------------------- curation

// "split applied" and "split left" are kept only in the record of a split chosen in the page (see the split section).
const CURATION_ACTIONS = new Set(["excluded", "restored", "variables excluded", "variables restored", "summary", "split applied", "split left"]);
const MAX_REASON = 200;
/** Free text from a person or a file: one line, no control characters, at most 200 characters. */
const cleanReason = (text) =>
  typeof text === "string" ? text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every(Number.isFinite);
const sameRange = (a, b) => Math.min(...a) === Math.min(...b) && Math.max(...a) === Math.max(...b);

/** A curation log entry as stored, or null when it is malformed. */
function cleanCurationEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const at = cleanTime(entry.at);
  const action = typeof entry.action === "string" && CURATION_ACTIONS.has(entry.action) ? entry.action : null;
  if (!at || !action) return null;
  const clean = { at, action, reason: cleanReason(entry.reason), testSeen: entry.testSeen === true };
  if (action === "summary") {
    // What was excluded when earlier entries (those it covers: own entries up
    // to `covers.seq`) were summarised; they are kept in full in a saved file.
    const excluded = Array.isArray(entry.excluded) ? entry.excluded : null;
    const covers = entry.covers;
    if (!excluded || !Number.isSafeInteger(covers?.seq) || !Number.isSafeInteger(covers?.count) || covers.count < 0) return null;
    clean.excluded = [];
    for (const e of excluded) {
      if (typeof e?.id !== "string" || !e.id || e.id.length > MAX_ID || clean.excluded.some((x) => x.id === e.id)) return null;
      clean.excluded.push({ id: e.id, reason: cleanReason(e.reason), at: cleanTime(e.at) });
    }
    clean.ranges = cleanRanges(entry.ranges);
    clean.covers = { seq: covers.seq, count: covers.count };
  } else if (action.startsWith("split")) {
    // The split itself (method, options, test ids), and for "split left" what replaced it.
    const split = cleanSplit(entry.split);
    if (!split) return null;
    clean.split = split;
    if (typeof entry.to === "string" && entry.to) clean.to = cleanReason(entry.to);
    // How many distinct splits of the file this browser had previewed when it applied this one.
    if (Number.isSafeInteger(entry.previewed) && entry.previewed >= 0) clean.previewed = entry.previewed;
    // Chosen (or left) after an earlier split of the file, without test results seen: their results may have been seen.
    if (entry.chosenAgain === true) clean.chosenAgain = true;
  } else if (action.startsWith("variables")) {
    if (!isRange(entry.range)) return null;
    clean.range = [Math.min(...entry.range), Math.max(...entry.range)];
  } else {
    if (typeof entry.id !== "string" || !entry.id || entry.id.length > MAX_ID) return null;
    clean.id = entry.id;
  }
  // `file`: this browser made the change by opening that saved analysis.
  if (typeof entry.file === "string" && entry.file) clean.file = cleanReason(entry.file);
  return withProvenance(clean, entry);
}

/** This browser's curation logs (storage, other tabs, memory) merged; duplicates once, oldest first. */
const mergeCurationLogs = (...logs) => mergeHeld(logs, cleanCurationEntry);

/**
 * The calibration ids and variable ranges excluded now: a replay of this
 * browser's own decisions in the log, in time order. Entries copied from a
 * saved analysis's log are history from elsewhere and change nothing; the
 * changes that opening a file made here are logged as this browser's own.
 */
function replayCuration(log, ids = study.cal.ids) {
  const samples = new Map();
  let ranges = [];
  const own = log.filter(isOwn);
  // From the latest summary of this browser's own entries, if there is one.
  const summary = own.findLastIndex((entry) => entry.action === "summary");
  if (summary >= 0) {
    for (const e of own[summary].excluded) samples.set(e.id, { ...e });
    ranges = own[summary].ranges.map((r) => r.slice());
  }
  for (const entry of own.slice(summary + 1)) {
    if (entry.action === "excluded") samples.set(entry.id, { id: entry.id, reason: entry.reason, at: entry.at });
    else if (entry.action === "restored") samples.delete(entry.id);
    else if (entry.action === "variables excluded" && !ranges.some((r) => sameRange(r, entry.range))) ranges.push(entry.range.slice());
    else if (entry.action === "variables restored") ranges = ranges.filter((r) => !sameRange(r, entry.range));
  }
  // In calibration order for the study on screen; as decided for another one.
  if (!ids) return { excluded: [...samples.values()], excludedRanges: ranges };
  return { excluded: ids.filter((id) => samples.has(id)).map((id) => samples.get(id)), excludedRanges: ranges };
}

/** Current exclusions from a file: known calibration ids, once each. */
function cleanExcluded(list, ignored = []) {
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
const cleanRanges = (list) => (Array.isArray(list) ? list.filter(isRange).map((r) => [Math.min(...r), Math.max(...r)]).slice(0, 100) : []);

/** Excluded ids in study (calibration) order. */
function excludedIdsOf(list) {
  const set = new Set(list.map((entry) => entry.id));
  return study.cal.ids.filter((id) => set.has(id));
}
/** The values of the calibration rows in (or left out of) the model `of` (a result): arrays over every calibration row. */
const includedValues = (values, of = result) => Array.from(values).filter((_, i) => !of.excluded[i]);
const excludedValues = (values, of = result) => Array.from(values).filter((_, i) => of.excluded[i]);
const exclusionOf = (id, list = state.excluded) => list.find((entry) => entry.id === id) ?? null;
/** Is this calibration row excluded in the model on screen? */
const isExcluded = (set, index) => set === "cal" && Boolean(result?.excluded?.[index]);
const anyExcluded = () => Boolean(result?.excluded?.some((v) => v));

/** The stored curation log of a study. */
const readCuration = (studyKey = study.info.key) => {
  const record = readRecord(studyKey);
  return record ? { log: record.curation } : null;
};
const saveCuration = saveLogs;

/** Restore the curation of the study on screen (on start, when switching studies, and when another tab changes it). */
function loadCuration() {
  const stored = readRecord();
  const memory = curationRecords.get(info().key);
  const held = { ...heldRecord(), generation: memory?.generation ?? generations.get(info().key) ?? 0, curation: mergeCurationLogs(memory?.log) };
  const record = combine(stored, held);
  generations.set(info().key, record.generation);
  state.curationLog = record.curation;
  followLog("loading the curation");
}

/** This browser's own blind-mode entries (copied ones never count). */
const ownExposures = (log = state.exposures) => log.filter(isOwn);

/**
 * Have test results of this study, with the roles it has now, been shown: on
 * screen now, or this browser's own blind-mode log (this tab's, or the one
 * another tab stored) has an entry? Copied entries never count. (What a
 * decision asks is familySeen: also before, and with other roles.)
 */
const testSeen = () => hasTest() && (!testHidden() || ownExposures().length > 0 || ownExposures(readRecord()?.exposures ?? []).length > 0 || readRecord()?.revealed === true);

const CURATION_HOW = { excluded: "sample excluded", restored: "sample restored", "variables excluded": "variables excluded", "variables restored": "variables restored" };

/** The model a decision is made with, for the blind-mode log. A decision can be made while none is on screen (a study being opened, or one that cannot be fitted yet): then the settings are named, under a key that is no model's. */
const decisionModel = () =>
  result
    ? { text: modelText(), key: modelKey() }
    : { text: `no model on screen (${chainOf(state).text}, ${axisRange(state.from, state.to)})`, key: "no-model" };

/** The signed entries of a curation decision: its curation entry, and its blind-mode entry when test results (of these roles of the file, or others: a split chosen and left) have been seen while the log runs, for the file or a split of it. */
function curationEntries(entry, words, { seen = familySeen(), audit = familyAudit(), seqs = {} } = {}) {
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

let decidedHere = 0; // curation decisions recorded by this page itself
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
      refusedForSpace = true;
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
    operations++;
    refreshBusy();
    await released();
    operations--;
    refreshBusy();
    return outcome;
  });
}

const NOT_STORED = "this browser's storage is full or unavailable, so the decision could not be recorded in its logs (see the warning above); nothing changed.";
const OUTDATED = "this page was updated in another tab — reload to continue. Nothing changed.";
/** Why a decision was not stored. */
const notStored = () => (outdated ? OUTDATED : NOT_STORED);

const quoted = (reason) => (reason ? ` (“${reason.length > 60 ? `${reason.slice(0, 59)}…` : reason}”)` : "");

/** Calibration rows left for the model if `ids` were excluded, and the least the design needs; `batches`: why the batches left are too few, or "". */
function remainingRows(ids) {
  const remaining = study.cal.ids.length - new Set(ids).size;
  const needed = Math.max(6, state.cvMethod === "loo" ? 0 : state.folds);
  const left = new Set(ids);
  return { remaining, needed, batches: info().batches ? batchShortage(study.cal.groups.filter((_, i) => !left.has(study.cal.ids[i]))) : "" };
}

function curationStatus(text) {
  $("curation-status").textContent = text;
  updateCuration();
}

/** Keep the keyboard where the person is: `target` (an element or id) once the panel is drawn. */
function focusLater(target) {
  const element = typeof target === "string" ? $(target) : target;
  if (element && !element.hidden) element.focus({ preventScroll: false });
}

// Samples (study key and id) and ranges whose exclusion or restore is being
// recorded, with which: a second request for the same one meanwhile (a double tap,
// or two buttons) is refused with a word, so that one decision gives one log
// entry.
const curationPending = new Map();
// A decision refused while a split was being applied or left: said again once the other roles are on screen (switchStudy empties the line).
let refusedInSplit = "";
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

function excludeSample(index, reasonText, options) {
  const id = study.cal.ids[index];
  return id === undefined ? Promise.resolve(false) : once(id, "exclusion", () => excludeSampleNow(index, reasonText, options));
}

function restoreSample(id, options) {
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
async function excludeRange(a, b) {
  if (state.recipe) {
    curationStatus("Not excluded: the recipe in use has its own choice of variables. Narrow the window, or use the controls instead (under Preprocessing).");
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

let storageChangedWhileOpening = false;
/**
 * Another tab wrote this study's record (or a tab of an earlier build its
 * own keys): take its entries; write back, in this study's lock, any this
 * page holds that the stored record lacks (keeping the stored blind state),
 * so no entry is lost while any tab has it; a newer generation (a removal
 * or summary) replaces what this page holds. Then follow the log.
 */
function followStorage() {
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
      else unstored = unstoredOwn(state.exposures).length > 0;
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
function curationLogText(entry, time) {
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
function setOptions(select, options) {
  const all = document.createDocumentFragment();
  for (const option of options) all.append(option);
  select.replaceChildren(all);
}

/** The curation panel: what is excluded now, with Restore, and the log. */
function updateCuration() {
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
    curationDrawn = [state.curationLog, logPage.curation];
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

function testShares() {
  const lv = result.pls.numComponents;
  const predicted = result.pls.predicted[lv - 1];
  const residual = Array.from(result.yTest, (y, i) => predicted[i] - y);
  const sse = residual.reduce((total, e) => total + e * e, 0);
  return { predicted, residual, share: residual.map((e) => (sse > 0 ? (e * e) / sse : 0)) };
}

// The sample the reason typed under Selected was typed for: a reason never
// carries over to another sample.
let reasonFor = null;
function updateSelection() {
  if (state.selected && !(state.selected.index < study[state.selected.set].y.length)) state.selected = null;
  const item = state.selected;
  const selectedKey = item ? `${info().key}|${item.set}|${item.index}` : null;
  if (selectedKey !== reasonFor) {
    $("exclude-reason").value = "";
    reasonFor = selectedKey;
  }
  diagnosticsCard?.selectionChanged();
  const bar = $("selection-text").parentElement;
  bar.classList.toggle("active", Boolean(item));
  $("selection-clear").hidden = !item;
  for (const button of document.querySelectorAll("#share-list button")) {
    button.setAttribute("aria-pressed", String(item?.set === "test" && Number(button.dataset.index) === item.index));
  }
  for (const row of document.querySelectorAll("#table-test tbody tr")) {
    row.classList.toggle("selected", item?.set === "test" && Number(row.dataset.index) === item.index);
  }
  // Exclude or restore the selected calibration sample (test samples never enter the model).
  const calItem = item?.set === "cal" && result ? item : null;
  const excludedNow = calItem ? exclusionOf(study.cal.ids[calItem.index]) : null;
  $("curation-actions").hidden = !calItem || Boolean(excludedNow);
  $("restore-sample").hidden = !excludedNow;
  if (!item) {
    $("selection-text").textContent = `Tap a point, a spectrum or a ${info().noun} in the list to follow it through every plot, or to exclude it from the calibration.`;
    return;
  }
  const lv = result.pls.numComponents;
  const strong = document.createElement("strong");
  strong.textContent = beerName(item.set, item.index);
  let detail;
  if (classMode()) {
    detail = classView.selectionDetail(item);
  } else if (item.set === "test" && testHidden()) {
    const predicted = result.pls.predicted[lv - 1];
    detail = ` (test source row ${item.index + 1}): predicted ${withUnit(predicted[item.index].toFixed(3))} with ${short(lv)}; measured value hidden (blind).`;
  } else if (item.set === "test") {
    const { predicted, residual, share } = testShares();
    detail =
      ` (test source row ${item.index + 1}): measured ${withUnit(result.yTest[item.index].toFixed(2))}, ` +
      `predicted ${predicted[item.index].toFixed(3)} with ${short(lv)}, residual ${signed(residual[item.index])}, ` +
      `${(100 * share[item.index]).toFixed(1)} % of the squared test error.`;
  } else if (isExcluded("cal", item.index)) {
    const predicted = result.pls.excludedPredicted[lv - 1][item.index];
    const entry = exclusionOf(idOf("cal", item.index), displayed().excluded ?? []);
    detail =
      ` (calibration source row ${item.index + 1}, excluded from calibration${entry?.reason ? `: “${entry.reason}”` : ""}): ` +
      `measured ${withUnit(result.y[item.index].toFixed(2))}, ` +
      (Number.isFinite(predicted)
        ? `predicted ${predicted.toFixed(3)} as a new sample by the ${short(lv, undefined, true)} model of the other ${result.nIncluded}, residual ${signed(predicted - result.y[item.index])}.`
        : `no prediction: ${result.excludedNotes.find((note) => note.id === idOf("cal", item.index))?.message ?? "its spectrum cannot be preprocessed"}.`);
  } else {
    const predicted = result.cv.outOfFold[lv - 1][item.index];
    detail =
      ` (calibration source row ${item.index + 1}, cross-validation fold ${result.cv.foldIds[item.index] + 1}): ` +
      `measured ${withUnit(result.y[item.index].toFixed(2))}, predicted ${predicted.toFixed(3)} by the ${short(lv, undefined, true)} model fitted without it, ` +
      `residual ${signed(predicted - result.y[item.index])}.`;
  }
  $("selection-text").replaceChildren(strong, detail);
}

// ---------------------------------------------------------------- compute

// The numerical work runs in a dedicated worker (engine-worker.js), so the
// page stays responsive; if a worker cannot start, the same code runs here.
// One request is in the worker at a time: newer requests wait, and requests
// overtaken by a newer one are dropped before they are computed.
const engine = { starting: null, worker: null, busy: false, waiting: new Map(), posted: 0, timer: null, inflight: null, restarting: null, timeouts: 0, testDelay: 0, held: null };
let drawnResults = 0;
// How long one request may take in the worker; a check shortens it (patworksPage.slowWorker).
let watchdogMs = 120000;
let revision = 0;
let staleTimer = null;

class Superseded extends Error {}
/** A request the worker did not finish within watchdogMs: stopped, never computed on the page instead. */
class TooSlow extends Error {}
/** The same when a person stopped it. */
class Stopped extends TooSlow {}

/** The study on screen, as the worker takes it. */
const studyMessage = () => ({ type: "study", key: study.info.key, study: { axis: study.axis, cal: study.cal, test: study.test, groupName: study.groupName } });
/** Send it to the worker (a new study, other batches); one that is still starting gets it when it is ready (startEngine). */
const sendStudy = () => engine.worker?.postMessage(studyMessage());

function startEngine() {
  return new Promise((resolve) => {
    let sent;
    let worker;
    try {
      worker = new Worker(new URL("engine-worker.js", import.meta.url), { type: "module" });
    } catch {
      resolve(false);
      return;
    }
    const fail = () => {
      clearTimeout(timer);
      worker.terminate();
      resolve(false);
    };
    const timer = setTimeout(fail, 15000);
    worker.onerror = (event) => {
      event.preventDefault?.();
      fail();
    };
    worker.onmessage = ({ data }) => {
      if (data?.type !== "ready") return fail();
      clearTimeout(timer);
      // The study may have changed while the worker started, or only its batches
      // (which keep its key): send the one on screen (messages are handled in
      // order, so it arrives before any fit).
      if (study !== sent) worker.postMessage(studyMessage());
      engine.worker = worker;
      worker.onmessage = onEngineMessage;
      worker.onerror = (event) => {
        event.preventDefault?.();
        abandonWorker();
      };
      resolve(true);
    };
    sent = study;
    worker.postMessage(studyMessage());
  });
}

/**
 * The worker did not answer a request within watchdogMs. The request is too
 * slow for this device: it is stopped (the worker terminated) and refused,
 * never run again on the page, where it would freeze the tab. A fresh worker
 * takes the requests made since; only if none can start does the page compute
 * them itself (as for a worker that crashed).
 */
function workerTimedOut() {
  engine.timeouts++;
  stopWorker(TooSlow, `it was stopped after ${Math.round(watchdogMs / 1000)} s in the worker.`, [engine.inflight]);
}
/** Stop the worker, and with it the requests `keys` (all of them: a person stops the fit), and start a fresh one. */
function stopWorker(Why, words, keys = [...engine.waiting.keys()]) {
  clearTimeout(engine.timer);
  engine.worker?.terminate();
  engine.worker = null;
  engine.busy = false;
  for (const key of keys) {
    const stuck = engine.waiting.get(key);
    engine.waiting.delete(key);
    stuck?.reject(new Why(words));
  }
  engine.inflight = null;
  const restart = startEngine().then((started) => {
    if (engine.restarting === restart) engine.restarting = null;
    if (started) dispatchLatest();
    else abandonWorker();
  });
  engine.restarting = restart;
}

/**
 * The worker died (for example out of memory) or a new one could not start:
 * compute on this page from now on, starting with the latest waiting request.
 */
function abandonWorker() {
  clearTimeout(engine.timer);
  engine.worker?.terminate();
  engine.worker = null;
  engine.busy = false;
  if (!engine.waiting.size) return;
  const latest = Math.max(...engine.waiting.keys());
  for (const [key, waiting] of engine.waiting) {
    if (key === latest) analyzeHere(waiting.settings).then(waiting.resolve, waiting.reject);
    else waiting.reject(new Superseded());
  }
  engine.waiting.clear();
}

function dispatchLatest() {
  if (engine.busy || !engine.worker || !engine.waiting.size) return;
  const latest = Math.max(...engine.waiting.keys());
  for (const [key, waiting] of engine.waiting) {
    if (key < latest) {
      waiting.reject(new Superseded());
      engine.waiting.delete(key);
    }
  }
  engine.busy = true;
  engine.posted++;
  engine.inflight = latest;
  if (engine.testDelay) engine.worker.postMessage({ type: "test-delay", ms: engine.testDelay });
  engine.worker.postMessage({ type: "analyze", revision: latest, settings: engine.waiting.get(latest).settings });
  clearTimeout(engine.timer);
  engine.timer = setTimeout(workerTimedOut, watchdogMs);
}

function onEngineMessage({ data }) {
  if (engine.held) return void engine.held.push({ data }); // for checks (patworksPage.slowWorker)
  if (data?.type === "ready") return; // a new study arrived in the worker
  clearTimeout(engine.timer);
  engine.busy = false;
  const waiting = engine.waiting.get(data?.revision);
  if (waiting) {
    engine.waiting.delete(data.revision);
    if (data.type === "result") waiting.resolve(data.result);
    else waiting.reject(new Error(data?.message ?? "The computation failed."));
  }
  dispatchLatest();
}

/** The analysis on this page (no worker): PLS-DA and the van der Voet rule load the engine's extras module here first. */
let pageExtra = null;
function analyzeHere(settings) {
  if (settings.recipe) {
    const of = study;
    return import("./recipe-fit.js").then(async ({ analyzeRecipe }) => ({ ...(await analyzeRecipe(wasm, of, settings)), where: "page" }));
  }
  const extra =
    settings.model === "plsda" || settings.numComponents === "vandervoet"
      ? (pageExtra ??= import("./pkg/patworks_extra.js").then(async (glue) => {
          await glue.default();
          if (glue.sourceId() !== wasm.sourceId()) throw new Error("The engine's extras module comes from another build than its start module; reload the page while online.");
          return glue;
        })).catch((error) => {
          pageExtra = null;
          throw error;
        })
      : Promise.resolve(null);
  const current = study;
  return extra.then((glue) => ({ ...analyze(wasm, current, settings, glue), where: "page" }));
}

function runAnalysis(settings, mine) {
  // While a fresh worker starts after a timeout, requests wait for it.
  if (!engine.worker && !engine.restarting) {
    // (The page's first fit runs here. That of a recipe can take long: it waits for the worker, where it can be stopped.)
    if (settings.recipe && engine.starting) return engine.starting.then(() => (mine === revision ? runAnalysis(settings, mine) : Promise.reject(new Superseded())));
    return analyzeHere(settings);
  }
  return new Promise((resolve, reject) => {
    engine.waiting.set(mine, { resolve, reject, settings });
    dispatchLatest();
  });
}

// ---------------------------------------------------------------- batches
//
// A study whose file has a column of batches, or that was given batches in
// the page (setBatches: a table, a pattern in the sample ids, runs of rows),
// is cross-validated with whole
// batches held out unless the person chooses otherwise, and scored with every
// batch equal. The design is one of the page's four (state.cvMethod) with
// "Keep batches whole" (state.batchWhole). A design that puts a batch on both
// sides is fitted only with a typed reason, which stays with the result
// (state.batchReason); a file or a study from before this rule opens with its
// own design, labelled. A study without batches has info().batches null: it
// passes no batch field to the analysis and none of this shows.
//
// What the fit used is in result.request.batch (batchRequest); the page, the
// code, the exports and the saved file read that, never `state`.

/** Up to this many batches, the first design holds out one at a time; beyond, every k-th. */
const MAX_LOO_BATCHES = 20;
const MAX_FOLDS = 20;
const BATCH_CV_LABELS = { venetian: "every k-th batch", contiguous: "neighbouring batches", kfold: "shuffled batches", loo: "one batch at a time" };
const UNIT_LABELS = { batch: "every batch equal", row: "every row equal", mean: "mean of batch errors" };
const UNIT_SHORT = { batch: "every batch", row: "every row", mean: "mean of batches" };
const OLDER_FILE = "opened from a file saved before the page checked batches";
const OLDER_STUDY = "the design of this study's earlier results in this browser";
/** A reason a person typed, or null: the page's own two are only for the design an old file or study came with. */
const typedReason = (text) => (text && text !== OLDER_FILE && text !== OLDER_STUDY ? text : null);
// The settings of `state` about batches, which a fit's request keeps with it.
const BATCH_SETTINGS = ["batchSource", "batchWhole", "batchUnit", "batchReason", "batchUnitOf"];
const BATCH_DEFAULTS = Object.freeze({ batchSource: "column", batchWhole: true, batchUnit: "batch", batchReason: null, batchUnitOf: null });
const batchSettingsOf = (from = state) => Object.fromEntries(BATCH_SETTINGS.map((key) => [key, from[key]]));

// What opening a study with batches, or one locked here, replaced, for the next study: the design in use before (`design`), and
// the preprocessing, model and choice of components that the model it opened with brought with it
// (`replaced`: [setting, before, brought]). Batches given to such a study replace its design again, until they are taken away:
// then `outer` is what the study itself had replaced.
let beforeBatches = null;
const copyOfBefore = (before = beforeBatches) => before && { ...before, replaced: before.replaced.slice(), ...(before.outer ? { outer: copyOfBefore(before.outer) } : {}) };
// Why the last fit was refused for a batch on both sides ({ leaked, of, text }), or null.
let batchRefusal = null;

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const batchCount = (count) => plural(count, "batch", "batches");
const labelMap = (dataset) => (dataset.groups ? new Map(dataset.ids.map((id, i) => [id, dataset.groups[i]])) : null);
const spellingOf = (dataset) => (dataset.groups ? pw.groupSpellingWarnings(dataset, dataset.groupNames()) : []);
/** The batches of a file as it was read (its column), for study.info; null without. */
const batchesOf = (dataset) => (dataset.groups ? { source: { kind: "column", column: dataset.groupName }, name: dataset.groupName ?? "batch", byId: false, spelling: spellingOf(dataset) } : null);
/** The study as the model on screen was fitted: that on screen, but for the batches while (or after) a fit with others did not replace that model. */
const shownStudy = () => result?.fittedOn ?? { study, dataset: studyDataset };
/** The batches of the model on screen (as study.info has them), or null. */
const shownBatches = () => shownStudy().study.info.batches ?? null;

/**
 * Give the study on screen other batches, on the file's roles and on the
 * split in use: `next` = { labels: Map of sample id to batch, source, name,
 * saved (they come from a saved analysis) }, or null for those the file was
 * read with (or none). The worker gets the study again.
 * Not a change of study: logs and settings stay. Returns the undo.
 */
function setBatches(next) {
  const undo = { study, dataset: studyDataset };
  const now = info().batches ?? null;
  const read = now?.byId ? now.read : { labels: labelMap(splitBase().dataset), batches: now };
  const labels = next ? next.labels : read.labels;
  const name = next ? next.name : (read.batches?.name ?? null);
  const relabel = (part, split = null) => {
    const dataset = new pw.Dataset({ ...part.dataset, groups: labels ? part.dataset.ids.map((id) => labels.get(id)) : null, groupName: labels ? name : null });
    const batches = next ? { source: next.source, name, byId: true, saved: next.saved === true, spelling: spellingOf(dataset), read } : read.batches;
    const again = studyFromDataset(dataset);
    again.info = { ...part.info, batches, ...(split ? { split } : {}) };
    return { study: again, dataset, info: again.info };
  };
  const split = info().split;
  const shown = relabel({ dataset: studyDataset, info: info() }, split ? { ...split, base: relabel(split.base) } : null);
  study = shown.study;
  studyDataset = shown.dataset;
  sendStudy();
  return () => {
    ({ study, dataset: studyDataset } = undo);
    sendStudy();
  };
}

/** The rows of the model (calibration, not excluded), as a test of position. */
function modelRow(excluded = state.excluded, ids = study.cal.ids) {
  const out = new Set(excluded.map((entry) => entry.id));
  return (_, i) => !out.has(ids[i]);
}

/**
 * The batches a split is checked against, [{ cal, test }]: those in use, and
 * the file's own column when other labels replace it. ("No batches" leaves
 * the column in the study, so it is checked too.)
 */
function batchSets(of = study) {
  const batches = of.info.batches;
  if (!batches) return [];
  const own = batches.byId ? batches.read.labels : null;
  return [
    { cal: of.cal.groups, test: of.test.groups ?? [] },
    ...(own ? [{ cal: of.cal.ids.map((id) => own.get(id)), test: of.test.ids.map((id) => own.get(id)) }] : []),
  ];
}

/**
 * How the settings use the study's batches: null without batches, else
 * { kind, labels, count } of the rows of the model. kind: "batches" (they
 * define the design and the scores), "none" (set aside by the person),
 * "one" (only one, so no design can hold a batch out) or "single" (every
 * row its own batch: the designs by row are designs by batch).
 */
function batchSituation(excluded = state.excluded, of = study) {
  if (!of.info.batches) return null;
  const all = of.cal.groups;
  const labels = all.filter(modelRow(excluded, of.cal.ids));
  const count = new Set(labels).size;
  const kind = new Set(all).size === all.length ? "single" : state.batchSource === "none" ? "none" : count < 2 ? "one" : "batches";
  return { kind, labels, count };
}

/** What a reason was typed for: the study, its batches and the design. Not the preprocessing, window or components. */
function designSignature({ of = study, source = state.batchSource } = {}) {
  const { cvMethod, folds, seed } = state;
  return JSON.stringify([of.info.key, source, source === "column" && state.batchWhole, cvMethod, cvMethod === "loo" ? 0 : folds, cvMethod === "kfold" ? seed : 0, ...batchSets(of).map(({ cal }) => batchDigest(cal))]);
}
/** designSignature() read back: [study, source, whole, method, folds, seed, ...digests of the batches], or null. */
function readSignature(text) {
  try {
    const parts = JSON.parse(text);
    return Array.isArray(parts) ? parts : null;
  } catch {
    return null;
  }
}
/** The reason in force for the design asked for, or null. */
const reasonInForce = () => (state.batchReason?.for === designSignature() ? state.batchReason.text : null);
const useReason = (text) => (state.batchReason = { text, for: designSignature() });
/** A design by row from before the page checked batches: every row equal, as it was then, for as long as this very design is in use (batchRequest). */
const useOlderUnit = () => Object.assign(state, { batchUnit: "row", batchUnitOf: designSignature() });
/** ... and the page's own reason for it. (A study of one batch needs none: only labelled.) */
const useOlderReason = (text) => {
  useOlderUnit();
  if (batchSituation()?.kind !== "one") useReason(text);
};

/**
 * The batches as the fit about to run uses them (result.request.batch), with
 * the settings brought within their limits; null without batches. The folds
 * and what follows from them are added by batchFolds().
 */
function batchRequest() {
  const situation = batchSituation();
  if (!situation) return null;
  const { kind, labels, count } = situation;
  // The unit of an older design is not a person's choice: another design (batches kept whole, a new split) has the default.
  if (state.batchUnitOf) state.batchUnit = state.batchUnitOf === designSignature() ? "row" : BATCH_DEFAULTS.batchUnit;
  const whole = kind === "batches" && state.batchWhole;
  if (whole && state.cvMethod !== "loo") state.folds = Math.max(2, Math.min(state.folds, MAX_FOLDS, count));
  // The van der Voet rule has no form for the mean of the batches' errors: the lowest RMSECV, which the page says.
  const ruleLeft = kind === "batches" && state.batchUnit === "mean" && state.lv === "vandervoet";
  if (ruleLeft) {
    state.lv = "auto";
    beforeBatches?.replaced.push(["lv", "vandervoet", "auto"]);
  }
  const sizes = [...labels.reduce((map, label) => map.set(label, (map.get(label) ?? 0) + 1), new Map()).values()];
  const keep = modelRow();
  let shared = null;
  for (const { cal, test } of batchSets()) {
    const both = sharedBatches(cal.filter(keep), test);
    if (both.length && (!shared || both.length > shared.count)) shared = { count: both.length, of: new Set(test).size };
  }
  return {
    settings: batchSettingsOf(),
    kind,
    whole,
    unit: kind === "batches" ? state.batchUnit : "row",
    ruleLeft,
    count,
    rows: labels.length,
    smallest: extent([sizes])[0],
    largest: extent([sizes])[1],
    digest: batchDigest(study.cal.groups),
    name: info().batches.name ?? "batch",
    testBatches: study.test.groups ? new Set(study.test.groups).size : 0,
    shared,
    reason: reasonInForce(),
    leaked: null,
    missing: [],
    limited: null,
  };
}

/** The folds of a batch study's design (a whole one for the analysis to use, `given`), and what they mean for its batches. */
async function batchFolds(batch, { of = study, excluded = state.excluded, folds = state.folds } = {}) {
  const { cvMethod, seed, model, classes } = state;
  const keep = modelRow(excluded, of.cal.ids);
  const labels = of.cal.groups.filter(keep);
  const sets = batchSets(of).map(({ cal }) => cal.filter(keep));
  const truth = isClassifier(model) ? classLabelsOf(parseClasses(classes), of.cal.y, of.cal.classes).filter(keep) : null;
  let ids;
  if (!batch.whole) ids = wasm.makeFoldIds(labels.length, cvMethod, folds, 1, seed);
  else if (cvMethod === "kfold") ids = Uint32Array.from((await pw.makeSplits(labels.length, { method: "group", groups: labels, numFolds: folds, seed })).foldIds);
  else ids = wholeBatchFolds(wasm, labels, cvMethod, folds);
  const out = { given: batch.whole ? ids : null, leaked: null, missing: [], limited: null };
  for (const [k, set] of sets.entries()) {
    const leaked = leakedBatches(ids, set).length;
    if (leaked && (!out.leaked || leaked > out.leaked.count)) out.leaked = { count: leaked, of: new Set(set).size, ...(k ? { column: true } : {}) };
  }
  const batchesIn = (fold) => [...new Set(labels.filter((_, i) => ids[i] === fold))];
  const numbers = [...new Set(ids)].sort((a, b) => a - b);
  if (batch.whole) {
    // A large batch leaves few rows to train on, which limits the number of components.
    const sizes = numbers.map((fold) => ids.reduce((sum, id) => sum + (id === fold), 0));
    const largest = sizes.indexOf(extent([sizes])[1]);
    out.limited = { batches: batchesIn(numbers[largest]), rows: labels.length - sizes[largest] };
    // PLS-DA: a class that only the batches held out have is never trained on there (the engine says nothing).
    if (truth) {
      for (const fold of numbers) {
        const trained = new Set(truth.filter((_, i) => ids[i] !== fold));
        const absent = [...new Set(truth)].filter((name) => !trained.has(name));
        if (absent.length) out.missing.push({ batches: batchesIn(fold), classes: absent });
      }
    }
  }
  return out;
}

/**
 * The batches that the design in use would divide in the cross-validation of
 * another study of the file on screen (`target`: { study, info }, with its
 * exclusions) without a reason that holds there: { count, of }, or null. A
 * typed reason in force goes along with a change of the calibration and test
 * rows (carryReason); the page's own does not, as it is about the older
 * design of the rows on screen, not about a split chosen now.
 */
async function dividedWithoutReason({ study: next, info: nextInfo }, excluded) {
  const of = { ...next, info: nextInfo };
  const situation = batchSituation(excluded, of);
  if (!situation || typedReason(reasonInForce()) || keptDesign(designSignature({ of }))?.reason) return null;
  const whole = situation.kind === "batches" && state.batchWhole;
  // (Whole folds of the batches in use can still divide the file's own column.)
  if (whole && !nextInfo.batches.byId) return null;
  try {
    const { leaked } = await batchFolds({ whole }, { of, excluded, folds: Math.max(2, Math.min(state.folds, whole ? situation.count : situation.labels.length)) });
    return leaked?.of > 1 ? leaked : null;
  } catch {
    return null; // folds that cannot be made: the fit says why
  }
}
/** After other calibration rows of the same file are chosen: the reason typed for that study and design, or else the typed one just in force (`text`), goes on; or that study's own older design is back. */
function carryReason(text) {
  if (!info().batches || reasonInForce()) return;
  const kept = keptDesign(designSignature())?.reason;
  const reason = typedReason(kept) ?? text ?? kept;
  if (reason) useReason(reason);
  if (reason && !typedReason(reason)) useOlderUnit();
}

/** What analyze() needs of the batches: the folds of a whole design, the codes of every row (one coding for both sets), the unit. */
function batchFields(batch, given) {
  if (batch.kind !== "batches") return {};
  const { codes } = batchCodes([...study.cal.groups, ...(study.test.groups ?? [])]);
  const n = study.cal.groups.length;
  return { ...(given ? { foldIds: given } : {}), batches: { cal: codes.slice(0, n), test: codes.slice(n) }, unit: batch.unit };
}

/** "5 of 5 batches", and whose when other batches are in use. */
const leakedCount = ({ count, of, column }) => `${count} of ${batchCount(of)}${column ? " of the file's own column" : ""}`;
/** The design asked for (the settings, not the model on screen): "venetian blinds, 5 folds", "one batch at a time". */
const askedDesign = () => {
  const whole = state.batchWhole && batchSituation()?.kind === "batches";
  return `${(whole ? BATCH_CV_LABELS : CV_LABELS)[state.cvMethod]}${state.cvMethod === "loo" ? "" : `, ${state.folds} folds`}`;
};
const leakText = (leaked) => `This split (${askedDesign()}) puts ${leakedCount(leaked)} in both training and test, so its error would be too low for a new batch. Keep batches whole, or type why this is right.`;

// A curation decision stays logged when the fit that would include it is refused: said in place of what it did.
const CURATION_WAITS = "The last exclusion or restore is logged, but the model on screen does not include it yet: under Batches, first keep the batches whole or type why this cross-validation may split them.";
function curationWaits() {
  const shown = result?.request;
  if (batchRefusal && shown && curationKey(shown.excluded, shown.excludedRanges) !== curationKey(state.excluded, state.excludedRanges)) curationStatus(CURATION_WAITS);
}
/**
 * Show (or, with null, hide) why a cross-validation was not used, with the
 * field for a reason. `rows`: other calibration rows were asked for and
 * refused (dividedWithoutReason); the model on screen stays, and a reason
 * typed here is for its design, so that it goes along the next time.
 */
function showBatchRefusal(leaked, { rows = false } = {}) {
  if (!rows) batchRefusal = leaked ? { ...leaked, text: leakText(leaked) } : null;
  $("batch-refusal").hidden = !leaked;
  $("batch-refusal-title").textContent = rows ? "The calibration rows were not changed." : "This cross-validation was not used.";
  $("batch-anyway").textContent = rows ? "Keep this cross-validation" : "Use this split anyway";
  // Written only when it changes: it is announced.
  const text = !leaked ? "" : rows ? `With the rows asked for, this cross-validation puts ${leakedCount(leaked)} in both training and test, so its error would be too low for a new batch. Keep batches whole, or type why this is right; then choose the rows again.` : batchRefusal.text;
  if ($("batch-refusal-text").textContent !== text) $("batch-refusal-text").textContent = text;
  if (!leaked) {
    $("batch-reason").value = "";
    $("batch-reason").removeAttribute("aria-invalid");
  }
  $("batch-reason-status").textContent = "";
}

/** Why the calibration rows left (their batches `labels`) are too few batches for the design, or "". */
function batchShortage(labels, before = batchSituation()) {
  if (before?.kind !== "batches") return "";
  const left = new Set(labels).size;
  const needed = state.batchWhole && state.cvMethod !== "loo" ? Math.max(2, state.folds) : 2;
  if (left < needed) return `${batchCount(left)} would be left, and ${state.batchWhole ? "this cross-validation" : "a study with batches"} needs at least ${needed}`;
  if (!state.batchWhole) return "";
  // Holding out the largest batch must leave the two rows a model needs.
  const largest = [...labels.reduce((sizes, label) => sizes.set(label, (sizes.get(label) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1])[0];
  const trained = labels.length - largest[1];
  return trained < 2 ? `without batch ${largest[0]}, ${trained} row would be left to train on, and a model needs at least 2` : "";
}

// ------------------------------------------------------------ the scores in the unit chosen

/** The unit the page scores a result in; null without batches (every row equal, unsaid). */
const unitOf = (of = result) => (of?.units && of.request?.batch ? of.request.batch.unit : null);
/** RMSEC, RMSECV and RMSEP of every count in the unit chosen: what the page shows. (cv.rmsecv, pls.rmsep and pls.stats give every row the same weight.) */
const scoresOf = (of = result) => of.units?.[unitOf(of)] ?? { rmsec: of.cv.rmsec, rmsecv: of.cv.rmsecv, rmsep: of.pls.rmsep };
/** "every batch equal; every row 1.117, mean of batches 0.985", or "" without batches. */
function unitNote(which, k = result.pls.numComponents) {
  const unit = unitOf();
  if (!unit) return "";
  const others = BATCH_UNITS.filter((other) => other !== unit).map((other) => `${UNIT_SHORT[other]} ${fixed(result.units[other][which][k - 1])}`);
  return `${UNIT_LABELS[unit]}; ${others.join(", ")}`;
}
/** ", every row equal": beside a number that is per row whatever the unit. */
const perRow = () => (unitOf() ? ", every row equal" : "");

/** Why fewer components are offered than the page fits: the batches held out leave few rows to train on. */
function limitNote(batch) {
  const { batches = [], rows } = batch?.limited ?? {};
  if (!batches.length || rows - 1 !== result.componentLimit || result.componentLimit >= MAX_COMPONENTS) return "";
  return `; at most ${result.componentLimit}: training without ${batches.length === 1 ? "batch" : "batches"} ${idList(batches, "batches")} leaves ${rows} rows`;
}

/** The same for the numerical rank of the rows a fold trains on. */
const rankNote = () => (result?.pls.rankLimit ? ` (the numerical rank of a training fold allows ${result.pls.rankLimit})` : "");

/** What a row-wise design does to the batches, for the tile, the model's text and the file name; "" when nothing. */
const splitBatchWords = (batch) => (!batch?.leaked ? "" : batch.leaked.of > 1 ? "batches split across folds" : "one batch only");
/** Why RMSEP is not an error for new batches, or "". */
const sharedNote = (batch) => (batch?.shared ? `${batch.shared.count} of ${plural(batch.shared.of, "test batch", "test batches")} ${batch.shared.count === 1 ? "is" : "are"} also in calibration: not an error for new batches` : "");
/** The same, or that the test set is one batch. */
const testBatchNote = (batch) => sharedNote(batch) || (batch && batch.kind !== "single" && batch.testBatches === 1 ? "one test batch" : "");

/** The cross-validation design in words: "venetian blinds", "every k-th batch". */
const cvLabel = (shown = displayed()) => (shown.batch?.whole ? BATCH_CV_LABELS : CV_LABELS)[shown.cvMethod];
/**
 * Room in the tiles, and in the line about the batches, for what a result can
 * write there, whatever it is: they are at least as tall as with the longest
 * texts they can have with the settings asked for and those of the model on
 * screen. Set when a fit is asked for (and its folds are made), not when its result comes, which so
 * moves nothing below the tiles (a button that moves while it is pressed gets
 * no click). Within a study the room only grows, as a fit can also be asked
 * for by pressing a button, which is what leaves the field typed in. Only the
 * numerical rank of the rows a fold trains on, which no one can know before
 * the result, makes room with it, at once and not at the next fit.
 */
let roomsOf = null; // the study the rooms are for
function reserveRoom(batch) {
  const shown = result?.request;
  const has = (test) => test({ ...state, batch }) || Boolean(shown && test(shown));
  const longest = (texts) => texts.reduce((a, b) => (b.length > a.length ? b : a), "");
  const nouns = info().nouns;
  const unit = U() ? `${U()}, ` : "";
  const out = ", 99 excluded";
  // An error can have two digits more than the span of the reference values (one batch far off, and a model that extrapolates to it).
  const y = hasResponse() ? study.cal.y : [0];
  const error = fixed(100 * (y.reduce((a, b) => Math.max(a, b), -Infinity) - y.reduce((a, b) => Math.min(a, b), Infinity)));
  const byUnit = batch?.kind === "batches" ? longest(BATCH_UNITS.map((one) => [UNIT_LABELS[one], BATCH_UNITS.filter((other) => other !== one).map((other) => `${UNIT_SHORT[other]} ${error}`).join(", ")].join("; "))) : "";
  const row = batch ? ", every row equal" : "";
  const designs = [];
  if (has((of) => of.batch?.whole)) for (const [method, label] of Object.entries(BATCH_CV_LABELS)) designs.push(method === "loo" ? `${label} (99)` : `${MAX_FOLDS} folds, ${label}`);
  if (has((of) => !of.batch?.whole)) for (const [method, label] of Object.entries(CV_LABELS)) designs.push(`${method === "loo" ? "" : `${MAX_FOLDS} `}${label}${batch?.kind === "batches" ? ", batches split across folds" : batch?.kind === "one" ? ", one batch only: not an error for new batches" : ""}`);
  const design = longest(designs);
  const few = batch?.count <= 4 ? `; only ${batch.count} groups, so p cannot reach ${VAN_DER_VOET.alpha} and the rule always takes 1` : "";
  const rule = `van der Voet rule${batch ? " by group, every batch equal (adapted from PATworks' rule by row)" : ""} (p ≥ ${VAN_DER_VOET.alpha}); lowest RMSECV at ${MAX_COMPONENTS}${few}`;
  const test = `${study.test.y.length} test ${nouns}`;
  const testBatches = longest([testBatchNote(batch), testBatchNote(shown?.batch)]);
  // The longest limitNote() of any design that keeps these batches whole: another number of folds, typed just before a button is pressed, holds others out together.
  let limit = "";
  if (batch?.whole) {
    const sizes = new Map();
    for (const label of batchSituation().labels) sizes.set(label, (sizes.get(label) ?? 0) + 1);
    const half = [...sizes.values()].sort((a, b) => b - a).slice(0, Math.ceil(sizes.size / 2));
    const names = [...sizes.keys()].sort((a, b) => b.length - a.length).slice(0, -1);
    if (batch.rows - half.reduce((a, b) => a + b, 0) <= MAX_COMPONENTS) limit = `; at most ${MAX_COMPONENTS}: training without batches ${longest(names.map((_, i) => idList(names.slice(0, i + 1), "batches")))} leaves ${MAX_COMPONENTS} rows`;
  }
  const texts = {
    "tile-lv-label": has((of) => of.model === "pcr") ? "Principal components" : "Latent variables",
    "tile-lv-note": (has((of) => of.model === "pcr") ? "PCR; " : "") + longest([`${has((of) => of.kept) || keptCount !== null ? "kept from the log" : has((of) => of.recipe) ? "from the recipe" : "set by you"}; lowest RMSECV at ${MAX_COMPONENTS}`, ...(has((of) => of.batch?.ruleLeft) ? [`lowest RMSECV of 1–${MAX_COMPONENTS}; the van der Voet rule has no form for the mean of batch errors`] : []), ...[state, shown].flatMap((of) => (isRecipeModel(of?.recipe?.kind) ? [recipeTileNote(of)] : [])), ...(has((of) => of.lv === "vandervoet") ? [rule] : [])]) + longest([limit, limitNote(shown?.batch)]) + rankNote(),
    "tile-rmsec-note": `${unit}calibration fit${byUnit && `, ${byUnit}`}`,
    "tile-rpdc": `RPDC 88888.88 (SD/RMSE${row})`,
    "tile-rmsecv-note": `${unit}${design}${out}${byUnit && `; ${byUnit}`}`,
    "tile-rpdcv": `RPDCV 88888.88 (SD/RMSE${row})`,
    "tile-rmsep-note": [`${unit}${test}`, byUnit, testBatches].filter(Boolean).join("; "),
    "tile-rpdp": `RPDP 88888.88 (SD/RMSE${row})`,
    "tile-bias": longest(["blind: lock the model to see", `bias −${withUnit(error)}`]),
    "tile-sep": `SEP ${withUnit(error)}${batch ? " (every row equal)" : ""}`,
    "ctile-lv-note": `PLS-DA; highest CV balanced accuracy of 1–${MAX_COMPONENTS} (fewest on ties)`,
    "ctile-cv-ba-note": `${design}, ${study.cal.y.length} calibration ${nouns}${out}`,
    "ctile-test-ba-note": longest(["blind: lock the model to see", [test, testBatches].filter(Boolean).join("; ")]),
  };
  // An exclusion can make batches of one size batches of two. (Other batches than those of the model on screen have their own words.)
  const line = (of, given) => batchLine({ ...of, smallest: "88" }, given);
  if (batch) texts["batch-line"] = longest([line(batch, info().batches), shown?.batch ? line(shown.batch, shownBatches()) : ""]);
  const rooms = new Map();
  for (const [id, text] of Object.entries(texts)) {
    const room = $(id).closest(".room");
    rooms.set(room, rooms.has(room) ? `${rooms.get(room)}\n${text}` : text);
  }
  // Each text lies under the notes on its own, so that the room is that of the tallest at every width.
  const fresh = roomsOf !== info().key;
  roomsOf = info().key;
  const clear = (of) => of.querySelectorAll("[data-room]").forEach((node) => node.remove());
  if (fresh) clear(document);
  else if (!batch) clear($("batch-line").parentElement); // (hidden without batches, until "Set batches…" shows it)
  for (const [room, text] of rooms) {
    const held = [...room.querySelectorAll("[data-room]")];
    if (held.some((node) => node.dataset.room === text)) continue;
    const node = document.createElement("i");
    node.dataset.room = text;
    room.append(node);
  }
}

/** The design with its folds, as the RMSECV tile says it. */
function designTile(shown = displayed()) {
  const { batch } = shown;
  const folds = result.cv.numFolds;
  const words = shown.cvMethod === "loo" ? `${cvLabel(shown)}${batch?.whole ? ` (${folds})` : ""}` : `${folds} ${batch?.whole ? "folds, " : ""}${cvLabel(shown)}`;
  const split = splitBatchWords(batch);
  return [words, split && batch.leaked.of === 1 ? `${split}: not an error for new batches` : split].filter(Boolean).join(", ");
}
/** The design as the model's text says it, with the unit. */
function designWords(shown = displayed()) {
  const { batch } = shown;
  const folds = `${cvLabel(shown)} (${result.cv.numFolds} folds)`;
  return [shown.cvMethod === "loo" && !batch?.whole ? "leave-one-out" : folds, splitBatchWords(batch), batch?.kind === "batches" && !isClassifier(shown.model) ? UNIT_LABELS[batch.unit] : ""].filter(Boolean).join(", ");
}

/** Lines of the generated code before the cross-validation: the folds that keep batches whole, or the reason for splitting them. */
function designCode(shown = displayed()) {
  const { batch } = shown;
  if (batch?.whole && shown.cvMethod === "loo") return [`// Whole batches: ${oneLine(batch.name)}, one at a time.`];
  if (batch?.whole) {
    const numFolds = result.cv.numFolds;
    const options = shown.cvMethod === "kfold" ? `method: "group", groups: true, numFolds: ${numFolds}, seed: ${shown.seed}` : `method: "${shown.cvMethod}", groups: true, numFolds: ${numFolds}`;
    return [`// Folds that keep whole batches (${oneLine(batch.name)}) together: ${cvLabel(shown)}.`, `const design = await pw.makeSplits(cal, { ${options} });`];
  }
  if (!batch?.leaked) return [];
  return [`// ${batch.leaked.of > 1 ? `Batches are split across folds, so the error is too low for a new batch. Reason given: ${oneLine(batch.reason ?? "none")}` : "The calibration rows are all of one batch: the error says nothing about a new one."}`];
}

/** The last source line, `const data = …`, with batches that are not the file's own column given by sample id. */
function batchSource(source) {
  const batches = shownBatches();
  if (!batches?.byId) return source;
  const labels = labelMap(shownStudy().dataset);
  return [
    ...source.slice(0, -1),
    source[source.length - 1].replace(/^const data = /, "const asRead = "),
    oneLine(`// The batch of every sample, as set in the page: ${sourceWords(batches)}.`),
    `const batchOf = new Map(${JSON.stringify([...labels])});`,
    `const data = new pw.Dataset({ ...asRead, groups: asRead.ids.map((id) => batchOf.get(id)), groupName: ${JSON.stringify(batches.name)} });`,
  ];
}

// ------------------------------------------------------------ opening a study

/** A model as modelKey() writes it, read back as settings; null when the key is not one of a model. */
function settingsOfKey(key) {
  const [preprocess, from, to, cvMethod, folds, seed, lv, ...rest] = String(key).split("|");
  const count = (text, low, high) => (/^\d+$/.test(text ?? "") && Number(text) >= low && Number(text) <= high ? Number(text) : null);
  const field = (name) => rest.find((part) => part.startsWith(name))?.slice(name.length) ?? null;
  // A key has only the digest of a recipe: the steps come from what was kept beside the log.
  const recipe = preprocess === RECIPE ? recipeOfKey(key) : null;
  const most = recipe ? recipeCounts(recipe) : MAX_COMPONENTS;
  const kind = field("m:") ?? "pls";
  const chosen = isRecipeModel(kind) ? (lv === "" ? 1 : null) : count(lv, 1, most);
  if (!(recipe || isPreprocessToken(preprocess)) || !Number.isFinite(Number(from)) || !Number.isFinite(Number(to)) || !Object.hasOwn(CV_LABELS, cvMethod) || chosen === null) return null;
  const model = kind;
  const classes = field("c:");
  if (recipe && model !== recipe.kind) return null;
  if (!(isModelKind(model) || (recipe && isRecipeModel(model))) || (isClassifier(model) && !classesUsable(classes))) return null;
  return {
    ...(recipe ? {} : { preprocess: canonicalPreprocess(preprocess) }), recipe, from: Number(from), to: Number(to), cvMethod, lv: chosen, model,
    ...(isClassifier(model) ? { classes: canonicalClasses(classes) } : {}),
    ...(cvMethod === "loo" ? {} : { folds: count(folds, 2, MAX_FOLDS) ?? 5 }),
    ...(cvMethod === "kfold" ? { seed: count(seed, 0, 4294967295) ?? state.seed } : {}),
    whole: field("b:") !== null,
  };
}

// How this browser has cross-validated a file with batches, beside its logs: `since`, when a page that
// checks batches first fitted it (what its logs hold from before then has the row-wise design of that
// time); `whole`, whether its batches were ever kept whole; and `rows`, the designs by row it was fitted
// with (the latest last), which a model's key does not tell apart: { for: designSignature(), source, unit,
// reason, and unitOlder: its unit came with an older design, no one chose it }. Every split of the file is in the same list (a signature names its study).
const designsKey = (baseKey) => `patworks-online:${baseKey}:batch-designs:v1`;
const MAX_KEPT_DESIGNS = 50;
const heldDesigns = new Map(); // base study key -> what could not be stored (storage full or missing)
function readDesigns() {
  const baseKey = splitBase().info.key;
  const raw = heldDesigns.get(baseKey) ?? readJson(designsKey(baseKey));
  const rows = (Array.isArray(raw?.rows) ? raw.rows : [])
    .filter((d) => d && typeof d.for === "string" && d.for.length <= 1000 && ["column", "none"].includes(d.source) && BATCH_UNITS.includes(d.unit))
    .map((d) => ({ for: d.for, source: d.source, unit: d.unit, reason: cleanReason(d.reason) || null, ...(d.unitOlder === true ? { unitOlder: true } : {}) }));
  return { since: cleanTime(raw?.since), whole: raw?.whole === true, rows };
}
/** The design by row last fitted here for one of these signatures, or null. */
const keptDesign = (...signatures) => {
  const rows = readDesigns().rows.filter((d) => signatures.includes(d.for));
  // (An old file opened since does not outrank a design that has its own reason.)
  return rows.findLast((d) => !d.reason || typedReason(d.reason)) ?? rows.at(-1) ?? null;
};
/** Whether the design by row asked for was fitted here with other batches than the file's own column (given in the page: the file opens without them). */
const keptForGiven = () => {
  const mine = JSON.parse(designSignature({ source: "column" }));
  return readDesigns().rows.some((d) => {
    const theirs = readSignature(d.for);
    return theirs !== null && theirs[0] === mine[0] && JSON.stringify(theirs.slice(3, 6)) === JSON.stringify(mine.slice(3, 6)) && JSON.stringify(theirs.slice(6)) !== JSON.stringify(mine.slice(6));
  });
};
/** Whether the design by row asked for divides the batches of the study that opens (its file's own column), so that it needs a reason. Not when there is one batch only, or one for every row. */
function dividesOwnBatches() {
  const labels = study.cal.groups.filter(modelRow());
  if (new Set(labels).size < 2) return false;
  try {
    return leakedBatches(wasm.makeFoldIds(labels.length, state.cvMethod, state.folds, 1, state.seed), labels).length > 0;
  } catch {
    return false; // folds that cannot be made: the fit says why
  }
}
/** Keep the design just fitted (before its test results are shown and logged). An old file with the same design does not replace a typed reason, nor the unit chosen with it. */
function keepDesign({ kind, whole, reason, settings }) {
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
const firstDesign = (count) => ({ cvMethod: count <= MAX_LOO_BATCHES ? "loo" : "venetian", folds: Math.max(2, Math.min(state.folds, MAX_FOLDS)) });

// The entries that say that test results of their model were on screen. (A script run while blind may have read some; it showed none.)
const SHOWN_HOW = new Set(["locked", "seen after locking", "seen without locking", "blind mode switched off", "shown by opening a saved analysis"]);
/** Those entries, each with the key of a model; also one for each model that a summary names, with `before` (only the time of the summary is known). */
const shownEntries = (log) =>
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
/** The settings of a key in words, for a model whose own entry is gone. */
function settingsWords(settings, key) {
  const { lv, model, cvMethod, whole } = settings;
  const [, , , , folds, , , ...rest] = key.split("|");
  const out = rest.find((part) => /^x\d/.test(part))?.slice(1).split(":")[0];
  return [
    chainOf(settings).text,
    `${axisRange(settings.from, settings.to)}${rest.some((part) => part.startsWith("r:")) ? " without some ranges" : ""}`,
    model === "pls" ? `${lv} LV` : isRecipeModel(model) ? `${recipeModelWords(settings.recipe.model)}${isClassifier(model) ? `, classes ${classView?.definitionText(settings.classes) ?? settings.classes}` : ""}` : model === "plsda" ? `PLS-DA with ${lv} LV, classes ${classView?.definitionText(settings.classes) ?? settings.classes}` : `${MODEL_NAMES[model]} with ${components(lv, model)}`,
    cvMethod === "loo" && !whole ? "leave-one-out" : `${(whole ? BATCH_CV_LABELS : CV_LABELS)[cvMethod]} (${folds} folds)`,
    ...(out ? [`without ${out} calibration ${out === "1" ? info().noun : info().nouns}`] : []),
  ].join(", ");
}
/** The entry of the last lock here, which can be a summary; and the same of `shown`, the entries that name a model. */
const lockEntry = (log) => ownExposures(log).findLast((e) => e.how === "locked" || (SUMMARY_KINDS.has(e.how) && e.key.startsWith("summary|locked|"))) ?? null;
const lockAmong = (log, shown) => ((last) => (last && shown.findLast((e) => e.how === "locked" && e.at === last.at && e.seq === last.seq)) ?? null)(lockEntry(log));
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
function modelToOpen() {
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
const canFit = ({ settings }) => {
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
function keepHow() {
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
function keepRecipe(how = null) {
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
function keepWaiting() {
  if (recipeWaits && recipeWaits === result?.request?.recipe) keepRecipe();
}
/** A model that is in the log already logs nothing new: its recipe is kept again here if this browser had lost it (its file was opened again). */
function keepAgain() {
  const recipe = result?.request?.recipe;
  if (!recipe) return;
  const { kept, tried } = storedRecipes();
  if (tried === recipe || kept.some((other) => sameRecipe(other, recipe) && isWhole(other))) return;
  const fits = keepRecipe();
  storedRecipes().tried = fits ? null : recipe;
}
/**
 * The recipe of a logged model, by its key: the one in use, or one kept beside the log; null when this browser has it no more. It must
 * go up to the number of components in the key; for the model locked last, the one that was locked comes before others with its steps.
 */
function recipeOfKey(key) {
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
let opened = null;
let opening = false; // until the first result of a study whose test results may have to be held back (checkOpening)
let openedKey = null; // the model it opened with, while that is on screen, if it was seen here before
let keptCount = null; // the number of components that came from the log without its rule: neither chosen by a rule nor by the person
/** The number of components (or its rule) of a logged model, for this study only. */
function bringCount(lv, kept) {
  beforeBatches ??= { design: {}, replaced: [] };
  const brought = beforeBatches.replaced.find(([key]) => key === "lv");
  const was = brought && brought[2] === state.lv ? brought[1] : state.lv;
  state.lv = lv;
  keptCount = kept ? lv : null;
  beforeBatches.replaced = [...beforeBatches.replaced.filter(([key]) => key !== "lv"), ...(was === lv ? [] : [["lv", was, lv]])];
}
/** Before the first fit of a study: if a model was locked here and test results are shown, the settings of modelToOpen(). A study never locked here starts with those it has; `kept`: its number of components came from the log already. */
function openShownModel({ linked = false, own = false, kept = false } = {}) {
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
    beforeBatches = { design: {}, replaced: Object.keys(was).filter((key) => !sameSetting(state[key], was[key])).map((key) => [key, was[key], state[key]]) };
  }
  bringCount(opened.rule ?? pick.settings.lv, !opened.rule && !opened.byHand);
}
/**
 * The first result of a study that opens, before anything of it is drawn: seen here before (then nothing is logged), or its test results are
 * held back. False: the locked count is to be fitted, as its rule gives another one here than it did then.
 */
function checkOpening() {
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

const HELD_SHOWN = " Models whose test results were not seen here stay hidden until you lock one.";
const WHY = {
  address: "the address of the page names this one",
  given: "that one had batches that were given in the page",
  batches: "that one had other batches",
  exclusions: "the exclusions were changed since",
  unfitted: "that one could not be fitted when it was opened",
  unbuilt: "that one cannot be built here any more",
  chosen: "another one was chosen",
};
const WHY_LONGEST = Object.values(WHY).reduce((a, b) => (b.length > a.length ? b : a));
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
function heldText(why = null) {
  const lock = lastLock();
  if (lock) return `This is not the model locked here ${whenLogged(lock)} (${lock.entry.model}): ${why ?? whyNotLocked(lock)}. Its test results were not seen here; lock it to see them.`;
  const unread = lockUnread();
  const said = unread.startsWith("it was made with") ? `The model locked here cannot be built again: ${unread}. ` : `The log no longer says which model was locked here (${unread}). `;
  return `${unread ? said : ""}Test results of the model on screen were not seen here; lock it to see them.`;
}
let openedSaid = ""; // what openedText said last, for a change of the calibration and test rows, which takes it away
/** What opening a study says of the model it opened with. In the past tense: it stays when another model is chosen. "" for one never locked here. */
function openedText(study_ = "It") {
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
function leaveOpenedText() {
  const status = $("file-status");
  if (openedSaid && status.textContent.includes(openedSaid.trim())) status.textContent = status.textContent.replace(openedSaid.trim(), "").trim();
}

let givenDesignLeft = false; // the study opened with another design than its last model's, which was by row with batches given in the page
/**
 * The design a study with batches opens with. New here: whole batches, every
 * batch equal. Locked here, with its test results shown: the model of
 * modelToOpen(). Else seen before: the last model of this browser's log
 * (its key names it), or, without one, the row-wise design of that
 * time; both labelled where they split a batch. A design by row that this page
 * fitted comes back with its own reason, batches and unit; if they were not
 * kept, the page asks again. One that was for batches given in the page says
 * nothing about the file's own: where it divides those, they are kept whole;
 * where it does not, no reason is needed and it comes back as it was. (Only a
 * model from before this page checked batches gets a reason no one typed.)
 */
function openBatchDesign() {
  Object.assign(state, BATCH_DEFAULTS);
  givenDesignLeft = false;
  const situation = batchSituation();
  if (!situation) return;
  let earlier = null;
  let at = null;
  for (const entry of ownExposures()) {
    const settings = settingsOfKey(entry.key);
    if (settings && canFit({ settings })) [earlier, at] = [settings, entry.at];
  }
  const locked = !testHidden() && lockedHere() ? modelToOpen() : null;
  if (locked) [earlier, at] = [locked.settings, locked.entry.at];
  if (situation.kind !== "batches" && !earlier) return;
  const { cvMethod, folds, seed, ...others } = Object.fromEntries(["cvMethod", "folds", "seed", "preprocess", "recipe", "model", "lv"].map((key) => [key, state[key]]));
  const designs = readDesigns();
  const record = readRecord();
  // A split chosen since this page checks batches has no older design, whatever the file had.
  const splitHere = Boolean(designs.since && info().split?.appliedAt >= designs.since);
  const older = !designs.whole && !splitHere && Boolean(record?.exposures?.length || record?.curation?.length || record?.blind || record?.audit || readNotes(splitBase().info.key).shown.length);
  if (earlier) {
    const { whole, ...settings } = earlier;
    Object.assign(state, settings, { batchWhole: whole, batchUnit: whole ? "batch" : "row" });
  } else if (older) Object.assign(state, { cvMethod: "venetian", folds: 5, batchWhole: false, batchUnit: "row" });
  else Object.assign(state, firstDesign(situation.count));
  beforeBatches = { design: { cvMethod, folds, seed }, replaced: Object.keys(others).filter((key) => !sameSetting(state[key], others[key])).map((key) => [key, others[key], state[key]]) };
  if (state.batchWhole) return;
  const kept = keptDesign(designSignature({ source: "column" }), designSignature({ source: "none" }));
  if (kept) {
    Object.assign(state, { batchSource: kept.source, batchUnit: kept.unit });
    if (kept.reason) useReason(kept.reason);
    if (kept.unitOlder) useOlderUnit();
    // (Back from No batches, the column's batches are kept whole.)
    if (kept.source === "none") state.batchWhole = true;
  } else if (keptForGiven() && dividesOwnBatches()) {
    Object.assign(state, firstDesign(situation.count), { batchWhole: true, batchUnit: "batch" });
    givenDesignLeft = true;
  } else if (at && designs.since && at >= designs.since) state.batchUnit = "batch";
  else useOlderReason(OLDER_STUDY);
}

/** What opening a file says of its batches. */
function openedBatches() {
  const batch = result?.request?.batch;
  if (!batch || batch.kind === "single") return "";
  if (batch.kind === "one") return " All calibration rows are of one batch, so no error here is one for a new batch.";
  if (batch.whole) return ` The cross-validation keeps batches whole: ${cvLabel()}.${givenDesignLeft && !opened ? " The last model shown here was cross-validated by row, with batches that were given in the page and are not in the file." : ""}`;
  return ` The cross-validation splits batches across folds: ${batch.reason ?? "no reason given"}.`;
}

/**
 * The settings from before the study on screen, if it has batches or was
 * locked here: its design, and
 * what the model it opened with brought with it unless the person has chosen another
 * since (a choice goes on to the next study, as between any two studies).
 * Without this, a locked study opened next would show another model's test
 * results although no one changed a setting.
 */
function settingsBefore(before = beforeBatches, now = state) {
  if (!before) return {};
  const { design, replaced, outer } = before;
  const settings = { ...design, ...Object.fromEntries(replaced.filter(([key, , brought]) => sameSetting(now[key], brought)).map(([key, was]) => [key, was])) };
  return outer ? { ...settings, ...settingsBefore(outer, { ...now, ...settings }) } : settings;
}
/** Leaving such a study: the settings it replaced come back. */
function leaveBatchDesign() {
  Object.assign(state, settingsBefore());
  beforeBatches = null;
}

// ------------------------------------------------------------ the controls

/** The line under Batches: what the model on screen uses, and what to know about it (or one with `batch`, of the batches `given`, as study.info has them). */
function batchLine(batch = result?.request?.batch, given = shownBatches()) {
  if (!batch) return "";
  const noun = (count) => (count === 1 ? info().noun : info().nouns);
  const sizes = batch.smallest === batch.largest ? `${batch.smallest} each` : `${batch.smallest}–${batch.largest} each`;
  const parts = [];
  if (batch.kind === "single") parts.push(`Every row is its own batch in "${batch.name}": leaving rows out leaves batches out, so the designs and scores are by row.`);
  else parts.push(`${batch.rows} calibration ${noun(batch.rows)} in ${batchCount(batch.count)} (${sizes}).`);
  if (batch.kind === "one") parts.push("With one batch, no cross-validation can say how large the error is for a new batch.");
  if (batch.leaked?.of > 1) parts.push(`${leakedCount(batch.leaked)} are split across folds, so the error is too low for a new batch. Reason: ${batch.reason ?? "none given"}.`);
  if (batch.kind === "batches" && !isClassifier(displayed().model)) parts.push(batch.whole ? "New batches are harder than new rows of known ones, so this error is usually the larger." : "");
  if (batch.shared) parts.push(`${capital(sharedNote(batch))}.`);
  for (const { batches, classes } of batch.missing) parts.push(`Without ${batches.length === 1 ? "batch" : "batches"} ${idList(batches, "batches")}, no training row is of class ${listed(classes.map((name) => `"${name}"`))}: that fold cannot predict it.`);
  if (given?.byId) parts.push(`These batches come from ${given.saved ? "a saved analysis" : sourceWords(given)}, not from ${info().files ? "a column of the files" : "a column of the file"}: they last as long as this page or a saved analysis.`);
  parts.push(...(given?.spelling ?? []));
  return parts.filter(Boolean).join(" ");
}

function syncBatchControls() {
  const box = $("batch-controls");
  const situation = batchSituation();
  box.hidden = !situation && batchPanelKind === null;
  // A file without batches can be given some; beer has none.
  $("batch-offer").hidden = Boolean(situation || info().bundled || batchPanelKind !== null);
  const cv = $("cv-method").closest("fieldset");
  cv.classList.toggle("batched", Boolean(situation));
  // Whole batches: the designs by their batch names. (Each option keeps its own text for the other studies.)
  const whole = situation?.kind === "batches" && state.batchWhole;
  for (const option of $("cv-method").options) {
    option.dataset.rows ??= option.text;
    const text = whole ? { venetian: "Every k-th batch", contiguous: "Neighbouring batches", kfold: "Shuffled batches, similar fold sizes", loo: "One batch at a time" }[option.value] : option.dataset.rows;
    if (option.text !== text) option.text = text;
  }
  $("cv-folds").max = String(whole ? Math.min(MAX_FOLDS, situation.count) : MAX_FOLDS);
  for (const id of ["batch-whole", "batch-unit"]) $(id).closest("label").hidden = !situation;
  syncBatchSource();
  // (Batches just taken away: the model on screen can still have them, but the study does not.)
  const line = situation ? batchLine() : "";
  if ($("batch-line").textContent !== line) $("batch-line").textContent = line;
  if (!situation) return;
  $("batch-whole").checked = whole;
  $("batch-whole").disabled = situation.kind !== "batches";
  // A classifier is scored per row.
  const scored = situation.kind === "batches" && !isClassifier(state.model);
  $("batch-unit-label").hidden = !scored;
  $("batch-unit").value = state.batchUnit;
}

function bindBatchControls() {
  $("batch-source").addEventListener("change", (event) => {
    const { value } = event.target;
    if (GIVEN_BATCHES.has(value)) return void openBatchPanel(value);
    closeBatchPanel();
    // The file as it was read: with its own column, or without batches.
    if ((value === "column" || value === "read") && info().batches?.byId) {
      useBatches(null);
      // Without batches the list goes, and the keyboard with it: to what gives them again, before the result comes.
      if (!info().batches) {
        syncBatchControls();
        focusLater("batch-offer");
      }
      return;
    }
    if (value === "read") {
      syncBatchControls();
      return focusLater("batch-offer");
    }
    state.batchSource = value === "none" ? "none" : "column";
    compute();
  });
  $("batch-offer").addEventListener("click", () => {
    batchPanelKind = "choose";
    syncBatchControls();
    focusLater("batch-source");
  });
  $("batch-whole").addEventListener("change", (event) => {
    state.batchWhole = event.target.checked;
    compute();
  });
  $("batch-unit").addEventListener("change", (event) => {
    if (!BATCH_UNITS.includes(event.target.value)) return;
    Object.assign(state, { batchUnit: event.target.value, batchUnitOf: null });
    compute();
  });
  const anyway = () => {
    const reason = cleanReason($("batch-reason").value);
    if (!reason) {
      $("batch-reason").setAttribute("aria-invalid", "true");
      $("batch-reason-status").textContent = "Type a reason first: it is saved with the result.";
      $("batch-reason").focus();
      return;
    }
    useReason(reason);
    compute();
  };
  $("batch-anyway").addEventListener("click", anyway);
  $("batch-reason").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      anyway();
    }
  });
  $("batch-keep").addEventListener("click", () => {
    // Batches that themselves divide the file's own give way to these.
    if (state.batchSource === "column" && state.batchWhole && info().batches?.byId) setBatches(null);
    Object.assign(state, { batchSource: "column", batchWhole: true });
    compute();
    focusLater("cv-method");
  });
}

// ------------------------------------------------------------ batches given in the page

// Where a person can take batches from, beside a column of the file (batch-card.js attachBatchPanel).
const GIVEN_BATCHES = new Map([
  ["table", "Table of ids and batches…"],
  ["pattern", "Pattern in the sample ids…"],
  ["runs", "Runs of rows…"],
]);
let batchPanel = null; // the panel, once its module is loaded
let batchPanelKind = null; // the source being set, or "choose" when a study without batches is asked for one

const clipped = (text, most) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
/** Where batches that are not the file's own come from, in words. */
function sourceWords({ source, name }) {
  const { kind, pattern, file, every, lengths = [] } = source;
  if (kind === "pattern") return `the pattern ${pattern} in the sample ids`;
  if (kind === "table") return `the table ${file} (column "${name}")`;
  if (kind === "runs") return `runs of ${every ?? `${lengths.slice(0, 5).join(", ")}${lengths.length > 5 ? ", …" : ""}`} rows`;
  return "a saved analysis";
}

/** The choices under Batches: the file's column, the batches given in its place, none, and the ways to give others. */
function syncBatchSource() {
  const select = $("batch-source");
  const batches = info().batches ?? null;
  const own = batches?.byId ? batches.read.batches : batches;
  const given = () => {
    const words = clipped(batches.source.kind === "column" ? batches.name : sourceWords(batches).replace(/^the /, ""), 60);
    return batches.saved ? `From the saved analysis (${words})` : capital(words);
  };
  const choices = [
    ...(own ? [["column", `Column "${own.source.column ?? own.name}"`]] : []),
    ...(batches?.byId ? [["given", given()]] : []),
    // A file's own column is set aside and still counts; without one, the batches given are taken away.
    ...(own || (batches && state.batchSource === "none") ? [["none", "No batches"]] : []),
    ...(own ? [] : [["read", batches && state.batchSource === "none" ? "As in the file: none" : "No batches"]]),
    ...[...GIVEN_BATCHES].filter(([kind]) => kind !== "runs" || !info().plan),
  ];
  if (JSON.stringify(choices) !== JSON.stringify([...select.options].map((option) => [option.value, option.text]))) select.replaceChildren(...choices.map(([value, text]) => new Option(text, value)));
  select.value = GIVEN_BATCHES.has(batchPanelKind) ? batchPanelKind : !batches ? "read" : state.batchSource === "none" ? "none" : batches.byId ? "given" : "column";
}

async function openBatchPanel(kind) {
  batchPanelKind = kind;
  const { key } = info();
  syncBatchControls();
  try {
    batchPanel ??= (await import("./batch-card.js")).attachBatchPanel({ propose: proposedBatches, apply: applyBatches, suggest: () => suggestPattern(splitBase().dataset.ids), readTable: readBatchFile, close: cancelBatchPanel });
  } catch (error) {
    if (batchPanelKind !== kind || info().key !== key) return;
    closeBatchPanel();
    syncBatchControls();
    $("file-status").textContent = `Batches cannot be given now: their controls could not load (${error?.message ?? error}). Reload the page while online.`;
    return;
  }
  if (batchPanelKind === kind && info().key === key) batchPanel.open(kind);
}
function closeBatchPanel() {
  batchPanelKind = null;
  batchPanel?.close();
}
function cancelBatchPanel() {
  closeBatchPanel();
  syncBatchControls();
  focusLater(info().batches ? "batch-source" : "batch-offer");
}

/** A table of ids and batches, from a file: { table, file, note }, or { problem }. Which column holds the batches is asked where the reader cannot tell. */
async function readBatchFile(file) {
  if (file.size > MAX_FILE_BYTES) return { problem: `${file.name} is ${(file.size / 1e6).toFixed(1)} MB; files may be up to ${MAX_FILE_BYTES / 1e6} MB.` };
  try {
    const { text, note } = await readText(file);
    const read = (group) => readBatchTable(text, group === null ? {} : { group });
    try {
      return { table: read(null), file: file.name, note };
    } catch (error) {
      const columns = error.details?.columns ?? [];
      if (error.code !== "AMBIGUOUS_GROUP" || new Set(columns).size < 2) throw error;
      const chosen = await askColumn(`${file.name} has several columns that could hold the batches. Which one names the batches a new prediction will come from?`, [...new Set(columns)], "Cancel");
      return chosen === null ? { problem: "No column of batches was chosen." } : { table: read(chosen), file: file.name, note };
    }
  } catch (error) {
    return { problem: `${file.name} cannot be used: ${error.message}` };
  }
}

/**
 * The batches that a table ({ table, file, note }), a pattern or runs (text)
 * would give the study on screen, for every row of its file: { next (for
 * setBatches), text, notes }, or { problem }.
 */
function proposedBatches(kind, given) {
  const { ids, sourceRows } = splitBase().dataset;
  const { noun, nouns } = info();
  const some = (list) => `${list.slice(0, 20).join(", ")}${list.length > 20 ? ` and ${list.length - 20} more` : ""}`;
  const notes = [];
  let labels;
  let source;
  let name = "batch";
  try {
    if (kind === "pattern") {
      const found = batchesFromPattern(ids, given);
      const { unmatched, ambiguous } = found;
      if (unmatched.length) notes.push(`${unmatched.length} of the ${ids.length} sample ids ${unmatched.length === 1 ? "does" : "do"} not match the pattern: ${some(unmatched)}.`);
      if (ambiguous.length) notes.push(`${plural(ambiguous.length, "id")} can be read in more than one way, with different batches: ${some(ambiguous)}. Write more of the id in the pattern.`);
      labels = found.labels;
      source = { kind, pattern: given.trim() };
    } else if (kind === "runs") {
      labels = batchesFromRuns(sourceRows, given);
      const lengths = given.trim().split(/[\s,;]+/).map(Number);
      source = { kind, ...(lengths.length === 1 ? { every: lengths[0] } : { lengths }) };
    } else {
      const { table, file, note } = given;
      const found = batchesFromTable(ids, table);
      const { unmatched, repeated, extra } = found;
      if (unmatched.length) notes.push(`${unmatched.length} of the ${ids.length} samples ${unmatched.length === 1 ? "is" : "are"} not in ${file}: ${some(unmatched)}.`);
      if (repeated.length) notes.push(`${plural(repeated.length, "sample")} ${repeated.length === 1 ? "is" : "are"} in it more than once: ${some(repeated)}.`);
      labels = found.labels;
      name = table.groupName.slice(0, 200);
      source = { kind, column: table.groupName, file };
      if (labels && extra) notes.push(`${plural(extra, "row")} of the table ${extra === 1 ? "belongs" : "belong"} to no ${noun} here and ${extra === 1 ? "is" : "are"} ignored.`);
      if (note) notes.push(note);
    }
  } catch (error) {
    return { problem: error.message };
  }
  if (!labels) return { problem: notes.join(" ") };
  const longest = labels.reduce((most, label) => Math.max(most, label.length), 0);
  if (longest > 1000) return { problem: `A batch name has ${longest} characters; at most 1000 are kept.` };
  const all = batchSummary(labels);
  const byId = new Map(ids.map((id, i) => [id, labels[i]]));
  const cal = study.cal.ids.filter(modelRow()).map((id) => byId.get(id));
  const model = batchSummary(cal);
  const left = model.rows - model.largest;
  if (all.count < all.rows && model.count > 1 && left < 2) return { problem: `Without batch ${model.sizes.find(([, size]) => size === model.largest)[0]}, ${plural(left, "row")} of the calibration would be left to train on, and a model needs at least 2.` };
  if (all.count === all.rows) notes.push(`Every ${noun} is its own batch: leaving rows out leaves batches out, so the designs and scores stay by row.`);
  else if (model.count === 1) notes.push("All calibration rows in the model are of one batch: no cross-validation can hold a batch out.");
  const test = study.test.ids.map((id) => byId.get(id));
  const shared = sharedBatches(cal, test).length;
  if (shared) notes.push(`${shared} of ${plural(new Set(test).size, "test batch", "test batches")} ${shared === 1 ? "is" : "are"} also in calibration.`);
  notes.push(...pw.groupSpellingWarnings({ groupName: name }, all.sizes.map(([label]) => label)));
  const own = info().batches?.byId ? info().batches.read.batches : info().batches;
  if (own) notes.push(`They take the place of the column "${own.name}", which still counts: a design that splits its batches needs a reason.`);
  const each = all.smallest === all.largest ? `${all.smallest} each` : `${all.smallest}–${all.largest} each`;
  const first = all.sizes.slice(0, 6).map(([label, size]) => `${clipped(label, 40)} (${size})`).join(", ");
  return {
    next: { labels: byId, source, name },
    text: `${kind === "table" ? `Column "${name}": ` : ""}${batchCount(all.count)} in the ${all.rows} ${nouns}, ${each}: ${first}${all.count > 6 ? ` and ${all.count - 6} more` : ""}.`,
    notes,
  };
}

/** Use them: "" when the study has them (whatever the fit then says), or why not. */
async function applyBatches(kind, given) {
  if (holdWrites || splitBusy) return `Not used yet: the page is ${holdWrites ? "opening a file" : "changing the calibration and test rows"}; try again in a moment.`;
  const { next, problem } = proposedBatches(kind, given);
  if (problem) return problem;
  closeBatchPanel();
  const fitted = useBatches(next);
  // Now, not with the result: by then the person can be typing, or pressing a button, elsewhere. (Just after the press, as
  // Safari can open the list of a select that gets the focus within one.)
  setTimeout(() => document.activeElement === document.body && focusLater("batch-source"));
  await fitted;
  return "";
}

/**
 * Give the study on screen these batches and fit it, or (null) take them away
 * again. New batches are kept whole, one at a time or every k-th as for a
 * file that has them; a whole design chosen before stays. A file without
 * batches gets its design by row back when they are taken away.
 */
async function useBatches(next) {
  const first = !info().batches;
  const { cvMethod, folds, seed } = state;
  const chosen = batchSituation()?.kind === "batches" && state.batchWhole && cvMethod !== "loo";
  setBatches(next);
  if (next) {
    if (first) {
      beforeBatches = { design: { cvMethod, folds, seed }, replaced: [], outer: beforeBatches };
      state.batchUnit = "batch";
    }
    Object.assign(state, { batchSource: "column", batchWhole: true });
    const { kind, count } = batchSituation();
    if (kind === "batches" && !chosen) Object.assign(state, firstDesign(count));
  } else if (info().batches) state.batchSource = "column";
  else {
    // (The study stays: what it had replaced itself comes back when it is left.)
    const outer = beforeBatches?.outer ?? null;
    if (beforeBatches) Object.assign(state, settingsBefore({ ...beforeBatches, outer: null }));
    beforeBatches = outer;
    Object.assign(state, BATCH_DEFAULTS);
  }
  return compute();
}

// ------------------------------------------------------------ the split map and the errors by batch

/**
 * The batches of the model on screen, one entry per batch and set
 * (batches.js batchTable), with its error { rmse, bias } at the count in use
 * (NaN for the test set while it is blind) or, for PLS-DA, `correct`, the
 * rows whose class is predicted right (null while blind). For the Batches card and its CSV.
 */
function batchEntries() {
  const { cal, test } = shownStudy().study;
  const k = result.pls.numComponents - 1;
  const classes = classMode();
  const minus = (predicted, y) => Array.from(y, (value, i) => predicted[i] - value);
  const errors = classes ? {} : { cal: minus(result.cv.outOfFold[k], result.y), ...(testHidden() ? {} : { test: minus(result.pls.predicted[k], result.yTest) }) };
  return batchTable({ calibration: cal.groups, foldIds: result.cv.foldIds, test: test.groups ?? [] }).map((entry) => ({
    ...entry,
    ...(errors[entry.set] ? errorsOf(errors[entry.set], entry.index) : { rmse: NaN, bias: NaN }),
    correct: classes && !(entry.set === "test" && testHidden()) ? entry.index.filter((i) => classView.agrees(entry.set, i)).length : null,
  }));
}

/** What the Batches card (batch-card.js) shows; null without a result or without batches. */
function batchCardData() {
  const batch = result?.request?.batch;
  if (!batch) return null;
  const entries = batchEntries();
  const classes = classMode();
  // (Other batches than the file's own: those count for the rule too, but the map is of the ones in use.)
  const shared = entries.filter((entry) => entry.set === "test" && entry.shared).length;
  const own = [
    batch.leaked?.column ? `${leakedCount(batch.leaked)} are split across folds, which this does not show` : "",
    batch.shared && batch.shared.count > shared ? `of the file's own column, ${batch.shared.count} of ${plural(batch.shared.of, "test batch", "test batches")} ${batch.shared.count === 1 ? "is" : "are"} also in calibration` : "",
  ].filter(Boolean);
  // Of the batches drawn, whatever batch.leaked counted (it can be the file's own column).
  const held = entries.filter((entry) => entry.set === "cal" && entry.rows);
  const divided = held.filter((entry) => entry.split).length;
  const independence = !divided
    ? "each row is predicted by a model that did not see its batch"
    : divided === held.length
      ? "each row is predicted by a model trained on other rows of its batch"
      : "a row of a batch split across folds is predicted by a model trained on other rows of its batch, and any other row by a model that did not see its batch";
  const k = result.pls.numComponents - 1;
  return {
    entries,
    numFolds: result.cv.numFolds,
    key: info().key,
    words: [designTile(), ...own].map((text) => `${capital(text)}.`).join(" "),
    note: classes
      ? `Correct: the rows whose class the ${components(k + 1)} model predicts right; calibration rows from the models that did not see them.`
      : `With ${components(k + 1)}. Folds: those that hold rows of the batch out. Error: the root mean squared error of the batch's rows${hasTest() ? ", RMSECV in calibration and RMSEP in the test set" : " (RMSECV)"}; in cross-validation ${independence}.` +
        (unitOf() ? ` The mean of the calibration batches' errors is the mean of batch errors (${fixed(result.units.mean.rmsecv[k], 4)}); the root of the mean of their squares is the error with every batch equal (${fixed(result.units.batch.rmsecv[k], 4)}).` : ""),
    noun: info().noun,
    nouns: info().nouns,
    unit: U(),
    hidden: testHidden(),
    classes,
  };
}

let batchCard = null;
let batchCardLoading = null;
/** Bring the Batches card up to date; its module is loaded with the first study that has batches. */
function updateBatchCard() {
  if (batchCard) return batchCard.update();
  if (!result?.request?.batch) return void ($("batch-card").hidden = true); // (it may say that it could not load)
  batchCardLoading ??= import("./batch-card.js")
    .then(({ attachBatchCard }) => {
      batchCard = attachBatchCard({ data: batchCardData, tip: showTip, hideTip, fillTable, fixed, signed, withUnit, download: (status) => exportFile("batches", status) });
    })
    .then(updateBatchCard)
    .catch((error) => {
      $("batch-card").textContent = `The map of the batches could not load (${error?.message ?? error}). Reload the page while online.`;
      $("batch-card").hidden = !result?.request?.batch;
    })
    .finally(() => (batchCardLoading = null));
}

/** The batch of every row of allRows() as a last column, in a study with batches. */
function withBatches(header, rows) {
  const { batch } = displayed();
  if (!batch) return [header, rows];
  const of = shownStudy().study;
  return [[...header, "batch"], allRows().map(([set, i], k) => [...rows[k], csvCell(of[set].groups[i])])];
}

/** One row per batch and set: its rows and folds, its error at the count in use, and what the split does to it. */
function batchesCsv() {
  const tag = unitTag();
  const classes = classMode();
  const names = { cal: ["calibration", "RMSECV"], test: ["test", "RMSEP"] };
  // The fold numbers are those of the predictions file (from 1).
  const header = ["batch", "set", "rows", "excluded_rows", "folds", "split_across_folds", "shared_with_calibration", ...(classes ? ["correct"] : ["error", `rmse${tag}`, `bias${tag}`])];
  return csvText(header, batchEntries().map((entry) => [
    csvCell(entry.batch), names[entry.set][0], entry.rows, entry.excluded, entry.parts.map(([fold]) => fold + 1).join(" "),
    entry.set === "cal" ? flag(entry.split) : "", entry.set === "test" ? flag(entry.shared) : "",
    ...(classes ? [entry.correct ?? ""] : [names[entry.set][1], num(entry.rmse), num(entry.bias)]),
  ]));
}

/**
 * Ask which column of a table holds the batches, where the reader cannot
 * tell. Resolves to its header, or null (cancelled).
 */
function askColumn(text, columns, no) {
  const select = $("ask-column");
  setOptions(select, columns.map((name) => new Option(name, name)));
  select.parentElement.hidden = false;
  return ask(text, "Use this column", no).then((yes) => {
    select.parentElement.hidden = true;
    return yes ? select.value : null;
  });
}

/**
 * A reader's error about columns, answered by the person: `read(group)`
 * reads the file with that column as the batches. Returns { dataset, group },
 * { cancelled: true } or { error } (the reader's, to be refused as ever).
 */
async function readWithBatches(read, name) {
  let error;
  try {
    return { dataset: read(null), group: null };
  } catch (caught) {
    error = caught;
  }
  const { columns = [], counter, group } = error.details ?? {};
  // Several responses beside a batch column are not a question about batches.
  const about = error.code === "AMBIGUOUS_GROUP" || (error.code === "AMBIGUOUS_RESPONSE" && !counter && group === undefined);
  if (!about || columns.length < 2) return { error };
  const several = error.code === "AMBIGUOUS_GROUP";
  const chosen = await askColumn(
    several
      ? `${name} has several columns of batches. Which one names the batches a new prediction will come from? The others are left out.`
      : `${name} has ${columns.length} columns besides the spectra that could be the reference values. Which one holds the batches (production batch, run, day)?`,
    columns,
    several ? "Cancel" : "None of them",
  );
  // None of several responses holds batches: the file is refused as ever.
  if (chosen === null) return several ? { cancelled: true } : { error };
  try {
    return { dataset: read(chosen), group: chosen };
  } catch (again) {
    return { error: again };
  }
}

/** A response headed like a batch number ("BatchID"), said when a file opens with it. */
const batchLikeResponse = (dataset) =>
  /^(batch|lot|run|group)[\s_.-]*(id|no|nr|num|number|code|name|#)\.?$/i.test(dataset.responseName ?? "")
    ? ` The reference values are read from "${dataset.responseName}", which looks like a column of batches: a model of batch numbers means nothing. If so, add a column of reference values; the page then asks which one holds the batches.`
    : "";

/** Busy: flagged at once (for automated checks), shown as stale after 150 ms. */
function setBusy(on) {
  clearTimeout(staleTimer);
  computing = on;
  clearTimeout(stopTimer);
  if (!on) recipeViews?.endStop();
  if (on) staleTimer = setTimeout(() => $("app").classList.add("stale"), 150);
  else $("app").classList.remove("stale");
  refreshBusy();
}
// Why the latest fit failed, if it did (start() says it when it leaves a setting out).
let fitError = "";
// Busy while a fit runs or a write to the logs waits for its turn (checks wait for both).
let computing = false;
let operations = 0;
function refreshBusy() {
  if (computing || operations) document.body.dataset.busy = "1";
  else delete document.body.dataset.busy;
}

/**
 * Fit the model for the current settings. Resolves true when its result is on
 * screen, false when it could not be fitted, "superseded" when newer
 * settings overtook it.
 */
function compute() {
  return (latestFit = fitSettings());
}
let latestFit = null; // what compute() resolved to last, or will
/**
 * What became of a fit once those that overtook it are over too: true, false (it, or the newest of them, could not be fitted or was
 * stopped), "superseded" (the newest is on screen).
 */
async function outcomeOf(fit) {
  let fitted = await fit;
  if (fitted !== "superseded") return fitted;
  for (let newest = null; newest !== latestFit; ) {
    newest = latestFit;
    fitted = await newest;
  }
  return fitted === false ? false : "superseded";
}
async function fitSettings() {
  fitError = "";
  // Only canonical tokens are fitted, keyed and saved (see canonicalPreprocess).
  state.preprocess = canonicalPreprocess(state.preprocess) ?? "snv";
  const first = nearestIndex(study.axis, state.from);
  const last = nearestIndex(study.axis, state.to) + 1;
  // Curation: excluded calibration rows, and the variables kept inside the window.
  const excludedIds = excludedIdsOf(state.excluded);
  const ranges = keptRanges(study.axis.slice(first, last), state.excludedRanges);
  requestedCuration = curationKey(state.excluded, state.excludedRanges);
  // A recipe that the controls cannot show brings its own model and a number of components, which no rule chooses.
  const { recipe } = state;
  if (recipe) {
    state.model = recipe.kind;
    const most = recipeCounts(recipe);
    if (!(Number.isInteger(state.lv) && state.lv <= most)) state.lv = most;
  }
  // A classifier needs classes the study can give (its class column, or a numeric response to cut).
  if (isClassifier(state.model)) state.classes = canonicalClasses(state.classes);
  // PLS-DA has its own rule for the count.
  if (state.model === "plsda" && state.lv === "vandervoet") state.lv = "auto";
  const classes = isClassifier(state.model) ? state.classes : null;
  // The study's batches, as this fit uses them (null without batches: nothing below then concerns them).
  const batch = batchRequest();
  const mine = ++revision;
  const settings = {
    first,
    last,
    preprocess: chainOf(state).token,
    ...(recipe ? { recipe: { steps: recipe.steps, model: recipe.model } } : {}),
    model: state.model,
    classes,
    ranges,
    excluded: excludedIds.map((id) => study.cal.ids.indexOf(id)),
    cv: { method: state.cvMethod, folds: state.folds, blockSize: 1, seed: state.seed },
    maxComponents: recipe ? recipeCounts(recipe) : MAX_COMPONENTS,
    numComponents: state.lv,
    pcaComponents: PCA_COMPONENTS,
  };
  const fittedOn = { study, dataset: studyDataset, beforeBatches: copyOfBefore() };
  fitting = mine;
  // What the settings alone decide is shown now, not when the result comes, which so moves nothing under a finger. (Pressing
  // a button is also what leaves the field typed in, and so asks for a fit: then it is shown once that press is over.)
  whenReleased(() => {
    if (mine !== revision) return; // (a newer fit shows its own)
    reserveRoom(batch);
    syncBatchControls();
    $("cv-folds").disabled = state.cvMethod === "loo";
    $("cv-seed-label").hidden = state.cvMethod !== "kfold";
    modelChecks?.refresh(); // the settings now differ from the model shown
    transferCard?.refresh();
    recipeCard?.refresh();
    if (recipe || stepsDrawn) showRecipeInUse();
  });
  const request = {
    preprocess: chainOf(state).token,
    ...(recipe ? { recipe, controls: state.preprocess } : {}), // (controls: what the hidden ones have)
    model: state.model,
    classes,
    from: state.from,
    to: state.to,
    cvMethod: state.cvMethod,
    folds: state.folds,
    seed: state.seed,
    lv: state.lv,
    excluded: state.excluded.map((entry) => ({ ...entry })),
    excludedRanges: state.excludedRanges.map((range) => range.slice()),
    ranges,
    revision: mine,
    batch,
    ...(keptCount !== null && keptCount === state.lv ? { kept: true } : {}), // the number of components came from the log
  };
  // Settings that cannot be fitted: `refuse` says why.
  let refuse = null;
  // A band or peak normalisation outside the window is refused, not moved: the card marks it and says why.
  // (The steps of a recipe say so themselves.)
  const axisProblem = recipe ? null : preprocessAxisProblem(state.preprocess, study.axis.slice(first, last), info().axisUnit ?? "");
  const left = ranges ? study.axis.slice(first, last).filter((v) => ranges.some(([lo, hi]) => v >= lo && v <= hi)).length : MIN_WINDOW_COLUMNS;
  if (axisProblem) {
    refuse = () => {
      showPreprocessing(state.preprocess, state.model, windowContext());
      showError("The model could not be fitted.", ` ${axisProblem}`);
    };
  } else if (recipe && ranges) {
    refuse = () => {
      const [which, is, them] = [rangesText(state.excludedRanges, state.from, state.to), ...(state.excludedRanges.length === 1 ? ["is", "it"] : ["are", "them"])];
      fitError = `The recipe has its own choice of variables, and ${which} ${is} excluded as well.`;
      showError("The model could not be fitted.", ` The recipe in use has its own choice of variables, and ${which} ${is} excluded here. Restore ${them} under Curation, or use the controls instead (under Preprocessing).`);
    };
  } else if (stepWithoutBatches(recipe)) {
    refuse = () => {
      fitError = `${stepWithoutBatches(recipe).name} needs the batch of every sample, and ${info().name} has no batches here.`;
      showError("The model could not be fitted.", ` The recipe ${recipe.name} is in use: its ${fitError} Give the batches under Cross-validation, or use the controls instead (under Preprocessing).`);
    };
  } else if (left < MIN_WINDOW_COLUMNS) {
    refuse = () => showError("The model could not be fitted.", ` Only ${left} variable${left === 1 ? "" : "s"} of this window ${left === 1 ? "is" : "are"} not excluded; the model needs at least ${MIN_WINDOW_COLUMNS}. Widen the window or restore excluded variables.`);
  } else if (isClassifier(state.model) && !classesUsable(classes)) {
    refuse = () => showError("The model could not be fitted.", ` ${capital(MODEL_NAMES[state.model])} needs classes: ${hasResponse() ? "choose the class column or thresholds on the reference values under Classes" : "this study has no class column"}.`);
  }
  if (refuse) {
    if (isPressed()) {
      setBusy(true);
      await released();
      if (mine !== revision) return "superseded";
    }
    setBusy(false);
    fitFailed(mine);
    refuse();
    return false;
  }
  setBusy(true);
  if (batch) {
    let folds;
    try {
      // (Shuffled batches wait for the engine's extras module.)
      folds = await batchFolds(batch);
    } catch (error) {
      await released();
      if (mine !== revision) return "superseded";
      setBusy(false);
      fitFailed(mine);
      fitError = error.message;
      showError("The model could not be fitted.", ` ${error.message} Change the settings above and it will be fitted again.`);
      return false;
    }
    if (mine !== revision) return "superseded";
    const { given, ...found } = folds;
    Object.assign(batch, found);
    // A batch on both sides needs a reason (a study of one batch can only be labelled).
    if (batch.leaked?.of > 1 && !batch.reason) {
      await released();
      if (mine !== revision) return "superseded";
      setBusy(false);
      fitFailed(mine);
      fitError = leakText(batch.leaked);
      showError(null);
      showBatchRefusal(batch.leaked);
      syncControls();
      curationWaits();
      return false;
    }
    // A reason is kept only with a design that needs one.
    if (!batch.leaked) batch.reason = null;
    const { foldIds, ...fields } = batchFields(batch, given);
    Object.assign(settings, fields);
    if (foldIds) settings.cv.foldIds = foldIds;
    whenReleased(() => mine === revision && reserveRoom(batch)); // (what the folds do to the batches is known now, and still before the result)
  }
  if (!$("batch-refusal").hidden) whenReleased(() => mine === revision && showBatchRefusal(null));
  let next;
  try {
    // The classification view is loaded before its first result arrives.
    if (isClassifier(state.model)) await loadClassView();
    if (isRecipeModel(state.model)) await loadRecipeViews();
    if (recipe) offerStop(mine);
    next = await runAnalysis(settings, mine);
    const problem = expected?.revision === mine || expected?.stopped ? expected.problem(next) : "";
    if (problem) throw new Error(problem);
  } catch (error) {
    await released();
    if (mine !== revision || error instanceof Superseded) return "superseded";
    setBusy(false);
    fitFailed(mine);
    if (error instanceof TooSlow) {
      // The model on screen stays, and so do the controls that describe it.
      if (result?.request) {
        for (const key of ["model", "from", "to", "cvMethod", "folds", "seed", "lv"]) state[key] = result.request[key];
        state.recipe = result.request.recipe ?? null;
        state.preprocess = result.request.recipe ? result.request.controls : result.request.preprocess;
        // The classes go back with the model: none for a regression model.
        state.classes = result.request.classes ?? null;
        keptCount = result.request.kept ? result.request.lv : null;
        Object.assign(state, result.request.batch?.settings ?? BATCH_DEFAULTS);
        // So do the batches it was fitted with, when others were asked for (given in the page, Keep batches whole, a
        // saved analysis), and what they had replaced. (The worker was stopped; the one that is starting gets this
        // study when it is ready. A split waiting for its lock is then refused: see inSplitTurn.)
        ({ study, dataset: studyDataset } = result.fittedOn);
        beforeBatches = copyOfBefore(result.fittedOn.beforeBatches);
        reserveRoom(result.request.batch);
        syncControls();
        // fitFailed() refreshed the Model checks card with the timed-out
        // request's window; it follows the reverted settings instead.
        modelChecks?.refresh();
        transferCard?.refresh();
        recipeCard?.refresh(); // (the settings are its recipe's again, or not)
      }
      const stopped = error instanceof Stopped;
      // A curation decision stays logged (the log only grows), so the model on
      // screen may no longer be the one the log describes: the page says so,
      // offers to fit it again, and the next fit of any change includes it.
      const fittedCuration = result?.request ? curationKey(result.request.excluded, result.request.excludedRanges) : null;
      requestedCuration = fittedCuration;
      const behind = fittedCuration !== null && fittedCuration !== curationKey(state.excluded, state.excludedRanges);
      if (!result && recipe) {
        // (No result to go back to: the recipe stays in use, and its steps are on screen.)
        showError(
          stopped ? "Stopped." : "Too slow for this device.",
          ` The recipe ${recipe.name} is in use, and its model was not fitted${stopped ? "" : `: ${error.message.replace(/\.$/, "")}`}. The page shows no result yet. ${stopped ? "" : "Try fewer folds (not leave-one-out) or a narrower window. "}You can also use the controls instead (under Preprocessing).`,
          { id: "refit", label: "Fit it again", run: () => compute() },
        );
        fitError = error.message;
        return false;
      }
      showError(
        stopped ? "Stopped." : "Too slow for this device.",
        stopped
          ? behind
            ? " The curation change is logged, but the model on screen does not include it yet: its fit was stopped."
            : ` The last change was not fitted. ${result ? "The previous result stays, with its settings." : "The page shows no result yet."}`
          : (behind
          ? ` The curation change is logged, but the model on screen does not include it yet: fitting it was too slow (${error.message}). `
          : ` The last change was not fitted: ${error.message} The ${result ? "previous result stays on screen" : "page shows no result yet"}. `) +
          "Try fewer folds (not leave-one-out), PLS instead of PCR, a narrower window or a lighter preprocessing.",
        behind ? { id: "refit", label: "Fit again with the curation", run: () => compute() } : null,
      );
      fitError = error.message;
      return false;
    }
    fitError = error.message;
    // A batch that holds nearly every row leaves too few to train on.
    const few = batch?.limited && batch.limited.rows < 4 ? ` Without ${batch.limited.batches.length === 1 ? "batch" : "batches"} ${idList(batch.limited.batches, "batches")}, ${plural(batch.limited.rows, "row")} ${batch.limited.rows === 1 ? "is" : "are"} left to train on.` : "";
    showError("The model could not be fitted.", ` ${error.message}${few} ${recipe ? `The recipe ${recipe.name} is in use: change the other settings above, or use the controls instead (under Preprocessing).` : "Change the settings above and it will be fitted again."}`);
    if (batch && !result) syncControls();
    else if (batch) syncBatchControls();
    return false;
  }
  // The result waits for the end of a press (press.js); newer settings may have overtaken it meanwhile.
  await released();
  if (mine !== revision) return "superseded";
  // An exclusion or restore decided, here or in another tab, while no model was on screen: fitted with it before anything is drawn (modelFollowsLog did not).
  if (!result && !holdWrites && requestedCuration !== curationKey(state.excluded, state.excludedRanges)) return compute();
  const wasShown = Boolean(result) && !testHidden();
  result = next;
  result.request = request;
  result.fittedOn = fittedOn;
  if (!checkOpening()) {
    result = null; // (nothing of it was drawn)
    return compute();
  }
  if (wasShown && testHidden()) hideOutcomes(); // back to a model whose test results are held back
  reserveRoom(batch);
  if (fitting === mine) fitting = 0;
  drawnResults++;
  showError(null);
  if ($("curation-status").textContent === CURATION_WAITS) curationStatus("The model on screen includes every logged exclusion again.");
  if (batch) keepDesign(batch);
  update();
  setBusy(false);
  snapshot();
  // Blind changes whose write failed (storage full) are tried again after every fit, until stored.
  if (owedBlind.size && failedWrites.size && !holdWrites) flushOwedBlind();
  return true;
}

// ---------------------------------------------------------------- reproduce from code

/** The folds of the model on screen as code (the options cvOptions() gives); whole batches need designCode() before it. */
function cvCode(shown = displayed()) {
  if (shown.batch?.whole) return shown.cvMethod === "loo" ? `{ method: "groups" }` : `{ foldIds: design.foldIds }`;
  return (
    shown.cvMethod === "loo"
      ? `{ method: "loo" }`
      : shown.cvMethod === "kfold"
        ? `{ method: "kfold", folds: ${result.cv.numFolds}, seed: ${shown.seed} }`
        : `{ method: "${shown.cvMethod}", folds: ${result.cv.numFolds}${shown.cvMethod === "venetian" ? ", blockSize: 1" : ""} }`
  );
}

/** The reading option that names the column of batches, as code: ", group: \"BatchID\"" (none for a column the reader knows). */
const groupOption = () => (info().readOptions?.group !== undefined ? `, group: ${JSON.stringify(info().readOptions.group)}` : "");

/**
 * Code that reads the study on screen into `data` (its window) and its
 * calibration rows, without the excluded ones, into `cal`: what the code
 * panel and the Model checks card write. `design`: the lines that the folds
 * (cvCode) need after it.
 */
function dataCode(shown, excludedIds) {
  const curated = excludedIds.length > 0;
  const plan = info().plan;
  const read = groupOption() ? `, { ${groupOption().slice(2)} }` : "";
  const source = batchSource(splitSource(
    info().bundled
      ? [`const data = (await pw.datasets.load("beer")).window(${shown.from}, ${shown.to});`]
      : plan
        ? spectraCode(plan, shown)
        : [`const data = pw.datasets.fromCSV(files[${JSON.stringify(info().fileName)}]${read}).window(${shown.from}, ${shown.to});`],
    shown,
  ));
  const needs = info().bundled
    ? []
    : plan
      ? [`// Needs the ${info().files.length} files named below attached (Attach files…; Open spectra… attaches them).`]
      : [`// Needs ${oneLine(info().fileName)} attached (Attach files…; Open spectra… attaches it).`];
  const calibration = curated
    ? [
        `// Excluded from calibration: left out of the fit and the cross-validation, and predicted below as new samples.`,
        `const excluded = [`,
        ...excludedIds.map((id) => `  { id: ${JSON.stringify(id)}, reason: ${JSON.stringify(exclusionOf(id, shown.excluded ?? [])?.reason ?? "")} },`),
        `];`,
        `const calibration = data.role("calibration");`,
        `const cal = calibration.select(calibration.ids.filter((id) => !excluded.some((entry) => entry.id === id)));`,
      ]
    : [`const cal = data.role("calibration");`];
  return { needs, source, calibration, design: designCode(shown) };
}

/** The analysis on screen as a script against the public API. */
/**
 * The analysis on screen as a script against the public API. With
 * `relative`, it imports "./patworks.js" (for the script cell, whose worker
 * sits next to it); otherwise the absolute address (for a browser console).
 */
function analysisCode({ relative = false } = {}) {
  if (classMode()) return classView.code({ relative });
  const shown = displayed();
  const lv = result.pls.numComponents;
  const base = relative ? "./patworks.js" : new URL("patworks.js", location.href).href;
  const { ids: excludedIds, ranges } = shownCuration();
  const chain = chainOf(shown);
  const steps = [...chain.steps(ranges).map((s) => s.code), chain.model(lv).code];
  const curated = excludedIds.length > 0;
  const cv = cvCode(shown);
  const chosen =
    isRecipeModel(shown.model) ? `// ${capital(recipeModelWords(shown.recipe.model))}, as in the recipe.` : shown.lv === "auto"
      ? `// ${components(lv, shown.model)}: the lowest RMSECV of 1-${result.pls.maxComponents} on the calibration folds, now fixed.`
      : shown.lv === "vandervoet"
        ? `// ${components(lv, shown.model)}: ${voetText()}, now fixed.`
        : `// ${components(lv, shown.model)}, ${ofRecipe(shown, lv) ? "as in the recipe" : `chosen ${shown.kept ? "as in the log" : "by hand"}`}.`;
  const test = hasTest();
  const { needs, source, calibration, design } = dataCode(shown, excludedIds);
  const units = Boolean(unitOf());
  const byGroup = units ? `, { by: "group" }` : "";
  const results = [...(units ? ["byBatch"] : []), ...(test ? ["evaluation"] : []), ...(curated ? ["excludedPredictions"] : [])];
  return [
    `// PATworks: ${chain.raw && !chain.recipe ? "" : `${oneLine(chain.text)}, `}${shown.model === "pcr" ? "PCR" : isRecipeModel(shown.model) ? MODEL_NAMES[shown.model] : "PLS1"}, ${oneLine(axisRange(shown.from, shown.to))}${ranges ? ` without ${oneLine(rangesText(shown.excludedRanges ?? [], shown.from, shown.to))}` : ""}, ${cvLabel(shown)} cross-validation.`,
    ...needs,
    `const pw = await import(${JSON.stringify(base)});`,
    `await pw.load();`,
    ...source,
    ...calibration,
    ...(test ? [`const test = data.role("test");`] : []),
    ``,
    ...(units && shown.lv === "auto" ? [chosen.replace("RMSECV", `RMSECV (${UNIT_LABELS[unitOf()]})`)] : [chosen]),
    ...design,
    `const template = pw.pipeline(${steps.join(", ")});`,
    `const cv = await pw.crossValidate(template, cal, ${cv});`,
    // The page's three errors; cv.rmse and evaluation.rmse give every row the same weight.
    ...(units ? [`const byBatch = await pw.evaluate(cal, cv.predictions, { by: "group" }); // .rmseByGroup: equalGroup (every batch equal), pooled (every row equal), meanGroup (mean of batch errors)`] : []),
    ...(test || curated
      ? [
          `const fitted = await template.fit(cal);`,
          ...(test ? [`const evaluation = await pw.evaluate(test, await fitted.predict(test)${byGroup});`] : []),
          ...(curated
            ? [
                `// One at a time: a spectrum the preprocessing cannot take (such as a flat one before SNV) gets no prediction.`,
                `const excludedPredictions = [];`,
                `for (const { id } of excluded) {`,
                `  try {`,
                `    excludedPredictions.push({ id, measured: calibration.row(id).reference, predicted: (await fitted.predict(calibration.select([id]))).values[0] });`,
                `  } catch (error) {`,
                `    excludedPredictions.push({ id, measured: calibration.row(id).reference, predicted: NaN, error: \`\${error.code}: \${error.message}\` });`,
                `  }`,
                `}`,
              ]
            : []),
          `fitted.dispose();`,
        ]
      : []),
    ``,
    ...(units ? [`console.log({ rmsecv: byBatch.rmseByGroup${test ? ", rmsep: evaluation.rmseByGroup" : ""} });`] : []),
    test ? `console.log({ rmsecv: cv.rmse, rmsep: evaluation.rmse, bias: evaluation.bias, r2: evaluation.r2 });` : `console.log({ rmsecv: cv.rmse });`,
    ...(test ? [`console.table(evaluation.rows);`] : []),
    ...(curated ? [`console.table(excludedPredictions);`] : []),
    `({ ${["cv", ...results].join(", ")} });`,
  ].join("\n");
}

/**
 * Spectra files and their reference table as a dataset: the calls the page
 * makes, which spectraCode writes out for the script cell. `files` maps
 * names to what the script cell hands a script (text, or bytes). The plan
 * lists the files of each reader: { jcamp, spc, opus, mrspectra: [[binary,
 * sidecar], ...], table }, and `group`, the table's column of batches when
 * the person named it; one reader's dataset alone, or several stacked
 * in that order.
 */
function spectraDataset(plan, files) {
  const reads = SPECTRA_KINDS.filter((kind) => plan[kind]?.length).map((kind) => READERS[kind](plan[kind], files));
  const spectra = reads.length > 1 ? pw.datasets.stack(reads) : reads[0];
  return pw.datasets.withReferences(spectra, files[plan.table], { name: plan.table, ...(plan.group !== undefined ? { group: plan.group } : {}) });
}

/**
 * spectraDataset as code, then the window (none when `shown` is null);
 * `vars` names the variables it defines and, with `prefix`, the files are
 * read as files[prefix + name] (the Calibration transfer card's secondary
 * files), each still read under its own name.
 */
function spectraCode(plan, shown, vars = { spectra: "spectra", data: "data", prefix: "" }) {
  const names = (list) => `[${list.map((name) => JSON.stringify(name)).join(", ")}]`;
  const pairs = (list) => `[${list.map((pair) => names(pair)).join(", ")}]`;
  const file = (name) => (vars.prefix ? `files[${JSON.stringify(vars.prefix)} + ${name}]` : `files[${name}]`);
  const reads = [
    ...(plan.jcamp.length ? [`pw.datasets.fromJCAMP(${names(plan.jcamp)}.map((name) => ({ name, text: ${file("name")} })))`] : []),
    ...(plan.spc.length ? [`pw.datasets.fromSPC(${names(plan.spc)}.map((name) => ({ name, bytes: ${file("name")} })))`] : []),
    ...(plan.opus?.length ? [`pw.datasets.fromOPUS(${names(plan.opus)}.map((name) => ({ name, bytes: ${file("name")} })))`] : []),
    ...(plan.mrspectra?.length ? [`pw.datasets.fromMRSpectra(${pairs(plan.mrspectra)}.map(([name, json]) => ({ name, bytes: ${file("name")}, json: ${file("json")} })))`] : []),
  ];
  const table = JSON.stringify(plan.table);
  const tableFile = `files[${JSON.stringify((vars.prefix ?? "") + plan.table)}]`;
  return [
    reads.length > 1 ? `const ${vars.spectra} = pw.datasets.stack([\n  ${reads.join(",\n  ")},\n]);` : `const ${vars.spectra} = ${reads[0]};`,
    `const ${vars.data} = pw.datasets.withReferences(${vars.spectra}, ${tableFile}, { name: ${table}${plan.group !== undefined ? `, group: ${JSON.stringify(plan.group)}` : ""} })${shown ? `.window(${shown.from}, ${shown.to})` : ""};`,
  ];
}

function templateFor(lv) {
  const shown = displayed();
  const chain = chainOf(shown);
  const steps = [...chain.steps(shownCuration().ranges).map((s) => s.step()), chain.model(lv).step()];
  return pw.pipeline(...steps);
}

/** Whether the number of components is the recipe's own (of a recipe that the controls cannot show): no one here chose it. */
const ofRecipe = (shown, count) => Boolean(shown.recipe) && (isRecipeModel(shown.model) || shown.recipe.model.components === count) && !shown.kept;

function cvOptions() {
  const shown = displayed();
  if (shown.batch?.whole) return { foldIds: includedValues(result.cv.foldIds) };
  if (shown.cvMethod === "loo") return { method: "loo" };
  if (shown.cvMethod === "kfold") return { method: "kfold", folds: result.cv.numFolds, seed: shown.seed };
  return { method: shown.cvMethod, folds: result.cv.numFolds, blockSize: 1 };
}

// ---------------------------------------------------------------- model checks (model-checks.js)

/**
 * The model on screen for the Model checks card, as public-API pieces: its
 * calibration rows only (the window, without the excluded rows; never a
 * test row), its pipeline template, the preprocessing alone (without the
 * excluded-variable step, given instead as excludedFeatures, columns of the
 * window), the folds, and the code that builds `cal`. null before the first
 * fit.
 */
function checkedModel() {
  // The checks score PLS and PCR: none for a classifier (the card is hidden then) or another model of a recipe (the card says why).
  if (!result || !studyDataset || classMode() || isRecipeModel(result.pls.model)) return null;
  const shown = displayed();
  const lv = result.pls.numComponents;
  const { ids, ranges } = shownCuration();
  // The rows are copied only when a check runs (this is called on every redraw).
  let calibration = null;
  const rows = () => (calibration ??= curatedDataset(shownStudy().dataset.window(shown.from, shown.to).role("calibration")));
  const chain = chainOf(shown);
  const pre = chain.steps(null);
  const { needs, source, calibration: calCode, design } = dataCode(shown, ids);
  const { batch } = shown;
  // Results of a study with batches depend on the unit and on which rows share a batch, which the model's key leaves out.
  const batchKey = batch ? [batch.unit, batch.digest] : [];
  const scored = scoresOf().rmsecv[lv - 1];
  const template = templateFor(lv);
  const { components, ...modelStep } = template.steps[template.steps.length - 1];
  return {
    studyKey: info().key,
    key: [info().key, modelKey(), ...batchKey].join("|"),
    // What the preprocessing comparison depends on: everything but the preprocessing, the model and the count.
    gridKey: JSON.stringify([info().key, shown.from, shown.to, batch?.whole ? ["whole", shown.cvMethod, result.cv.numFolds, shown.seed] : cvOptions(), ids, ranges, ...batchKey]),
    // With batches: the unit of the errors, a code per calibration row, and whether the folds keep batches whole.
    batches: unitOf() ? { unit: batch.unit, unitText: UNIT_LABELS[batch.unit], codes: Array.from(batchCodes(shownStudy().study.cal.groups.filter(modelRow(shown.excluded))).codes), whole: batch.whole, name: batch.name } : null,
    // A fit of newer settings is under way (not one that failed: the model shown then stays).
    pending: fitting !== 0,
    // The window the page's window controls would set, and the one asked for now.
    windowFor,
    requestedWindow: [state.from, state.to],
    text: modelText(),
    noun: info().noun,
    nouns: info().nouns,
    unit: U(),
    axisUnit: study.info.axisUnit ?? "",
    from: shown.from,
    to: shown.to,
    preprocess: chain.token,
    raw: chain.raw, // (no preprocessing)
    algorithm: chain.recipe?.model.algorithm ?? null, // (of a recipe's PLS, when it is not the usual one)
    // The page's model ("pls" or "pcr") and its components' short name.
    model: shown.model ?? "pls",
    comp: (shown.model ?? "pls") === "pcr" ? "PC" : "LV",
    lv,
    lvAuto: shown.lv === "auto",
    lvKept: Boolean(shown.kept), // (it came from the log, without its rule)
    lvRecipe: ofRecipe(shown, lv),
    // How the count was chosen: "auto" (lowest RMSECV), "vandervoet" or a number set by hand.
    lvRule: shown.lv,
    rows: result.nIncluded,
    maxComponents: result.pls.maxComponents,
    rmsecv: scored,
    // Every row equal, whatever the unit: what interval PLS compares with.
    rmsecvRow: result.cv.rmsecv[lv - 1],
    get calibration() {
      return rows();
    },
    get excludedFeatures() {
      const axis = rows().axis;
      return ranges ? [...axis.keys()].filter((j) => !ranges.some(([lo, hi]) => axis[j] >= lo && axis[j] <= hi)) : [];
    },
    template,
    templateCode: `pw.pipeline(${[...chain.steps(ranges).map((s) => s.code), chain.model(lv).code].join(", ")})`,
    pre: pre.map((s) => s.step()),
    preCode: pre.map((s) => s.code),
    // The template's steps before the model (with the excluded variables), and its model step without the count.
    modelPre: template.steps.slice(0, -1),
    modelPreCode: chain.steps(ranges).map((s) => s.code),
    modelStep,
    keptRanges: ranges,
    recipe: Boolean(chain.recipe),
    fewer: Boolean(chain.recipe && result.kept), // (the steps of a recipe keep some of the variables)
    axisLabel: info().axisUnit ? `${capital(info().axisName)} (${info().axisUnit})` : capital(info().axisName),
    cv: cvOptions(),
    cvCode: cvCode(shown),
    // Before a cross-validation: the folds that keep batches whole, or why they do not.
    designCode: design,
    prelude: [...needs, `const pw = await import(${JSON.stringify(new URL("patworks.js", location.href).href)});`, `await pw.load();`, ...source, ...calCode],
  };
}

/** The preprocessing chains the Model checks card compares: tokens of the page's grammar (extend here). */
// SNV then Whittaker smoothing with λ chosen by GCV for each spectrum: on
// beer it has the lowest RMSECV of these (0.41 against 0.88 for the SG
// derivative), so the comparison shows what smoothing does.
// The first five are the recipes PATworks' Compare window offers by default
// (none, SNV, MSC, SG 1st derivative with window 15 and order 2, SNV with it).
const CHECK_CANDIDATES = ["none", "snv", "msc", "sg(15,2,1)", "snv>sg(15,2,1)", "snv>sg(15,2,2)", "msc>sg(15,2,1)", "emsc(2)", "snv>autoscale", "snv>whittaker(gcv)"];

/**
 * Each candidate the page can represent, with its public-API steps (and the
 * excluded variables of the model shown, as the page would apply them) and
 * its name.
 */
function checkCandidates() {
  const { ranges } = shownCuration();
  return CHECK_CANDIDATES.filter(isPreprocessToken).map((token) => {
    const steps = apiSteps(token, ranges);
    return { token, label: capital(describePreprocess(token)), steps: steps.map((s) => s.step()), code: steps.map((s) => s.code) };
  });
}

let modelChecks = null;
let modelChecksLoading = null;
// The revision of the fit under way (0: none). A fit that fails clears it, so
// the Model checks card does not wait for a model that will not come.
let fitting = 0;
function fitFailed(mine) {
  if (fitting === mine) fitting = 0;
  if (opening && opened) opened.failed = true;
  // The Classes line counts the classes asked for, even when they could not be fitted.
  if (study && result) syncClassControls();
  modelChecks?.refresh();
  transferCard?.refresh();
}

/**
 * The Model checks card loads its module (model-checks.js) when first
 * opened, so the page starts without it (and an offline copy without it
 * still starts); from then on every redraw tells it the model on screen.
 */
function bindModelChecks() {
  const panel = $("checks-panel");
  panel.addEventListener("toggle", () => {
    if (!panel.open || modelChecks || modelChecksLoading) return;
    $("checks-model").textContent = "Loading the checks…";
    modelChecksLoading = import("./model-checks.js")
      .then(({ attachModelChecks }) => {
        modelChecks = attachModelChecks({ current: checkedModel, setWindow, useCandidate, candidates: checkCandidates, models: compareModels, download: (text) => download(exportName("compare"), text, "text/csv"), csvCell });
      })
      .catch((error) => {
        $("checks-model").textContent = `The checks could not load (${error?.message ?? error}). Reload the page while online.`;
      })
      .finally(() => {
        modelChecksLoading = null;
      });
  });
}

/** The models the comparison offers, each with its largest count here (as analyze() limits it) and its code. */
function compareModels() {
  const maxComponents = Math.min(MAX_COMPONENTS, result.componentLimit);
  return ["pls", "pcr"].map((kind) => ({ kind, name: MODEL_NAMES[kind], comp: kind === "pcr" ? "PC" : "LV", maxComponents, step: apiModel(kind, maxComponents).step(), code: (count) => apiModel(kind, count).code }));
}

/**
 * Use a compared candidate: its preprocessing, its model and the rule that
 * chose its count, in one fit. The page then has the count the rule gives,
 * which is the candidate's, and records how it was chosen.
 */
function useCandidate({ token, model, rule }) {
  if (!isPreprocessToken(token) || !["pls", "pcr"].includes(model) || !["auto", "vandervoet"].includes(rule)) return Promise.resolve(false);
  if (!state.recipe && token === state.preprocess && model === state.model && rule === state.lv) return Promise.resolve(false);
  Object.assign(state, { preprocess: token, recipe: null, model, lv: rule });
  return compute();
}

/** The calibration rows of the dataset that the model on screen was fitted on: without the excluded ones. */
function curatedDataset(dataset) {
  const { ids } = shownCuration();
  if (!ids.length) return dataset;
  const out = new Set(ids);
  return dataset.select(dataset.ids.filter((id) => !out.has(id)));
}

/** The recipe of the model on screen: every parameter resolved, with its curation. */
function currentRecipe() {
  if (classMode()) return withConfirmation(classView.recipe());
  const shown = displayed();
  const windowed = curatedDataset(shownStudy().dataset.window(shown.from, shown.to));
  const lv = result.pls.numComponents;
  const { ids, ranges } = shownCuration();
  const recipe = pw.recipe({
    study: windowed,
    window: [shown.from, shown.to],
    template: templateFor(lv),
    validation: { ...cvOptions(), selection: shown.lv === "auto" ? `lowest RMSECV, 1-${result.pls.maxComponents} ${shown.model === "pcr" ? "PC" : "LV"}` : shown.lv === "vandervoet" ? voetText() : shown.kept ? "kept from the blind-mode log" : ofRecipe(shown, lv) ? "as in the recipe it was made with" : "fixed by hand" },
  });
  recipe.study = studyRecord();
  describeBatches(recipe);
  // A split chosen in the page: how, and its test ids (the file's roles otherwise).
  if (info().split) recipe.selection.split = splitRecord();
  if (ids.length || ranges) {
    // Calibration rows left out (predicted as new samples) and the variables
    // excluded inside the window (the RangeSelector step keeps the rest).
    recipe.selection.excluded = ids.map((id) => ({ id, reason: exclusionOf(id, shown.excluded ?? [])?.reason ?? "" }));
    recipe.selection.excludedPrediction = "new samples, by the model fitted on the other calibration rows";
    recipe.input.excludedRanges = (shown.excludedRanges ?? []).map((r) => r.slice());
  }
  return withConfirmation(recipe);
}

/** A study with batches: how the design treats them and the unit of the errors, in its recipe. */
function describeBatches(recipe) {
  const shown = displayed();
  const { batch } = shown;
  if (!batch) return;
  recipe.validation = {
    ...recipe.validation,
    split: batch.whole ? "whole-batches" : "rows",
    design: shown.cvMethod,
    ...(shown.cvMethod === "loo" ? {} : { designFolds: result.cv.numFolds }),
    ...(shown.cvMethod === "kfold" ? { designSeed: shown.seed } : {}),
    groupColumn: batch.name,
    batches: batch.count,
    batchSource: batch.kind === "none" ? "none" : shownBatches().source.kind,
    unit: batch.unit,
    batchesSplit: batch.leaked?.count ?? 0,
    reason: batch.reason,
  };
  recipe.evaluation = { ...recipe.evaluation, weighting: { batch: "equal-batch", row: "equal-row", mean: "mean-batch" }[unitOf() ?? "row"] };
}

/** The recipe with its curation and, while the blind-mode log runs, its entries. */
function withConfirmation(recipe) {
  const shown = displayed();
  const { ids, ranges } = shownCuration();
  if (classMode()) {
    recipe.study = studyRecord();
    describeBatches(recipe);
    if (ids.length || ranges) {
      recipe.selection.excluded = ids.map((id) => ({ id, reason: exclusionOf(id, shown.excluded ?? [])?.reason ?? "" }));
      recipe.selection.excludedPrediction = "new samples, by the model fitted on the other calibration rows";
      recipe.input.excludedRanges = (shown.excludedRanges ?? []).map((r) => r.slice());
    }
  }
  if (state.audit) {
    recipe.confirmation = {
      blind: state.blind,
      testResultsShown: !testHidden(),
      exposures: state.exposures.map(({ at, how, model, imported, conflict }) => ({ at, how, model, ...(imported ? { imported } : {}), ...(conflict ? { conflict } : {}) })),
    };
  }
  return recipe;
}

/** The recipe of the model on screen as text: at every redraw, and when the log it holds got entries after the last one. */
function showRecipeText() {
  if (result) $("recipe").textContent = JSON.stringify(currentRecipe(), null, 2);
}

function updateCode() {
  $("code").textContent = analysisCode();
  showRecipeText();
  $("code-status").textContent = "";
  $("code-status").className = "code-status";
}

// ---------------------------------------------------------------- script cell


let scriptCell = null;
// Files attached to the script cell: name -> text, or bytes (Uint8Array) for
// SPC, OPUS, MRSpectra and other binary files. Kept in memory only (not in the browser's
// storage or in saved analyses); they stay on this device.
const attachedFiles = new Map();
const MAX_FILE_BYTES = 32e6;
const MAX_ATTACHED_BYTES = 64e6;
let attachNotes = [];

const utf16 = (bytes) => (bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null);

/** Text of bytes: UTF-8, UTF-16 (with a byte-order mark), or else Windows-1252, which is said. */
function decodeText(bytes, name) {
  if (utf16(bytes)) return { text: new TextDecoder(utf16(bytes)).decode(bytes) };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), note: `${name} is not UTF-8; it was read as Windows-1252.` };
  }
}

/** Text of a file, as decodeText reads it. */
async function readText(file) {
  return decodeText(new Uint8Array(await file.arrayBuffer()), file.name);
}

// Binary formats known by name: SPC (.spc) and MRSpectra (.mrspectra, float32
// values that can happen to be valid UTF-8). Their files reach scripts as
// bytes whatever their contents. OPUS files are known by their signature
// (never valid UTF-8), whatever their name.
const BINARY_NAME = /\.(spc|mrspectra)$/i;
// Every OPUS file starts with these four bytes.
const OPUS_SIGNATURE = [0x0a, 0x0a, 0xfe, 0xfe];
const hasOpusSignature = (bytes) => bytes.length >= 4 && OPUS_SIGNATURE.every((b, k) => bytes[k] === b);

/**
 * A file as the script cell hands it to scripts. SPC and MRSpectra files
 * (BINARY_NAME), and any file that starts with the OPUS signature, are
 * bytes (Uint8Array). Any other file is text when it starts with a
 * UTF-16 byte-order mark or is valid UTF-8 (control characters and all); a
 * file that is neither is bytes if it holds a NUL byte, and otherwise text
 * read as Windows-1252 (`windows1252` is then true). The page opens
 * instrument files from exactly these values, so page and script read the
 * same. Returns { value, bytes, windows1252 }.
 */
async function readAttachment(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (BINARY_NAME.test(file.name) || hasOpusSignature(bytes)) return { value: bytes, bytes, windows1252: false };
  if (utf16(bytes)) return { value: new TextDecoder(utf16(bytes)).decode(bytes), bytes, windows1252: false };
  try {
    return { value: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes, windows1252: false };
  } catch {
    if (bytes.includes(0)) return { value: bytes, bytes, windows1252: false };
    return { value: new TextDecoder("windows-1252").decode(bytes), bytes, windows1252: true };
  }
}

/** One note for every file read as Windows-1252. */
const windows1252Note = (names) =>
  !names.length
    ? ""
    : names.length === 1
      ? `${names[0]} is not UTF-8; it was read as Windows-1252.`
      : `${names.length} files are not UTF-8 (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}); they were read as Windows-1252.`;

const attachedSize = (value) => (typeof value === "string" ? value.length : value.byteLength);

async function attachFiles(list) {
  attachNotes = [];
  const windows1252 = [];
  for (const file of list) {
    const total = [...attachedFiles.values()].reduce((sum, value) => sum + attachedSize(value), 0);
    if (file.size > MAX_FILE_BYTES || total + file.size > MAX_ATTACHED_BYTES) {
      attachNotes.push(`${file.name} (${(file.size / 1e6).toFixed(1)} MB) was not attached: files may be up to ${MAX_FILE_BYTES / 1e6} MB, ${MAX_ATTACHED_BYTES / 1e6} MB in all.`);
      continue;
    }
    try {
      const entry = await readAttachment(file);
      attachedFiles.set(file.name, entry.value);
      if (entry.windows1252) windows1252.push(file.name);
    } catch (error) {
      attachNotes.push(`${file.name} could not be read: ${error.message}`);
    }
  }
  if (windows1252.length) attachNotes.push(windows1252Note(windows1252));
  showAttached();
}

function showAttached() {
  const note = $("script-files");
  note.replaceChildren();
  if (attachNotes.length) note.append(`${attachNotes.join(" ")} `);
  if (!attachedFiles.size) return;
  const names = [...attachedFiles].map(([name, value]) => {
    const size = attachedSize(value);
    return `${name} (${size < 1e6 ? `${Math.ceil(size / 1e3)} kB` : `${(size / 1e6).toFixed(1)} MB`}${typeof value === "string" ? "" : ", bytes"})`;
  });
  const clear = document.createElement("button");
  clear.type = "button";
  clear.textContent = "Remove files";
  clear.addEventListener("click", () => {
    attachedFiles.clear();
    attachNotes = [];
    showAttached();
  });
  note.append(`Attached, as files["…"]: ${names.join(", ")}. `, clear);
}

function setScript(text) {
  state.script = text;
  scriptCell?.setText(text);
  try {
    localStorage.setItem(storeKey("script"), text);
  } catch {
    // no storage: the session snapshot and saved analyses still carry it
  }
}

/** A row id from a script ("T2", "C15", or a file's own ids) to a page selection. */
function selectById(id) {
  for (const set of ["cal", "test"]) {
    const index = study[set].ids.indexOf(String(id));
    if (index >= 0) {
      if (!sameBeer(state.selected, { set, index })) select({ set, index });
      return null;
    }
  }
  return `No ${info().noun} is called "${id}".`;
}

// ---------------------------------------------------------------- save and open

const ANALYSIS_SCHEMA = "patworks.analysis";
// Saved analyses of version 4 and later name, in `requires`, every feature
// they need beyond version 3 ("later-preprocessing": the spike filters,
// linear baseline, normalisations, Whittaker and moving mean; "split": a
// calibration/test split chosen in the page). A page opens
// such a file only if it knows every name: an earlier build (an offline copy
// on an iPad, say) refuses a file from a later one rather than fitting
// another model.
const KNOWN_FEATURES = new Set(["later-preprocessing", "split", "classes", "van-der-voet", "batches", "recipe"]);
const BATCH_SOURCES = new Set(["column", "table", "pattern", "runs", "none"]);

/** The batches of the model on screen, for a saved analysis (feature "batches"); null for a study without. Labels by id, so that it opens without the table they came from. */
function savedBatches() {
  const shown = displayed();
  const { batch } = shown;
  if (!batch) return null;
  const lv = result.pls.numComponents;
  const unit = unitOf();
  return {
    source: batch.kind === "none" ? { ...shownBatches().source, kind: "none" } : { ...shownBatches().source },
    readOptions: info().readOptions ?? null,
    name: batch.name,
    labels: Object.fromEntries(labelMap(shownStudy().dataset)),
    whole: batch.whole,
    unit: batch.settings.batchUnit,
    // Why the design may split batches across folds; null when it splits none, or when the study has only one.
    reason: batch.reason,
    ...(batch.leaked ? { split: { ...batch.leaked } } : {}),
    scores: unit ? { rmsecv: Object.fromEntries(BATCH_UNITS.map((name) => [name, result.units[name].rmsecv[lv - 1]])) } : null,
  };
}

/**
 * The batches of a saved analysis, checked against the study on screen:
 * { batches } (null for a file without them), or { problem }.
 */
function readSavedBatches(saved) {
  const b = saved.batches;
  const named = Array.isArray(saved.requires) && saved.requires.includes("batches");
  if (b === undefined && !named) return { batches: null };
  if (b === undefined || !named) return { problem: b === undefined ? "it requires batches but carries none" : "it carries batches but does not list them among what it requires" };
  const text = (value, most) => typeof value === "string" && value.trim() !== "" && value.length <= most;
  const plain = b && typeof b === "object" && !Array.isArray(b);
  const kind = plain ? b.source?.kind : null;
  const group = plain ? b.readOptions?.group : undefined;
  if (!plain || !BATCH_SOURCES.has(kind) || !text(b.name, 200) || typeof b.whole !== "boolean" || !BATCH_UNITS.includes(b.unit) || !(b.reason === null || typeof b.reason === "string") || !(group === undefined || text(group, 1000)) || !b.labels || typeof b.labels !== "object") return { problem: "its batches are not in a form this page reads" };
  const ids = studyDataset.ids;
  const labels = new Map(ids.map((id) => [id, Object.hasOwn(b.labels, id) && text(b.labels[id], 1000) ? b.labels[id].trim().normalize("NFC") : null]));
  const without = ids.filter((id) => labels.get(id) === null);
  if (without.length) return { problem: `it names no batch for ${without.length} of the ${ids.length} samples (${without.slice(0, 5).join(", ")}${without.length > 5 ? ", …" : ""})` };
  const { column, pattern, file, every, lengths } = b.source;
  const source = {
    kind: kind === "none" ? "column" : kind,
    ...Object.fromEntries(Object.entries({ column, pattern, file }).filter(([, value]) => typeof value === "string").map(([key, value]) => [key, value.slice(0, 1000)])),
    ...(Number.isSafeInteger(every) && every > 0 ? { every } : {}),
    ...(Array.isArray(lengths) && lengths.every(Number.isInteger) ? { lengths: lengths.slice(0, 10000) } : {}),
  };
  return { batches: { source, set: kind !== "none", name: b.name.trim(), labels, saved: true, whole: b.whole, unit: b.unit, reason: cleanReason(b.reason) || null } };
}

/** The study a saved analysis or recipe was made from: its name, SHA-256 and, for a set of files, their names. */
const studyRecord = () => ({ name: info().name, sha256: info().digest, ...(info().files ? { files: info().files } : {}) });

/** Everything needed to rebuild the analysis on screen, and its results. */
function analysisFile() {
  const shown = displayed();
  const lv = result.pls.numComponents;
  const hidden = testHidden();
  const { ids, ranges } = shownCuration();
  // Version 2 when the model is curated or the file carries any curation
  // record (a curation log entry, a blind-mode entry about curation): a
  // reader of version 1 would drop them (or fit another model), so it must
  // refuse the file.
  const curated =
    ids.length > 0 || ranges !== null || state.curationLog.length > 0 || state.exposures.some((entry) => / after test results were seen$/.test(entry.how));
  // Version 3 when the model is one a page without the preprocessing card
  // and the model choice cannot fit (PCR, or a step beyond SNV, MSC and an
  // order-2 Savitzky-Golay derivative): such a page refuses the file rather
  // than fitting another model.
  const { recipe } = shown;
  const beyond = !recipe && ((shown.model ?? "pls") !== "pls" || !isFirstGrammarToken(shown.preprocess));
  // Version 4 when the chain uses a step the first preprocessing card did
  // not have (spike filters, linear baseline, normalisations, Whittaker,
  // moving mean), when the calibration/test split was chosen in the page,
  // or when the model is PLS-DA: a page without them would fit another
  // chain, the file's roles or a regression model, so it must refuse the
  // file (`requires` names what it needs; each feature is optional).
  // And when its steps are those of a recipe that the controls cannot show ("recipe"): they are in the settings.
  const laterSteps = !recipe && !isFirstCardToken(shown.preprocess);
  const classifier = isClassifier(shown.model);
  // A study with batches: which rows share one, whether the folds keep them whole, and the unit.
  const batches = savedBatches();
  const requires = [...(laterSteps ? ["later-preprocessing"] : []), ...(info().split ? ["split"] : []), ...(classifier ? ["classes"] : []), ...(shown.lv === "vandervoet" ? ["van-der-voet"] : []), ...(batches ? ["batches"] : []), ...(recipe ? ["recipe"] : [])];
  return {
    schema: ANALYSIS_SCHEMA,
    version: requires.length ? 4 : beyond ? 3 : curated ? 2 : 1,
    // From version 4 on, the features the file needs (KNOWN_FEATURES): a page that lacks one refuses it.
    ...(requires.length ? { requires } : {}),
    savedAt: new Date().toISOString(),
    app: { api: pw.API_VERSION, engine: wasm.version(), build: buildId || null },
    study: studyRecord(),
    ...(info().split ? { split: splitRecord() } : {}),
    ...(batches ? { batches } : {}),
    settings: {
      preprocess: chainOf(shown).token,
      ...(recipe ? { recipe: { name: recipe.name, steps: recipe.steps, model: recipe.model } } : {}),
      model: shown.model ?? "pls",
      // A classifier's class definition ("column" or "cut:a,b,..."); not with a regression model.
      ...(classifier ? { classes: shown.classes } : {}),
      from: shown.from,
      to: shown.to,
      cvMethod: shown.cvMethod,
      folds: shown.folds,
      seed: shown.seed,
      lv: shown.lv,
      ...(shown.kept ? { lvKept: true } : {}), // (the count came from the log: neither a rule's nor chosen by hand. Older pages do not read it.)
      numComponents: lv,
      pcX: state.pcX,
      pcY: state.pcY,
      view: state.view,
      showTest: state.showTest,
      // Curation: calibration rows left out (in calibration order) and the
      // variable ranges left out, in axis units, inclusive.
      excluded: ids.map((id) => ({ ...exclusionOf(id, shown.excluded ?? []) })),
      excludedRanges: (shown.excludedRanges ?? []).map((r) => r.slice()),
    },
    selected: state.selected ? idOf(state.selected.set, state.selected.index) : null,
    script: state.script,
    blind: { blind: state.blind, revealed: state.revealed && !heldBack(), audit: state.audit, exposures: state.exposures },
    curation: { log: state.curationLog },
    // Predictions are not outcomes; the test RMSEP, bias and R² are left out
    // while the test set is blind.
    // Cross-validation results are of the calibration rows in the model;
    // the excluded rows, predicted as new samples, follow in excludedIds order.
    results: classifier ? classView.savedResults() : {
      rmsecv: result.cv.rmsecv[lv - 1],
      foldIds: includedValues(result.cv.foldIds),
      outOfFoldPredictions: includedValues(result.cv.outOfFold[lv - 1]),
      ...(ids.length ? { excludedIds: ids, excludedPredictions: excludedValues(result.pls.excludedPredicted[lv - 1]) } : {}),
      testPredictions: Array.from(result.pls.predicted[lv - 1]),
      // n, RMSE, bias, SEP, R², reference SD and RPD (SD/RMSE; an infinite one, of a zero error, is null).
      statistics: shownStatistics(),
      ...(hidden ? {} : { rmsep: result.pls.rmsep[lv - 1], biasTest: result.pls.biasTest[lv - 1], r2Test: result.pls.r2Test[lv - 1] }),
    },
  };
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  // Safari on iPad fetches the file only after the person confirms the download.
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

function saveAnalysis() {
  if (!result) {
    $("file-status").textContent = "Still computing; try again in a moment.";
    return;
  }
  const now = new Date();
  const two = (value) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}`;
  const name = `patworks-${slug(info().name)}-analysis-${stamp}.json`;
  download(name, JSON.stringify(analysisFile(), null, 1) + "\n", "application/json");
  $("file-status").textContent = "Download offered. On an iPad, Safari asks before saving it (by default to Downloads in Files).";
  return name;
}

/**
 * The log entries that turn the exclusions of the log into the calibration samples `ids` (null: those of the log, whatever they
 * are by now) and the variable ranges `ranges`: one for each change, and one in the blind-mode log once test results have been
 * seen. `entries` have the reasons of the samples; `by` ends each entry's words ("by opening x.json"), `file` is the file the
 * change came from, and `reason` the reason of what is restored and of the variables. Worked out with the study's lock held.
 * `importedOwn`: entries that will be stored with them. Returns { curation, exposures, changes }; null when they cannot be signed.
 */
function curationTo({ ids, ranges, entries = [] }, { by, file, reason = "" }, importedOwn = []) {
  const base = replayCuration(mergeCurationLogs(state.curationLog, importedOwn));
  const baseIds = excludedIdsOf(base.excluded);
  const targetIds = ids ?? baseIds;
  const changes = [];
  const staged = { curation: [], exposures: [] };
  const seen = familySeen();
  const audit = familyAudit();
  let curationSeq = nextSeq(state.curationLog);
  let exposureSeq = nextSeq(state.exposures);
  const stage = (entry, words, change) => {
    const { curation, exposure } = curationEntries({ ...entry, ...(file ? { file } : {}) }, `${words} ${by}`, { seen, audit, seqs: { curation: curationSeq++, exposures: exposureSeq } });
    staged.curation.push(curation);
    if (exposure) {
      staged.exposures.push(exposure);
      exposureSeq++;
    }
    changes.push(change);
  };
  for (const id of targetIds.filter((id) => !baseIds.includes(id))) {
    const why = entries.find((e) => e.id === id)?.reason ?? "";
    stage({ action: "excluded", id, reason: why }, `excluded ${id}${quoted(why)}`, `excluded ${id}`);
  }
  for (const id of baseIds.filter((id) => !targetIds.includes(id))) stage({ action: "restored", id, reason }, `restored ${id}`, `restored ${id}`);
  for (const range of ranges.filter((r) => !base.excludedRanges.some((b) => sameRange(b, r)))) {
    stage({ action: "variables excluded", range, reason }, `excluded ${axisRange(range[0], range[1])}`, `excluded ${axisRange(range[0], range[1])}`);
  }
  for (const range of base.excludedRanges.filter((r) => !ranges.some((b) => sameRange(b, r)))) {
    stage({ action: "variables restored", range, reason }, `restored ${axisRange(range[0], range[1])}`, `restored ${axisRange(range[0], range[1])}`);
  }
  if (staged.curation.some((entry) => !entry)) return null;
  // These entries replay to the state asked for: checked before anything is stored.
  const after = replayCuration(mergeCurationLogs(state.curationLog, importedOwn, staged.curation));
  if (JSON.stringify([excludedIdsOf(after.excluded), after.excludedRanges.map((r) => r.join("-")).sort()]) !== JSON.stringify([targetIds, ranges.map((r) => r.join("-")).sort()])) {
    console.error("PATworks: the entries made by opening a file do not replay to its state.");
  }
  return { ...staged, changes };
}

/**
 * Open a saved analysis: restore it, recompute, compare with the saved results.
 * Files opened straight after each other are opened one after the other (each
 * is compared with the logs the one before it left), also after one that failed.
 */
const openAnalysis = (file) => openInTurn(file, openAnalysisNow);
/** Files that change the settings (saved analyses, recipes) are opened one after the other, and not while the calibration and test rows are being changed. */
function openInTurn(file, open) {
  if (splitBusy) {
    $("file-status").textContent = `${file.name} was not opened: ${ROWS_CHANGING}; open it again in a moment. Nothing changed.`;
    return Promise.resolve();
  }
  const opening = Promise.allSettled([...openings])
    .then(() => open(file))
    .finally(() => {
      openings.delete(opening);
      splitCard?.refresh(); // (its buttons were off while the file was fitted)
    });
  openings.add(opening);
  return opening;
}
// Saved analyses (and recipes) being opened: until each is open or refused, the study it was opened in stays on screen (switchStudy waits), as its settings and log entries are for that study.
const openings = new Set();
async function openAnalysisNow(file) {
  const status = $("file-status");
  if (roomWanted !== null) {
    roomWanted = null;
    showStorageWarning();
  }
  if (outdated) {
    status.textContent = `${file.name} was not opened: ${OUTDATED}`;
    return;
  }
  if (file.size > 20e6) {
    status.textContent = `${file.name} is ${(file.size / 1e6).toFixed(0)} MB; a saved analysis is far smaller. Not opened.`;
    return;
  }
  let saved;
  try {
    saved = JSON.parse(await file.text());
  } catch {
    status.textContent = `${file.name} is not a saved analysis (not JSON).`;
    return;
  }
  // Version 2 adds curation (exclusions), version 3 the preprocessing card's
  // steps and PCR, version 4 its later steps, a split chosen in the page or
  // PLS-DA (checked below); version 1 files open as always.
  if (saved?.schema === "patworks.recipe") {
    status.textContent = `${file.name} is a recipe, not a saved analysis: open it with Open recipe…. Nothing changed.`;
    return;
  }
  if (saved?.schema !== ANALYSIS_SCHEMA || ![1, 2, 3, 4].includes(saved.version)) {
    status.textContent = `${file.name} is not a saved analysis of a version this page reads.`;
    return;
  }
  if (saved.version >= 4) {
    const requires = saved.requires;
    const valid = Array.isArray(requires) && requires.length > 0 && requires.every((name) => typeof name === "string" && name.length <= 60);
    const unknown = valid ? requires.filter((name) => !KNOWN_FEATURES.has(name)) : [];
    if (!valid || unknown.length) {
      status.textContent = valid
        ? `${file.name} needs a newer version of this page: it uses ${unknown.slice(0, 5).join(", ")}. Open it with the page online, so that it updates; nothing changed.`
        : `${file.name} is not a saved analysis this page reads (version ${saved.version} without the list of features it needs); nothing changed.`;
      return;
    }
  }
  if (saved.study?.sha256 !== info().digest) {
    status.textContent =
      saved.study?.name && saved.study.name !== info().name
        ? `${file.name} was made from ${saved.study.name}; open ${Array.isArray(saved.study.files) && saved.study.files.length > 1 ? "those files together" : "that"} with Open spectra… (or go back to beer) first.`
        : `${file.name} was made from a different revision of the ${saved.study?.name ?? "?"} data; not opened.`;
    return;
  }
  // The file's calibration/test split must be the one on screen (see the split section).
  const splitProblem = splitFileProblem(saved, file.name);
  if (splitProblem) {
    status.textContent = splitProblem;
    return;
  }
  // The file's batches: checked here, given to the study just before the fit (and taken back if the file is refused).
  const { batches: fileBatches, problem: batchProblem } = readSavedBatches(saved);
  if (batchProblem) {
    status.textContent = `${file.name} was not opened: ${batchProblem}. Nothing changed.`;
    return;
  }
  // The file's logs are history from elsewhere: added beside this browser's
  // entries, never over them, and only whole (see importLog).
  const fileName = file.name || "a file without a name";
  const b = saved.blind && typeof saved.blind === "object" ? saved.blind : {};
  const fileLogChars = JSON.stringify(saved.curation?.log ?? []).length + JSON.stringify(b.exposures ?? []).length;
  if (fileLogChars > QUOTA_CHARS) {
    status.textContent =
      `${file.name} (${megabytes(file.size)}) was not opened: its logs alone would need ${megabytes(2 * fileLogChars)} of this browser's storage for this site ` +
      `(the browser stores two bytes per character), more than the ${megabytes(2 * QUOTA_CHARS)} it keeps for a site, so they could never be stored here. Keep the file itself as the record. Nothing changed.`;
    return;
  }
  operations++;
  refreshBusy();
  let curationMacs;
  let exposureMacs;
  let recipeReader = null;
  try {
    // (The steps of a recipe are read by its card, which may have to be loaded: before the wait below, not after it.)
    if (saved.version >= 4 && saved.settings && typeof saved.settings === "object" && Object.hasOwn(saved.settings, "recipe")) {
      try {
        recipeReader = await loadRecipeCard();
      } catch (error) {
        status.textContent = `${file.name} was not opened: ${recipePartMissing(error)} Nothing changed.`;
        return;
      }
    }
    curationMacs = await ownSignatures(saved.curation?.log, cleanCurationEntry, state.curationLog);
    exposureMacs = await ownSignatures(b.exposures, cleanEntry, state.exposures);
    // The file writes to the whole page at once: not while a control is pressed (press.js). From here to its fit nothing
    // comes in between, so its logs are held against the entries as they are after the wait. (The study and its split stay: see openings.)
    await released();
  } finally {
    operations--;
    refreshBusy();
  }
  if (outdated) {
    status.textContent = `${file.name} was not opened: ${OUTDATED}`;
    return;
  }
  const importedCuration = importLog(state.curationLog, saved.curation?.log, { clean: cleanCurationEntry, identity: curationIdentity, from: fileName, what: "curation log", ownMacs: curationMacs });
  const importedExposures = importLog(state.exposures, b.exposures, { clean: cleanEntry, identity: exposureIdentity, from: fileName, what: "blind-mode log", ownMacs: exposureMacs });
  const problem = importedCuration.problem ?? importedExposures.problem;
  if (problem) {
    status.textContent = `${file.name} was not opened: ${problem}, so its record could not be kept whole. Nothing changed.`;
    return;
  }
  // What the file adds must fit in this site's storage at all: if not, it is refused now, with the sizes.
  const addedChars = sizeOf(importedCuration.added) + sizeOf(importedExposures.added);
  const site = storageSituation();
  if (site.total + addedChars > QUOTA_CHARS * 0.98) {
    // What the remedies the page offers could free: summaries of this and other studies, and copied entries.
    // (None without Web Locks: then the page offers no summary or removal.)
    const gains = !hasLocks()
      ? 0
      : Math.max(0, summaryGain({ exposures: state.exposures, curation: state.curationLog })) +
        copiedSize(state.exposures, state.curationLog) +
        site.studies.filter((u) => u.study !== info().key).reduce((t, u) => t + Math.max(0, summaryGain(readRecord(u.study))), 0);
    const reachable = site.total - gains + addedChars <= QUOTA_CHARS * 0.98;
    status.textContent =
      `${file.name} (${megabytes(file.size)}) was not opened: its log entries would need ${megabytes(2 * addedChars)} more of this browser's storage for this site, ` +
      `which (about ${megabytes(2 * QUOTA_CHARS)}) already holds ${megabytes(2 * site.total)}${site.others ? `, ${megabytes(2 * site.others)} of it kept by other pages on this address` : ""}. ` +
      (reachable
        ? "The storage panel under the tiles now offers what makes room (the buttons after \"To make room\"); then open the file again."
        : "Not enough could be freed in this browser; keep the file itself as the record.") +
      " Nothing changed.";
    if (reachable) {
      // Show the remedies.
      roomWanted = file.name;
      showStorageWarning();
    }
    return;
  }
  // Copied entries kept for this study have a budget, so files cannot fill
  // this browser's storage unasked; past it the person decides.
  const copiedNow = copiedSize(state.exposures, state.curationLog);
  const copiedAfter = copiedNow + copiedSize(importedCuration.added, importedExposures.added);
  if (copiedAfter > COPIED_BUDGET) {
    // A colleague's long session is a genuine record: the person may accept it.
    const accepted = await ask(
      `${file.name} brings ${kB(copiedAfter - copiedNow)} of log entries recorded elsewhere; with those already kept, this browser would keep ${kB(copiedAfter)} of copied entries for ${info().name}, ` +
        `more than the ${kB(COPIED_BUDGET)} it keeps without asking (there is room for them). Keep them all and open the file, or cancel (nothing changes)?`,
      "Keep them and open",
    );
    if (!accepted) {
      status.textContent =
        `${file.name} was not opened: its copied log entries would take ${kB(copiedAfter)} of this browser's storage for ${info().name}, more than the ${kB(COPIED_BUDGET)} kept without asking, and that was declined. ` +
        `${copiedNow && hasLocks() ? "Remove copied entries (under Curation) to make room, or open it and accept. " : "Open it again and accept to keep them. "}Nothing changed.`;
      return;
    }
  }
  const s = saved.settings && typeof saved.settings === "object" ? saved.settings : {};
  const isInteger = (low, high) => (v) => Number.isInteger(v) && v >= low && v <= high;
  const rules = {
    preprocess: isPreprocessToken,
    model: isModelKind,
    from: Number.isFinite,
    to: Number.isFinite,
    cvMethod: (v) => typeof v === "string" && Object.hasOwn(CV_LABELS, v),
    folds: isInteger(2, 20),
    seed: isInteger(0, 4294967295),
    lv: (v) => v === "auto" || v === "vandervoet" || isInteger(1, MAX_COMPONENTS)(v),
    pcX: isInteger(1, PCA_COMPONENTS),
    pcY: isInteger(1, PCA_COMPONENTS),
    view: (v) => v === "raw" || v === "model",
    showTest: (v) => typeof v === "boolean",
    classes: classesUsable,
  };
  // PLS-DA and classes exist only from version 4 on (with "classes" required):
  // a file of version 1 to 3 that carries them is not one this page wrote.
  if (saved.version < 4 && (s.model === "plsda" || Object.hasOwn(s, "classes"))) {
    status.textContent = `${file.name} is not a saved analysis of a version this page reads: PLS-DA and classes are saved as version 4.`;
    return;
  }
  let recipe = null; // the recipe whose steps the file has, if the controls could not show them
  // From version 4 on, a model or preprocessing this page cannot read refuses
  // the file: fitting another one in their place would misreport it.
  if (saved.version >= 4) {
    // PLS-DA (or any classes) must be listed as needed ("classes"), and its classes must be usable here.
    const classified = isClassifier(s.model) || Object.hasOwn(s, "classes");
    if (classified && !saved.requires.includes("classes")) {
      status.textContent = `${file.name} was not opened: it uses ${isRecipeModel(s.model) ? MODEL_NAMES[s.model] : "PLS-DA"} or classes but does not list "classes" among the features it needs; nothing changed.`;
      return;
    }
    // The steps of a recipe are listed as needed too, and take the place of the preprocessing.
    if (Object.hasOwn(s, "recipe") !== saved.requires.includes("recipe")) {
      status.textContent = `${file.name} was not opened: ${Object.hasOwn(s, "recipe") ? 'it holds the steps of a recipe but does not list "recipe" among the features it needs' : "it needs the steps of a recipe and does not hold them"}; nothing changed.`;
      return;
    }
    if (Object.hasOwn(s, "recipe")) {
      try {
        // (With the batches it will have here: those of the file, else the study's own, as below.)
        const groups = Boolean(fileBatches) || (info().batches?.byId ? Boolean(info().batches.read.labels) : Boolean(study.cal.groups));
        recipe = recipeReader.read(s.recipe, { groups });
        if (recipe.kind !== s.model) throw new Error("its model is not that of its steps");
      } catch (error) {
        status.textContent = `${file.name} was not opened: the steps of its recipe cannot be used here: ${error?.message ?? error}${/[.!?]$/.test(error?.message ?? "") ? "" : "."} Nothing changed.`;
        return;
      }
      delete rules.preprocess;
      rules.model = (v) => v === recipe.kind;
      rules.lv = isInteger(1, recipeCounts(recipe));
    }
    const unreadable = ["preprocess", "model"].filter((key) => Object.hasOwn(s, key) && rules[key] && !rules[key](s[key]));
    if (isClassifier(s.model) && !classesUsable(s.classes)) unreadable.push("classes");
    if (unreadable.length) {
      status.textContent = `${file.name} was not opened: this page cannot read its ${unreadable.join(" and ")} (${unreadable.map((key) => JSON.stringify(String(s[key])).slice(0, 80)).join(", ")}); nothing changed.`;
      return;
    }
  }
  const ignored = [];
  const previous = structuredClone(state);
  state.recipe = recipe;
  // A file without a model (every file before the model choice) is PLS.
  if (!Object.hasOwn(s, "model")) state.model = "pls";
  for (const [key, ok] of Object.entries(rules)) {
    if (!Object.hasOwn(s, key)) continue;
    if (ok(s[key])) state[key] = key === "preprocess" ? canonicalPreprocess(s[key]) : key === "classes" ? canonicalClasses(s[key]) : s[key];
    else ignored.push(key);
  }
  // PLS-DA needs its classes: without usable ones the model is not PLS-DA (and is named as ignored).
  if (state.model === "plsda" && (!Object.hasOwn(s, "classes") || !classesUsable(s.classes))) {
    if (!ignored.includes("classes")) ignored.push("classes");
    ignored.push("model");
    state.model = hasResponse() ? "pls" : previous.model;
  }
  // Batches: the file's, or (a file from before the page checked them) the study's own with the file's design by row.
  let undoBatches = null;
  let batchNote = "";
  const hadBatches = Boolean(info().batches);
  const beforeOpening = beforeBatches;
  if (fileBatches) {
    const read = info().batches?.byId ? info().batches.read.labels : labelMap(splitBase().dataset);
    const agrees = (labels) => Boolean(labels) && JSON.stringify([...batchCodes(studyDataset.ids.map((id) => labels.get(id))).codes]) === JSON.stringify([...batchCodes(studyDataset.ids.map((id) => fileBatches.labels.get(id))).codes]);
    if (agrees(read)) undoBatches = info().batches?.byId ? setBatches(null) : null;
    else {
      undoBatches = setBatches(fileBatches);
      if (read) batchNote = `Its batches are not those of the column "${info().batches.read.batches.name}" in the file opened here; the saved ones are used.`;
    }
    Object.assign(state, { batchSource: fileBatches.set ? "column" : "none", batchWhole: fileBatches.whole, batchUnit: fileBatches.unit, batchReason: null, batchUnitOf: null });
  } else {
    if (info().batches?.byId) undoBatches = setBatches(null);
    Object.assign(state, BATCH_DEFAULTS, { batchWhole: false, batchUnit: "row" });
  }
  // A file without batches of its own gets them, or loses them, with this analysis: the design by row that comes back later.
  if (hadBatches !== Boolean(info().batches)) beforeBatches = hadBatches ? (beforeBatches?.outer ?? null) : { design: { cvMethod: previous.cvMethod, folds: previous.folds, seed: previous.seed }, replaced: [], outer: beforeBatches };
  // Curation: the file's exclusions become those on screen (a file without
  // any, such as one of version 1, had none). The starting point is the
  // replay of this browser's own entries together with the file's entries
  // that verify as this browser's own; each difference from it is logged
  // below as this browser's decision, made by opening the file, so that the
  // replay afterwards is exactly the file's state. A sample excluded in both
  // keeps this browser's reason.
  const base = replayCuration(mergeCurationLogs(state.curationLog, importedCuration.added.filter(isOwn)));
  const excludedBefore = excludedIdsOf(base.excluded);
  const rangesBefore = base.excludedRanges.map((r) => r.slice());
  const unknown = [];
  if (Object.hasOwn(s, "excluded") && !Array.isArray(s.excluded)) ignored.push("excluded");
  state.excluded = cleanExcluded(s.excluded, unknown).map((entry) => exclusionOf(entry.id, base.excluded) ?? entry);
  if (unknown.length) ignored.push(`excluded (${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? ", …" : ""})`);
  if (Object.hasOwn(s, "excludedRanges") && !Array.isArray(s.excludedRanges)) ignored.push("excludedRanges");
  const [axisLo, axisHi] = extent([study.axis]);
  const offAxis = [];
  state.excludedRanges = cleanRanges(s.excludedRanges).filter((r) => (r[1] >= axisLo && r[0] <= axisHi) || !offAxis.push(r));
  if (offAxis.length) ignored.push(`excludedRanges (${offAxis.slice(0, 3).map(([a, c]) => `${a}–${c}`).join(", ")}: outside the spectra)`);
  const excludedAfter = excludedIdsOf(state.excluded);
  // What the file's changes lead to: kept now, as a decision made during its fit changes the state (the press the file waited for can make one).
  const targetIds = excludedAfter;
  const targetRanges = state.excludedRanges.map((r) => r.slice());
  const targetEntries = state.excluded.slice();
  // The reason belongs to the design just set. (A file with batches whose design splits some and gives no reason is refused by the fit.)
  // (Saved again with the page's own reason, an older design still has the unit it came with, if that is its unit.)
  if (fileBatches?.reason) {
    if (fileBatches.unit === "row" && !typedReason(fileBatches.reason)) useOlderUnit();
    useReason(fileBatches.reason);
  }
  else if (info().batches && !fileBatches) useOlderReason(OLDER_FILE);

  // Blind state. While the test set is hidden here, opening a file keeps it
  // hidden: only Lock shows results. Otherwise a file can switch blind mode on
  // (and start the log); a file whose results were shown is logged as such.
  // The file's log entries are stored (and enter this page's logs) only
  // together with the changes the file makes, once it has been fitted.
  const wasHidden = testHidden();
  // The file's blind state is a blind change of this page: owed to the record (and dropped if the file is refused).
  let fileBlind = null;
  const openedBefore = { holding, openedKey, keptCount };
  const owedBefore = owedBlind.get(info().key)?.at(-1);
  keptCount = s.lvKept === true && Number.isInteger(s.lv) && s.lv === state.lv ? s.lv : null;
  if (!wasHidden && b.blind === true) {
    const shows = b.revealed === true;
    // A lock made here is taken back only by hand: the test results of the file's model are held back, unless they were seen here.
    const holds = !shows && lockedHere();
    if (!holds || !state.blind) {
      state.blind = true;
      state.revealed = shows || holds;
      fileBlind = oweBlind(info().key);
    }
    state.audit = true;
    if (holds) holding = true;
  }
  if (state.blind) state.audit = true;
  state.audit = state.audit || Boolean(b.audit) || ownExposures().length > 0;

  const pickSet = typeof saved.selected === "string" ? ["cal", "test"].find((set) => study[set].ids.includes(saved.selected)) : undefined;
  const pick = pickSet ? { set: pickSet, index: study[pickSet].ids.indexOf(saved.selected) } : null;
  state.selected = pick && !(pick.set === "test" && testHidden()) ? pick : null;
  if (saved.selected != null && !state.selected) ignored.push("selected");
  if (typeof saved.script === "string" && saved.script.length <= 200000) setScript(saved.script);
  else if (saved.script != null) ignored.push("script");

  // Blind bookkeeping first: it must hold even if the fit is overtaken.
  // Nothing is stored until the file is fitted and its changes are stored
  // together (commitLogs): a file refused on the way changes nothing in storage.
  if (testHidden()) concealOutputs();
  holdWrites = true;
  updateBlind();
  const showsTest = state.showTest;
  const fitting = setWindow(state.from, state.to);
  exposureReasons.set(revision, "shown by opening a saved analysis");
  // Other tabs' changes wait until the file's changes are stored (or it is refused).
  let fitted;
  try {
    // (A recipe has a Stop: it also ends the fit of settings changed meanwhile, and then all of the file goes back.)
    fitted = await (recipe ? outcomeOf(fitting) : fitting);
  } catch (error) {
    holdWrites = false;
    throw error;
  }
  /** Back to what was on screen; the blind-mode entries of what was shown meanwhile stay. */
  const revert = async () => {
    holdWrites = false;
    if (fileBlind) dropOwedBlind(info().key, fileBlind);
    ({ holding, openedKey, keptCount } = openedBefore);
    const shown = state.exposures.filter((entry) => isOwn(entry));
    const log = state.curationLog;
    // What the person chose meanwhile (the press that this file waited for, for one) stands: test results they hid stay hidden.
    const chosen = owedBlind.get(info().key)?.at(-1);
    if (chosen && chosen !== owedBefore) {
      Object.assign(previous, chosen.target, { audit: true });
      if (isHiddenState(chosen.target) && previous.selected?.set === "test") previous.selected = null;
    }
    if (state.showTest !== showsTest) previous.showTest = state.showTest;
    // The batches as they were, in the study, the split in use and the worker.
    undoBatches?.();
    beforeBatches = beforeOpening;
    showBatchRefusal(null);
    Object.assign(state, previous);
    // What was shown meanwhile is a true record of this browser: kept, and stored if it can be.
    state.exposures = mergeLogs(previous.exposures, shown);
    // The exclusions follow the log (with what other tabs decided meanwhile), never a saved list.
    state.curationLog = log;
    followLog("going back after a refused file");
    saveLogs();
    if (storageChangedWhileOpening) {
      storageChangedWhileOpening = false;
      followStorage();
    }
    await setWindow(state.from, state.to);
    updateBlind();
    updateCuration();
  };
  if (!fitted) {
    // The saved settings could not be fitted: go back to what was on screen
    // (saying why when a band or peak normalisation lies outside the window).
    const outside = recipe ? fitError : preprocessAxisProblem(state.preprocess, windowContext().axis, info().axisUnit ?? "");
    const leaked = batchRefusal;
    await revert();
    // Read with another of its columns as the batches: say so, not only what follows from it.
    const [theirs, ours] = [saved.batches?.readOptions?.group, info().readOptions?.group];
    if (leaked && theirs !== undefined && theirs !== ours) {
      status.textContent = `${file.name} was not opened: it was made with the batches in the column "${theirs}", and ${info().name} is open here with those in ${ours === undefined ? "another column" : `"${ours}"`}, which its cross-validation splits. Open the spectra again and choose "${theirs}", then open this file. Nothing was changed.`;
      return;
    }
    if (leaked) {
      status.textContent = `${file.name} was not opened: its cross-validation puts ${leakedCount(leaked)} in both training and test, and it gives no reason. Nothing was changed.`;
      return;
    }
    status.textContent = `${file.name}: its settings could not be fitted${outside ? ` (${outside.replace(/\.$/, "")})` : ""}, so nothing was changed.`;
    return;
  }
  // The changes this file makes to the curation, one log entry each (and
  // in the blind-mode log once test results have been seen), stored all
  // together with the file's own log entries, or the file is not opened.
  // They are worked out in this study's lock from the latest stored log (a
  // decision another tab made during the fit is part of the starting
  // point), so the replay afterwards is exactly the file's state.
  let changes = [];
  let decidedBefore = decidedHere;
  const build = () => {
    decidedBefore = decidedHere;
    const fresh = readRecord(info().key, { fresh: true });
    if (fresh) holdRecord(combine(fresh, heldRecord()));
    // What another tab took from the same file since is in the log now: not added twice.
    const unknownTo = (log) => ((held) => (entry) => !held.has(contentOf(entry)))(new Set(log.map(contentOf)));
    importedCuration.added = importedCuration.added.filter(unknownTo(state.curationLog));
    importedExposures.added = importedExposures.added.filter(unknownTo(state.exposures));
    const staged = curationTo({ ids: targetIds, ranges: targetRanges, entries: targetEntries }, { by: `by opening ${fileName}`, file: fileName }, importedCuration.added.filter(isOwn));
    // A change needs this browser's signature, so a stored secret.
    if (!staged) return null;
    changes = staged.changes;
    return {
      curation: [...importedCuration.added, ...staged.curation],
      exposures: [...importedExposures.added, ...staged.exposures],
      audit: state.audit || Boolean(readStore()?.audit) || staged.exposures.length > 0,
    };
  };
  // One write: the blind state the file sets, its log entries, its changes,
  // and what was shown meanwhile; or the file is not opened.
  let committed;
  const drawn = { revision, key: settingsKey() }; // (settings can be changed while they wait for that lock)
  try {
    committed = await commitLogs(build);
    await released(); // (with the lock given back)
  } catch (error) {
    holdWrites = false;
    throw error;
  }
  if (!committed) {
    refusedForSpace = true;
    showStorageWarning();
    await revert();
    status.textContent = `${file.name} was not opened: this browser's storage is full or unavailable, so the changes it makes to the curation and its log entries could not be stored (see the warning above); nothing changed.`;
    return;
  }
  // The exclusions now follow the log, the model too (refitted if another
  // tab's change made the log differ from what was fitted), and a change
  // another tab stored meanwhile is followed.
  holdWrites = false;
  const superseded = fitted === "superseded" ? "it was fitted" : changedSince(drawn) ? "its changes were stored" : null;
  followLog("opening a saved analysis");
  if (changes.length) $("curation-status").textContent = ""; // (what it said of a decision from before can be undone now)
  modelFollowsLog();
  if (storageChangedWhileOpening) {
    storageChangedWhileOpening = false;
    followStorage();
  }
  updateBlind();
  updateCuration();
  showRecipeText();
  const changed = changes.length
    ? `Opening it changed the curation, as logged: ${changes.length > 6 ? `${changes.slice(0, 6).join(", ")} and ${changes.length - 6} more` : changes.join(", ")}.`
    : "";
  const conflicts = [...importedCuration.added, ...importedExposures.added].filter((entry) => entry.conflict).length;
  const logNote = conflicts
    ? ` ${conflicts} entr${conflicts > 1 ? "ies" : "y"} of its logs differ from this browser's entries of the same time; this browser's are kept, the file's are added beside them and marked.`
    : "";
  if (superseded) {
    status.textContent = `Opened ${file.name}, but the settings were changed before ${superseded}; nothing was compared. ${changed}${logNote}`.trim();
    return;
  }
  if (testHidden()) concealOutputs();
  saveExposures();
  updateBlind();

  // Same numbers? Compare every saved prediction with the recomputed one.
  const lv = result.pls.numComponents;
  const r = saved.results && typeof saved.results === "object" ? saved.results : {};
  const savedClassifier = isClassifier(s.model);
  let worst = 0;
  let compared = 0;
  let mismatchedShape = false;
  const compare = (savedValues, now) => {
    if (savedValues === undefined) return;
    // A prediction that does not exist (an excluded spectrum the
    // preprocessing cannot take) is saved as null and matches NaN.
    const matches = (v, i) => (v === null ? Number.isNaN(now[i]) : Number.isFinite(v) && Number.isFinite(now[i]));
    if (!Array.isArray(savedValues) || savedValues.length !== now.length || !savedValues.every(matches)) {
      mismatchedShape = true;
      return;
    }
    for (let i = 0; i < now.length; i++) if (savedValues[i] !== null) worst = Math.max(worst, Math.abs(savedValues[i] - now[i]));
    compared += now.length;
  };
  // PLS-DA: the class of every saved prediction, compared as labels.
  let classDiffer = 0;
  if (classMode() && savedClassifier) {
    const labels = classView.compareSaved(r);
    compared = labels.compared;
    classDiffer = labels.differ;
    mismatchedShape = labels.shape;
  } else if (classMode() !== savedClassifier) {
    mismatchedShape = true;
  } else {
    compare(r.outOfFoldPredictions, includedValues(result.cv.outOfFold[lv - 1]));
    compare(r.excludedPredictions, excludedValues(result.pls.excludedPredicted[lv - 1]));
    compare(r.testPredictions, result.pls.predicted[lv - 1]);
  }
  // With batches the folds are compared too, as a partition (fold numbers mean nothing).
  const partition = (ids) => [...batchCodes(ids).codes].join();
  const foldsDiffer = Boolean(info().batches) && Array.isArray(r.foldIds) && partition(r.foldIds) !== partition(includedValues(result.cv.foldIds));
  const savedLv = Number.isInteger(s.numComponents) ? s.numComponents : null;
  const notes = [];
  if (ignored.length) notes.push(`Ignored as invalid: ${ignored.join(", ")}.`);
  if (wasHidden && testHidden() && (b.blind === false || b.revealed === true)) notes.push("The test set stays blind here; use Lock to see test results.");
  const builds = typeof saved.app?.build === "string" && buildId && saved.app.build !== buildId ? `Saved with build ${saved.app.build}; this is ${buildId}.` : "";
  if (builds) notes.push(builds);
  if (excludedAfter.length) notes.push(`Excluded from calibration, as saved: ${idList(excludedAfter)}.`);
  if (state.excludedRanges.length) notes.push(`Variables excluded: ${rangesText(state.excludedRanges, axisLo, axisHi)}.`);
  if (changed) notes.push(changed);
  if (logNote) notes.push(logNote.trim());
  if (batchNote) notes.push(batchNote);
  if (info().batches && displayed().batch?.leaked?.of > 1) notes.push(`Its cross-validation splits batches across folds (${displayed().batch.reason}); change the design under Cross-validation to keep them whole.`);
  // The curation was changed (by another tab, or by a decision here that waited for the log) after the file's changes were worked out: the page follows the log.
  if (curationKey(state.excluded, state.excludedRanges) !== curationKey(targetEntries, targetRanges)) {
    notes.push(`${decidedHere === decidedBefore ? "Another tab of this browser changed the exclusions since" : "The exclusions were changed since"}; the page follows its log (now ${state.excluded.length ? idList(excludedIdsOf(state.excluded)) : "none"} excluded) and fits the model again.`);
  }
  let verdict;
  if (savedLv !== null && savedLv !== lv) verdict = `the saved model had ${short(savedLv)}, this one has ${short(lv)}`;
  else if (mismatchedShape) verdict = "the saved predictions do not fit this model";
  else if (foldsDiffer) verdict = "its cross-validation folds are not those of its settings here";
  else if (Array.isArray(r.excludedIds) && r.excludedIds.join("\n") !== excludedAfter.join("\n")) verdict = "its results were saved with other exclusions";
  else if (!compared) verdict = "it holds no predictions to compare";
  else if (classMode()) verdict = classDiffer ? `${classDiffer} of the ${compared} saved class predictions differ` : `all ${compared} saved class predictions match`;
  else if (worst <= 1e-9) verdict = `all ${compared} saved predictions match, largest difference ${withUnit(worst.toExponential(1))}`;
  else verdict = `the predictions differ from the saved ones by up to ${withUnit(worst.toExponential(1))}`;
  status.textContent = [`Opened ${file.name}: ${verdict}.`, ...notes].join(" ");
}

// ---------------------------------------------------------------- recipes (recipe-card.js)
//
// A recipe is a method: it may come from other spectra. Reading one, what
// the controls can show of it, and the card that says what to know about it
// are in recipe-card.js, loaded when the first recipe is opened. Here is
// what the card does through the page: many settings as one change.

/** The settings that make a model, for a change that is taken back whole. */
const MODEL_SETTINGS = ["preprocess", "recipe", "model", "classes", "from", "to", "cvMethod", "folds", "seed", "lv", ...BATCH_SETTINGS];
const modelSettings = (from = state) => Object.fromEntries(MODEL_SETTINGS.map((key) => [key, key === "recipe" ? from.recipe : structuredClone(from[key])])); // (a recipe is never changed)
/** All that a model on this page follows from, as text: equal for the same settings, exclusions, rows and batches. */
const settingsKey = () => JSON.stringify([info().key, { ...modelSettings(), recipe: state.recipe?.digest ?? null }, curationKey(state.excluded, state.excludedRanges), study.cal.groups ? batchDigest(study.cal.groups) : null]);

/**
 * Did the settings of the model on screen change after `asked` ({ revision, key: settingsKey() }, once it was drawn)? Not when they
 * were changed back: that model, or the same one fitted again, is on screen (while another still is, they count as changed).
 */
const changedSince = (asked) => revision !== asked.revision && !(settingsKey() === asked.key && [asked.revision, revision].includes(result?.request.revision));

// What the result of the fit under way must be to be drawn: { revision, problem(result): why it is not, or "" }; null: anything.
let expected = null;

/**
 * Several settings and exclusions as one change: fitted, stored and on
 * screen, or nothing changed. `settings`: fields of MODEL_SETTINGS;
 * `reason`: why the design may split batches; `kept`: the count came from
 * the log; `excluded` (null: as they are) and `excludedRanges`; `log`: the
 * words for their entries (curationTo); `components`: the model must have as
 * many; `holds`: test results of a model not seen here stay hidden until a
 * lock; `shown`: the model a study opened with, if it is that one again.
 * Resolves { ok: true, changes, superseded, undo } or { ok: false, why };
 * `superseded`: the settings were changed before it was "fitted", or before
 * its exclusions were "logged" (null: they are those asked for).
 */
async function changeTogether({ settings, reason = null, kept = null, excluded = null, excludedRanges, log, components: count = null, holds = false, shown = openedKey }) {
  const before = { settings: modelSettings(), excluded: state.excluded, excludedRanges: state.excludedRanges, selected: state.selected, pcX: state.pcX, pcY: state.pcY, holding, openedKey, keptCount, wasShown: Boolean(result) && !testHidden() };
  if (excluded) excluded = cleanExcluded(excluded);
  reason = reason && cleanReason(reason);
  const ids = excluded && excludedIdsOf(excluded);
  Object.assign(state, settings, { excludedRanges }, excluded ? { excluded } : {});
  if (reason) {
    if (state.batchUnit === "row" && !typedReason(reason)) useOlderUnit();
    useReason(reason);
  }
  keptCount = kept;
  openedKey = shown;
  // A model that no one asked to see: hidden after a lock too, unless its test results were seen here.
  holding = holds && state.blind && state.revealed;
  // Other tabs' changes wait until this one is stored, or taken back.
  holdWrites = true;
  let fitted = false;
  try {
    const fitting = setWindow(state.from, state.to);
    expected = {
      revision,
      problem: ({ pls }) => (count !== null && pls.numComponents !== count ? `it needs ${components(count, pls.model)}, and these rows allow ${pls.maxComponents}.` : ""),
    };
    // (Settings changed meanwhile are fitted in its place: when that fit fails or is stopped, all of it goes back too.)
    fitted = await outcomeOf(fitting);
    if (expected.stopped) [fitted, fitError] = [false, expected.stopped];
  } catch (error) {
    fitError = error.message;
  }
  expected = null;
  const done = () => {
    holdWrites = false;
    if (storageChangedWhileOpening) {
      storageChangedWhileOpening = false;
      followStorage();
    }
  };
  /** Everything as it was. What was shown meanwhile stays in the log, and so does what the person changed of the blind mode. */
  const goBack = async () => {
    const { settings: was, selected, pcX, pcY } = before;
    Object.assign(state, was, { pcX, pcY, selected: selected?.set === "test" && state.blind && !state.revealed ? null : selected });
    ({ holding, openedKey, keptCount } = before);
    showBatchRefusal(null);
    followLog("going back after a refused recipe");
    done();
    saveLogs();
    await setWindow(state.from, state.to);
    updateBlind();
    updateCuration();
  };
  if (!fitted) {
    const why = batchRefusal ? `its cross-validation puts ${leakedCount(batchRefusal)} in both training and test, and it gives no reason.` : fitError || "its settings cannot be fitted here.";
    await goBack();
    return { ok: false, why };
  }
  // The exclusions, in this study's lock and from the latest stored log (another tab may have decided meanwhile).
  const drawn = { revision, key: settingsKey() }; // (settings can be changed while they wait for that lock)
  let changes = [];
  const build = () => {
    const fresh = readRecord(info().key, { fresh: true });
    if (fresh) holdRecord(combine(fresh, heldRecord()));
    const staged = curationTo({ ids, ranges: excludedRanges, entries: excluded ?? [] }, log);
    if (!staged) return null;
    changes = staged.changes;
    return { curation: staged.curation, exposures: staged.exposures, audit: state.audit || Boolean(readStore()?.audit) || staged.exposures.length > 0 };
  };
  const logged = replayCuration(state.curationLog);
  if (curationKey(ids ? excluded : logged.excluded, excludedRanges) !== curationKey(logged.excluded, logged.excludedRanges)) {
    let committed = false;
    try {
      committed = await commitLogs(build);
    } catch (error) {
      console.error(error);
    }
    await released();
    if (!committed) {
      refusedForSpace = true;
      showStorageWarning();
      await goBack();
      return { ok: false, why: "this browser's storage is full or unavailable, so the exclusions it changes could not be logged (see the warning above)." };
    }
  }
  const superseded = fitted === "superseded" ? "fitted" : changedSince(drawn) ? "logged" : null;
  followLog("opening a recipe");
  if (changes.length) $("curation-status").textContent = ""; // (as when a saved analysis is opened)
  done();
  modelFollowsLog();
  updateBlind();
  updateCuration();
  if (changes.length) showRecipeText();
  saveExposures();
  // Back to the settings from before. Test results that were hidden then stay hidden, also when a model was locked since.
  const undo = {
    settings: before.settings, kept: before.keptCount, excluded: ids && before.excluded, excludedRanges: before.excludedRanges,
    holds: before.holding || !before.wasShown, shown: before.openedKey,
  };
  return { ok: true, changes, superseded, undo };
}

/** Stop the fit under way: the settings that asked for it are taken back by whoever asked (changeTogether). */
function stopFit() {
  if (!expected) return;
  const problem = "its fit was stopped.";
  Object.assign(expected, { stopped: problem, problem: () => problem });
  if (engine.worker && engine.waiting.size) stopWorker(Stopped, problem);
}

const LONG_FIT_MS = 1000;
let stopTimer = null;
/** The fit `mine` uses a recipe, which can take long: a Stop for it, once it has. (While a recipe is opened, its card has one.) */
function offerStop(mine) {
  clearTimeout(stopTimer);
  if (openingRecipe) return;
  const still = () => mine === revision && computing;
  const stop = () => (expected ? stopFit() : engine.waiting.size && stopWorker(Stopped, "its fit was stopped."));
  stopTimer = setTimeout(() => {
    // (A worker that is still starting has nothing to stop yet.)
    if (!engine.worker) return void (still() && (engine.starting || engine.restarting) && offerStop(mine));
    loadRecipeViews().then((views) => still() && engine.worker && views.offerStop(stop), () => {});
  }, LONG_FIT_MS);
}

let recipeCard = null;
let recipeCardLoading = null;
function loadRecipeCard() {
  if (recipeCard) return Promise.resolve(recipeCard);
  recipeCardLoading ??= import("./recipe-card.js")
    .then(({ attachRecipeCard }) => (recipeCard = attachRecipeCard(recipeHost())))
    .finally(() => (recipeCardLoading = null));
  return recipeCardLoading;
}
const recipePartMissing = (error) => `the part of the page that reads recipes could not load (${error?.message ?? error}). Reload the page while online.`;
let openingRecipe = false;
const openRecipe = (file) =>
  openInTurn(file, async () => {
    const status = $("file-status");
    if (outdated) {
      status.textContent = `${file.name} was not opened: ${OUTDATED}`;
      return;
    }
    let card;
    try {
      card = await loadRecipeCard();
    } catch (error) {
      status.textContent = `${file.name} was not opened: ${recipePartMissing(error)}`;
      return;
    }
    openingRecipe = true;
    try {
      await card.open(file);
    } finally {
      openingRecipe = false;
    }
  });

/** Leave the recipe whose steps the controls cannot show: the preprocessing they had comes back, with its model and number of components. `seen`: the recipe that the button pressed was drawn for (stepsKey). */
function useControls(seen) {
  // (A file that waited for this press has taken the place of that recipe: its own is not the one the person left.)
  if (!state.recipe || stepsKey(state.recipe) !== seen) return;
  const { name, kind } = state.recipe;
  state.recipe = null;
  if (Number.isInteger(state.lv)) state.lv = Math.min(state.lv, MAX_COMPONENTS);
  // (The controls do not have the other models of recipes: PLS or PLS-DA, with the number of components of its own rule.)
  if (isRecipeModel(kind)) Object.assign(state, { model: isClassifier(kind) ? "plsda" : "pls", lv: "auto" });
  keptCount = null;
  $("file-status").textContent = `The recipe ${name} is no longer in use: the preprocessing is the one of the controls, ${chainOf(state).text}, with ${isRecipeModel(kind) ? `${MODEL_NAMES[state.model]}, which chooses its number of latent variables` : components(state.lv, state.model)}.`;
  return compute().then(() => focusLater($("pre-spikes")));
}

/** What follows from the settings alone, before their result comes or without one: the steps of a recipe or the controls, never those that are not in use. */
function showRecipeInUse() {
  if (!result) return syncControls();
  showPreprocessing(state.preprocess, state.model, windowContext());
  showRecipeSteps();
  syncClassControls();
  if (isRecipeModel(state.recipe?.kind)) noCount();
}

/** All that is drawn of a recipe's steps, as text. */
const stepsKey = (recipe) => (recipe ? `${recipe.digest}|${recipe.model.components}|${recipe.name}|${recipe.why}` : "");
let stepsDrawn = ""; // the recipe whose steps are drawn
/** The steps of the recipe in use, in the place of the preprocessing controls, which cannot show them. */
function showRecipeSteps() {
  const { recipe } = state;
  const box = $("recipe-steps");
  $("prep-card").classList.toggle("by-recipe", Boolean(recipe));
  $("prep-card").setAttribute("aria-describedby", recipe ? "recipe-steps-title" : "prep-summary");
  box.hidden = !recipe;
  $("model").disabled = Boolean(recipe);
  const key = stepsKey(recipe);
  if (key === stepsDrawn) return;
  stepsDrawn = key;
  if (!recipe) return box.replaceChildren();
  const line = (tag, props) => Object.assign(document.createElement(tag), props);
  const list = line("ol", {});
  list.append(...recipe.words.map((text) => line("li", { textContent: text })));
  const leave = line("button", { type: "button", id: "recipe-leave", textContent: "Use the controls instead" });
  leave.addEventListener("click", () => useControls(key));
  box.replaceChildren(
    line("h3", { id: "recipe-steps-title", textContent: `Recipe from ${recipe.name}` }),
    line("p", { className: "hint", textContent: recipe.why ? `These steps cannot be changed here. ${recipe.why}` : "These steps cannot be changed here." }),
    list,
    ...(recipe.stored ? [line("p", { className: "hint", textContent: recipe.stored })] : []),
    leave,
  );
}

/** What the recipe card (recipe-card.js) reads from and does through the page. */
function recipeHost() {
  return {
    $,
    pw,
    released,
    clipped,
    listed,
    plural,
    /** The study on screen, as a recipe is compared with it. */
    here: () => ({
      name: info().name, digest: info().digest, noun: info().noun, nouns: info().nouns,
      axis: study.axis, axisUnit: info().axisUnit ?? "", window: [state.from, state.to],
      response: hasResponse() ? { name: info().responseName ?? "", unit: U() ?? "" } : null,
      classes: study.cal.classes ? { name: info().className ?? "class", labels: [...new Set(study.cal.classes)].sort(compareClasses) } : null,
      calibration: study.cal.ids, test: study.test.ids, excluded: state.excluded, testIds: info().split?.testIds ?? null,
      // Batches a design can hold out whole; and whether the person set them aside.
      batches: ["batches", "none"].includes(batchSituation()?.kind) && batchSituation().count > 1,
      batchesOff: batchSituation()?.kind === "none",
      unit: state.batchUnit,
      groups: Boolean(study.cal.groups),
    }),
    limits: { components: MAX_COMPONENTS, folds: MAX_FOLDS, columns: MIN_WINDOW_COLUMNS, ranges: 100, methods: CV_LABELS },
    digest: recipeDigest,
    /** The pipeline of these controls, as the page's own recipes describe it. */
    describe: ({ token, ranges, model, components: count }) => pw.pipeline(...apiSteps(token, ranges).map((s) => s.step()), apiModel(model, count).step()).describe(),
    axisRange,
    /** A file's name as the logs keep it. */
    nameOf: (file) => cleanReason(file.name) || "a file without a name",
    settingsKey,
    /** The model on screen: its words and folds. */
    warnings: () => result?.notes ?? [],
    recipe: () => state.recipe,
    model: () => result && { text: modelText(), design: designWords(), foldIds: includedValues(result.cv.foldIds), folds: result.cv.numFolds, whole: Boolean(displayed().batch?.whole), hidden: hasTest() && heldBack() },
    batchDesign: (method) => BATCH_CV_LABELS[method],
    unitWords: (unit) => UNIT_LABELS[unit],
    change: changeTogether,
    stop: stopFit,
    canStop: () => Boolean(engine.worker),
    inTurn: openInTurn,
    splitOf: (value) => cleanSplit(value),
    splitWords,
    offerSplit: (split, name) => {
      offeredSplits.add(splitDigest(split.testIds));
      offerFileSplit(split, name);
      focusLater($("split-title")); // (the card opens above this one)
    },
    focusLater,
  };
}

// ---------------------------------------------------------------- exports
//
// Every export is made on this device and offered as a download through a
// Blob URL: nothing is uploaded. The first line is the header (stable column
// names, listed in the README), numbers are written at full precision (the
// shortest text that reads back as the same double), a value that does not
// exist is an empty cell, flags are 1 or 0 (empty when what they judge does
// not exist), and text that a spreadsheet would take for a formula starts
// with an apostrophe (csvCell). The settings are in the file name.

/** A number for a CSV cell: shortest round-trip text, empty when not finite. */
const num = (value) => (Number.isFinite(value) ? String(value) : "");
const flag = (on) => (on ? "1" : "0");
/** 1 beyond the limit, 0 within it, empty when the value or the limit does not exist. */
const beyondFlag = (value, limit) => (Number.isFinite(value) && Number.isFinite(limit) ? flag(value > limit) : "");
/** "_pct_plato" for % Plato: the unit as a header suffix (beer's headers as they always were). */
const unitTag = () => (U() ? `_${slug(U().replace(/%/g, "pct ")).replace(/-/g, "_")}` : "");
/** The axis column's header: "wavelength_nm" for beer, the axis name and unit otherwise. */
const axisHeader = () => [info().axisName, info().axisUnit].filter(Boolean).map((part) => slug(part.replace(/\^/g, "")).replace(/-/g, "_")).join("_") || "axis";
const csvText = (header, rows) => [header.join(","), ...rows.map((cells) => cells.join(","))].join("\n") + "\n";

/** Every calibration and test row: [set, index], calibration first, in study order. */
const allRows = () => [...Array.from({ length: result.n }, (_, i) => ["cal", i]), ...Array.from({ length: result.nTest }, (_, i) => ["test", i])];

/** The outlier statistics of one row against the limit that applies to it (as the panel draws them). */
function outlierRow(set, index) {
  const o = result.outliers;
  const own = set === "cal" && !isExcluded(set, index); // a row of the model
  const t2 = set === "cal" ? o.t2[index] : o.t2Test[index];
  const q = set === "cal" ? o.q[index] : o.qTest[index];
  const dmodx = set === "cal" ? o.dmodx[index] : o.dmodxTest[index];
  const t2Limit = own ? o.limits.t2Calibration : o.limits.t2;
  return { cohort: own ? "calibration" : "new", t2, t2Limit, q, qLimit: o.limits.q, dmodx, dmodxLimit: o.limits.dmodx, t2Beyond: t2 > t2Limit, qBeyond: q > o.limits.q };
}

/** Every prediction on screen, one row per sample, at full precision. */
function predictionsCsv() {
  if (classMode()) return classView.predictionsCsv();
  const lv = result.pls.numComponents;
  const { predicted, residual, share } = testShares();
  const oof = result.cv.outOfFold[lv - 1];
  const out = result.pls.excludedPredicted[lv - 1];
  const hidden = testHidden();
  const tag = unitTag();
  // Beer keeps the first nine columns it always had (measured_pct_plato, ...).
  const header = [
    "id", "role", "source_row", "fold", `measured${tag}`, `predicted${tag}`, "prediction", `residual${tag}`, "share_of_test_sse",
    "excluded", "exclusion_reason", "t2", "t2_limit", "t2_beyond", "q", "q_limit", "q_beyond",
  ];
  const rows = allRows().map(([set, i]) => {
    const o = outlierRow(set, i);
    const stats = [num(o.t2), num(o.t2Limit), beyondFlag(o.t2, o.t2Limit), num(o.q), num(o.qLimit), beyondFlag(o.q, o.qLimit)];
    if (set === "test") {
      return [csvCell(idOf("test", i)), "test", i + 1, "", hidden ? "" : num(result.yTest[i]), num(predicted[i]), "external", hidden ? "" : num(residual[i]), hidden ? "" : num(share[i]), "0", "", ...stats];
    }
    if (isExcluded("cal", i)) {
      const reason = exclusionOf(idOf("cal", i), displayed().excluded ?? [])?.reason ?? "";
      return [csvCell(idOf("cal", i)), "calibration", i + 1, "", num(result.y[i]), num(out[i]), Number.isFinite(out[i]) ? "new sample" : "not predicted", num(out[i] - result.y[i]), "", "1", csvCell(reason), ...stats];
    }
    return [csvCell(idOf("cal", i)), "calibration", i + 1, result.cv.foldIds[i] + 1, num(result.y[i]), num(oof[i]), "cross-validation", num(oof[i] - result.y[i]), "", "0", "", ...stats];
  });
  return csvText(...withBatches(header, rows));
}

/** The outlier panel as a table: T², Q and DModX of every row, with its limits and ratios. */
function outliersCsv() {
  const header = ["id", "role", "excluded", "cohort", "t2", "t2_limit", "t2_ratio", "q", "q_limit", "q_ratio", "dmodx", "dmodx_limit", "dmodx_ratio", "beyond_limit"];
  const rows = allRows().map(([set, i]) => {
    const o = outlierRow(set, i);
    return [
      csvCell(idOf(set, i)), set === "cal" ? "calibration" : "test", flag(isExcluded(set, i)), o.cohort,
      num(o.t2), num(o.t2Limit), num(o.t2 / o.t2Limit), num(o.q), num(o.qLimit), num(o.q / o.qLimit), num(o.dmodx), num(o.dmodxLimit), num(o.dmodx / o.dmodxLimit),
      // Beyond either limit; empty when neither statistic can be judged.
      [beyondFlag(o.t2, o.t2Limit), beyondFlag(o.q, o.qLimit)].includes("1") ? "1" : [beyondFlag(o.t2, o.t2Limit), beyondFlag(o.q, o.qLimit)].includes("0") ? "0" : "",
    ];
  });
  return csvText(...withBatches(header, rows));
}

/** Column of the study's spectra (1-based) of each model variable. */
const sourceColumns = () => {
  const first = nearestIndex(study.axis, displayed().from);
  return Array.from({ length: result.p }, (_, j) => first + (result.kept ? result.kept[j] : j) + 1);
};

/** The columns that say which variable a row is of: its axis value and column of the spectra; after steps of a recipe that compute features, their names. */
const variableHeader = () => (result.features ? ["feature"] : [axisHeader(), "source_column"]);
const variableCells = (j, columns) => (result.features ? [csvCell(result.features[j])] : [num(result.axis[j]), columns[j]]);

/** Regression coefficients (on the preprocessed spectra) and VIP of the model on screen, one row per variable. */
function coefficientsCsv() {
  const columns = sourceColumns();
  const header = [...variableHeader(), "coefficient", "vip", "vip_above_1", "intercept"];
  const rows = Array.from({ length: result.p }, (_, j) => [
    // VIP is a PLS measure: empty for PCR.
    ...variableCells(j, columns), num(result.pls.coef[j]), result.pls.vip ? num(result.pls.vip[j]) : "", result.pls.vip ? flag(result.pls.vip[j] > 1) : "", num(result.pls.intercept),
  ]);
  return csvText(header, rows);
}

/** PCA scores of every row (calibration rows in the model fit the PCA; the others are projected), with T² and Q. */
function pcaScoresCsv() {
  const k = result.pca.numComponents;
  const pcs = Array.from({ length: k }, (_, a) => `pc${a + 1}`);
  const header = ["id", "role", "excluded", "cohort", ...pcs, "t2", "q"];
  const rows = allRows().map(([set, i]) => {
    const scores = set === "cal" ? result.pca.scores : result.pca.testScores;
    const own = set === "cal" && !isExcluded(set, i);
    return [
      csvCell(idOf(set, i)), set === "cal" ? "calibration" : "test", flag(isExcluded(set, i)), own ? "calibration" : "new",
      ...pcs.map((_, a) => num(scores[i * k + a])),
      num((set === "cal" ? result.pca.calT2 : result.pca.testT2)[i]), num((set === "cal" ? result.pca.calQ : result.pca.testQ)[i]),
    ];
  });
  return csvText(header, rows);
}

/** PCA loadings, one row per variable, with the mean the scores are centred on. */
function pcaLoadingsCsv() {
  const k = result.pca.numComponents;
  const columns = sourceColumns();
  const header = [...variableHeader(), "mean", ...Array.from({ length: k }, (_, a) => `pc${a + 1}`)];
  const rows = Array.from({ length: result.p }, (_, j) => [
    ...variableCells(j, columns), num(result.pca.mean[j]), ...Array.from({ length: k }, (_, a) => num(result.pca.components[a * result.p + j])),
  ]);
  return csvText(header, rows);
}

/** How the van der Voet rule chose the count, for the recipe and the code. */
function voetText() {
  const v = result.cv.vanDerVoet;
  const range = `1-${result.pls.maxComponents} ${result.pls.model === "pcr" ? "PC" : "LV"}`;
  if (v.rule === "lowest") return `lowest RMSECV, ${range} (the van der Voet rule needs two or more independent groups)`;
  return `van der Voet rule, ${range}: the fewest whose cross-validation errors are not significantly larger than at the lowest RMSECV (${v.best + 1}), one-sided sign-flip test${v.grouped ? " by group" : ""}, p >= ${VAN_DER_VOET.alpha}${unitOf() === "batch" ? ", with every batch equal (PATworks' rule gives every row the same weight)" : ""}`;
}

/** The same for the tile, with the limit of few groups said. */
function voetNote() {
  const v = result.cv.vanDerVoet;
  if (v.rule === "lowest") return `lowest RMSECV: van der Voet needs two or more groups`;
  // With m units no p-value lies below 1/2^m, so the test cannot refuse one component.
  const few = 2 ** -v.units >= VAN_DER_VOET.alpha && v.best > 0 ? `; only ${v.units} groups, so p cannot reach ${VAN_DER_VOET.alpha} and the rule always takes 1` : "";
  return `van der Voet rule${v.grouped ? " by group" : ""}${unitOf() === "batch" ? ", every batch equal (adapted from PATworks' rule by row)" : ""} (p ≥ ${VAN_DER_VOET.alpha}); lowest RMSECV at ${v.best + 1}${few}`;
}

/** The settings in a file name: "beer-snv-4lv-400-2250nm-venetian5", then curation, blind mode and build. */
function exportName(kind, extension = "csv") {
  const shown = displayed();
  const { batch } = shown;
  // With batches: whether the folds keep them whole, and the unit of the errors.
  const batches = !batch ? "" : `${batch.whole ? "-whole-batches" : ""}${batch.leaked ? (batch.leaked.of > 1 ? "-batches-split" : "-one-batch") : ""}${unitOf() ? { batch: "-equal-batch", row: "-equal-row", mean: "-mean-batch" }[unitOf()] : ""}${batch.shared ? "-test-shares-batches" : ""}`;
  const design = `${shown.cvMethod === "loo" ? "loo" : `${shown.cvMethod}${result.cv.numFolds}${shown.cvMethod === "kfold" ? `-seed${shown.seed}` : ""}`}${batches}`;
  const { ids, ranges } = shownCuration();
  return (
    `patworks-${slug(info().name)}-${chainOf(shown).slug}-${(shown.model ?? "pls") === "pcr" ? `pcr-${result.pls.numComponents}pc` : shown.model === "plsda" ? `plsda-${result.pls.numComponents}lv` : isRecipeModel(shown.model) ? slug(MODEL_NAMES[shown.model]) : `${result.pls.numComponents}lv`}-${shown.from}-${shown.to}${info().axisUnit ? slug(info().axisUnit) : ""}-${design}` +
    `${ids.length ? `-excluded${ids.length}` : ""}${ranges ? "-variables" : ""}${testHidden() ? "-blind" : ""}${buildId ? `-build${buildId}` : ""}${kind ? `-${kind}` : ""}.${extension}`
  );
}

/**
 * n, RMSE, bias, SEP, R², reference SD and RPD of the model on screen, per
 * set of rows. The test set's are left out while it is blind.
 */
function shownStatistics() {
  const { calibration, crossValidation, test } = result.pls.stats;
  return { calibration: { ...calibration }, crossValidation: { ...crossValidation }, ...(test && !testHidden() ? { test: { ...test } } : {}) };
}

/** The statistics as a table, one row per set of rows (no test row while the test set is blind). */
function statisticsCsv() {
  const tag = unitTag();
  const header = ["set", "n", `reference_sd${tag}`, `rmse${tag}`, `bias${tag}`, `sep${tag}`, "r2", "rpd_name", "rpd_sd_over_rmse"];
  // With batches: the statistics give every row the same weight; the other two errors and what the split does to the batches follow.
  const { batch } = displayed();
  const unit = unitOf();
  if (batch) header.push("weighting", ...(unit ? [`rmse_every_batch_equal${tag}`, `rmse_mean_of_batches${tag}`] : []), "note");
  const which = { calibration: "rmsec", crossValidation: "rmsecv", test: "rmsep" };
  const notes = { calibration: "", crossValidation: [splitBatchWords(batch), batch?.leaked?.of > 1 ? batch.reason : ""].filter(Boolean).join("; "), test: testBatchNote(batch) };
  const more = (key) => (!batch ? [] : ["every row equal", ...(unit ? ["batch", "mean"].map((name) => num(result.units[name][which[key]][result.pls.numComponents - 1])) : []), csvCell(notes[key])]);
  const names = { calibration: ["calibration", "RPDC"], crossValidation: ["cross-validation", "RPDCV"], test: ["test", "RPDP"] };
  const rows = Object.entries(shownStatistics()).map(([key, s]) => [
    names[key][0], s.n, num(s.referenceSD), num(s.rmse), num(s.bias), num(s.sep), num(s.r2), names[key][1], s.rpd === Infinity ? "Inf" : num(s.rpd), ...more(key),
  ]);
  return csvText(header, rows);
}

const EXPORTS = {
  statistics: { name: "statistics", make: () => statisticsCsv(), type: "text/csv" },
  predictions: { name: "", make: () => predictionsCsv(), type: "text/csv" },
  batches: { name: "batches", make: () => batchesCsv(), type: "text/csv" },
  outliers: { name: "outliers", make: () => outliersCsv(), type: "text/csv" },
  coefficients: { name: "coefficients-vip", make: () => coefficientsCsv(), type: "text/csv" },
  "pca-scores": { name: "pca-scores", make: () => pcaScoresCsv(), type: "text/csv" },
  "pca-loadings": { name: "pca-loadings", make: () => pcaLoadingsCsv(), type: "text/csv" },
  recipe: { name: "recipe", make: () => JSON.stringify(currentRecipe(), null, 2) + "\n", type: "application/json", extension: "json" },
};

function exportFile(kind, status = $("export-status")) {
  if (!result) {
    status.textContent = "Still computing; try again in a moment.";
    return;
  }
  const what = EXPORTS[kind];
  if (classMode() && ["statistics", "outliers", "coefficients"].includes(kind)) {
    status.textContent = isRecipeModel(result.pls.model)
      ? `Not for ${MODEL_NAMES[result.pls.model]}: regression errors, outlier statistics and coefficients are of regression models.`
      : "Not for PLS-DA: the library has no regression errors, outlier statistics or regression coefficients of a PLS-DA model (see Not shown for PLS-DA).";
    return;
  }
  if ((kind === "outliers" && result.outliers.none) || (kind === "coefficients" && !result.pls.coef)) {
    status.textContent = `Not made: ${kind === "outliers" ? result.outliers.none : `the page has no coefficients of ${MODEL_NAMES[result.pls.model]}.`}`;
    return;
  }
  const name = exportName(what.name, what.extension);
  download(name, what.make(), what.type);
  status.textContent = `${name} offered for download, made on this device. On an iPad, Safari asks before saving it (by default to Downloads in Files).`;
}

const downloadCsv = () => exportFile("predictions");

/** Settings from the address, e.g. ?lv=4&from=400&to=2250&pre=snv&cv=venetian&folds=5 */
function settingsFromAddress() {
  const query = new URLSearchParams(location.search);
  const out = {};
  const number = (key) => {
    const raw = query.get(key);
    return raw !== null && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
  };
  if (["auto", "vandervoet"].includes(query.get("lv"))) out.lv = query.get("lv");
  else if (Number.isInteger(number("lv")) && number("lv") >= 1 && number("lv") <= MAX_COMPONENTS) out.lv = number("lv");
  if (number("from") !== undefined) out.from = number("from");
  if (number("to") !== undefined) out.to = number("to");
  // Kept in its canonical spelling (sg(015,2,1) becomes sg(15,2,1)).
  if (isPreprocessToken(query.get("pre"))) out.preprocess = canonicalPreprocess(query.get("pre"));
  if (isModelKind(query.get("model"))) out.model = query.get("model");
  // PLS-DA's classes: ?model=plsda&classes=cut:10.6,11.5 (or classes=column).
  if (canonicalClasses(query.get("classes"))) out.classes = canonicalClasses(query.get("classes"));
  if (Object.hasOwn(CV_LABELS, query.get("cv") ?? "")) out.cvMethod = query.get("cv");
  if (Number.isInteger(number("folds")) && number("folds") >= 2 && number("folds") <= 20) out.folds = number("folds");
  if (query.get("blind") === "1") {
    out.blind = true;
    out.revealed = false;
    out.audit = true;
  }
  return out;
}

/**
 * Run it here: run the code shown in the code panel, as it is shown, in a
 * worker (runShownCode, script-cell.js; never on the page), and compare its
 * results with the plots. One run at a time: the button waits for it.
 */
async function runCode() {
  if ($("code-run").disabled) return;
  $("code-run").disabled = true;
  try {
    await runCodeOnce();
  } finally {
    $("code-run").disabled = false;
  }
}

async function runCodeOnce() {
  const status = $("code-status");
  status.className = "code-status";
  if (!result) {
    status.textContent = "Still computing; try again in a moment.";
    return;
  }
  status.textContent = "Running…";
  if (classMode()) {
    try {
      await classView.runCode(status);
    } catch (error) {
      status.className = "code-status fail";
      status.textContent = `The API call failed: ${error.code ? `${error.code}: ` : ""}${error.message}`;
    }
    return;
  }
  const lv = result.pls.numComponents;
  const shown = result;
  const split = info().split;
  const testIds = study.test.ids.slice();
  // The code shown checks that selectSamples gives the page's split and throws if not (splitSource).
  const anotherSplit = /selectSamples gives another split than the one chosen in the page/;
  try {
    const start = performance.now();
    let ran;
    try {
      ran = await runShownCode($("code").textContent, Object.fromEntries(attachedFiles));
    } catch (error) {
      if (!split || !anotherSplit.test(error.message)) throw error;
      ran = null;
    }
    const elapsed = performance.now() - start;
    if (shown !== result) return; // the settings changed meanwhile
    if (!ran) {
      status.className = "code-status fail";
      status.textContent = `Different results: another split from selectSamples than the one chosen in the page (${split.testIds.length} test). ${elapsed.toFixed(1)} ms.`;
      return;
    }
    const { cv, byBatch = null, evaluation = null, excludedPredictions = null } = ran;
    // The split's test rows are the page's test rows, and the code's.
    const splitSame = !split || (JSON.stringify(testIds) === JSON.stringify(split.testIds) && (!evaluation || JSON.stringify(evaluation.rows.map((row) => row.id)) === JSON.stringify(split.testIds)));
    let worst = 0;
    // Both without a value, or both the same (equal infinities too); arrays of different lengths differ.
    const compare = (a, b) => {
      if (a.length !== b.length) worst = Infinity;
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        worst = Math.max(worst, a[i] === b[i] || (Number.isNaN(a[i]) && Number.isNaN(b[i])) ? 0 : Math.abs(a[i] - b[i]) || Infinity);
      }
    };
    compare(cv.predictions.values, includedValues(shown.cv.outOfFold[lv - 1], shown));
    compare([cv.rmse], [shown.cv.rmsecv[lv - 1]]);
    const excludedCount = excludedPredictions ? excludedPredictions.length : 0;
    if (excludedPredictions) compare(excludedPredictions.map((entry) => entry.predicted), excludedValues(shown.pls.excludedPredicted[lv - 1], shown));
    else if (shown.n !== shown.nIncluded) worst = Infinity; // the page excludes rows that the code does not
    if (evaluation) {
      compare(evaluation.rows.map((row) => row.predicted), shown.pls.predicted[lv - 1]);
      compare([evaluation.rmse], [shown.pls.rmsep[lv - 1]]);
    } else if (hasTest()) worst = Infinity; // the page has test rows that the code does not predict
    // The errors by batch, all three (exact up to rounding: they come from the same predictions).
    const unit = unitOf(shown);
    let unitGap = 0;
    if (unit) {
      const gap = (which, scores) => {
        for (const [name, field] of [["batch", "equalGroup"], ["row", "pooled"], ["mean", "meanGroup"]]) unitGap = Math.max(unitGap, Math.abs(shown.units[name][which][lv - 1] - (scores?.[field] ?? NaN)) || 0, Number.isFinite(scores?.[field]) ? 0 : Infinity);
      };
      gap("rmsecv", byBatch?.rmseByGroup);
      if (evaluation) gap("rmsep", evaluation.rmseByGroup);
    }
    const ok = worst <= 1e-9 && unitGap <= Math.max(1e-12, 1e-12 * Math.abs(cv.rmse)) && splitSame;
    status.className = `code-status ${ok ? "ok" : "fail"}`;
    status.textContent =
      `${ok ? "Same results" : "Different results"}: ${split ? `${splitSame ? "the same" : "another"} split from selectSamples (${split.testIds.length} test), ` : ""}${cv.predictions.values.length} cross-validation` +
      `${excludedPredictions ? `, ${excludedCount} excluded` : ""}` +
      `${evaluation ? ` and ${evaluation.n} test` : ""} predictions, ` +
      `largest difference from the plots ${withUnit(worst.toExponential(1))}. RMSECV ${cv.rmse.toFixed(4)}` +
      `${!evaluation ? "" : testHidden() ? " (RMSEP hidden: blind)" : `, RMSEP ${evaluation.rmse.toFixed(4)}`}${unit ? " with every row equal" : ""}. ` +
      `${unit ? `The errors by batch (every batch equal ${fixed(byBatch?.rmseByGroup?.equalGroup, 4)}, mean of batches ${fixed(byBatch?.rmseByGroup?.meanGroup, 4)} in cross-validation) differ from the page's by at most ${unitGap.toExponential(1)}. ` : ""}` +
      `${elapsed.toFixed(1)} ms.`;
  } catch (error) {
    status.className = "code-status fail";
    status.textContent = `The API call failed: ${error.code ? `${error.code}: ` : ""}${error.message}`;
  }
}

/**
 * The window setWindow(from, to) sets: the nearest axis points, widened
 * around their centre to at least MIN_WINDOW_COLUMNS variables.
 */
function windowFor(from, to) {
  // In index order, so that a descending axis (wavenumbers) works too.
  const a = nearestIndex(study.axis, from);
  const b = nearestIndex(study.axis, to);
  let first = Math.min(a, b);
  let last = Math.max(a, b);
  if (last - first + 1 < MIN_WINDOW_COLUMNS) {
    const centre = Math.round((first + last) / 2);
    first = Math.max(0, Math.min(study.axis.length - MIN_WINDOW_COLUMNS, centre - MIN_WINDOW_COLUMNS / 2));
    last = first + MIN_WINDOW_COLUMNS - 1;
  }
  return { from: study.axis[first], to: study.axis[last] };
}

function setWindow(from, to) {
  ({ from: state.from, to: state.to } = windowFor(from, to));
  return compute();
}

// ---------------------------------------------------------------- update

function update() {
  const shown = displayed();
  if (!result) return;
  if (textsWithBatches !== Boolean(shown.batch)) setStudyText();
  const { cv, pls, pca, timings } = result;
  const lv = pls.numComponents;
  const t = (key) => timings[key].toFixed(1);
  $("engine").textContent =
    `Computed in ${t("total")} ms ${result.where === "worker" ? "in a worker" : "on the page"}: CV ${t("crossValidation")}, ${pls.model === "plsda" ? "PLS-DA" : isRecipeModel(pls.model) ? "model" : "PLS"} ${t("pls")}, PCA ${t("pca")} · patworks-wasm ${wasm.version()}` +
    (buildId ? ` · build ${buildId}` : "");
  // PLS-DA: the classification view replaces the regression-only parts (classify.js).
  $("app").classList.toggle("class-mode", classMode());
  if (classMode()) {
    recordExposure();
    updateBlind();
    classView.update();
    const share = 100 * (pca.explainedVarianceRatio[state.pcX - 1] + pca.explainedVarianceRatio[state.pcY - 1]);
    $("pca-hint").textContent = `Coloured by true class${hasTest() && testHidden() ? " (test hidden: grey)" : ""}. These two components hold ${share.toFixed(1)} % of the variance of the ${modelled(shown)}.`;
    $("spectra-hint").textContent = spectraHint(shown);
    classView.legend($("class-legend-pca"), readTheme(document.documentElement), true);
    $("chart-spectra").setAttribute("aria-label", `Spectra of the calibration${hasTest() ? " and test" : ""} ${info().nouns}, coloured by true class${hasTest() && testHidden() ? " (test hidden)" : ""}`);
    $("chart-scores").setAttribute("aria-label", `PCA score plot, coloured and shaped by true class${hasTest() && testHidden() ? " (test hidden)" : ""}`);
    finishUpdate();
    // The hidden Sample diagnostics card says nothing about a model it does not score.
    $("diagnostics-status").textContent = "";
    recipeViews?.show();
    return;
  }
  $("chart-spectra").setAttribute("aria-label", `Spectra of the calibration${hasTest() ? " and test" : ""} ${info().nouns}, coloured by ${info().responseName}`);
  $("chart-scores").setAttribute("aria-label", `PCA score plot, coloured by ${info().responseName}`);

  $("tile-lv").textContent = isRecipeModel(pls.model) ? (RECIPE_MODELS[pls.model].short ?? MODEL_NAMES[pls.model]) : String(lv);
  $("tile-lv-note").textContent = isRecipeModel(pls.model) ? recipeTileNote(shown) :
    (pls.model === "pcr" ? "PCR; " : "") +
    (shown.lv === "auto" ? `lowest RMSECV of 1–${pls.maxComponents}` : shown.lv === "vandervoet" ? voetNote() : `${shown.kept ? "kept from the log" : ofRecipe(shown, lv) ? "from the recipe" : "set by you"}; lowest RMSECV at ${cv.best}`) +
    (shown.batch?.ruleLeft ? "; the van der Voet rule has no form for the mean of batch errors" : "") +
    limitNote(shown.batch) +
    rankNote();
  showModelLabels();
  // In the unit chosen (every row equal without batches); RPD, R², bias and SEP stay per row, and say so.
  const { batch } = shown;
  const scores = scoresOf();
  $("tile-rmsec").textContent = fixed(scores.rmsec[lv - 1]);
  $("tile-rmsecv").textContent = fixed(scores.rmsecv[lv - 1]);
  if (info().batches) $("tile-rmsec-note").textContent = [`${U() ? `${U()}, ` : ""}calibration fit`, unitNote("rmsec")].filter(Boolean).join(", ");
  $("tile-rpdc").textContent = `RPDC ${rpdText(pls.stats.calibration.rpd)} (SD/RMSE${perRow()})`;
  $("tile-rpdcv").textContent = `RPDCV ${rpdText(pls.stats.crossValidation.rpd)} (SD/RMSE${perRow()})`;
  const excludedCount = result.n - result.nIncluded;
  $("tile-rmsecv-note").textContent = `${U() ? `${U()}, ` : ""}${designTile(shown)}${excludedCount ? `, ${excludedCount} excluded` : ""}${unitNote("rmsecv") && `; ${unitNote("rmsecv")}`}`;
  recordExposure();
  extractRange = outcomeRange();
  const hidden = testHidden();
  const test = hasTest();
  $("tile-rmsep").textContent = !test ? "–" : hidden ? "hidden" : fixed(scores.rmsep[lv - 1]);
  // Which batches the test rows share with calibration is no outcome: said while blind too.
  if (batch && test) $("tile-rmsep-note").textContent = [`${U() ? `${U()}, ` : ""}${result.nTest} test ${info().nouns}`, hidden ? "" : unitNote("rmsep"), testBatchNote(batch)].filter(Boolean).join("; ");
  $("tile-r2").textContent = !test ? "–" : hidden ? "hidden" : minusFixed(pls.r2Test[lv - 1]);
  $("tile-bias").textContent = !test ? "no test set" : hidden ? "blind: lock the model to see" : `bias ${withUnit(signed(pls.biasTest[lv - 1]))}`;
  // SEP and RPDP are computed from the test references: hidden with them.
  $("tile-sep").textContent = !test || hidden ? "" : `SEP ${withUnit(fixed(pls.stats.test.sep))}${unitOf() ? " (every row equal)" : ""}`;
  $("tile-rpdp").textContent = !test ? "" : hidden ? "RPDP hidden" : `RPDP ${rpdText(pls.stats.test.rpd)} (SD/RMSE${perRow()})`;
  updateBlind();

  const corrected = correctedWord(shown);
  $("predicted-hint").textContent =
    `${capital(components(lv))}. Each calibration ${info().noun} is predicted by a model that did not see it.` +
    (excludedCount ? ` Excluded ${info().nouns} (hollow, grey) are predicted as new samples.` : "");
  const share = 100 * (pca.explainedVarianceRatio[state.pcX - 1] + pca.explainedVarianceRatio[state.pcY - 1]);
  $("pca-hint").textContent =
    `Coloured by ${info().responseName}. These two components hold ${share.toFixed(1)} % of the variance of the ${modelled(shown)}.`;
  {
    const flags = outlierFlags();
    const named = (set, keep = () => true) => flags[set].flatMap((f, i) => (f && keep(i) ? [idOf(set, i)] : []));
    const cal = named("cal", (i) => !isExcluded("cal", i));
    const out = named("cal", (i) => isExcluded("cal", i));
    const test = hasTest() ? named("test") : [];
    const list = (names) => (names.length > 6 ? `${names.slice(0, 6).join(", ")} and ${names.length - 6} more` : names.join(", "));
    const finite = (key) => Number.isFinite(result.outliers.limits[key]);
    const t2Drawn = [...(finite("t2Calibration") ? ["a calibration"] : []), ...(finite("t2") ? [`a new ${info().noun}`] : [])];
    const drawn = [...(t2Drawn.length ? [`T² for ${t2Drawn.join(" and for ")}`] : []), ...(finite("q") ? ["Q by Jackson–Mudholkar"] : [])];
    const undefinedLimits = [
      ...(finite("t2Calibration") ? [] : ["calibration T²"]),
      ...(finite("t2") ? [] : ["T² for new rows"]),
      ...(finite("q") ? [] : ["Q (the calibration residuals are numerically zero)"]),
    ];
    $("outliers-hint").textContent = result.outliers.none ??
      `The ${short(lv, pls.model, true)} ${MODEL_NAMES[pls.model]} model${pls.model === "pcr" ? " (read as the PCA of the spectra it regresses on)" : ""}; ${drawn.length ? `dashed lines are 95 % limits (${drawn.join(", ")})` : "no 95 % limit is defined"}. ` +
      (undefinedLimits.length ? `Undefined here: ${undefinedLimits.join(", ")}. ` : "") +
      (cal.length ? `Beyond a limit, calibration: ${list(cal)}. ` : `No calibration ${info().noun} beyond a limit. `) +
      (excludedCount ? (out.length ? `Excluded, as new samples: ${list(out)}. ` : `No excluded ${info().noun} beyond a limit. `) : "") +
      (hasTest() ? (test.length ? `Test: ${list(test)}.` : `No test ${info().noun} beyond a limit.`) : "") +
      " At 95 %, about 1 in 20 is expected beyond each limit by chance.";
  }
  $("coef-hint").textContent =
    `${capital(components(lv))}, applied to ${result.features ? `the ${result.p} features that the recipe's steps compute (${featureNames()})` : shown.recipe && result.kept ? `the ${result.p} variables that the recipe keeps, ${corrected}` : `the ${corrected} spectra, ${axisRange(shown.from, shown.to)}`}.` +
    (pls.model === "pcr" ? " VIP is a PLS measure, so PCR shows coefficients only." : "");
  $("spectra-hint").textContent = spectraHint(shown);
  // A plot that this model has nothing for: its hint alone, which says so.
  for (const [id, empty] of [["chart-rmse", isRecipeModel(pls.model)], ["chart-outliers", Boolean(result.outliers.none)], ["chart-coef", !pls.coef]]) $(id).closest("section").classList.toggle("no-view", empty);
  recipeViews?.show();

  $("share-card").hidden = !test;
  if (!test) {
    $("share-list").replaceChildren();
  } else if (hidden) {
    $("share-hint").textContent = `Blind: which test ${info().nouns} drive the error is hidden until you lock the model.`;
    $("share-list").replaceChildren();
  } else {
    const { residual, share: shares } = testShares();
    const ranked = shares.map((value, index) => ({ value, index })).sort((a, b) => b.value - a.value);
    const top = ranked[0].value + (ranked[1]?.value ?? 0);
    $("share-hint").textContent =
      `${capital(components(lv))}. ${idOf("test", ranked[0].index)}${ranked[1] ? ` and ${idOf("test", ranked[1].index)}` : ""} carr${ranked[1] ? "y" : "ies"} ` +
      `${(100 * top).toFixed(1)} % of the squared test error, while the mean residual (bias) is ${withUnit(signed(pls.biasTest[lv - 1]))}. Tap a ${info().noun} to see its spectrum.`;
    const list = $("share-list");
    list.replaceChildren();
    const largest = ranked[0].value || 1;
    for (const { value, index } of ranked) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.index = String(index);
      const id = document.createElement("span");
      id.className = "id";
      id.textContent = idOf("test", index);
      const res = document.createElement("span");
      res.className = "residual";
      res.textContent = signed(residual[index]);
      const track = document.createElement("span");
      const fill = document.createElement("span");
      fill.className = "bar";
      fill.style.display = "block";
      fill.style.width = `${(100 * value) / largest}%`;
      track.append(fill);
      const pct = document.createElement("span");
      pct.className = "share";
      pct.textContent = `${(100 * value).toFixed(1)} %`;
      button.append(id, res, track, pct);
      button.setAttribute("aria-label", `${idOf("test", index)}: residual ${withUnit(signed(residual[index]))}, ${(100 * value).toFixed(1)} % of the squared test error`);
      button.addEventListener("click", () => select({ set: "test", index }));
      const item = document.createElement("li");
      item.append(button);
      list.append(item);
    }
  }
  $("residual-hint").textContent =
    `Predicted minus measured, ${components(lv)}; calibration ${info().nouns} from the models that did not see them.` +
    (hidden && test ? ` Test ${info().nouns} are hidden (blind).` : ` Tap a point to select that ${info().noun}.`);

  finishUpdate();
}

const correctedWord = (shown) => (chainOf(shown).raw ? "raw" : "preprocessed");
/** What the model and the PCA see, in a sentence. */
const modelled = (shown) => (result.features ? "features" : `${correctedWord(shown)} spectra`);
/** "pca0, pca1, pca2, …": the features that the steps of a recipe computed. */
const featureNames = (most = 4) => `${result.features.slice(0, most).map((name) => clipped(name, 30)).join(", ")}${result.features.length > most ? ", …" : ""}`;
/** The Spectra plot's hint. */
function spectraHint(shown) {
  const corrected = correctedWord(shown);
  if (state.view === "model" && result.features) return `What the model sees: ${result.p} features that the recipe's steps compute from the spectra (${featureNames()}), numbered from 1. Choose the window in the raw view.`;
  return state.dragMode === "exclude"
    ? `Drag across the plot to exclude those ${info().bundled ? "wavelengths" : "variables"} from the model (after the preprocessing); restore them under Curation.`
    : state.view === "raw"
      ? `Drag across the plot to choose the ${info().bundled ? "wavelength " : ""}window. Double-click for the full range.${info().bundled ? " Above about 1330 nm water absorbs nearly all the light." : ""}${classMode() ? " Coloured by true class." : ""}`
      : `What the model sees: ${result.p} variables, ${axisRange(shown.from, shown.to)}${result.kept && shown.recipe ? " (those the recipe keeps)" : result.kept ? ` without ${rangesText(shown.excludedRanges ?? [], shown.from, shown.to)}` : ""}, ${corrected}. Drag to narrow the window; double-click for the full range.`;
}

/** What every redraw ends with, for every model. */
function finishUpdate() {
  const excludedCount = result.n - result.nIncluded;
  for (const item of document.querySelectorAll(".excluded-key")) item.hidden = !excludedCount;

  syncControls();
  updateTables();
  updateSelection();
  updateCuration();
  updateCode();
  renderAll();
  diagnosticsCard?.update();
  modelChecks?.refresh();
  splitShown();
  updateBatchCard();
  transferCard?.refresh();
  recipeCard?.refresh();
  // Not while a saved analysis is being opened (its changes are not yet stored).
  if (!holdWrites && (invariantSeen[0] !== state.curationLog || invariantSeen[1] !== state.excluded || invariantSeen[2] !== state.excludedRanges || invariantSeen[3] !== result)) {
    invariantSeen = [state.curationLog, state.excluded, state.excludedRanges, result];
    checkInvariant("drawing the page");
    // The model drawn is the latest asked for: its exclusions are the replay of the log too.
    if (result.request?.revision === revision) checkShownModel("drawing the page");
  }
}
let invariantSeen = [];

/** Under the name of a model that has no number of components to choose: what the recipe sets of it. */
const recipeTileNote = ({ recipe }) => {
  const words = recipeModelWords(recipe.model).split(" with ")[1];
  return `${words ? `${words}, ` : ""}from the recipe`;
};

/** Words that name the model's components: latent variables (PLS) or principal components (PCR). */
function showModelLabels() {
  const pcr = modelOf() === "pcr";
  const plural = pcr ? "principal components" : "latent variables";
  $("tile-lv-label").textContent = isRecipeModel(modelOf()) ? "Model" : pcr ? "Principal components" : "Latent variables";
  $("rmse-title").textContent = `Choosing the ${plural}`;
  $("rmse-hint").textContent = `Click a point to use that many ${plural}.${unitOf() ? ` Errors with ${{ batch: "every batch equal", row: "every row equal", mean: "the mean of the batches' errors" }[unitOf()]}.` : ""}`;
  $("table-lv-title").textContent = `Table: errors by number of ${plural}`;
  $("chart-rmse").setAttribute("aria-label", `RMSEC and RMSECV against the number of ${plural}`);
  $("chart-outliers").setAttribute("aria-label", `Q residual against Hotelling T² of the ${pcr ? "PCR" : "PLS"} model, with 95 % limits`);
  $("chart-coef").setAttribute("aria-label", `${pcr ? "PCR" : "PLS"} regression coefficients against wavelength`);
  $("chart-diagnostics")?.setAttribute("aria-label", `Influence plot: studentized residual against leverage of each calibration sample of the ${pcr ? "PCR" : "PLS"} model, with Cook's distance marked and the reference lines of PATworks' sample diagnostics`);
}

/** The window the settings name, for the Preprocessing card: its axis values and unit (band and peak positions). */
function windowContext() {
  const [a, b] = [nearestIndex(study.axis, state.from), nearestIndex(study.axis, state.to)];
  return { axis: study.axis.slice(Math.min(a, b), Math.max(a, b) + 1), unit: info().axisUnit ?? "", study: info().key };
}

function syncControls() {
  showPreprocessing(state.preprocess, state.model, windowContext());
  showRecipeSteps();
  syncBatchControls();
  $("model").value = state.model;
  $(`view-${state.view}`).checked = true;
  $(`drag-${state.dragMode}`).checked = true;
  $("show-test").checked = state.showTest;
  // Never overwrite a field being typed in (a refit can finish meanwhile).
  for (const [id, value] of [["window-from", state.from], ["window-to", state.to], ["cv-folds", state.folds], ["cv-seed", state.seed]]) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }
  for (const button of document.querySelectorAll("button.preset")) {
    const active = Number(button.dataset.from) === state.from && Number(button.dataset.to) === state.to;
    button.setAttribute("aria-pressed", String(active));
  }
  $("cv-method").value = state.cvMethod;
  $("cv-folds").disabled = state.cvMethod === "loo";
  $("cv-seed-label").hidden = state.cvMethod !== "kfold";

  syncClassControls();
  // No fit yet (a study whose first fit was refused or failed): the count asked for; the rest describes a result.
  if (!result) {
    if (isRecipeModel(state.recipe?.kind)) return noCount();
    const best = state.model === "plsda" ? "Best balanced accuracy" : "Lowest RMSECV";
    const rules = state.recipe ? [] : state.model === "plsda" ? [["auto", best]] : [["auto", best], ["vandervoet", "van der Voet rule"]];
    $("lv").replaceChildren(...rules.map(([value, text]) => new Option(text, value)), ...Array.from({ length: state.recipe?.model.components ?? MAX_COMPONENTS }, (_, k) => new Option(String(k + 1), String(k + 1))));
    $("lv").value = String(state.lv);
    if (state.recipe || $("lv").disabled) {
      $("lv").disabled = false;
      $("lv").setAttribute("aria-label", state.model === "pcr" ? "Number of principal components" : "Number of latent variables");
    }
    return;
  }
  const { cv, pls } = result;
  const select = $("lv");
  select.disabled = false;
  select.setAttribute("aria-label", pls.model === "pcr" ? "Number of principal components" : "Number of latent variables");
  // (The number of components of a recipe comes from the recipe: no rule chooses it.)
  const rules = !displayed().recipe;
  if (!rules) select.replaceChildren();
  else select.replaceChildren(new Option(pls.model === "plsda" ? `Best balanced accuracy (${cv.best})` : `Lowest RMSECV (${cv.best})`, "auto"));
  if (rules && pls.model !== "plsda") select.add(new Option(`van der Voet rule${cv.vanDerVoet ? ` (${cv.vanDerVoet.components})` : ""}`, "vandervoet"));
  // The mean of the batches' errors has no test of this kind.
  if (rules && unitOf() === "mean" && state.batchUnit === "mean") {
    const option = select.options[1];
    option.text = "van der Voet rule (not for the mean of batch errors)";
    option.disabled = true;
  }
  for (let k = 1; k <= pls.maxComponents; k++) select.add(new Option(String(k), String(k)));
  select.value = state.lv === "auto" || state.lv === "vandervoet" ? state.lv : String(pls.numComponents);
  if (isRecipeModel(pls.model)) noCount();

  for (const [id, key] of [["pc-x", "pcX"], ["pc-y", "pcY"]]) {
    const pc = $(id);
    pc.replaceChildren();
    for (let k = 1; k <= result.pca.numComponents; k++) pc.add(new Option(`PC${k}`, String(k)));
    state[key] = Math.min(state[key], result.pca.numComponents);
    pc.value = String(state[key]);
  }

  const dark = readTheme(document.documentElement).dark;
  $("ramp").style.background = rampGradient(dark);
  $("ramp-min").textContent = extractRange[0].toFixed(1);
  $("ramp-max").textContent = extractRange[1].toFixed(1);
}

/** The list of the number of components with a model that has none to choose. */
function noCount() {
  const select = $("lv");
  select.replaceChildren(new Option("as in the recipe", "1"));
  select.disabled = true;
  select.setAttribute("aria-label", "Number of components: as in the recipe");
}

/** The Classes controls and the Model list follow the state and the study. */
function syncClassControls() {
  const source = $("class-source");
  const column = Boolean(study.cal.classes);
  const response = hasResponse();
  // Options a study cannot use are not offered (option.hidden does not work in Safari: rebuild the list).
  // A class column that cannot be used (a row without a label) is listed, unavailable; the line below says why.
  const unusable = !column && info().classProblem;
  const options = [
    ...(response ? [["none", "None"]] : []),
    ...(column || unusable ? [["column", `Column "${info().className ?? "class"}"${unusable ? " (unusable)" : ""}`]] : []),
    ...(response ? [["cut", "Thresholds"]] : []),
  ];
  if (source.options.length !== options.length || options.some(([value, text], k) => source.options[k].value !== value || source.options[k].text !== text)) {
    source.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
  }
  // The model of a recipe is the recipe's: with a classifier only its classes can be changed, else there are none.
  const { recipe } = state;
  for (const option of source.options) option.disabled = (option.value === "column" && Boolean(unusable)) || Boolean(recipe && (option.value === "none") === isClassifier(recipe.kind));
  const def = parseClasses(state.classes);
  // The select shows the model's classes: None for PLS or PCR, whatever classes are kept for PLS-DA.
  $("class-legend-text").textContent = `Classes (${isRecipeModel(state.model) && isClassifier(state.model) ? MODEL_NAMES[state.model] : "PLS-DA"})`;
  const classifying = isClassifier(state.model) && Boolean(def) && classesUsable(state.classes);
  source.value = classifying ? def.kind : response ? "none" : "column";
  const cuts = $("class-cuts");
  $("class-cuts-label").hidden = source.value !== "cut";
  if (def?.kind === "cut" && document.activeElement !== cuts) {
    cuts.value = def.cuts.join(", ");
    cuts.removeAttribute("aria-invalid");
  }
  if (!$("class-hint").classList.contains("fail") || document.activeElement !== cuts) {
    $("class-hint").classList.remove("fail");
    // Nothing to say until there are classes (the control's label says what it does), unless the class column is unusable.
    $("class-hint").textContent = classifying ? classCounts(state.classes) : unusable ? info().classProblem : "";
  }
  $("class-hint").hidden = !$("class-hint").textContent;
  // The Model list: PLS-DA once there are classes; PLS and PCR only with a numeric response.
  const model = $("model");
  const withPlsda = Boolean(def) && classesUsable(state.classes);
  const plsdaOption = [...model.options].find((o) => o.value === "plsda");
  if (withPlsda && !plsdaOption) model.add(new Option("PLS-DA", "plsda"));
  if (!withPlsda && plsdaOption) plsdaOption.remove();
  // (The model of a recipe that the list does not have is in it as long as that recipe is.)
  for (const option of [...model.options]) if (isRecipeModel(option.value) && option.value !== state.model) option.remove();
  if (isRecipeModel(state.model) && ![...model.options].some(({ value }) => value === state.model)) model.add(new Option(capital(MODEL_NAMES[state.model]), state.model));
  for (const option of model.options) if (option.value !== "plsda") option.disabled = !response;
  model.setAttribute("aria-label", withPlsda ? "Model: PLS or PCR (regression), PLS-DA (classification)" : "Regression model");
  model.value = state.model;
}

/** The Classes controls: the class column, or thresholds typed as numbers ("10.6, 11.5"). */
function bindClassControls() {
  const hint = $("class-hint");
  const refuse = (text) => {
    hint.textContent = text;
    hint.hidden = false;
    hint.classList.add("fail");
    $("class-cuts").setAttribute("aria-invalid", "true");
  };
  const use = (token) => {
    hint.classList.remove("fail");
    $("class-cuts").removeAttribute("aria-invalid");
    if (token === state.classes && isClassifier(state.model)) return syncControls();
    state.classes = token;
    state.model = "plsda";
    compute();
  };
  $("class-source").addEventListener("change", (event) => {
    const value = event.target.value;
    if (value === "none") {
      if (state.model === "plsda") {
        state.model = "pls";
        compute();
      } else syncControls();
      return;
    }
    if (value === "column") return use("column");
    const current = parseClasses(state.classes);
    use(current?.kind === "cut" ? state.classes : defaultCuts());
  });
  $("class-cuts").addEventListener("change", (event) => {
    // "−1.5" (U+2212, as the page writes negative numbers) is -1.5.
    const typed = asciiMinus(event.target.value);
    // "1,5" (or "1,5.0") could be a decimal comma or two cut points: a comma right between digits
    // is accepted only between two numbers that both have a decimal point ("10.6,11.5").
    const squeezed = [...typed.matchAll(/([\d.]+),(?=([\d.]+))/g)].some((m) => !m[1].includes(".") || !m[2].includes("."));
    if (squeezed) {
      refuse(`"${typed.trim()}": write decimals with a point (1.5) and separate cut points with a comma and a space (1, 5).`);
      return;
    }
    const parts = typed.split(/[,;\s]+/).filter(Boolean);
    const token = canonicalClasses(`cut:${parts.join(",")}`);
    if (!parts.length || !token) {
      refuse(`Type 1 to ${MAX_CUTS} cut points in increasing order, separated by commas (for example ${defaultCuts().slice(4).replace(/,/g, ", ")}); a decimal point, not a comma, inside a number.`);
      return;
    }
    use(token);
  });
}

/** What classify.js needs of the page. */
function classHost() {
  return {
    $,
    pw,
    result: () => result,
    state: () => state,
    info,
    U,
    displayed,
    testHidden,
    hasTest,
    withUnit,
    idOf,
    beerName,
    isExcluded,
    exclusionOf: (id) => exclusionOf(id, displayed().excluded ?? []),
    select,
    setLv: (lv) => {
      keptCount = null;
      state.lv = lv;
      compute();
    },
    showTip,
    clearHover,
    setHover,
    visibleSets,
    nearestPoint,
    ringMarked,
    selectNearest,
    drawCalibrationPoints,
    excludedRows,
    fillTable,
    register: (name, chart) => (charts[name] = chart),
    // The cross-validation design in words; with its folds, for a tile; and what the split does to the batches of the test set.
    cvLabel: (request) => cvLabel(request),
    designTile: (request) => designTile(request),
    testBatchNote: (request) => testBatchNote(request.batch),
    shownCuration,
    chainOf,
    ofRecipe,
    recipeViews: () => recipeViews,
    recipeTileNote,
    dataCode,
    cvCode,
    cvOptions,
    axisRange,
    rangesText,
    curatedDataset,
    studyDataset: () => shownStudy().dataset,
    templateFor,
    allRows,
    unitTag,
    // The files Open spectra… attached (what the code shown reads).
    files: () => Object.fromEntries(attachedFiles),
    // The code panel's text: what Run it here runs.
    shownCode: () => $("code").textContent,
    csv: { cell: csvCell, num, flag, text: csvText, withBatches },
  };
}

function fillTable(table, header, rows, selected = -1) {
  // A cell is text, or a DOM node (a button) appended as is.
  table.replaceChildren();
  const head = table.createTHead().insertRow();
  for (const text of header) {
    const th = document.createElement("th");
    th.textContent = text;
    head.append(th);
  }
  const body = table.createTBody();
  rows.forEach((cells, index) => {
    const row = body.insertRow();
    if (index === selected) row.className = "selected";
    row.dataset.index = String(index);
    for (const cell of cells) {
      if (cell instanceof Node) row.insertCell().append(cell);
      else row.insertCell().textContent = cell;
    }
  });
}

function updateTables() {
  if (classMode()) return classView.updateTables();
  const { cv, pls } = result;
  const lv = pls.numComponents;
  let cumulativeX = 0;
  let cumulativeY = 0;
  // With batches: the unit chosen first, then the other two; without, one RMSEC and one RMSECV.
  const unit = unitOf();
  const units = unit ? [unit, ...BATCH_UNITS.filter((other) => other !== unit)] : [];
  const errors = unit ? units.flatMap((name) => [result.units[name].rmsec, result.units[name].rmsecv]) : [cv.rmsec, cv.rmsecv];
  const rows = [];
  const single = isRecipeModel(pls.model); // (one model, no shares of the variance)
  for (let a = 0; a < pls.maxComponents; a++) {
    cumulativeX += pls.explainedX[a];
    cumulativeY += pls.explainedY[a];
    rows.push([
      single ? capital(MODEL_NAMES[pls.model]) : String(a + 1),
      ...errors.map((curve) => fixed(curve[a], 4)),
      minusFixed(cv.r2cv[a], 4),
      signed(cv.biasCv[a], 4),
      ...(single ? [] : [(100 * cumulativeX).toFixed(2), (100 * cumulativeY).toFixed(2)]),
    ]);
  }
  fillTable(
    $("table-lv"),
    [single ? "Model" : pls.model === "pcr" ? "Principal components" : "Latent variables", ...(unit ? units.flatMap((name) => [`RMSEC, ${UNIT_LABELS[name]}`, `RMSECV, ${UNIT_LABELS[name]}`]) : ["RMSEC", "RMSECV"]), ...(unit ? ["R² CV, every row equal", "Bias CV, every row equal"] : ["R² CV", "Bias CV"]), ...(single ? [] : ["X variance, cumulative %", "y variance, cumulative %"])],
    rows,
    single ? -1 : lv - 1,
  );
  const { predicted, share } = testShares();
  const idButton = (i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "row-id";
    button.textContent = idOf("test", i);
    button.addEventListener("click", () => select({ set: "test", index: i }));
    return button;
  };
  const hidden = testHidden();
  showTestTableNote();
  fillTable(
    $("table-test"),
    [`Test ${info().noun}`, U() ? `Measured, ${U()}` : "Measured", U() ? `Predicted, ${U()}` : "Predicted", "Residual", "Share of squared error"],
    Array.from(result.yTest, (y, i) =>
      hidden
        ? [idButton(i), "hidden", predicted[i].toFixed(3), "hidden", "hidden"]
        : [idButton(i), y.toFixed(2), predicted[i].toFixed(3), signed(predicted[i] - y), `${(100 * share[i]).toFixed(1)} %`],
    ),
  );
}

/** Over the test table: batches the test set shares with calibration, or that it is one batch. */
function showTestTableNote() {
  const note = testBatchNote(displayed().batch);
  $("table-test-note").hidden = !note;
  $("table-test-note").textContent = note ? `${capital(note)}.` : "";
}

// ---------------------------------------------------------------- spectra

function spectraSource() {
  if (state.view === "raw") {
    return { axis: study.axis, cols: study.axis.length, cal: study.cal.X.data, test: study.test.X.data, kept: null };
  }
  return { axis: result.axis, cols: result.p, cal: result.X, test: result.XTest, kept: result.kept };
}
/** What the values of the model view are: the study's own signal when nothing was done to it. */
const shownSignal = () => (state.view === "model" && !chainOf().raw ? chainOf().signal ?? info().signal : info().signal);
/** The variable at a column of the model view or of the coefficients: its axis value, or its name after steps that compute features. */
const variableName = (column) => (result.features ? result.features[column] : axisValue(result.axis[column]));

/** A line through `values` against `axis`, broken where excluded variables leave a gap (`kept` columns not adjacent). */
function strokeLine(ctx, chart, axis, values, count, kept, offset = 0) {
  ctx.beginPath();
  for (let j = 0; j < count; j++) {
    const x = chart.sx(axis[j]);
    const y = chart.sy(values[offset + j]);
    if (j === 0 || (kept && kept[j] !== kept[j - 1] + 1)) {
      ctx.moveTo(x, y);
      // A variable that a recipe keeps without its neighbours: a dash, as a line needs two points.
      if (kept && displayed().recipe && kept[j + 1] !== kept[j] + 1) {
        ctx.moveTo(x - 3, y);
        ctx.lineTo(x + 3, y);
      }
    } else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function strokeSpectrum(ctx, chart, source, set, index) {
  strokeLine(ctx, chart, source.axis, source[set], source.cols, source.kept, index * source.cols);
}

/** Excluded variable ranges inside the plot: dimmed and hatched, labelled. */
function drawExcludedRanges(ctx, chart) {
  const p = chart.plot;
  const theme = chart.theme;
  const ranges = displayed().excludedRanges ?? [];
  for (const [a, b] of ranges) {
    const left = Math.max(p.x, Math.min(chart.sx(a), chart.sx(b)));
    const right = Math.min(p.x + p.w, Math.max(chart.sx(a), chart.sx(b)));
    if (right < left) continue;
    const width = Math.max(2, right - left);
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, p.y, width, p.h);
    ctx.clip();
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = theme.surface;
    ctx.fillRect(left, p.y, width, p.h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = left - p.h; x < right; x += 8) {
      ctx.moveTo(x, p.y + p.h);
      ctx.lineTo(x + p.h, p.y);
    }
    ctx.stroke();
    ctx.restore();
    if (width > 30) {
      ctx.font = `11px ${theme.font}`;
      ctx.fillStyle = theme.ink2;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText("excluded", left + width / 2, p.y + 4);
    }
  }
}

function drawSpectra(ctx, chart) {
  const source = spectraSource();
  const theme = chart.theme;
  ctx.lineWidth = 1;
  ctx.lineJoin = "round";
  ctx.globalAlpha = 0.9;
  // Excluded calibration spectra first, in grey, under the others.
  ctx.strokeStyle = theme.axis;
  for (let i = 0; i < result.n; i++) if (isExcluded("cal", i)) strokeSpectrum(ctx, chart, source, "cal", i);
  for (const set of visibleSets()) {
    const count = set === "cal" ? result.n : result.nTest;
    ctx.setLineDash(set === "test" ? [5, 3] : []);
    for (let i = 0; i < count; i++) {
      if (isExcluded(set, i)) continue;
      ctx.strokeStyle = extractColour(set, i, theme);
      strokeSpectrum(ctx, chart, source, set, i);
    }
  }
  ctx.setLineDash([]);
  drawExcludedRanges(ctx, chart);
  if (state.view === "raw") {
    // Dim what the model does not use and mark the window edges.
    const p = chart.plot;
    const left = chart.sx(state.from);
    const right = chart.sx(state.to);
    ctx.globalAlpha = 0.78;
    ctx.fillStyle = theme.surface;
    ctx.fillRect(p.x, p.y, Math.max(0, left - p.x), p.h);
    ctx.fillRect(right, p.y, Math.max(0, p.x + p.w - right), p.h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = theme.ink2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const x of [left, right]) {
      ctx.moveTo(Math.round(x) + 0.5, p.y);
      ctx.lineTo(Math.round(x) + 0.5, p.y + p.h);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function overlaySpectra(ctx, chart) {
  const visible = (item) => item && (item.set !== "test" || state.showTest);
  const showSelected = visible(state.selected);
  const showHover = visible(hover) && !sameBeer(hover, state.selected);
  if (!showSelected && !showHover && !visible(hover)) return;
  const source = spectraSource();
  const p = chart.plot;
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.x, p.y, p.w, p.h);
  ctx.clip();
  ctx.lineJoin = "round";
  const emphasise = (item, width) => {
    ctx.strokeStyle = chart.theme.surface;
    ctx.lineWidth = width + 3;
    strokeSpectrum(ctx, chart, source, item.set, item.index);
    ctx.strokeStyle = chart.theme.ink;
    ctx.lineWidth = width;
    strokeSpectrum(ctx, chart, source, item.set, item.index);
  };
  if (showHover) emphasise(hover, 1.5);
  if (showSelected) {
    const item = state.selected;
    emphasise(item, 2.5);
    // Label the selected spectrum at its right end.
    const last = source.cols - 1;
    const x = chart.sx(source.axis[last]) - 6;
    const y = chart.sy(source[item.set][item.index * source.cols + last]) - 8;
    ctx.font = `600 12px ${chart.theme.font}`;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.lineWidth = 4;
    ctx.strokeStyle = chart.theme.surface;
    ctx.strokeText(idOf(item.set, item.index), x, Math.max(p.y + 14, y));
    ctx.fillStyle = chart.theme.ink;
    ctx.fillText(idOf(item.set, item.index), x, Math.max(p.y + 14, y));
  }
  if (visible(hover) && hover.column !== undefined && hover.column < source.cols) {
    const value = source[hover.set][hover.index * source.cols + hover.column];
    marker(ctx, "circle", chart.sx(source.axis[hover.column]), chart.sy(value), 4, chart.theme.ink, chart.theme.surface);
  }
  ctx.restore();
}

/** The spectrum nearest to the pointer at its wavelength, within 28 px. */
function nearestSpectrum(position, chart) {
  if (!position.inside) return null;
  const source = spectraSource();
  const column = nearestIndex(source.axis, position.x);
  let best = null;
  for (const set of visibleSets()) {
    const count = set === "cal" ? result.n : result.nTest;
    for (let i = 0; i < count; i++) {
      const distance = Math.abs(chart.sy(source[set][i * source.cols + column]) - position.py);
      if (!best || distance < best.distance) best = { set, index: i, distance, column };
    }
  }
  return best && best.distance <= 28 ? best : null;
}

function hoverSpectra(position, chart) {
  const best = nearestSpectrum(position, chart);
  if (!best) return clearHover();
  const source = spectraSource();
  const column = best.column;
  const value = source[best.set][best.index * source.cols + column];
  showTip(position, beerName(best.set, best.index), [
    [outcomeName(), extractText(best.set, best.index)],
    state.view === "model" && result.features ? ["Feature", variableName(column)] : [capital(info().axisName), axisValue(source.axis[column])],
    [shownSignal(), value.toFixed(4)],
    ...excludedRows(best),
  ]);
  setHover({ set: best.set, index: best.index, column });
}

// ---------------------------------------------------------------- RMSE curve

function drawRmse(ctx, chart) {
  const { pls } = result;
  const scores = scoresOf();
  const series = [[scores.rmsec, chart.theme.series1], [scores.rmsecv, chart.theme.series2]];
  chart.drawn = series.map(([values]) => values); // for checks: numbers().drawn
  for (const [values, colour] of series) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let a = 0; a < pls.maxComponents; a++) {
      const x = chart.sx(a + 1);
      const y = chart.sy(values[a]);
      if (a === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    for (let a = 0; a < pls.maxComponents; a++) {
      marker(ctx, "circle", chart.sx(a + 1), chart.sy(values[a]), 4, colour, chart.theme.surface);
    }
  }
}

function overlayRmse(ctx, chart) {
  const { pls } = result;
  const cv = scoresOf();
  const theme = chart.theme;
  const p = chart.plot;
  const lv = pls.numComponents;

  // The model in use: hairline and ringed RMSECV point.
  const x = Math.round(chart.sx(lv)) + 0.5;
  ctx.strokeStyle = theme.ink2;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, p.y);
  ctx.lineTo(x, p.y + p.h);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(chart.sx(lv), chart.sy(cv.rmsecv[lv - 1]), 7.5, 0, 2 * Math.PI);
  ctx.strokeStyle = theme.ink;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.font = `12px ${theme.font}`;
  ctx.fillStyle = theme.ink;
  ctx.textBaseline = "top";
  const nearRight = chart.sx(lv) > p.x + p.w - 70;
  ctx.textAlign = nearRight ? "right" : "left";
  ctx.fillText(`${lv} in use`, chart.sx(lv) + (nearRight ? -6 : 6), p.y + 2);

  if (hoverLv && hoverLv !== lv) {
    const hx = Math.round(chart.sx(hoverLv)) + 0.5;
    ctx.strokeStyle = theme.axis;
    ctx.beginPath();
    ctx.moveTo(hx, p.y);
    ctx.lineTo(hx, p.y + p.h);
    ctx.stroke();
  }

  // Direct labels at the line ends, nudged apart when they would collide.
  const last = pls.maxComponents - 1;
  let yc = chart.sy(cv.rmsec[last]);
  let ycv = chart.sy(cv.rmsecv[last]);
  if (Math.abs(yc - ycv) < 14) {
    const mid = (yc + ycv) / 2;
    const up = ycv <= yc ? -7 : 7;
    ycv = mid + up;
    yc = mid - up;
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = theme.ink2;
  ctx.fillText("RMSECV", p.x + p.w + 8, ycv);
  ctx.fillText("RMSEC", p.x + p.w + 8, yc);
}

function hoverRmse(position, chart) {
  if (!position.inside) return clearHover();
  const { pls } = result;
  const cv = scoresOf();
  const unit = unitOf();
  hoverLv = Math.max(1, Math.min(pls.maxComponents, Math.round(position.x)));
  showTip(position, components(hoverLv), [
    ["RMSECV", fixed(cv.rmsecv[hoverLv - 1], 4), chart.theme.series2],
    ["RMSEC", fixed(cv.rmsec[hoverLv - 1], 4), chart.theme.series1],
    ...(unit ? BATCH_UNITS.filter((other) => other !== unit).map((other) => [`RMSECV, ${UNIT_SHORT[other]}`, fixed(result.units[other].rmsecv[hoverLv - 1], 4)]) : []),
  ]);
  chart.paint();
}

// ---------------------------------------------------------------- scatter plots

/** Calibration predictions on screen: out of fold for the rows in the model, as new samples for the excluded ones. */
function calPredictions(lv = result.pls.numComponents) {
  const oof = result.cv.outOfFold[lv - 1];
  const out = result.pls.excludedPredicted[lv - 1];
  return anyExcluded() ? Float64Array.from(oof, (v, i) => (result.excluded[i] ? out[i] : v)) : oof;
}

function predictedPoints() {
  const lv = result.pls.numComponents;
  return {
    cal: { x: result.y, y: calPredictions(lv) },
    test: { x: result.yTest, y: result.pls.predicted[lv - 1] },
  };
}

function scorePoints() {
  const count = result.pca.numComponents;
  const pick = (scores, rows, pc) => Float64Array.from({ length: rows }, (_, i) => scores[i * count + pc - 1]);
  return {
    cal: { x: pick(result.pca.scores, result.n, state.pcX), y: pick(result.pca.scores, result.n, state.pcY) },
    test: { x: pick(result.pca.testScores, result.nTest, state.pcX), y: pick(result.pca.testScores, result.nTest, state.pcY) },
  };
}

function nearestPoint(points, sets, position, chart) {
  let best = null;
  for (const set of sets) {
    const { x, y } = points[set];
    for (let i = 0; i < x.length; i++) {
      const distance = Math.hypot(chart.sx(x[i]) - position.px, chart.sy(y[i]) - position.py);
      if (!best || distance < best.distance) best = { set, index: i, distance };
    }
  }
  return best && best.distance <= 24 ? best : null;
}

function ringMarked(ctx, chart, points, sets) {
  const p = chart.plot;
  const ring = (item, radius, width, label) => {
    if (!item || !sets.includes(item.set)) return;
    const { x, y } = points[item.set];
    const px = chart.sx(x[item.index]);
    const py = chart.sy(y[item.index]);
    if (px < p.x || px > p.x + p.w || py < p.y || py > p.y + p.h) return;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, 2 * Math.PI);
    ctx.strokeStyle = chart.theme.ink;
    ctx.lineWidth = width;
    ctx.stroke();
    if (label) {
      const text = idOf(item.set, item.index);
      const right = px > p.x + p.w - 40;
      ctx.font = `600 12px ${chart.theme.font}`;
      ctx.textAlign = right ? "right" : "left";
      ctx.textBaseline = "middle";
      const tx = right ? px - radius - 4 : px + radius + 4;
      ctx.lineWidth = 4;
      ctx.strokeStyle = chart.theme.surface;
      ctx.strokeText(text, tx, py);
      ctx.fillStyle = chart.theme.ink;
      ctx.fillText(text, tx, py);
    }
  };
  if (!sameBeer(hover, state.selected)) ring(hover, 8, 1.5, false);
  ring(state.selected, 9, 2.5, true);
}

/** Tooltip rows for an excluded calibration sample. */
function excludedRows(item) {
  if (!isExcluded(item.set, item.index)) return [];
  const reason = exclusionOf(idOf(item.set, item.index), displayed().excluded ?? [])?.reason;
  return [["Excluded from calibration", reason ? (reason.length > 40 ? `${reason.slice(0, 39)}…` : reason) : "yes"]];
}

/** Select the point nearest to a click or tap, if any is within reach. */
function selectNearest(points, sets, position, chart) {
  const best = nearestPoint(points, sets, position, chart);
  if (best) select(best);
}

/** Calibration points: excluded ones hollow and grey, under the others. */
function drawCalibrationPoints(ctx, chart, points, radius, colour) {
  const theme = chart.theme;
  const { x, y } = points.cal;
  for (let i = 0; i < x.length; i++) {
    if (isExcluded("cal", i)) marker(ctx, "circle", chart.sx(x[i]), chart.sy(y[i]), radius, theme.surface, theme.ink2);
  }
  for (let i = 0; i < x.length; i++) {
    if (!isExcluded("cal", i)) marker(ctx, "circle", chart.sx(x[i]), chart.sy(y[i]), radius, colour(i), theme.surface);
  }
}

function drawPredicted(ctx, chart) {
  const theme = chart.theme;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(chart.sx(chart.x[0]), chart.sy(chart.x[0]));
  ctx.lineTo(chart.sx(chart.x[1]), chart.sy(chart.x[1]));
  ctx.stroke();
  const points = predictedPoints();
  drawCalibrationPoints(ctx, chart, points, 4, () => theme.series2);
  if (testHidden()) return;
  for (let i = 0; i < result.nTest; i++) {
    marker(ctx, "diamond", chart.sx(points.test.x[i]), chart.sy(points.test.y[i]), 4, theme.series3, theme.surface);
  }
}

function hoverPredicted(position, chart) {
  const points = predictedPoints();
  const best = position.inside ? nearestPoint(points, outcomeSets(), position, chart) : null;
  if (!best) return clearHover();
  const measured = points[best.set].x[best.index];
  const predicted = points[best.set].y[best.index];
  showTip(position, beerName(best.set, best.index), [
    ["Measured", withUnit(measured.toFixed(2))],
    [best.set === "test" ? "Predicted" : isExcluded(best.set, best.index) ? "Predicted as a new sample" : "Predicted in CV", withUnit(predicted.toFixed(3))],
    ["Residual", signed(predicted - measured)],
    ...excludedRows(best),
  ]);
  setHover({ set: best.set, index: best.index });
}

function residualPoints() {
  const lv = result.pls.numComponents;
  const oof = calPredictions(lv);
  const predicted = result.pls.predicted[lv - 1];
  return {
    cal: { x: result.y, y: Float64Array.from(result.y, (y, i) => oof[i] - y) },
    test: { x: result.yTest, y: Float64Array.from(result.yTest, (y, i) => predicted[i] - y) },
  };
}

function drawResiduals(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const zero = Math.round(chart.sy(0)) + 0.5;
  ctx.moveTo(p.x, zero);
  ctx.lineTo(p.x + p.w, zero);
  ctx.stroke();
  const points = residualPoints();
  drawCalibrationPoints(ctx, chart, points, 4, () => theme.series2);
  if (testHidden()) return;
  for (let i = 0; i < result.nTest; i++) {
    marker(ctx, "diamond", chart.sx(points.test.x[i]), chart.sy(points.test.y[i]), 4, theme.series3, theme.surface);
  }
}

function hoverResiduals(position, chart) {
  const points = residualPoints();
  const best = position.inside ? nearestPoint(points, outcomeSets(), position, chart) : null;
  if (!best) return clearHover();
  const rows = [
    ["Measured", withUnit(points[best.set].x[best.index].toFixed(2))],
    [best.set === "test" ? "Residual" : isExcluded(best.set, best.index) ? "Residual as a new sample" : "Residual in CV", signed(points[best.set].y[best.index])],
    ...excludedRows(best),
  ];
  if (best.set === "test") rows.push(["Share of squared test error", `${(100 * testShares().share[best.index]).toFixed(1)} %`]);
  showTip(position, beerName(best.set, best.index), rows);
  setHover({ set: best.set, index: best.index });
}

function drawScores(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const x0 = Math.round(chart.sx(0)) + 0.5;
  const y0 = Math.round(chart.sy(0)) + 0.5;
  ctx.moveTo(x0, p.y);
  ctx.lineTo(x0, p.y + p.h);
  ctx.moveTo(p.x, y0);
  ctx.lineTo(p.x + p.w, y0);
  ctx.stroke();
  const points = scorePoints();
  // PLS-DA: by class, in colour and shape (classify.js).
  if (classMode()) return classView.drawClassPoints(ctx, chart, points);
  drawCalibrationPoints(ctx, chart, points, 4.5, (i) => extractColour("cal", i, theme));
  if (state.showTest) {
    const { x, y } = points.test;
    for (let i = 0; i < x.length; i++) marker(ctx, "diamond", chart.sx(x[i]), chart.sy(y[i]), 4.5, extractColour("test", i, theme), theme.surface);
  }
}

function hoverScores(position, chart) {
  const points = scorePoints();
  const best = position.inside ? nearestPoint(points, visibleSets(), position, chart) : null;
  if (!best) return clearHover();
  const t2 = best.set === "cal" ? result.pca.calT2 : result.pca.testT2;
  const q = best.set === "cal" ? result.pca.calQ : result.pca.testQ;
  showTip(position, beerName(best.set, best.index), [
    [outcomeName(), extractText(best.set, best.index)],
    [`PC${state.pcX}`, points[best.set].x[best.index].toPrecision(4)],
    [`PC${state.pcY}`, points[best.set].y[best.index].toPrecision(4)],
    [`Hotelling T² (${result.pca.numComponents} PCs)`, t2[best.index].toFixed(2)],
    ["Q residual", q[best.index].toPrecision(3)],
    ...excludedRows(best),
  ]);
  setHover({ set: best.set, index: best.index });
}

// ---------------------------------------------------------------- outliers

function outlierPoints() {
  const o = result.outliers;
  return { cal: { x: o.t2, y: o.q }, test: { x: o.t2Test, y: o.qTest } };
}

/** Rows beyond the T² or the Q limit, per set: calibration rows against the
 * calibration-row T² limit, test rows against the new-row limit (PATworks
 * sampleDiagnostics). A NaN limit flags nothing. */
function outlierFlags() {
  const o = result.outliers;
  // Excluded calibration rows are new samples to the model: the new-row limit.
  const beyond = (t2, q, t2Limit) => Array.from(t2, (v, i) => v > t2Limit(i) || q[i] > o.limits.q);
  return {
    cal: beyond(o.t2, o.q, (i) => (isExcluded("cal", i) ? o.limits.t2 : o.limits.t2Calibration)),
    test: beyond(o.t2Test, o.qTest, () => o.limits.t2),
  };
}

function drawOutliers(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  const o = result.outliers;
  ctx.strokeStyle = theme.ink2;
  ctx.fillStyle = theme.ink2;
  ctx.lineWidth = 1;
  ctx.font = `11px ${theme.font}`;
  const vertical = (value, label, dash, offset) => {
    if (!Number.isFinite(value)) return;
    const x = Math.round(chart.sx(value)) + 0.5;
    if (x < p.x || x > p.x + p.w) return;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x, p.y);
    ctx.lineTo(x, p.y + p.h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.save();
    ctx.translate(x - 4, p.y + 4 + offset);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "right";
    ctx.fillText(label, 0, 0);
    ctx.restore();
  };
  // Calibration rows are judged against the calibration-row limit, new rows against the new-row one.
  vertical(o.limits.t2Calibration, "T² cal", [2, 3], 0);
  vertical(o.limits.t2, "T² new", [5, 4], 0);
  if (Number.isFinite(o.limits.q)) {
    const y = Math.round(chart.sy(o.limits.q)) + 0.5;
    if (y >= p.y && y <= p.y + p.h) {
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(p.x, y);
      ctx.lineTo(p.x + p.w, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = "right";
      ctx.fillText("Q limit", p.x + p.w - 4, y - 4);
    }
  }
  const points = outlierPoints();
  drawCalibrationPoints(ctx, chart, points, 4.5, (i) => extractColour("cal", i, theme));
  if (state.showTest) {
    const { x: xs, y: ys } = points.test;
    for (let i = 0; i < xs.length; i++) marker(ctx, "diamond", chart.sx(xs[i]), chart.sy(ys[i]), 4.5, extractColour("test", i, theme), theme.surface);
  }
}

function hoverOutliers(position, chart) {
  const points = outlierPoints();
  const best = position.inside ? nearestPoint(points, visibleSets(), position, chart) : null;
  if (!best) return clearHover();
  const o = result.outliers;
  const t2 = points[best.set].x[best.index];
  const q = points[best.set].y[best.index];
  const dmodx = (best.set === "cal" ? o.dmodx : o.dmodxTest)[best.index];
  const share = (value, limit) => (Number.isFinite(limit) ? `${value.toPrecision(3)} (${(value / limit).toFixed(2)} × limit)` : `${value.toPrecision(3)} (limit undefined)`);
  showTip(position, beerName(best.set, best.index), [
    [capital(info().responseName), extractText(best.set, best.index)],
    [`Hotelling T² (${short(o.components)})`, share(t2, best.set === "cal" && !isExcluded(best.set, best.index) ? o.limits.t2Calibration : o.limits.t2)],
    ["Q residual", share(q, o.limits.q)],
    ["DModX", share(dmodx, o.limits.dmodx)],
    ...excludedRows(best),
  ]);
  setHover({ set: best.set, index: best.index });
}

// ---------------------------------------------------------------- coefficients

function drawCoef(ctx, chart) {
  const theme = chart.theme;
  const p = chart.plot;
  const zero = Math.round(chart.sy(0)) + 0.5;
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(p.x, zero);
  ctx.lineTo(p.x + p.w, zero);
  ctx.stroke();
  ctx.strokeStyle = theme.series1;
  ctx.lineWidth = result.p > 400 ? 1.25 : 2;
  ctx.lineJoin = "round";
  // Features stand beside each other in no order: a line from one to the next would mean nothing.
  if (result.features) return drawFeatures(ctx, chart, zero);
  strokeLine(ctx, chart, result.axis, result.pls.coef, result.p, result.kept);
}

/** The coefficient of each feature as a stem from zero. */
function drawFeatures(ctx, chart, zero) {
  ctx.beginPath();
  for (let j = 0; j < result.p; j++) {
    const x = chart.sx(result.axis[j]);
    ctx.moveTo(x, zero);
    ctx.lineTo(x, chart.sy(result.pls.coef[j]));
  }
  ctx.stroke();
  if (result.p > 80) return;
  for (let j = 0; j < result.p; j++) marker(ctx, "circle", chart.sx(result.axis[j]), chart.sy(result.pls.coef[j]), 3.5, chart.theme.series1, chart.theme.surface);
}

function overlayCoef(ctx, chart) {
  const column = hoverCoef ?? (hover && state.view !== "raw" ? hover.column : undefined);
  if (column === undefined || column === null || column >= result.p) return;
  const p = chart.plot;
  const x = Math.round(chart.sx(result.axis[column])) + 0.5;
  ctx.strokeStyle = chart.theme.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, p.y);
  ctx.lineTo(x, p.y + p.h);
  ctx.stroke();
  marker(ctx, "circle", chart.sx(result.axis[column]), chart.sy(result.pls.coef[column]), 4, chart.theme.series1, chart.theme.surface);
}

function hoverCoefficients(position, chart) {
  if (!position.inside) return clearHover();
  hoverCoef = nearestIndex(result.axis, position.x);
  showTip(position, variableName(hoverCoef), [
    ["Coefficient", result.pls.coef[hoverCoef].toPrecision(4), chart.theme.series1],
    // VIP is a PLS measure: not for PCR.
    ...(result.pls.vip ? [["VIP", result.pls.vip[hoverCoef].toFixed(2)]] : []),
  ]);
  chart.paint();
}

// ---------------------------------------------------------------- render

function extent(arrays) {
  let min = Infinity;
  let max = -Infinity;
  for (const values of arrays) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return [min, max];
}

function renderAll() {
  if (!result) return;
  const source = spectraSource();
  const shown = visibleSets().map((set) => source[set]);
  charts.spectra.options.integerX = Boolean(state.view === "model" && result.features) && result.p <= 60;
  charts.spectra.setDomain([source.axis[0], source.axis[source.cols - 1]], padded(...extent(shown), 0.04));

  const { cv, pls } = result;
  // The regression-only plots (hidden for PLS-DA, whose own charts classify.js sets up).
  if (!classMode()) renderRegression(cv, pls);

  const scores = scorePoints();
  const sets = visibleSets();
  charts.scores.setDomain(
    padded(...extent(sets.map((set) => scores[set].x)), 0.08),
    padded(...extent(sets.map((set) => scores[set].y)), 0.08),
  );
  // Measure every chart first, then draw: one layout of the page, not one per chart.
  const all = Object.values(charts);
  const boxes = all.map((chart) => chart.canvas.getBoundingClientRect());
  all.forEach((chart, i) => chart.render(boxes[i]));
}

function renderRegression(cv, pls) {
  if (!isRecipeModel(pls.model)) charts.rmse.setDomain([0.5, pls.maxComponents + 0.5], [0, extent([scoresOf().rmsec, scoresOf().rmsecv])[1] * 1.08]);

  // While the test set is blind its outcomes stay out of the axes too.
  const outcomes = outcomeSets();
  const predicted = predictedPoints();
  const range = padded(...extent(outcomes.flatMap((set) => [predicted[set].x, predicted[set].y])), 0.05);
  charts.predicted.setDomain(range, range);

  const residuals = residualPoints();
  const reach = Math.max(...extent(outcomes.map((set) => residuals[set].y)).map(Math.abs)) * 1.1 || 1;
  charts.residuals.setDomain(padded(...extent(outcomes.map((set) => residuals[set].x)), 0.05), [-reach, reach]);
  const sets = visibleSets();

  const flagged = outlierPoints();
  const o = result.outliers;
  const finiteMax = (values) => Math.max(0, extent([values.filter(Number.isFinite)])[1]);
  charts.outliers.setDomain(
    [0, finiteMax([o.limits.t2, o.limits.t2Calibration, ...sets.flatMap((set) => Array.from(flagged[set].x))]) * 1.08 || 1],
    [0, finiteMax([o.limits.q, ...sets.flatMap((set) => Array.from(flagged[set].y))]) * 1.08 || 1],
  );
  if (!pls.coef) return;
  charts.coef.options.integerX = Boolean(result.features) && result.p <= 60;
  charts.coef.setDomain(result.features ? [0.5, result.p + 0.5] : [result.axis[0], result.axis[result.p - 1]], padded(...extent([pls.coef, [0]]), 0.06));
}

function createCharts() {
  const measuredLabel = () => inUnit(`Measured ${info().responseName}`);
  const axisLabel = () => (info().axisUnit ? `${capital(info().axisName)} (${info().axisUnit})` : capital(info().axisName));
  // Charts can paint before the worker's first result: draw nothing until then.
  const Chart = class extends BaseChart {
    constructor(canvas, options) {
      const guarded = { ...options };
      // A regression-only plot draws nothing while a PLS-DA model is on screen (it is hidden then).
      // (Nor does one that this model has nothing for: `needs`.)
      const ready = () => Boolean(result) && !(options.regression && classMode()) && (options.needs?.() ?? true);
      for (const key of ["draw", "overlay", "onMove", "onClick"]) {
        if (typeof options[key] === "function") guarded[key] = (...args) => (ready() ? options[key](...args) : undefined);
      }
      for (const key of ["xLabel", "yLabel"]) {
        if (typeof options[key] === "function") guarded[key] = () => (ready() ? options[key]() : "");
      }
      super(canvas, guarded);
    }
  };
  const variableLabel = () => (result?.features ? "Feature (number)" : axisLabel());
  charts.spectra = new Chart($("chart-spectra"), {
    xLabel: () => (state.view === "model" ? variableLabel() : axisLabel()),
    yLabel: shownSignal,
    brush: true,
    draw: drawSpectra,
    overlay: overlaySpectra,
    onMove: (position) => hoverSpectra(position, charts.spectra),
    onLeave: clearHover,
    // (The number of a feature is no position in the spectra.)
    onBrush: (from, to) => (state.view === "model" && result?.features ? undefined : state.dragMode === "exclude" ? excludeRange(from, to) : setWindow(from, to)),
    onClick: (position) => {
      const best = nearestSpectrum(position, charts.spectra);
      if (best) select(best);
    },
    onDoubleClick: () => setWindow(study.axis[0], study.axis[study.axis.length - 1]),
  });
  charts.rmse = new Chart($("chart-rmse"), {
    regression: true,
    needs: () => !isRecipeModel(result.pls.model),
    xLabel: () => (modelOf() === "pcr" ? "Principal components" : "Latent variables"),
    yLabel: () => inUnit("Error"),
    integerX: true,
    margin: { left: 58, right: 66, top: 12, bottom: 42 },
    draw: drawRmse,
    overlay: overlayRmse,
    onMove: (position) => hoverRmse(position, charts.rmse),
    onLeave: clearHover,
    onClick: (position) => {
      keptCount = null;
      state.lv = Math.max(1, Math.min(result.pls.maxComponents, Math.round(position.x)));
      compute();
    },
  });
  charts.predicted = new Chart($("chart-predicted"), {
    regression: true,
    xLabel: measuredLabel,
    yLabel: () => inUnit("Predicted"),
    draw: drawPredicted,
    overlay: (ctx, chart) => ringMarked(ctx, chart, predictedPoints(), outcomeSets()),
    onMove: (position) => hoverPredicted(position, charts.predicted),
    onLeave: clearHover,
    onClick: (position) => selectNearest(predictedPoints(), outcomeSets(), position, charts.predicted),
  });
  charts.residuals = new Chart($("chart-residuals"), {
    regression: true,
    xLabel: measuredLabel,
    yLabel: () => inUnit("Residual"),
    draw: drawResiduals,
    overlay: (ctx, chart) => ringMarked(ctx, chart, residualPoints(), outcomeSets()),
    onMove: (position) => hoverResiduals(position, charts.residuals),
    onLeave: clearHover,
    onClick: (position) => selectNearest(residualPoints(), outcomeSets(), position, charts.residuals),
  });
  const pcLabel = (pc) => `PC${pc} (${(100 * result.pca.explainedVarianceRatio[pc - 1]).toFixed(1)} %)`;
  charts.scores = new Chart($("chart-scores"), {
    xLabel: () => pcLabel(state.pcX),
    yLabel: () => pcLabel(state.pcY),
    draw: drawScores,
    overlay: (ctx, chart) => ringMarked(ctx, chart, scorePoints(), visibleSets()),
    onMove: (position) => hoverScores(position, charts.scores),
    onLeave: clearHover,
    onClick: (position) => selectNearest(scorePoints(), visibleSets(), position, charts.scores),
  });
  charts.outliers = new Chart($("chart-outliers"), {
    regression: true,
    needs: () => !result.outliers.none,
    xLabel: () => `Hotelling T² (${short(result.outliers.components)})`,
    yLabel: () => "Q residual",
    draw: drawOutliers,
    overlay: (ctx, chart) => ringMarked(ctx, chart, outlierPoints(), visibleSets()),
    onMove: (position) => hoverOutliers(position, charts.outliers),
    onLeave: clearHover,
    onClick: (position) => selectNearest(outlierPoints(), visibleSets(), position, charts.outliers),
  });
  charts.coef = new Chart($("chart-coef"), {
    regression: true,
    needs: () => Boolean(result.pls.coef),
    xLabel: variableLabel,
    yLabel: () => (U() ? `Coefficient (${U()} per unit)` : "Coefficient"),
    draw: drawCoef,
    overlay: overlayCoef,
    onMove: (position) => hoverCoefficients(position, charts.coef),
    onLeave: clearHover,
  });
}

// ---------------------------------------------------------------- controls

function bindControls() {
  watchPresses();
  $("controls").addEventListener("submit", (event) => event.preventDefault());
  // The Preprocessing card composes one token (prep-card.js).
  attachPreprocessingCard((token) => {
    if (token === state.preprocess) return syncControls();
    state.preprocess = token;
    compute();
  }, windowContext);
  $("model").addEventListener("change", (event) => {
    if (!isModelKind(event.target.value) || event.target.value === state.model) return;
    state.model = event.target.value;
    if (state.model === "plsda" && !classesUsable(state.classes)) state.classes = study.cal.classes ? "column" : defaultCuts();
    compute();
  });
  bindClassControls();
  bindBatchControls();
  // Every number field (also those cards add later) takes the minus sign U+2212 as "-"; an empty or unreadable field changes nothing (it is not 0).
  acceptMinusSign(document);
  fitNumberFields(document);
  const typedNumber = (id) => ($(id).validity?.badInput || $(id).value.trim() === "" ? NaN : Number($(id).value));
  const windowChanged = () => {
    const from = typedNumber("window-from");
    const to = typedNumber("window-to");
    if (Number.isFinite(from) && Number.isFinite(to)) setWindow(from, to);
  };
  $("window-from").addEventListener("change", windowChanged);
  $("window-to").addEventListener("change", windowChanged);
  for (const button of document.querySelectorAll("button.preset")) {
    button.addEventListener("click", () => setWindow(Number(button.dataset.from), Number(button.dataset.to)));
  }
  $("cv-method").addEventListener("change", (event) => {
    state.cvMethod = event.target.value;
    compute();
  });
  $("cv-folds").addEventListener("change", (event) => {
    const folds = Math.round(Number(event.target.value));
    state.folds = Math.max(2, Math.min(MAX_FOLDS, Number.isFinite(folds) ? folds : 5));
    compute();
  });
  $("cv-seed").addEventListener("change", (event) => {
    const seed = Math.round(Number(event.target.value));
    state.seed = Math.max(0, Math.min(4294967295, Number.isFinite(seed) ? seed : 0));
    compute();
  });
  $("lv").addEventListener("change", (event) => {
    keptCount = null;
    state.lv = ["auto", "vandervoet"].includes(event.target.value) ? event.target.value : Number(event.target.value);
    compute();
  });
  for (const [id, key] of [["pc-x", "pcX"], ["pc-y", "pcY"]]) {
    $(id).addEventListener("change", (event) => {
      state[key] = Number(event.target.value);
      update();
    });
  }
  for (const radio of document.querySelectorAll('input[name="view"]')) {
    radio.addEventListener("change", () => {
      state.view = radio.value;
      update();
    });
  }
  $("show-test").addEventListener("change", (event) => {
    state.showTest = event.target.checked;
    if (!state.showTest && state.selected?.set === "test") state.selected = null;
    update();
  });
  $("selection-clear").addEventListener("click", () => select(null));
  // Curation: exclude or restore the selected calibration sample; a drag
  // across the spectra chooses the window or excludes variables.
  $("exclude-sample").addEventListener("click", async () => {
    if (state.selected?.set !== "cal") return;
    const typedFor = reasonFor;
    // The field is cleared only if it still holds the reason of the sample just excluded (not one typed for another meanwhile).
    if ((await excludeSample(state.selected.index, $("exclude-reason").value)) && reasonFor === typedFor) $("exclude-reason").value = "";
  });
  $("exclude-reason").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("exclude-sample").click();
    }
  });
  $("restore-sample").addEventListener("click", () => {
    if (state.selected?.set === "cal") restoreSample(study.cal.ids[state.selected.index], { focus: "exclude-reason" });
  });
  // The same without a pointer: a calibration id and a reason, or a range.
  const excludeById = async () => {
    const id = $("exclude-id").value;
    if (!id) {
      curationStatus(`Choose the calibration ${info().noun} to exclude.`);
      $("exclude-id").focus();
      return;
    }
    if (await excludeSample(study.cal.ids.indexOf(id), $("exclude-id-reason").value, { focus: null })) $("exclude-id-reason").value = "";
  };
  $("exclude-id-button").addEventListener("click", excludeById);
  $("exclude-id-reason").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      excludeById();
    }
  });
  const excludeTyped = async () => {
    if (await excludeRange(typedNumber("range-from"), typedNumber("range-to"))) {
      $("range-from").value = "";
      $("range-to").value = "";
    }
  };
  $("exclude-range-button").addEventListener("click", excludeTyped);
  for (const id of ["range-from", "range-to"]) {
    $(id).addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        excludeTyped();
      }
    });
  }
  // Another tab of this browser changed the curation or the blind-mode log.
  // Writes are unions of what is stored and what this page holds; a tab
  // that wrote from an older read can still leave out an entry, so every
  // change from another tab is merged here, and written back when it lacks
  // anything this page holds: no entry is lost while any tab has it.
  // Another tab wrote this study's record (or a tab of an earlier version
  // its old key): take its entries; write back any this page holds that the
  // stored record lacks (keeping the stored blind state), so no entry is
  // lost while any tab has it; a newer generation (a removal) replaces what
  // this page holds.
  let storageWaits = false; // (one followStorage for all that came during a press)
  window.addEventListener("storage", (event) => {
    if (!study?.info) return;
    for (const [key, cached] of recordCache) {
      if (event.key === null || [recordKey(key), legacyKey(key, "exposures"), legacyKey(key, "logs:v3"), asideKey(key)].includes(event.key)) cached.trusted = false;
    }
    if (event.key !== null && ![recordKey(info().key), legacyKey(info().key, "exposures"), legacyKey(info().key, "logs:v3"), asideKey(info().key)].includes(event.key)) return;
    if (storageWaits) return;
    storageWaits = true;
    whenReleased(() => {
      storageWaits = false;
      // While a saved analysis is being opened, another tab's change waits; it is followed once the file is stored.
      if (holdWrites) storageChangedWhileOpening = true;
      else followStorage();
    });
  });
  // A newer build in another tab says so; this one then stops writing.
  // Not a security boundary (any script of this origin can post here, or
  // write a record of a newer schema): a newer build is one or a few record
  // schemas ahead, so a schema far above this page's is not taken from the
  // message alone; it counts once that build's record is stored (read
  // afresh here, and on every storage event: readRecord marks the page).
  try {
    const channel = new BroadcastChannel("patworks-online");
    channel.onmessage = ({ data }) => {
      if (data?.type !== "build" || !Number.isSafeInteger(data.schema) || data.schema <= RECORD_SCHEMA) return;
      if (data.schema <= RECORD_SCHEMA + NEWER_SCHEMA_STEP) markOutdated();
      else if (study?.info) readRecord(info().key, { fresh: true });
    };
    channel.postMessage({ type: "build", schema: RECORD_SCHEMA });
  } catch {
    // no BroadcastChannel: the record's schema still tells
  }
  $("outdated-reload").addEventListener("click", () => location.reload());
  // Before the page is hidden or closed, try once more to store what could not be.
  const retry = () => {
    if (failedWrites.size && study?.info) saveLogs();
    retryHeldElsewhere();
    keepWaiting();
    if (owedBlind.size) flushOwedBlind();
    keepUnstored();
  };
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && retry());
  window.addEventListener("pagehide", retry);
  $("remove-copied").addEventListener("click", removeCopiedEntries);
  for (const radio of document.querySelectorAll('input[name="drag"]')) {
    radio.addEventListener("change", () => {
      state.dragMode = radio.value;
      snapshot();
      update();
    });
  }
  for (const button of document.querySelectorAll("button[data-export]")) {
    button.addEventListener("click", () => exportFile(button.dataset.export));
  }
  $("blind").addEventListener("change", (event) => setBlind(event.target.checked));
  $("reveal").addEventListener("click", lockAndReveal);
  $("reblind").addEventListener("click", () => {
    state.revealed = false;
    holding = false;
    if (state.selected?.set === "test") state.selected = null;
    saveExposures({ blindChanged: true });
    concealOutputs();
    update();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.selected) select(null);
  });
  $("code-run").addEventListener("click", runCode);
  $("download-csv").addEventListener("click", downloadCsv);
  // A field left alone during a refit shows the value in use once it loses focus.
  for (const [id, key] of [["window-from", "from"], ["window-to", "to"], ["cv-folds", "folds"], ["cv-seed", "seed"]]) {
    $(id).addEventListener("blur", () => {
      $(id).value = state[key];
    });
  }
  $("analysis-save").addEventListener("click", saveAnalysis);
  $("spectra-open").addEventListener("change", (event) => {
    const list = [...(event.target.files ?? [])];
    event.target.value = "";
    if (list.length) openSpectraFiles(list);
  });
  $("study-beer").addEventListener("click", async () => {
    if (outdated) {
      $("file-status").textContent = `Not switched: ${OUTDATED}`;
      return;
    }
    await switchStudy(beer.study, beer.dataset, beerInfo(beer.dataset));
    $("file-status").textContent = `Back to the beer study.${openedText("Beer")}`;
  });
  $("analysis-open").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) openAnalysis(file);
  });
  $("recipe-open").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) openRecipe(file);
  });
  $("code-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("code").textContent);
      $("code-status").textContent = "Copied.";
    } catch {
      $("code-status").textContent = "Copying is blocked here; select the code and copy it by hand.";
    }
  });

  // Charts read their colours from CSS: redraw when the theme changes.
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (result) update();
    scriptCell?.redraw();
  });
  new MutationObserver(() => {
    if (result) update();
    scriptCell?.redraw();
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
}

// ---------------------------------------------------------------- studies

/** SHA-256 in hex: the browser's, or this small one where it is missing (plain http). */
async function sha256Hex(bytes) {
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return hexOf(sha256Sync(bytes));
  }
}

const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** SHA-256 of bytes, synchronously (where WebCrypto is missing, and for the log MACs, which must be synchronous). */
function sha256Sync(bytes) {
  const K = Uint32Array.from([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const length = bytes.length;
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(bytes);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(padded.length - 4, (length * 8) >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(offset + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let t = 0; t < 64; t++) {
      const t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, k].forEach((value, i) => (h[i] = (h[i] + value) >>> 0));
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  h.forEach((x, i) => outView.setUint32(i * 4, x));
  return out;
}

let beer = null; // the bundled study, to go back to: { study, dataset }
// Each study's blind state and log, also in memory: a round trip through
// another file must not lose it where storage is missing or not yet written.
const studyRecords = new Map();
// Each study's curation, also in memory, for the same reason.
const curationRecords = new Map();

const readStoreFor = (key) => readStore(key);

function rememberStudy() {
  if (!study?.info) return;
  studyRecords.set(info().key, { blind: state.blind, revealed: state.revealed, audit: state.audit, exposures: state.exposures.slice() });
  saveLogs();
}

/** Is beer's test set hidden, whichever study is on screen? */
function beerHidden() {
  return hiddenBeerKeys().length > 0;
}
/** Beer's records whose test set is blind: its own (Appendix A2's) and that of the split chosen for it in the page, if any. */
const hiddenBeerKeys = () => ["beer", activeSplit("beer")?.key].filter((key) => key && recordHidden(key));

/**
 * Log against a study not on screen (beer, or the file of a split on screen):
 * a script can read its test references.
 */
function logToBeer(how, key = "beer") {
  if (outdated) return;
  const stored = readRecord(key, { fresh: true });
  const memory = studyRecords.get(key);
  const held = mergeLogs(memory?.exposures, stored?.exposures);
  const what = key === "beer" ? "beer" : isSplitKey(key) ? (stored?.name ?? "a split chosen in the page") : (stored?.name ?? info().name);
  const entry = signEntry({ at: new Date().toISOString(), seq: nextSeq(held), how, model: `${what}, not on screen`, key: key === "beer" ? "beer:offscreen" : `${key}:offscreen`.slice(0, 300) }, { studyKey: key });
  studyRecords.set(key, { ...(memory ?? {}), audit: true, exposures: mergeLogs(held, [entry]) });
  // Stored at once, before the script runs (not behind another tab's lock), from the record read afresh
  // just before the write (writeMerged), with only this entry added: a summary or removal made elsewhere
  // stays, and the blind state is decided as for every write (a stored hide stays, blindGen never goes back).
  // Storage full: the entry is in failedWrites, and roomFreed writes it once there is room.
  writeMerged(
    (latest) => ({
      ...(latest ?? { generation: 0, resetAt: null, blind: memory?.blind === true, revealed: memory?.revealed === true, curation: [], exposures: [] }),
      audit: true,
      exposures: mergeLogs(latest?.exposures, [entry]),
    }),
    key,
  );
}

/** Placeholders while a new study is fitted: nothing of the previous one stays. */
function clearDisplay() {
  for (const id of ["tile-lv", "tile-rmsec", "tile-rmsecv", "tile-rmsep", "tile-r2"]) $(id).textContent = "–";
  for (const id of ["tile-bias", "tile-sep", "tile-rpdc", "tile-rpdcv", "tile-rpdp"]) $(id).textContent = "";
  $("share-list").replaceChildren();
  $("share-hint").textContent = "";
  $("table-test").replaceChildren();
  $("table-lv").replaceChildren();
  $("table-test-note").hidden = true;
  $("batch-line").textContent = "";
  closeBatchPanel();
  syncBatchControls();
  $("tile-lv-note").textContent = "";
  $("tile-rmsecv-note").textContent = "";
  showBatchRefusal(null);
  $("code").textContent = "";
  $("recipe").textContent = "";
  $("code-status").textContent = "";
  classView?.clear();
  updateSelection();
  diagnosticsCard?.update();
  updateBatchCard();
  recipeCard?.refresh();
  for (const chart of Object.values(charts)) chart.render();
}
let ledeHtml = "";

function beerInfo(dataset) {
  return {
    key: "beer",
    name: "beer",
    noun: "beer",
    nouns: "beers",
    responseName: "original extract",
    unit: "% Plato",
    axisName: "wavelength",
    axisUnit: "nm",
    signal: "Absorbance",
    bundled: true,
    digest: dataset.source.sha256,
    fileName: null,
  };
}

let textsWithBatches = false;
/** The page's fixed texts for the study on screen (update() writes them again when its model has batches and the last had none, or the reverse). */
function setStudyText() {
  const i = info();
  const batches = (textsWithBatches = Boolean(shownBatches()));
  const n = study.cal.y.length + study.test.y.length;
  const nTest = study.test.y.length;
  const unitPrefix = i.unit ? `${i.unit}, ` : "";
  if (i.bundled) $("lede").innerHTML = ledeHtml;
  else {
    $("lede").textContent =
      `${i.name}: ${n} spectra of ${study.axis.length} points, ${study.cal.y.length} calibration${nTest ? ` and ${nTest} test` : ""}; ` +
      `${hasResponse() ? `${i.responseName}${i.unit ? ` in ${i.unit}` : ""}` : "no numeric response"}${study.cal.classes ? `${hasResponse() ? "; " : ", "}classes in the column "${i.className ?? "class"}"` : ""}. Computed in your browser; nothing is uploaded.`;
  }
  $("tile-rmsec-note").textContent = `${unitPrefix}calibration fit`;
  $("tile-rmsep-note").textContent = nTest ? `${unitPrefix}${nTest} test ${i.nouns}` : "no test set";
  $("ramp-unit").textContent = i.unit;
  $("share-title").textContent = `Which test ${i.nouns} drive the error`;
  $("csv-hint").textContent = `All ${n} ${i.nouns}: id, role, source row, fold, measured, predicted, residual, share of the squared test error, whether excluded and why, T² and Q with their limits${batches ? ", batch" : ""}, at full precision (as Export: Predictions).`;
  $("export-batches").hidden = !batches;
  for (const button of document.querySelectorAll(".beer-only")) button.hidden = !i.bundled;
  const full = $("preset-full");
  full.dataset.from = String(study.axis[0]);
  full.dataset.to = String(study.axis[study.axis.length - 1]);
  for (const [id, end] of [["window-from", "start"], ["window-to", "end"]]) {
    const input = $(id);
    input.min = String(Math.min(study.axis[0], study.axis[study.axis.length - 1]));
    input.max = String(Math.max(study.axis[0], study.axis[study.axis.length - 1]));
    input.step = i.bundled ? "2" : "any";
    input.setAttribute("aria-label", `Window ${end}${i.axisUnit ? ` in ${i.axisUnit}` : ""}`);
  }
  document.title = i.bundled ? "PATworks Online beer calibration" : `PATworks Online: ${i.name}`;
  const label = (id, text) => $(id).setAttribute("aria-label", text);
  label("chart-spectra", `Spectra of the calibration${nTest ? " and test" : ""} ${i.nouns}, coloured by ${i.responseName}`);
  label("chart-predicted", `Predicted against measured ${i.responseName}`);
  label("chart-residuals", `Residuals, predicted minus measured ${i.responseName}, against measured ${i.responseName}`);
  label("chart-scores", `PCA score plot, coloured by ${i.responseName}`);
  label("chart-coef", `PLS regression coefficients against ${i.axisName}`);
  $("code-hint").textContent = i.bundled
    ? "The same analysis written against patworks.js, the page's public module, with the settings above and the number of components fixed. Paste it into the browser console on this page. (examples/beer_snv_pls4.mjs in the repository runs the default 4-LV calculation under Node.) Run it here runs this code, as shown, in a worker and compares every prediction with the plots."
    : `The same analysis written against patworks.js, with the settings above and the number of components fixed. It reads ${i.plan ? `the ${i.files.length} files` : i.fileName} from the script cell, where Open spectra… attached ${i.plan ? "them" : "it"}: paste it there. Run it here runs this code, as shown, in a worker and compares every prediction with the plots.`;
  $("window-legend").textContent = i.bundled ? "Wavelength window (nm)" : i.axisUnit ? `Window (${i.axisUnit})` : "Window";
  for (const item of document.querySelectorAll(".test-only")) item.hidden = !nTest;
  $("test-set-controls").hidden = !nTest;
  $("show-test-label").hidden = !nTest;
  $("study-beer").hidden = i.bundled;
  $("footer").firstElementChild.hidden = !i.bundled;
}

/**
 * The van der Voet rule needs the engine's extras module. When a fit by it
 * failed and nothing is on screen, fit with the lowest RMSECV instead and say
 * so (`instead`: what the page does). Returns what it said, or "" when the
 * rule was not the reason (it is then kept).
 */
async function fitWithoutRule(instead) {
  if (result || state.lv !== "vandervoet") return "";
  const why = fitError;
  // A model locked with the rule: the count it chose then is that very model.
  if (opening && opened?.rule === "vandervoet") {
    bringCount(opened.pick.settings.lv, true);
    await setWindow(state.from, state.to);
    if (result) return "";
  }
  state.lv = "auto";
  await setWindow(state.from, state.to);
  if (!result) {
    state.lv = "vandervoet";
    return "";
  }
  const said = `The van der Voet rule could not be used; ${instead}.`;
  showError(said, ` ${why} Choose the rule again under Latent variables to retry.`);
  return said;
}

/** Show another study: reset the settings, restore its stored state, refit. */
async function switchStudy(next, dataset, nextInfo, { keep = false, onSwitched = null } = {}) {
  // (Another study writes to the whole page at once: not while a control is pressed.)
  while (openings.size || isPressed()) await (openings.size ? Promise.allSettled(openings) : released());
  // A file whose split was chosen in this page opens with that split (the latest of its split entries).
  const resumed = activeSplitStudy({ study: next, dataset, info: nextInfo });
  if (resumed) ({ study: next, dataset, info: nextInfo } = resumed);
  rememberStudy();
  // (A split resumed once the file's roles are unblinded has its own record, so its own design. So have roles that were locked here: they open with their own model.)
  const there = readStoreFor(nextInfo.key);
  const memory = studyRecords.get(nextInfo.key);
  const locked = next.test.y.length > 0 && !isHiddenState(resolveBlind(nextInfo.key, there, memory)) && lockedHere(mergeLogs(there?.exposures, memory?.exposures));
  const sameDesign = keep && !resumed && !locked;
  if (!sameDesign) leaveBatchDesign();
  const reason = sameDesign && study.info.batches ? typedReason(reasonInForce()) : null;
  study = next;
  study.info = nextInfo;
  studyDataset = dataset;
  result = null;
  holding = false; // (openShownModel decides for this one)
  hover = null;
  // `keep`: the same file with other roles (a split chosen or left in the page) keeps the model's settings, unless it was locked with these roles.
  Object.assign(
    state,
    keep
      ? { selected: null, ...(locked ? { recipe: null, from: study.axis[0], to: study.axis[study.axis.length - 1], lv: state.lv === "vandervoet" ? "vandervoet" : "auto" } : {}) }
      : {
          recipe: null, // (a recipe stays with the spectra it was opened for)
          from: study.axis[0],
          to: study.axis[study.axis.length - 1],
          // A count belongs to its study; the van der Voet rule applies to any.
          lv: state.lv === "vandervoet" ? "vandervoet" : "auto",
          selected: null,
          pcX: 1,
          pcY: 2,
          view: "raw",
          showTest: true,
        },
  );
  const stored = readStore();
  const record = studyRecords.get(nextInfo.key);
  state.exposures = mergeLogs(record?.exposures, stored?.exposures);
  if (!generations.has(nextInfo.key)) generations.set(nextInfo.key, stored?.generation ?? 0);
  state.audit = Boolean(record?.audit || stored?.audit) || ownExposures().length > 0;
  // The blind state is the stored one (another tab may have locked or blinded the study again since this
  // page left it) with this page's owed changes (resolveBlind); remembered state counts only without a record.
  const blindNow = resolveBlind(nextInfo.key, stored, record);
  state.blind = hasTest() && blindNow.blind;
  state.revealed = state.blind && blindNow.revealed;
  if (state.blind) state.audit = true; // (as at the start: also when the record is missing, or written without it)
  // Settings carried over must fit the new study: no more folds than rows.
  if (state.cvMethod !== "loo") state.folds = Math.max(2, Math.min(state.folds, study.cal.y.length));
  // Classes are the study's own: its class column if it has one (thresholds belong to another response).
  // A study of class labels alone (no numeric response) is classified.
  // (A classifier of a recipe, which stays in use when only the calibration and test rows change, keeps its own: it cannot give way to PLS.)
  if (!(isClassifier(state.recipe?.kind) && classesUsable(state.classes))) state.classes = study.cal.classes ? "column" : null;
  if (!state.recipe && isRecipeModel(state.model)) state.model = "pls"; // (it was the recipe's)
  if (!hasResponse()) state.model = "plsda";
  else if (state.model === "plsda" && !state.classes) state.model = "pls";
  loadCuration();
  // A study with batches has its own design (a split of the file on screen keeps the one in use).
  if (sameDesign) carryReason(reason);
  else openBatchDesign();
  openShownModel({ kept: keep && !locked && keptCount === state.lv });
  $("curation-status").textContent = "";
  scriptCell?.clear("");
  clearDisplay();
  sendStudy();
  setStudyText();
  // A band or peak normalisation the new study's spectra cannot take (its
  // positions are another study's axis values): SNV takes its place and the
  // rest of the chain is kept; the page says why, as for a link.
  const outside = state.recipe ? null : preprocessAxisProblem(state.preprocess, study.axis, info().axisUnit ?? "");
  if (outside) state.preprocess = preprocessToken({ ...parsePreprocess(state.preprocess), scatter: { method: "snv" } });
  // The blind mode box, and the banner and card of the split, are of this study from now on: with its result they would move what is below them.
  updateBlind();
  splitShown();
  onSwitched?.();
  let fitted = await setWindow(state.from, state.to);
  // As at the start: without the engine's extras module the study still opens, with the lowest RMSECV.
  const ruleLeft = fitted === false && study === next ? await fitWithoutRule(`${info().name} is shown with the lowest RMSECV`) : "";
  if (ruleLeft || (fitted === false && result && study === next)) fitted = true;
  // Without a model no redraw follows: the blind controls and the split in use still describe this study.
  if (!result) {
    updateBlind();
    splitShown();
  }
  if (outside && result) showError(`The band or peak normalisation does not fit ${info().name}; SNV takes its place.`, ` ${outside}${ruleLeft && ` ${ruleLeft}`}`);
  let storedScript = null;
  try {
    storedScript = localStorage.getItem(storeKey("script"));
  } catch {
    storedScript = null;
  }
  setScript(
    storedScript?.trim()
      ? storedScript
      : result
        ? analysisCode({ relative: true })
        : `// ${oneLine(info().name)}: ${batchRefusal ? "not fitted yet: its cross-validation splits batches (see the message under Batches). Choose there, then" : "the first fit failed (see the message above); change the settings and"} press Use the settings above.\n`,
  );
  saveExposures();
  return fitted;
}

/** Why the page cannot fit a dataset (the same rules for every kind of file), or "". */
function unfit(dataset) {
  const calibration = dataset.roles.filter((role) => role === "calibration").length;
  const missing = [];
  // Class labels alone (no numeric response) are enough: the page then classifies (PLS-DA).
  const labelsOnly = Boolean(dataset.classes) && !dataset.responseName && !dataset.y.some(Number.isFinite);
  for (let i = 0; i < dataset.rows; i++) {
    let finite = labelsOnly || Number.isFinite(dataset.y[i]);
    for (let j = 0; finite && j < dataset.cols; j++) finite = Number.isFinite(dataset.X[i * dataset.cols + j]);
    if (!finite) missing.push(dataset.ids[i]);
  }
  if (!labelsOnly && !dataset.responseName && !dataset.y.some(Number.isFinite)) return "it has no response column. The page needs reference values; spectra alone can be explored in the script cell.";
  if (missing.length) return `${missing.length} row${missing.length > 1 ? "s have" : " has"} missing or infinite values (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}).`;
  if (calibration < 6) return `it has ${calibration} calibration rows; cross-validation needs at least 6.`;
  if (dataset.cols < 10) return `its spectra have ${dataset.cols} points; the page needs at least 10.`;
  return "";
}

/**
 * Open spectra from a CSV file in the page (they stay on this device). With
 * a `sink` (the Calibration transfer card's secondary spectra), the same
 * reading and checks, then the dataset goes to the sink instead of the page.
 */
async function openSpectra(file, sink = null) {
  const status = sink?.status ?? $("file-status");
  if (file.size > MAX_FILE_BYTES) {
    status.textContent = `${file.name} is ${(file.size / 1e6).toFixed(1)} MB; files may be up to ${MAX_FILE_BYTES / 1e6} MB.`;
    return;
  }
  let text;
  let note;
  try {
    ({ text, note } = await readText(file));
  } catch (error) {
    status.textContent = `${file.name} could not be read: ${error.message}`;
    return;
  }
  let dataset;
  let group = null;
  try {
    const read = (column) => pw.datasets.fromCSV(text, { name: file.name, ...(column === null ? {} : { group: column }) });
    // Which column holds the batches is asked for the study on screen only (a secondary file has none to choose).
    const answer = sink ? { dataset: read(null), group: null } : await readWithBatches(read, file.name);
    if (answer.cancelled) {
      status.textContent = `${file.name} was not opened: no column of batches was chosen. Nothing changed.`;
      return;
    }
    if (answer.error) throw answer.error;
    ({ dataset, group } = answer);
  } catch (error) {
    status.textContent = `${file.name} was not opened. ${error.code ? `${error.code}: ` : ""}${error.message}`;
    return;
  }
  const calibration = dataset.roles.filter((role) => role === "calibration").length;
  const tests = dataset.rows - calibration;
  const why = sink ? sink.check(dataset) : unfit(dataset);
  if (why) {
    status.textContent = `${file.name} was not opened: ${why}`;
    return;
  }
  const digest = await sha256Hex(new TextEncoder().encode(text));
  if (sink) return sink.open({ dataset, digest, name: file.name, fileName: file.name, plan: null, files: { [file.name]: text }, notes: note ? [note] : [] });
  await released();
  attachedFiles.set(file.name, text);
  attachNotes = note ? [note] : [];
  showAttached();
  await switchStudy(studyFromDataset(dataset), dataset, {
    key: `csv-${digest.slice(0, 16)}`,
    name: file.name,
    noun: "sample",
    nouns: "samples",
    responseName: dataset.responseName || "response",
    className: dataset.className ?? null,
    classProblem: dataset.classProblem ?? null,
    unit: dataset.responseUnit,
    axisName: "axis",
    axisUnit: "",
    signal: "Signal",
    bundled: false,
    digest,
    fileName: file.name,
    batches: batchesOf(dataset),
    ...(group === null ? {} : { readOptions: { group } }),
  });
  status.textContent =
    `Opened ${file.name}: ${dataset.rows} spectra of ${dataset.cols} points, ${calibration} calibration${tests ? `, ${tests} test` : " (no test set: cross-validation only)"}` +
    `${dataset.groups ? `, ${dataset.groupNames().length} groups (${dataset.groupName ?? "group"})` : ""}${dataset.classes ? `, class labels in "${dataset.className}"${dataset.y.some(Number.isFinite) ? "" : " (no numeric response: PLS-DA)"}` : ""}.${dataset.classProblem ? ` ${dataset.classProblem}` : ""}${openedBatches()}${openedText()}${batchLikeResponse(dataset)} It stays on this device.${note ? ` ${note}` : ""}`;
}

// Instrument files the page opens with a reference table, by extension;
// a file of another name that starts with the OPUS signature is OPUS too.
// The contents are checked against the kind before any reader runs
// (notWhatItSays).
const FILE_KINDS = [
  ["jcamp", /\.(jdx|dx|jcamp)$/i],
  ["spc", /\.spc$/i],
  ["opus", /\.(opus|\d+)$/i],
  ["mrspectra", /\.mrspectra$/i],
  ["sidecar", /\.json$/i],
  ["table", /\.(csv|tsv|txt)$/i],
];
const kindOf = (name) => FILE_KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? "other";
const SPECTRA_KINDS = ["jcamp", "spc", "opus", "mrspectra"];
const FORMAT_NAMES = { jcamp: "JCAMP-DX", spc: "SPC", opus: "OPUS", mrspectra: "MRSpectra" };
const KINDS_TEXT = "JCAMP-DX (.jdx, .dx, .jcamp), SPC (.spc), OPUS (.0, .1, … or .opus), MRSpectra (.mrspectra, with its .json sidecar) or a reference table (.csv, .tsv, .txt)";
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const fileStemOf = (name) => name.replace(/(.)\.[^.]*$/, "$1");
// An MRSpectra binary and its sidecar pair by stem, in any case (Files may
// keep RUN1.JSON beside run1.mrspectra) and either Unicode normalisation.
const pairKey = (name) => fileStemOf(name).normalize("NFC").toLowerCase();
const TABLE_FORMAT =
  "the page needs reference values: open the spectra together with one reference table (.csv, .tsv or .txt) whose header names an id column " +
  "(id, sample, name, file or spectrum; each row's id is a spectrum's title or file name), one column of reference values headed by their name, " +
  'such as "moisture (%)", and optionally role (calibration or test) and group (group, batch, run or lot) columns. ' +
  "Spectra alone can be explored in the script cell: Attach files…, then pw.datasets.fromJCAMP, fromSPC, fromOPUS or fromMRSpectra.";

/** What some bytes look like, for messages: "an OPUS file", "JCAMP-DX text", "text", or "" when it cannot be told. */
function lookOf(bytes) {
  if (hasOpusSignature(bytes)) return "an OPUS file";
  const head = bytes.subarray(0, 4096);
  if (head.includes(0)) return "";
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
  } catch {
    return "";
  }
  if (/^\s*##/.test(text.replace(/^\uFEFF/, ""))) return "JCAMP-DX text";
  return /[\r\n]/.test(text) && !/[\x00-\x08\x0e-\x1f]/.test(text) ? "text" : "";
}

/**
 * Why a file read for the script cell (readAttachment's entry) is not of the
 * kind its name says, or "". Checked where the format allows: OPUS by its
 * signature, SPC by its version byte, JCAMP-DX as text with ##-labels, an
 * MRSpectra binary (float32 values, no signature) as neither text nor
 * another format.
 */
function notWhatItSays(name, kind, entry) {
  const { bytes, value } = entry;
  const seen = lookOf(bytes);
  const looks = seen ? `; it looks like ${seen}` : "";
  if (kind === "opus" && !hasOpusSignature(bytes)) return `${name} is not an OPUS file: it does not start with the OPUS signature (0A 0A FE FE)${looks}.`;
  if (kind === "spc" && !(bytes.length > 1 && [0x4b, 0x4c, 0x4d].includes(bytes[1]))) return `${name} is not an SPC file: its second byte is not an SPC version (4B, 4C or 4D)${looks}.`;
  // JCAMP-DX with NUL characters (UTF-16 without a byte-order mark, or a
  // binary file) is the reader's to describe (ENCODING), unless it is another format.
  const nul = typeof value !== "string" || value.includes("\0");
  if (kind === "jcamp" && (seen === "an OPUS file" || (!nul && !value.includes("##")))) return `${name} is not a JCAMP-DX file: JCAMP-DX is text of ##-labelled lines (##TITLE=, ##XYDATA=, …), and it has none${looks}.`;
  if (kind === "mrspectra" && seen) return `${name} is not an MRSpectra binary, which holds float32 values only: it looks like ${seen}.`;
  return "";
}

/**
 * Why MRSpectra spectra may be off the others' axis: fromMRSpectra leaves
 * out the points that are not finite in some MRSpectra spectrum (as
 * PATworks does), and the other readers do not. Said only when the stack
 * failed on the MRSpectra part (`failed`, the dataset the error names):
 * as the whole reason, with what to do, when with those points its axis
 * equals every other format's in every value and in unit; otherwise as a
 * note after the reader's message. Returns [before, after] the reader's
 * message ("" when the MRSpectra reader left no point out).
 */
function mrspectraGaps(plan, files, failed) {
  if (!plan.mrspectra.length) return ["", ""];
  try {
    if (READERS.mrspectra(plan.mrspectra, files).name !== failed) return ["", ""];
    const kept = pw.datasets.fromMRSpectra(plan.mrspectra.map(([name, json]) => ({ name, bytes: files[name], json: files[json] })), { missingVariables: "keep" });
    const gaps = kept.source.excludedVariables;
    if (!gaps.length) return ["", ""];
    const others = SPECTRA_KINDS.filter((kind) => kind !== "mrspectra" && plan[kind].length);
    const same = others.every((kind) => {
      const other = READERS[kind](plan[kind], files);
      return other.axisUnit === kept.axisUnit && other.axis.length === kept.axis.length && other.axis.every((x, k) => x === kept.axis[k]);
    });
    const where = gaps.slice(0, 3).map((k) => kept.axis[k]).join(", ") + (gaps.length > 3 ? ", …" : "");
    const points = `${gaps.length} point${gaps.length > 1 ? "s" : ""} (at ${where}${kept.axisUnit ? ` ${kept.axisUnit}` : ""})`;
    const formats = listed(others.map((kind) => FORMAT_NAMES[kind]));
    if (same) {
      return [
        `${points} ${gaps.length > 1 ? "are" : "is"} not finite in some MRSpectra spectrum, so the MRSpectra reader left ${gaps.length > 1 ? "them" : "it"} out of the MRSpectra spectra (as PATworks does) and not out of the ${formats} ones; ` +
          'with them, the axes would be the same. Open the MRSpectra files on their own, or read the files in the script cell (fromMRSpectra with { missingVariables: "keep" }). ',
        "",
      ];
    }
    return ["", ` Besides, ${points} not finite in some MRSpectra spectrum ${gaps.length > 1 ? "were" : "was"} left out of the MRSpectra spectra, as PATworks does.`];
  } catch {
    return ["", ""];
  }
}

/** The reader of each kind, as spectraDataset (and its script) calls it. */
const READERS = {
  jcamp: (names, files) => pw.datasets.fromJCAMP(names.map((name) => ({ name, text: files[name] }))),
  spc: (names, files) => pw.datasets.fromSPC(names.map((name) => ({ name, bytes: files[name] }))),
  opus: (names, files) => pw.datasets.fromOPUS(names.map((name) => ({ name, bytes: files[name] }))),
  mrspectra: (pairs, files) => pw.datasets.fromMRSpectra(pairs.map(([name, json]) => ({ name, bytes: files[name], json: files[json] }))),
};

/** The intensity the spectra share: JCAMP-DX ##YUNITS= when every spectrum has the same ("Absorbance"), else "Signal". */
function signalOf(dataset) {
  const units = new Set((dataset.source?.spectra ?? []).map((spectrum) => (typeof spectrum.yUnits === "string" ? spectrum.yUnits.trim() : "")));
  const [only] = units;
  return units.size === 1 && only && only.length <= 40 ? only.charAt(0).toUpperCase() + only.slice(1).toLowerCase() : "Signal";
}

/** "12 JCAMP-DX files and refs.csv": the files of a set, for messages and as the study's name (sidecars go without saying beside their MRSpectra files). */
function describeFiles(groups) {
  const parts = [];
  for (const kind of SPECTRA_KINDS) {
    const files = groups[kind];
    if (files.length === 1) parts.push(files[0].name);
    else if (files.length > 1) parts.push(`${files.length} ${FORMAT_NAMES[kind]} files`);
  }
  const binaries = new Set(groups.mrspectra.map((file) => pairKey(file.name)));
  const loose = groups.sidecar.filter((file) => !binaries.has(pairKey(file.name)));
  for (const [files, plural] of [[loose, "JSON files"], [groups.table, "tables"], [groups.other, "other files"]]) {
    if (files.length > 0 && files.length < 3) parts.push(...files.map((file) => file.name));
    else if (files.length) parts.push(`${files.length} ${plural}`);
  }
  return listed(parts);
}

/**
 * The kind of each file picked, by its name, and the first bytes of each
 * file that may be OPUS (named .opus or .0, .1, ..., a table or JSON name,
 * or of an unknown kind): such a file that starts with the OPUS signature
 * is OPUS. (JCAMP-DX, SPC and MRSpectra names that hold an OPUS file are
 * refused by notWhatItSays, saying so.) Returns { kinds, heads } (heads:
 * file -> its first 4096 bytes).
 */
async function kindsOf(list) {
  const kinds = new Map();
  const heads = new Map();
  for (const file of list) {
    let kind = kindOf(file.name);
    if (["other", "opus", "table", "sidecar"].includes(kind)) {
      try {
        heads.set(file, new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
      } catch {
        // unreadable here: read (and refused) with the others
      }
      if (kind !== "opus" && hasOpusSignature(heads.get(file) ?? new Uint8Array())) kind = "opus";
    }
    kinds.set(file, kind);
  }
  return { kinds, heads };
}

/**
 * Open spectra from the files picked with Open spectra…: one CSV as always
 * (a numbered name such as beer.1 included, unless the file starts with the
 * OPUS signature), or instrument files and a reference table.
 */
async function openSpectraFiles(list, sink = null) {
  if (outdated) {
    (sink?.status ?? $("file-status")).textContent = `${list.map((f) => f.name).join(", ")} not opened: ${OUTDATED}`;
    return;
  }
  const { kinds, heads } = await kindsOf(list);
  if (list.length === 1) {
    const [file] = list;
    const kind = kinds.get(file);
    const unsignedNumber = kind === "opus" && /\.\d+$/.test(file.name) && heads.has(file) && !hasOpusSignature(heads.get(file));
    if (kind === "table" || kind === "other" || unsignedNumber) return openSpectra(file, sink);
  }
  return openSpectraSet(list, kinds, heads, sink);
}

/**
 * Open instrument files (JCAMP-DX, SPC, OPUS, MRSpectra with their
 * sidecars) with one reference table in the page. The files are attached
 * to the script cell as scripts see them, the dataset is built from exactly
 * those values (spectraDataset), and the study is keyed by the SHA-256 of a
 * sha256sum-style listing of every file, sorted by name.
 */
async function openSpectraSet(list, kinds, heads = new Map(), sink = null) {
  const status = sink?.status ?? $("file-status");
  const groups = { jcamp: [], spc: [], opus: [], mrspectra: [], sidecar: [], table: [], other: [] };
  for (const file of list) groups[kinds.get(file)].push(file);
  for (const files of Object.values(groups)) files.sort(byName);
  const what = describeFiles(groups);
  const refuse = (why) => {
    status.textContent = `${what} ${list.length === 1 ? "was" : "were"} not opened: ${why}`;
  };
  const names = list.map((file) => file.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) return refuse(`two of the files are called ${twice}.`);
  const some = (files) => {
    const named = files.map((file) => file.name);
    return `${listed(named.slice(0, 5))}${named.length > 5 ? " and others" : ""} ${named.length > 1 ? "are" : "is"}`;
  };
  if (groups.other.length) return refuse(`${some(groups.other)} not ${KINDS_TEXT}.`);
  // A file named as OPUS that does not start with its signature, said
  // before anything else (it is not the spectra file it seems).
  for (const file of groups.opus) {
    const head = heads.get(file);
    if (head && !hasOpusSignature(head)) return refuse(notWhatItSays(file.name, "opus", { bytes: head, value: null }));
  }
  const spectraFiles = SPECTRA_KINDS.flatMap((kind) => groups[kind]);
  // MRSpectra: each binary with the sidecar of its name (run1.json for
  // run1.mrspectra, in any case); two files of one stem are ambiguous.
  for (const kind of ["mrspectra", "sidecar"]) {
    const seen = new Map();
    for (const file of groups[kind]) {
      const other = seen.get(pairKey(file.name));
      if (other) {
        // Names equal after NFC differ only in how their accents are encoded (as iPadOS may write them).
        const accents = other.name.normalize("NFC") === file.name.normalize("NFC");
        const how = accents ? "spelled with different Unicode accent forms (NFC and NFD), which look the same" : "of one name in different cases";
        return refuse(
          `${other.name} and ${file.name} are ${kind === "sidecar" ? "two sidecars" : "two MRSpectra binaries"} ${how} (${kind === "sidecar" ? "the binary is" : "their sidecars are"} paired by name, whatever the case or accent form), so it is not clear which ${kind === "sidecar" ? "one to read" : "the sidecar describes"}. Pick one of them.`,
        );
      }
      seen.set(pairKey(file.name), file);
    }
  }
  const sidecars = new Map(groups.sidecar.map((file) => [pairKey(file.name), file]));
  const lonely = groups.mrspectra.filter((file) => !sidecars.has(pairKey(file.name)));
  if (lonely.length) {
    const needed = lonely.map((file) => `${fileStemOf(file.name)}.json`);
    return refuse(`${some(lonely)} without ${lonely.length > 1 ? "their sidecars" : "its sidecar"} (${listed(needed.slice(0, 5))}${needed.length > 5 ? ", …" : ""}): an MRSpectra binary is read with the JSON file of its name, which gives its shape and axis. Pick both.`);
  }
  const binaries = new Set(groups.mrspectra.map((file) => pairKey(file.name)));
  const loose = groups.sidecar.filter((file) => !binaries.has(pairKey(file.name)));
  if (loose.length) {
    return refuse(`${some(loose)} not the sidecar of an MRSpectra file picked with ${loose.length > 1 ? "them" : "it"} (run1.json goes with run1.mrspectra). A saved analysis opens with Open analysis….`);
  }
  if (!spectraFiles.length) return refuse("open one CSV file of spectra at a time, or instrument files (JCAMP-DX, SPC, OPUS or MRSpectra) together with one reference table.");
  if (!groups.table.length) return refuse(TABLE_FORMAT);
  if (groups.table.length > 1) return refuse(`there are ${groups.table.length} tables; open the spectra with exactly one reference table.`);
  // Sizes, before anything is read: each file, all of them (they are
  // attached to the script cell), and each reader's own limit.
  const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
  const big = list.find((file) => file.size > MAX_FILE_BYTES);
  if (big) return refuse(`${big.name} is ${mb(big.size)}; files may be up to ${MAX_FILE_BYTES / 1e6} MB.`);
  const total = list.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_ATTACHED_BYTES) return refuse(`they are ${mb(total)} together; files may be up to ${MAX_FILE_BYTES / 1e6} MB each, ${MAX_ATTACHED_BYTES / 1e6} MB in all.`);
  for (const [kind, limit] of [["jcamp", JCAMP_LIMITS.characters], ["spc", SPC_LIMITS.bytes], ["opus", OPUS_LIMITS.bytes], ["mrspectra", MRSPECTRA_LIMITS.bytes]]) {
    const size = groups[kind].reduce((sum, file) => sum + file.size, 0);
    if (size > limit) return refuse(`the ${FORMAT_NAMES[kind]} files are ${mb(size)} together; the reader takes up to ${limit / 1e6} MB.`);
  }
  const bigSidecar = groups.sidecar.find((file) => file.size > MRSPECTRA_LIMITS.metadata);
  if (bigSidecar) return refuse(`${bigSidecar.name} is ${mb(bigSidecar.size)}; an MRSpectra sidecar may be up to ${mb(MRSPECTRA_LIMITS.metadata)}.`);

  status.textContent = `Reading ${what}…`;
  const read = new Map();
  const windows1252 = [];
  for (const file of [...list].sort(byName)) {
    try {
      const entry = await readAttachment(file);
      read.set(file.name, entry);
      if (entry.windows1252) windows1252.push(file.name);
    } catch (error) {
      return refuse(`${file.name} could not be read: ${error.message}`);
    }
  }
  for (const kind of SPECTRA_KINDS) {
    for (const file of groups[kind]) {
      const why = notWhatItSays(file.name, kind, read.get(file.name));
      if (why) return refuse(why);
    }
  }
  const plan = {
    jcamp: groups.jcamp.map((file) => file.name),
    spc: groups.spc.map((file) => file.name),
    opus: groups.opus.map((file) => file.name),
    mrspectra: groups.mrspectra.map((file) => [file.name, sidecars.get(pairKey(file.name)).name]),
    table: groups.table[0].name,
  };
  if (typeof read.get(plan.table).value !== "string") return refuse(`${plan.table} is not text, so it cannot be the reference table.`);
  const files = Object.fromEntries([...read].map(([name, entry]) => [name, entry.value]));
  const formats = SPECTRA_KINDS.filter((kind) => groups[kind].length).map((kind) => FORMAT_NAMES[kind]);
  let dataset;
  try {
    const read = (column) => spectraDataset(column === null ? plan : { ...plan, group: column }, files);
    const answer = sink ? { dataset: read(null), group: null } : await readWithBatches(read, plan.table);
    if (answer.cancelled) return refuse(`no column of batches was chosen in ${plan.table}. Nothing changed.`);
    if (answer.error) throw answer.error;
    dataset = answer.dataset;
    if (answer.group !== null) plan.group = answer.group;
  } catch (error) {
    const columns = (list) => `${list.slice(0, 5).map((c) => `"${c}"`).join(", ")}${list.length > 5 ? ", …" : ""}`;
    if (error.code === "MISSING_REFERENCE") {
      const ids = error.details?.ids ?? [];
      return refuse(
        `${ids.length} spectr${ids.length > 1 ? "a have" : "um has"} no row in ${plan.table} (${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ", …" : ""}). ` +
          (error.details?.note ? `${error.details.note} ` : "") +
          "A row's id must be the spectrum's id: its title, or its file name (with #k for the k-th spectrum of a file); a file with one spectrum may also be named without its extension.",
      );
    }
    // Table problems in the page's words: it takes no options.
    if (error.code === "SPECTRA_NOT_TABLE") {
      return refuse(`${plan.table} holds spectra (${error.details?.columns ?? "many"} columns headed by numbers), not reference values. Open a spectra CSV file on its own; with instrument files, pick a reference table: an id column and one column of reference values.`);
    }
    if (error.code === "AMBIGUOUS_GROUP" && error.details?.columns) {
      return refuse(`in ${plan.table}, several columns could define the groups (${columns(error.details.columns)}); keep one of them in the table, or rename the others.`);
    }
    if (error.code === "AMBIGUOUS_RESPONSE" && error.details?.columns && !error.details.counter) {
      return refuse(`in ${plan.table}, several columns could be the reference values (${columns(error.details.columns)}); keep only one besides id, role and group (a column with an empty header is ignored).`);
    }
    if (error.code === "AXIS_MISMATCH" && formats.length > 1 && error.details?.dataset) {
      const [before, after] = mrspectraGaps(plan, files, error.details.dataset);
      return refuse(`the ${listed(formats)} spectra are not on one axis, and spectra are never resampled. ${before}${error.message}${after}`);
    }
    if (error.code === "DUPLICATE_ID" && formats.length > 1 && typeof error.details?.id === "string" && / of the stack\)/.test(error.message)) {
      // Which readers gave that id (each read again alone, only now).
      const owners = SPECTRA_KINDS.filter((kind) => {
        if (!groups[kind].length) return false;
        try {
          return READERS[kind](plan[kind], files).ids.includes(error.details.id);
        } catch {
          return false;
        }
      }).map((kind) => `${kind === "jcamp" ? "a" : "an"} ${FORMAT_NAMES[kind]}`);
      return refuse(
        `two spectra have the id "${error.details.id}"${owners.length > 1 ? ` (${listed(owners)} spectrum)` : ""}, and each spectrum needs its own. ` +
          "A spectrum's id is its title, or its file name when titles are missing or repeat (a JCAMP-DX file exported from OPUS often has the OPUS file's name as its title): rename one of the files, or open them separately.",
      );
    }
    if (error.code === "BLOCK_MISMATCH") {
      return refuse(
        `the OPUS files do not hold the same kind of spectrum (${error.message.replace(/; name the block to read with .*$/, "").replace(/^The /, "the ")}). ` +
          'Open files of one kind together; to choose the block, read them in the script cell with pw.datasets.fromOPUS(…, { block: "a" }).',
      );
    }
    return refuse(`${error.code ? `${error.code}: ` : ""}${error.message}`);
  }
  const why = sink ? sink.check(dataset) : unfit(dataset);
  if (why) return refuse(why.replace(/^it has (\d+) calibration rows/, "there are $1 calibration rows").replace(/^its spectra have /, "the spectra have "));

  const listing = [];
  for (const name of [...read.keys()].sort()) listing.push(`${await sha256Hex(read.get(name).bytes)}  ${name}\n`);
  const digest = await sha256Hex(new TextEncoder().encode(listing.join("")));
  if (sink) {
    const notes = windows1252.length ? [windows1252Note(windows1252)] : [];
    return sink.open({ dataset, digest, name: what, fileName: null, plan, files: Object.fromEntries([...read].map(([name, entry]) => [name, entry.value])), notes });
  }
  await released();
  for (const [name, entry] of read) attachedFiles.set(name, entry.value);
  const notes = windows1252.length ? [windows1252Note(windows1252)] : [];
  attachNotes = notes;
  showAttached();
  await switchStudy(studyFromDataset(dataset), dataset, {
    key: `spectra-${digest.slice(0, 16)}`,
    name: what,
    noun: "sample",
    nouns: "samples",
    responseName: dataset.responseName || "response",
    className: dataset.className ?? null,
    classProblem: dataset.classProblem ?? null,
    unit: dataset.responseUnit,
    // The page writes axis names in lower case ("wavelength"), names ("Raman shift") as they are.
    axisName: !dataset.axisName ? "axis" : /^Raman\b/.test(dataset.axisName) ? dataset.axisName : dataset.axisName.charAt(0).toLowerCase() + dataset.axisName.slice(1),
    axisUnit: dataset.axisUnit ?? "",
    signal: signalOf(dataset),
    bundled: false,
    digest,
    fileName: null,
    files: [...read.keys()].sort(),
    batches: batchesOf(dataset),
    ...(plan.group === undefined ? {} : { readOptions: { group: plan.group } }),
    plan,
  });
  const calibration = dataset.roles.filter((role) => role === "calibration").length;
  const tests = dataset.rows - calibration;
  const { ignored, byFileName } = dataset.source.references;
  const axis = dataset.axis;
  const axisNames = dataset.source.axisNames ?? [];
  // What a reader chose on its own: the OPUS block, the MRSpectra points left out.
  const parts = Array.isArray(dataset.source.parts) ? dataset.source.parts : [dataset.source];
  const blocks = [...new Set(parts.filter((part) => part?.format === "opus").flatMap((part) => part.spectra.map((record) => record.block)))];
  const dropped = parts.find((part) => part?.format === "mrspectra")?.excludedVariables ?? [];
  status.textContent =
    `Opened ${what}: ${dataset.rows} spectra of ${dataset.cols} points (${axis[0]}–${axis[axis.length - 1]}${dataset.axisUnit ? ` ${dataset.axisUnit}` : ""}), ` +
    `${calibration} calibration${tests ? `, ${tests} test` : " (no test set: cross-validation only)"}` +
    `${dataset.groups ? `, ${dataset.groupNames().length} groups (${dataset.groupName ?? "group"})` : ""}` +
    `${dataset.classes ? `, class labels in "${dataset.className}"${dataset.y.some(Number.isFinite) ? "" : " (no numeric response: PLS-DA)"}` : ""}.` +
    `${dataset.classProblem ? ` ${dataset.classProblem}` : ""}` +
    `${byFileName.length ? ` ${byFileName.length} matched ${byFileName.length > 1 ? "their rows" : "its row"} by file name.` : ""}` +
    `${ignored.length ? ` ${ignored.length} row${ignored.length > 1 ? "s" : ""} of ${plan.table} had no spectrum and ${ignored.length > 1 ? "were" : "was"} ignored (${ignored.slice(0, 5).join(", ")}${ignored.length > 5 ? ", …" : ""}).` : ""}` +
    `${axisNames.length > 1 ? ` The files call the axis ${listed(axisNames.map((name) => `"${name}"`))}; it is called "${dataset.axisName}" here.` : ""}` +
    `${blocks.length ? ` OPUS block read: ${listed(blocks.map((block) => `"${block}"`))} (PATworks' automatic choice).` : ""}` +
    `${dropped.length ? ` ${dropped.length} point${dropped.length > 1 ? "s" : ""} not finite in some MRSpectra spectrum ${dropped.length > 1 ? "were" : "was"} left out, as PATworks does.` : ""}` +
    `${openedBatches()}${openedText()}${batchLikeResponse(dataset)}` +
    ` They stay on this device.${notes.length ? ` ${notes.join(" ")}` : ""}`;
}

// ---------------------------------------------------------------- offline

/**
 * Keep an offline copy (sw.js). Once the page has started online, ask the
 * service worker to refresh the whole copy, so offline it is this build.
 * Where service workers are unavailable (an embedded frame, private
 * browsing) the page simply works online only.
 */
/** The service worker protocol (sw.js PROTOCOL) whose copy holds every file of this version. */
const OFFLINE_PROTOCOL = 15;

async function registerOffline() {
  const status = $("offline-status");
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  const time = (iso) => new Date(iso).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  const where = standalone ? "this Home Screen app" : "this browser";
  let refreshAsked = false;
  navigator.serviceWorker.addEventListener("message", ({ data, source }) => {
    if (data?.type === "refreshed") status.textContent = `Offline copy of this build saved in ${where}, ${time(data.at)}.`;
    else if (data?.type === "refresh-failed") status.textContent = `The offline copy could not be updated (${data.message}); the previous one, if any, is kept.`;
    else if (data?.type === "status") {
      const extrasMissing = data.missing?.some((file) => file.startsWith("pkg/patworks_extra"));
      status.textContent = data.missing?.length
        ? `The offline copy in ${where} is from an earlier version and lacks ${data.missing.length} files of this one: offline, ${
            extrasMissing
              ? "the functions in the engine's extras module (diagnostics, workflows, PLS-DA, interval searches, transfer, monitoring models, sample selection, regression statistics) are"
              : "the parts added since then are"
          } unavailable until it is updated with a network.`
        : data.at
          ? `Offline copy in ${where} from ${time(data.at)}.`
          : navigator.onLine
            ? "Saving an offline copy…"
            : `No offline copy in ${where} yet: open it once with a network.`;
      // Only a worker of this version refreshes: an older one, still active
      // while this version installs, would save a copy of the wrong files
      // (the protocol is sw.js's, raised whenever its file list changes).
      if (data.protocol >= OFFLINE_PROTOCOL && navigator.onLine && !refreshAsked) {
        refreshAsked = true;
        source?.postMessage({ type: "refresh" });
      }
    }
  });
  // The new worker takes over once installed: ask it.
  navigator.serviceWorker.addEventListener("controllerchange", () => navigator.serviceWorker.controller?.postMessage({ type: "status" }));
  try {
    const registration = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    const worker = registration.active ?? navigator.serviceWorker.controller;
    worker?.postMessage({ type: "status" });
  } catch {
    status.textContent = "";
  }
}

// ---------------------------------------------------------------- calibration/test split (split-card.js)
//
// A split chosen in the page (Kennard-Stone or DUPLEX, pw.selectSamples) is
// a study of its own: the file's rows with other roles, keyed
// `<the file's key>~split-<16 hex digits of the test ids' SHA-256>`, with its
// own blind state and logs in its own record (`…:logs:v4` of that key). So an
// entry about one test set never counts for another: the file's record (and
// any other split's) is not touched, and an entry signed for one record is a
// copied entry in any other (the study key is in every signature). The file's
// record never holds a split entry, so a page of an earlier build, which
// reads only that record, never sees one.
//
// Its record starts with a signed "split applied" entry (method, options,
// test ids, and whether test results of the file had been seen), followed by
// the exclusions carried over from the study on screen; leaving it (another
// split, or Restore the file's roles) adds "split left". The split in use is
// the latest of these entries over every split of the file (by sequence
// number): reopening the file, Back to beer and a reload return to it. Once
// test results of the file have been seen (on screen in this tab, or any own
// blind-mode entry or a lock in the file's record or a split's), a change of
// split is made only when the person confirms it, and is logged as "split
// changed after test results were seen" in the blind-mode log of the split
// chosen (and of the split left).

const SPLIT_NAMES = { "kennard-stone": "Kennard–Stone", duplex: "DUPLEX" };
const SPLIT_SPACES = ["file", "model", "scores"];
const SPLIT_SEEN = "split changed after test results were seen";
// A change of split after an earlier split of the file, with no test results seen: said so, never as seen.
const SPLIT_AGAIN = "split chosen again after an earlier split: results may have been seen";
const SPLIT_MAX_IDS = 100000;
/** The first 16 hex digits of the SHA-256 of the test ids (in the file's order). */
const splitDigest = (testIds) => hexOf(sha256Sync(new TextEncoder().encode(JSON.stringify(testIds)))).slice(0, 16);
const splitKeyOf = (baseKey, testIds) => `${baseKey}~split-${splitDigest(testIds)}`;
const isSplitKey = (key) => /~split-[0-9a-f]{16}$/.test(key);
const baseKeyOf = (key) => key.replace(/~split-[0-9a-f]{16}$/, "");

/**
 * A split as logged and saved, its fields in a fixed order (they are
 * signed), or null when malformed: method, space ("file": the spectra as in
 * the file; "model": as the model saw them, window and preprocessing;
 * "scores": their PCA scores), count (rows selected for calibration), the
 * test ids (in the file's order), the rows that were not candidates (the
 * excluded ones), scale, and for "model" and "scores" the preprocessing,
 * window and kept variable ranges; for "scores" components and solver.
 */
function cleanSplit(split) {
  if (!split || typeof split !== "object") return null;
  const ids = (list) =>
    Array.isArray(list) && list.length <= SPLIT_MAX_IDS && list.every((id) => typeof id === "string" && id && id.length <= MAX_ID) && new Set(list).size === list.length ? list.slice() : null;
  const testIds = ids(split.testIds);
  const notCandidates = ids(split.notCandidates ?? []);
  if (!testIds?.length || !notCandidates || !Object.hasOwn(SPLIT_NAMES, split.method) || !SPLIT_SPACES.includes(split.space)) return null;
  if (!Number.isSafeInteger(split.count) || split.count < 1 || notCandidates.some((id) => testIds.includes(id))) return null;
  const out = { method: split.method, space: split.space, count: split.count, testIds, notCandidates, scale: split.scale === true };
  if (split.space !== "file") {
    if (!isPreprocessToken(split.preprocess) || !Number.isFinite(split.from) || !Number.isFinite(split.to)) return null;
    if (split.ranges !== null && split.ranges !== undefined && !(Array.isArray(split.ranges) && split.ranges.every(isRange))) return null;
    Object.assign(out, { preprocess: canonicalPreprocess(split.preprocess), from: split.from, to: split.to, ranges: split.ranges ? cleanRanges(split.ranges) : null });
  }
  if (split.space === "scores") {
    if (!Number.isInteger(split.components) || split.components < 1 || split.components > 50 || !["auto", "full"].includes(split.solver)) return null;
    Object.assign(out, { components: split.components, solver: split.solver });
  }
  return out;
}

/** "DUPLEX on the spectra as the model saw them (SNV, 400–2250 nm), 15 test of 60 candidates". */
function splitWords(split) {
  const model = () => `${describePreprocess(split.preprocess)}, ${axisRange(split.from, split.to)}${split.ranges ? ", without excluded variables" : ""}`;
  const space =
    split.space === "file"
      ? "the spectra as in the file"
      : split.space === "model"
        ? `the spectra as the model saw them (${model()})`
        : `${split.components} PCA scores (${split.solver === "full" ? "full SVD" : "auto solver"}) of the spectra as the model saw them (${model()})`;
  return `${SPLIT_NAMES[split.method]} on ${space}${split.scale ? ", each variable scaled" : ""}, ${split.testIds.length} test of ${split.count + split.testIds.length} candidates`;
}
function splitLogText(entry, time) {
  const what =
    entry.action === "split applied"
      ? `Split applied: ${splitWords(entry.split)}; test ${idList(entry.split.testIds, `rows`)}`
      : `Split left${entry.to ? ` for ${entry.to}` : ""}: ${SPLIT_NAMES[entry.split.method]}, ${entry.split.testIds.length} test`;
  const previewed = entry.previewed > 1 ? `; ${entry.previewed} splits previewed` : "";
  const late = entry.testSeen ? "; test results had been seen" : entry.chosenAgain ? `; ${SPLIT_AGAIN}` : "";
  return `${what}${quoted(entry.reason)}${entry.file ? ` by opening ${entry.file}` : ""}, ${time(entry.at)}${previewed}${late}${provenanceText(entry)}`;
}
/** The subject column of the curation log's CSV for a split entry. */
const splitSubject = (entry) => `${entry.split.method} split, ${entry.split.testIds.length} test (${splitDigest(entry.split.testIds)})${entry.to ? `, left for ${entry.to}` : ""}`;

/** The split on screen as saved files, recipes and checks give it. */
function splitRecord() {
  const split = info().split;
  return {
    ...cleanSplit(split), chosenIn: "page", key: split.key, appliedAt: split.appliedAt, afterTestResultsSeen: split.testSeen, chosenAgain: split.chosenAgain, previewed: split.previewed,
    ...(split.file ? { byOpening: split.file } : {}),
  };
}

/** The file on screen with its own roles: { study, dataset, info }. */
const splitBase = () => info().split?.base ?? { study, dataset: studyDataset, info: info() };

/** The selectSamples call of a split: its dataset, options, and both as code (`file` is the file's dataset there). */
function splitCall(split, file) {
  const preprocessed = split.space !== "file";
  const steps = preprocessed ? apiSteps(split.preprocess, split.ranges) : [];
  const included = split.notCandidates.length ? file.ids.filter((id) => !split.notCandidates.includes(id)) : null;
  const options = {
    count: split.count,
    method: split.method,
    ...(steps.length ? { steps: steps.map((s) => s.step()) } : {}),
    ...(split.space === "scores" ? { on: "scores", components: split.components, solver: split.solver } : {}),
    ...(split.scale ? { scale: true } : {}),
    ...(included ? { included } : {}),
  };
  const code =
    `{ count: ${split.count}, method: "${split.method}"${steps.length ? `, steps: [${steps.map((s) => s.code).join(", ")}]` : ""}` +
    `${split.space === "scores" ? `, on: "scores", components: ${split.components}, solver: "${split.solver}"` : ""}${split.scale ? ", scale: true" : ""}` +
    `${included ? `, included: file.ids.filter((id) => !${JSON.stringify(split.notCandidates)}.includes(id))` : ""} }`;
  return { data: preprocessed ? file.window(split.from, split.to) : file, dataCode: preprocessed ? `file.window(${split.from}, ${split.to})` : "file", options, code };
}
/** pw.selectSamples for a split's options (its test ids are not used). */
function splitSelection(split, file) {
  const { data, options } = splitCall(split, file);
  return pw.selectSamples(data, options);
}

/** The generated code's source lines with the split: selectSamples, checked against the logged test ids, then assignRoles. */
function splitSource(source, shown) {
  const split = info().split;
  const match = split && /^const data = ([\s\S]*)\.window\(([^()]*)\);$/.exec(source[source.length - 1]);
  if (!match) return source;
  const call = splitCall(split, split.base.dataset);
  return [
    ...source.slice(0, -1),
    `const file = ${match[1]};`,
    `// The calibration/test split chosen in this page, not the file's roles: ${oneLine(splitWords(split))}.`,
    `// selectSamples measures distances between spectra (or their PCA scores) only; the reference values play no part.`,
    ...(split.method === "kennard-stone" ? [`// Kennard-Stone puts the extreme rows in calibration, so the test rows are interior and the test error is optimistic.`] : []),
    `const testIds = ${JSON.stringify(split.testIds)};`,
    `const split = await pw.selectSamples(${call.dataCode}, ${call.code});`,
    `if (JSON.stringify(split.testIds) !== JSON.stringify(testIds)) throw new Error("selectSamples gives another split than the one chosen in the page.");`,
    `const data = file.assignRoles({ ids: file.ids.filter((id) => !testIds.includes(id)), testIds }).window(${match[2]});`,
  ];
}

/**
 * The file with a split's roles: test ids to test, every other row
 * calibration (also an excluded row that the file calls test). Null when the
 * split does not fit the file.
 */
function splitStudy(base, split, meta = {}) {
  const ids = base.dataset.ids;
  const known = new Set(ids);
  if (!split || [...split.testIds, ...split.notCandidates].some((id) => !known.has(id))) return null;
  if (ids.length - split.notCandidates.length - split.testIds.length !== split.count) return null;
  const test = new Set(split.testIds);
  const testIds = ids.filter((id) => test.has(id));
  if (JSON.stringify(testIds) !== JSON.stringify(split.testIds)) return null;
  const dataset = base.dataset.assignRoles({ ids: ids.filter((id) => !test.has(id)), testIds });
  const key = splitKeyOf(base.info.key, testIds);
  const next = studyFromDataset(dataset);
  return {
    study: next,
    dataset,
    info: {
      ...base.info,
      key,
      // The record's name, so storage warnings (of any build) tell it from the file's.
      recordName: `${base.info.name}, split chosen in the page (${SPLIT_NAMES[split.method]}, ${testIds.length} test)`,
      split: { ...split, key, baseKey: base.info.key, appliedAt: meta.at ?? null, testSeen: meta.testSeen === true, chosenAgain: meta.chosenAgain === true, previewed: meta.previewed ?? 0, file: meta.file ?? null, base },
    },
  };
}

// Studies whose test results this tab has shown (blind mode off, or unlocked);
// kept in storage too (the file's split notes), so a reload or another tab knows.
const seenKeys = new Set();

/**
 * A file's split notes, beside its records (`…:split-notes:v1`; no page of an
 * earlier build reads them): markers that test results of the file (or of one
 * of its splits) were shown on screen, and the distinct splits previewed.
 * Each is signed (an HMAC under this browser's secret) when the browser has
 * one; a "shown" note does not make the secret (a page only looked at makes
 * none). A note can only make the page more cautious (seen; more previews),
 * so every well-formed note counts, signed or not. Writes are unions.
 */
const notesKey = (baseKey) => `patworks-online:${baseKey}:split-notes:v1`;
const noteMac = (baseKey, kind, value, at, keyBytes) => hmacHex(JSON.stringify(["split-note", baseKey, kind, value, at]), keyBytes);
function readNotes(baseKey) {
  const raw = readJson(notesKey(baseKey)) ?? {};
  const valid = (list) => (Array.isArray(list) ? list : []).filter((n, i, all) => n && typeof n.value === "string" && n.value.length <= 300 && cleanTime(n.at) && all.findIndex((m) => m?.value === n.value) === i);
  return { shown: valid(raw.shown), previews: valid(raw.previews) };
}
/** Add a note (once per value); false when it cannot be stored. */
function addNote(baseKey, kind, value) {
  const field = kind === "shown" ? "shown" : "previews";
  const held = readNotes(baseKey);
  if (held[field].some((n) => n.value === value)) return true;
  const key = secret({ create: kind !== "shown" });
  const at = new Date().toISOString();
  const next = { ...held, [field]: [...held[field], { value, at, ...(key ? { mac: noteMac(baseKey, kind, value, at, key) } : {}) }] };
  try {
    localStorage.setItem(notesKey(baseKey), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
/** Distinct splits of a file previewed in this browser (by their test ids). */
const previewCount = (baseKey) => readNotes(baseKey).previews.length;

/** The keys of every split of a file this browser holds (in storage, in memory, on screen). */
function splitFamily(baseKey) {
  const keys = new Set();
  const add = (key) => typeof key === "string" && isSplitKey(key) && baseKeyOf(key) === baseKey && keys.add(key);
  try {
    for (let i = 0; i < localStorage.length; i++) add(/^patworks-online:(.+):logs:v4$/.exec(localStorage.key(i) ?? "")?.[1]);
  } catch {
    // no storage
  }
  for (const key of [...studyRecords.keys(), ...curationRecords.keys(), ...seenKeys]) add(key);
  if (study?.info) add(info().key);
  return [...keys];
}
/** This browser's own split entries of a split's record (stored, read afresh with `fresh`, and what the page holds). */
function splitEntriesOf(key, { fresh = false } = {}) {
  const own = (log) => (log ?? []).filter((entry) => entry.split && isOwn(entry) && splitKeyOf(baseKeyOf(key), entry.split.testIds) === key);
  const held = study?.info?.key === key ? state.curationLog : curationRecords.get(key)?.log;
  return mergeCurationLogs(own(readRecord(key, { fresh })?.curation), own(held));
}
/** The latest own split entry over a file's splits ({ key, entry }), or null. */
function latestSplitEntry(baseKey, options) {
  let latest = null;
  for (const key of splitFamily(baseKey)) for (const entry of splitEntriesOf(key, options)) if (!latest || byOrder(latest.entry, entry) < 0) latest = { key, entry };
  return latest;
}
/** The split in use for a file: the latest own split entry over its splits, if it applies one. */
function activeSplit(baseKey, options) {
  const latest = latestSplitEntry(baseKey, options);
  return latest?.entry.action === "split applied" ? latest : null;
}
/** Has this file had a split chosen in this browser before (whose results may have been seen)? */
const splitBefore = (baseKey) => splitFamily(baseKey).some((key) => splitEntriesOf(key).some((entry) => entry.action === "split applied"));
/** Is the split in use (in storage, read afresh) the one on screen? A tab whose split was changed in another tab is stale. */
const splitInUseHere = () => (activeSplit(splitBase().info.key, { fresh: true })?.key ?? splitBase().info.key) === info().key;
/** A file (with its own roles) as the split in use for it, or null. */
function activeSplitStudy(base) {
  if (base.info.split || isSplitKey(base.info.key)) return null;
  // While the file's own test set is blind, its split is not resumed (it would show the references of the
  // file's test rows, as B1 refuses): the file's roles are shown, and the card says the split waits.
  if (fileRecordHidden(base.info.key)) return null;
  const active = activeSplit(base.info.key);
  const next = active && splitStudy(base, active.entry.split, { at: active.entry.at, testSeen: active.entry.testSeen, chosenAgain: active.entry.chosenAgain, previewed: active.entry.previewed, file: active.entry.file });
  return next?.info.key === active?.key ? next : null;
}
/**
 * The file's own roles were just unblinded in this tab (Lock, or blind mode
 * off; logged in the file's blind-mode log): a split in use for the file that
 * was not resumed while they were blind (activeSplitStudy) is shown again at
 * once, as a reload would show it, with its own record's blind state and
 * logs. Nothing new is logged for the switch itself (a reload logs none
 * either); the file's status line says it.
 */
async function resumeSplitAfterUnblind() {
  if (outdated || !study?.info || info().split || !result || holdWrites || splitBusy) return;
  const base = splitBase();
  if (fileRecordHidden(base.info.key) || !activeSplit(base.info.key, { fresh: true })) return;
  if (!activeSplitStudy(base)) return;
  setSplitBusy(true);
  try {
    // The unblinding is stored in the file's record first (its write waits for the record's lock and is
    // dropped once another study is on screen): if it cannot be stored, the page stays on the file's roles.
    const saved = await saveLogs();
    await released(); // (its lock is given back)
    if (!saved || outdated || holdWrites || info().key !== base.info.key || fileRecordHidden(base.info.key) || !activeSplitStudy(base)) return;
    // (The study as it is now: other batches can have been given while the write waited.)
    const now = splitBase();
    await switchStudy(now.study, now.dataset, now.info, { keep: true });
  } finally {
    setSplitBusy(false);
  }
  if (info().split && info().split.baseKey === base.info.key) $("file-status").textContent = `The file's own test results are no longer blind (in its blind-mode log), so the split chosen in this page for it is back: ${splitWords(info().split)}.${openedText()}`;
}
/** resumeSplitAfterUnblind from an event handler: a failure is said on the status line, never left unhandled. */
function resumeSplitLater() {
  resumeSplitAfterUnblind().catch((error) => {
    $("file-status").textContent = `The split chosen in this page for this file could not be shown again (${error?.message ?? error}); reload to return to it.`;
  });
}
/** Is a file's own test set blind (hidden until locked)? From the page while it is on screen and fitted, else from its record. */
function fileRecordHidden(baseKey) {
  if (study?.info?.key === baseKey && result) return Boolean(state.blind && !state.revealed) || heldBack();
  return isHiddenState(resolveBlind(baseKey, readRecord(baseKey), studyRecords.get(baseKey)));
}
/** A sequence number after every own curation entry of the file and its splits. */
function familyNextSeq(baseKey) {
  const keys = [baseKey, ...splitFamily(baseKey)];
  return nextSeq(...keys.flatMap((key) => [readRecord(key)?.curation, key === info().key ? state.curationLog : curationRecords.get(key)?.log]));
}

/**
 * Have test results of this file been seen, with any of its roles: on screen
 * now, a signed "shown" note (written the first time they were on screen, in
 * any tab, kept across reloads), or this browser's own blind-mode entries or
 * a lock in the file's record or a split's? Copied entries never count.
 */
function familySeen() {
  if (!study?.info) return false;
  if (testSeen()) return true;
  const baseKey = splitBase().info.key;
  if (readNotes(baseKey).shown.length) return true;
  return [baseKey, ...splitFamily(baseKey)].some((key) => {
    const record = readRecord(key);
    return seenKeys.has(key) || record?.revealed === true || ownExposures(record?.exposures ?? []).length > 0 || ownExposures(studyRecords.get(key)?.exposures ?? []).length > 0;
  });
}
/** Does the blind-mode log run, for the study on screen or the same file with other roles? */
const familyAudit = () => state.audit || [splitBase().info.key, ...splitFamily(splitBase().info.key)].some((key) => readRecord(key)?.audit || studyRecords.get(key)?.audit);
/**
 * Is a change of split now one made after (possibly) seeing test results?
 * Yes once test results were seen, and for every change after the file's
 * first split chosen here (the earlier split's results may have been seen).
 */
const splitLate = () => familySeen() || splitBefore(splitBase().info.key);

/** Is a study's test set blind (hidden until locked)? From the page for the study on screen, else from its record. */
function recordHidden(key) {
  if (key === info().key) return hasTest() && testHidden();
  // The stored state with this page's owed changes: what this page remembers never reveals what the store hides.
  return isHiddenState(resolveBlind(key, readRecord(key), studyRecords.get(key)));
}

/** After every redraw: what was shown (noted, signed, for reloads and other tabs), the line, the banner, the card. */
function splitShown() {
  if (result && hasTest() && !testHidden()) {
    seenKeys.add(info().key);
    if (!outdated) addNote(splitBase().info.key, "shown", info().key);
  }
  updateSplitLine();
  const banner = $("split-banner");
  if (banner) {
    banner.hidden = !info().split;
    if (info().split) {
      const text = info().bundled
        ? "This is your split of beer, chosen in this page, not the published split of Appendix A2: every number below is of this split."
        : `This is a split of ${info().name} chosen in this page, not the file's roles: every number below is of this split.`;
      // Written only when it changes (the banner is a live region: a redraw must not announce it again).
      if ($("split-banner-text").textContent !== text) $("split-banner-text").textContent = text;
    }
  }
  splitCard?.refresh();
}

/**
 * Which roles are in use, always shown: briefly on the card's button (among
 * the file actions), in full at the top of the card. A split chosen after test
 * results had been seen (or, on the file's roles, splits tried after) is
 * said in red in both.
 */
function updateSplitLine() {
  const line = $("split-line");
  if (!line || !study?.info) return;
  const split = info().split;
  const base = splitBase();
  const [nCal, nTest] = [base.study.cal.ids.length, base.study.test.ids.length];
  let brief;
  let full;
  let late = false;
  let again = false;
  if (split) {
    brief = `${SPLIT_NAMES[split.method]}, ${split.testIds.length} test, chosen here`;
    full = `Chosen in this page, not the file's roles: ${splitWords(split)}${split.appliedAt ? `, ${shortTime(split.appliedAt)}` : ""}.`;
    late = split.testSeen;
    again = !late && split.chosenAgain;
    if (split.previewed > 1) full += ` ${split.previewed} splits of this file had been previewed before it was applied.`;
  } else {
    brief = nTest ? `the file's, ${nCal} / ${nTest}` : `no test set (${nCal} calibration)`;
    full = nTest ? `As in the file: ${nCal} calibration, ${nTest} test${info().bundled ? " (the published split, Appendix A2)" : ""}.` : `The file assigns no test set: all ${nCal} ${info().nouns} are calibration.`;
    const history = splitFamily(base.info.key).flatMap(splitEntriesOf).sort(byOrder);
    if (history.length) {
      const applied = history.filter((entry) => entry.action === "split applied").length;
      late = history.some((entry) => entry.testSeen);
      again = !late;
      // A split still in use for the file but not shown: the file's own test set is blind (see activeSplitStudy).
      const waiting = activeSplit(base.info.key);
      const what = waiting && `A split chosen here (${SPLIT_NAMES[waiting.entry.split.method]}, ${waiting.entry.split.testIds.length} test) is in use for this file but not shown`;
      full += waiting
        ? fileRecordHidden(base.info.key)
          ? ` ${what} while the file's own test set is blind: lock and show test results (or switch blind mode off) to return to it.`
          : ` ${what} in this tab, which opened the file with its own roles; reload to return to it.`
        : ` ${applied} split${applied > 1 ? "s" : ""} chosen in this page before, the file's roles restored ${shortTime(history[history.length - 1].at)} (in the splits' logs).`;
    }
    const previewed = previewCount(base.info.key);
    if (previewed) full += ` ${previewed} split${previewed > 1 ? "s" : ""} of this file previewed in this browser.`;
  }
  const warning = () => {
    const strong = document.createElement("strong");
    strong.className = "split-late";
    strong.textContent = late
      ? split
        ? " Chosen after test results of this file had been seen (logged)."
        : " Changed after test results had been seen (logged)."
      : split
        ? " Chosen again after an earlier split of this file: its results may have been seen (logged)."
        : " Splits tried here: their results may have been seen (logged).";
    return strong;
  };
  const short = document.createElement("strong");
  short.className = "split-late";
  const marks = [
    ...(late ? [split ? "after seeing test results" : "splits tried after seeing test results"] : again ? [split ? "chosen again" : "splits tried"] : []),
    ...(split?.previewed > 1 ? [`${split.previewed} splits previewed`] : []),
  ];
  short.textContent = marks.map((mark) => `· ${mark}`).join(" ");
  line.replaceChildren(brief, ...(marks.length ? [" ", short] : []));
  $("split-state").replaceChildren(full, ...(late || again ? [warning()] : []));
}

// Splits that saved files opened here were made with (by their test ids): what they do to the batches is labelled, not asked about again.
const offeredSplits = new Set();
let splitBusy = false;
const ROWS_CHANGING = "the calibration and test rows are being changed";
/** Why the calibration and test rows cannot be changed at this moment, or "". (Without a model on screen a split can be left, not applied.) */
const splitWaits = (noModel) =>
  openings.size || holdWrites ? `a ${openingRecipe ? "recipe" : "saved analysis"} is being opened` : splitBusy ? ROWS_CHANGING : noModel ? "the page is still computing" : "";
const splitRefusal = (message) => ({ ok: false, message });
/** Mark the calibration and test rows as being changed (exclusions, restores and files are refused meanwhile), or as changed. */
function setSplitBusy(on) {
  splitBusy = on;
  operations += on ? 1 : -1;
  refreshBusy();
  if (on) refusedInSplit = "";
  else if (refusedInSplit && !$("curation-status").textContent) curationStatus(refusedInSplit);
}
/**
 * Run `change` (which stores a change of the split in use for a file) with
 * every lock it needs: the file's own for this, so that one tab at a time
 * chooses its split, then those of the `records` it writes. All are held
 * before anything is stored, and only while the study `from` (its info) is
 * still on screen, with its split still the one in use, the exclusions the
 * change was asked for with (`exclusions`, a curationKey) and the batches it had
 * (which the change was checked against; a fit that was too slow also puts
 * others back): else nothing is, and this resolves to why. The exclusions are
 * read again in the lock of the study being left, which is therefore among
 * the locks: a decision may have waited for it, here or in another tab.
 */
function inSplitTurn(from, baseKey, records, { exclusions, again }, change) {
  const locks = [`${baseKey}:split`, ...new Set([from.key, ...records])];
  const next = () => {
    if (locks.length) return withStudyLock(locks.shift(), next);
    if (isElsewhere(from.key)) return ELSEWHERE;
    const fresh = readRecord(from.key, { fresh: true });
    if (fresh) holdRecord(combine(fresh, heldRecord(), { storedBlind: true }));
    if (curationKey(state.excluded, state.excludedRanges) !== exclusions) return `the exclusions changed before it could be stored; ${again}. Nothing changed.`;
    if (info().batches !== from.batches) return "the batches of this study were set again before it could be stored; try again. Nothing changed.";
    return splitInUseHere() ? change() : SPLIT_STALE;
  };
  return next();
}
const lateWhy = (seen) =>
  seen
    ? "test results of this file have been seen in this browser; tick the box to record that the split is changed after seeing test results."
    : "a split of this file was chosen here before, so its results may have been seen; tick the box to record that the split is chosen again.";
const FILE_BLIND =
  "Not applied: the file's own test set is blind, and a split shows the references of its test rows (those it makes calibration, at once). Lock and show test results, or switch blind mode off, with the file's roles first: its blind-mode log records that. Nothing changed.";
/** Why other calibration rows are refused under the cross-validation in use; the page asks for a reason or whole batches under Batches. */
function askDivided(divided) {
  showBatchRefusal(divided, { rows: true });
  return `with those calibration rows, the cross-validation in use would put ${leakedCount(divided)} in both training and test. Under Batches, first keep batches whole, type why this is right, or choose another cross-validation. Nothing changed.`;
}
const SPLIT_STALE = "the split in use was changed in another tab of this browser; reload this page to continue. Nothing changed.";

/** A change of split that is stored, but not shown: a file opened while a press held it back stays on screen. */
const openedMeanwhile = ({ name }) => `Another study was opened meanwhile and stays on screen; ${name} opens this way from now on.`;

/** The entries of leaving the split on screen (in its own record): "split left", and its blind-mode entry once test results were seen. */
function splitLeftEntries(from, seq, at, seen, to, reason, again = false) {
  const left = signEntry({ at, seq, action: "split left", reason, testSeen: seen, split: cleanSplit(from.split), to, ...(again ? { chosenAgain: true } : {}) });
  if (!left?.mac) return null;
  const exposure = seen
    ? signEntry({ at, seq: nextSeq(state.exposures, readRecord()?.exposures), how: SPLIT_SEEN, model: `${capital(splitWords(from.split))}, left for ${to}`.slice(0, 300), key: `split|${splitDigest(from.split.testIds)}|left`.slice(0, 300) })
    : null;
  if (seen && !exposure?.mac) return null;
  return { curation: [left], exposures: exposure ? [exposure] : [], audit: state.audit || seen };
}

/**
 * Apply a split (from the card: { blind, reason, confirmSeen, file, said };
 * said(message): once it is stored, before the page fits it). Its
 * record is written first (its "split applied" entry, the exclusions carried
 * over, its blind-mode entry once test results were seen, its blind state),
 * then the split on screen, if any, is left (in its own record, ordered
 * before), then the page shows it and fits. Refused (nothing stored) when the
 * page is busy or outdated, when the split does not fit, when too few
 * calibration rows would remain, when test results were seen and the person
 * did not confirm, and when it cannot be stored.
 */
async function applySplit(def, { blind = true, reason = "", confirmSeen = false, file = null, said = null } = {}) {
  if (outdated) return splitRefusal(`Not applied: ${OUTDATED}`);
  const waits = splitWaits(!result);
  if (waits) return splitRefusal(`Not applied: ${waits}; try again in a moment. Nothing changed.`);
  const split = cleanSplit(def);
  const from = info();
  const base = splitBase();
  const target = split && splitStudy(base, split);
  if (!target) return splitRefusal("Not applied: this split does not fit this file (rows it does not have, or counts that do not add up).");
  if (target.info.key === info().key) return splitRefusal("This split is the one in use.");
  const fileTest = base.study.test.ids;
  if (fileTest.length === split.testIds.length && fileTest.every((id) => split.testIds.includes(id))) return splitRefusal("These are the file's own test rows: use Restore the file's roles.");
  // Excluded rows are not candidates: the split's must be exactly those excluded now (a file's too: it cannot choose them).
  if (JSON.stringify(excludedIdsOf(state.excluded).sort()) !== JSON.stringify(split.notCandidates.slice().sort())) {
    return splitRefusal(
      file
        ? `Not applied: the split in ${file} leaves out ${split.notCandidates.length ? idList(split.notCandidates, "rows") : "no rows"} as excluded, and ${state.excluded.length ? idList(excludedIdsOf(state.excluded), "rows") : "none"} ${state.excluded.length === 1 ? "is" : "are"} excluded here. Exclude exactly those rows here first (each exclusion is logged), then open the file again.`
        : "Not applied: the exclusions changed since the preview; preview again.",
    );
  }
  // The file's own test set is blind: a split would show the references of its test rows (as calibration rows at once). Refused until they are locked and shown, or blind mode is off, which the file's own log records.
  if (fileTest.length && recordHidden(base.info.key)) return splitRefusal(FILE_BLIND);
  if (!splitInUseHere()) return splitRefusal(`Not applied: ${SPLIT_STALE}`); // (asked again in the lock)
  const calibration = new Set(target.study.cal.ids);
  const carried = state.excluded.filter((entry) => calibration.has(entry.id));
  const rows = target.study.cal.ids.length - carried.length;
  const minimum = Math.max(6, state.cvMethod === "loo" ? 2 : state.folds);
  if (rows < minimum) return splitRefusal(`Not applied: it leaves ${rows} calibration rows in the model; the cross-validation needs at least ${minimum}.`);
  if (info().batches) {
    const out = new Set(carried.map((entry) => entry.id));
    const keep = (_, i) => !out.has(target.study.cal.ids[i]);
    const short = batchShortage(target.study.cal.groups.filter(keep));
    if (short) return splitRefusal(`Not applied: ${short}.`);
    // A batch on both sides needs a reason, which the split's record keeps. (Not in a study of one batch; nor for a split that a saved file already had.)
    const offered = offeredSplits.has(splitDigest(split.testIds));
    for (const { cal, test } of batchSets({ ...target.study, info: target.info })) {
      const shared = sharedBatches(cal.filter(keep), test);
      const count = new Set([...cal, ...test]).size;
      if (!shared.length || count < 2 || cleanReason(reason) || (file && offered)) continue;
      return splitRefusal(
        `Not applied: it puts ${shared.length} of ${batchCount(count)} in both calibration and test, so the test error would be too low for a new batch. These methods choose single rows: to hold out whole batches, set the roles in the file (a role column). Or type under Reason why this is right, and apply again.`,
      );
    }
  }
  // Test results seen (truly: on screen, a note, an exposure or a lock), or only a split chosen before: each said as it is.
  const seen = familySeen();
  const again = !seen && splitBefore(base.info.key);
  if ((seen || again) && !confirmSeen) return splitRefusal(`Not applied: ${lateWhy(seen)}`);
  if (!secret({ create: true })) {
    refusedForSpace = true;
    showStorageWarning();
    return splitRefusal(`Not applied: ${NOT_STORED}`);
  }
  const exclusions = curationKey(state.excluded, state.excludedRanges);
  setSplitBusy(true);
  try {
    const divided = await dividedWithoutReason(target, carried);
    if (isElsewhere(from.key)) return splitRefusal(`Not applied: ${ELSEWHERE}`);
    if (divided) return splitRefusal(`Not applied: ${askDivided(divided)}`);
    const key = target.info.key;
    const note = cleanReason(reason);
    const words = splitWords(split);
    let at = null;
    let previewed = 0;
    let left = true;
    const refused = await inSplitTurn(from, base.info.key, [key], { exclusions, again: "preview again" }, () => {
      if (!seen && familySeen()) return lateWhy(true);
      // This split counts as previewed (a file's split too), and the entry says how many were.
      addNote(base.info.key, "preview", splitDigest(split.testIds));
      previewed = previewCount(base.info.key);
      at = new Date().toISOString();
      const leftSeq = familyNextSeq(base.info.key);
      const was = from.split ? `replacing ${splitWords(from.split)}` : fileTest.length ? `replacing the file's roles (${base.study.cal.ids.length} calibration, ${fileTest.length} test)` : "on a file without a test set";
      const written = writeMerged((stored) => {
        const record = stored ?? { generation: 0, resetAt: null, audit: false, blind: false, revealed: false, exposures: [], curation: [] };
        let seq = Math.max(leftSeq + 1, nextSeq(record.curation));
        const entries = [signEntry({ at, seq: seq++, action: "split applied", reason: note, testSeen: seen, ...(again ? { chosenAgain: true } : {}), ...(file ? { file } : {}), split, previewed }, { studyKey: key })];
        // The exclusions of the study on screen, carried over (each difference from this split's own log).
        const replay = replayCuration(record.curation, target.study.cal.ids);
        const stage = (entry) => entries.push(signEntry({ ...entry, at, seq: seq++, testSeen: seen }, { studyKey: key }));
        for (const entry of carried) if (!replay.excluded.some((r) => r.id === entry.id)) stage({ action: "excluded", id: entry.id, reason: entry.reason });
        for (const entry of replay.excluded) if (!carried.some((c) => c.id === entry.id)) stage({ action: "restored", id: entry.id, reason: "" });
        for (const range of state.excludedRanges) if (!replay.excludedRanges.some((r) => sameRange(r, range))) stage({ action: "variables excluded", range, reason: "" });
        for (const range of replay.excludedRanges) if (!state.excludedRanges.some((r) => sameRange(r, range))) stage({ action: "variables restored", range, reason: "" });
        if (entries.some((entry) => !entry?.mac)) return null;
        const exposure = seen
          ? signEntry({ at, seq: nextSeq(record.exposures), how: SPLIT_SEEN, model: `${capital(words)}, ${was}`.slice(0, 300), key: `split|${splitDigest(split.testIds)}|applied`.slice(0, 300) }, { studyKey: key })
          : null;
        if (seen && !exposure?.mac) return null;
        // The blind-mode log runs from the split on, so every later exposure of its test set is on record.
        // A split applied again keeps its blind state and lock.
        return {
          ...record, name: target.info.recordName, audit: true, blind: stored ? record.blind : Boolean(blind), revealed: stored ? record.revealed : false,
          exposures: exposure ? mergeLogs(record.exposures, [exposure]) : record.exposures, curation: mergeCurationLogs(record.curation, entries),
        };
      }, key);
      if (!written) {
        refusedForSpace = true;
        showStorageWarning();
        return NOT_STORED;
      }
      if (from.split) {
        const entries = splitLeftEntries(from, leftSeq, at, seen, `another split (${SPLIT_NAMES[split.method]}, ${split.testIds.length} test)`, note, !seen);
        left = Boolean(entries) && commitNow(entries);
      }
      return null;
    });
    await released(); // (every log is given back: see press.js)
    if (refused) return splitRefusal(`Not applied: ${refused}`);
    // The stored record decides its blind state and logs, not this page's memory of an earlier visit.
    studyRecords.delete(key);
    if (isElsewhere(from.key)) return { ok: true, message: `Split applied: ${words}. ${openedMeanwhile(from)}` };
    const next = splitStudy(base, split, { at, testSeen: seen, chosenAgain: again, previewed, file });
    leaveOpenedText();
    const message = () =>
      `Split applied: ${words}${seen ? "; logged as changed after test results were seen" : again ? "; logged as chosen again after an earlier split" : ""}.` +
      `${testHidden() ? " The test set is blind until you lock a model." : ""}${left ? "" : " Leaving the previous split could not be stored in its log (see the warning above)."}${openedText()}`;
    await switchStudy(next.study, next.dataset, next.info, { keep: true, onSwitched: () => said?.(message()) });
    return { ok: true, message: message() };
  } finally {
    setSplitBusy(false);
  }
}

/** Back to the file's own roles: "split left" in the split's record (and its blind-mode entry once test results were seen). */
async function restoreFileRoles({ reason = "", confirmSeen = false, said = null } = {}) {
  const from = info();
  if (!from.split) return splitRefusal("The file's roles are in use.");
  if (outdated) return splitRefusal(`Not restored: ${OUTDATED}`);
  const waits = splitWaits(!result && computing);
  if (waits) return splitRefusal(`Not restored: ${waits}; try again in a moment. Nothing changed.`);
  if (!splitInUseHere()) return splitRefusal(`Not restored: ${SPLIT_STALE}`);
  // Leaving a split is always a change after one: logged as seen only when results were seen.
  const seen = familySeen();
  if (!confirmSeen) return splitRefusal(`Not restored: ${lateWhy(seen)}`);
  if (!secret({ create: true })) return splitRefusal(`Not restored: ${NOT_STORED}`);
  const exclusions = curationKey(state.excluded, state.excludedRanges);
  setSplitBusy(true);
  try {
    const base = from.split.base;
    const baseLog = mergeCurationLogs(readRecord(base.info.key)?.curation, curationRecords.get(base.info.key)?.log);
    const divided = await dividedWithoutReason(base, replayCuration(baseLog, base.study.cal.ids).excluded);
    if (isElsewhere(from.key)) return splitRefusal(`Not restored: ${ELSEWHERE}`);
    if (divided) return splitRefusal(`Not restored: ${askDivided(divided)}`);
    const refused = await inSplitTurn(from, base.info.key, [], { exclusions, again: "try again" }, () => {
      const entries = splitLeftEntries(from, familyNextSeq(base.info.key), new Date().toISOString(), seen, "the file's roles", cleanReason(reason), !seen);
      return entries && commitNow(entries) ? null : notStored();
    });
    await released();
    if (refused) return splitRefusal(`Not restored: ${refused}`);
    if (isElsewhere(from.key)) return { ok: true, message: `The file's roles are back in ${from.name}. ${openedMeanwhile(from)}` };
    leaveOpenedText();
    const message = () => `The file's roles are back${seen ? "; logged as changed after test results were seen" : "; logged as chosen again after an earlier split"}.${openedText()}`;
    await switchStudy(base.study, base.dataset, base.info, { keep: true, onSwitched: () => said?.(message()) });
    return { ok: true, message: message() };
  } finally {
    setSplitBusy(false);
  }
}

/**
 * Why a saved analysis cannot open on the roles on screen, or "". A file
 * names its split (version 4 or later; such a file may also have none) or
 * has the file's roles: it opens only on the same roles. A split the page
 * does not show is offered in the card, once selectSamples gives its test
 * ids again here.
 */
function splitFileProblem(saved, name) {
  const fileSplit = saved.split === undefined ? null : cleanSplit(saved.split);
  // A split only from version 4 on (a page that reads only 1-3 refuses such a file); a malformed one is refused.
  if ((saved.split !== undefined && !fileSplit) || (fileSplit && !(saved.version >= 4))) return `${name} is not a saved analysis of a version this page reads.`;
  // A split must be named in `requires` (and named only with a split): a file that does not say so is refused, not opened without it.
  const named = Array.isArray(saved.requires) && saved.requires.includes("split");
  if (Boolean(fileSplit) !== named) return `${name} was not opened: ${fileSplit ? "it carries a split but does not list it among what it requires" : "it requires a split but carries none"}. Nothing changed.`;
  const here = info().split;
  if (!fileSplit) {
    if (here) return `${name} was saved with the file's own roles, and this page uses a split chosen here (${splitWords(here)}). Restore the file's roles (under Calibration and test), then open it again. Nothing changed.`;
    const log = Array.isArray(saved.curation?.log) ? saved.curation.log : [];
    const exposures = Array.isArray(saved.blind?.exposures) ? saved.blind.exposures : [];
    if (log.some((entry) => String(entry?.action).startsWith("split")) || exposures.some((entry) => entry?.how === SPLIT_SEEN)) {
      return `${name} was not opened: its logs hold entries of a split chosen in a page, which belong to that split's own record, but it names no split. Nothing changed.`;
    }
    return "";
  }
  if (splitKeyOf(baseKeyOf(info().key), fileSplit.testIds) === info().key) return "";
  offeredSplits.add(splitDigest(fileSplit.testIds));
  offerFileSplit(fileSplit, name);
  return (
    `${name} was saved with a split chosen in the page (${splitWords(fileSplit)}), not ${here ? "the split in use" : "the file's roles"}. ` +
    "Calibration and test (opened above the settings) now offers that split, once selectSamples has given its test rows again here; apply it, then open the file again. Nothing changed."
  );
}

let splitCard = null;
let splitCardLoading = null;
/** The card's module loads when the card is first opened (or a file offers its split). */
function loadSplitCard() {
  if (splitCard) return Promise.resolve(splitCard);
  splitCardLoading ??= import("./split-card.js")
    .then(({ attachSplitCard }) => (splitCard = attachSplitCard(splitHost())))
    .catch((error) => {
      $("split-body").textContent = `The split card could not load (${error?.message ?? error}). Reload the page while online.`;
      return null;
    })
    .finally(() => {
      splitCardLoading = null;
    });
  return splitCardLoading;
}
/** Open or close the card (above the settings); its button stays among the file actions. */
function showSplitCard(open) {
  $("split-card").hidden = !open;
  $("split-toggle").setAttribute("aria-expanded", String(open));
  return open ? loadSplitCard() : Promise.resolve(splitCard);
}
function offerFileSplit(split, name) {
  showSplitCard(true).then((card) => card?.propose(split, name));
}
function bindSplitCard() {
  $("split-toggle").addEventListener("click", () => {
    const open = $("split-card").hidden;
    showSplitCard(open);
    if (open) focusLater($("split-title"));
  });
  // The banner over a split: open the card at its Restore (which asks for the confirmation when needed).
  $("split-banner-restore").addEventListener("click", () => {
    // Restore needs the confirmation first (always, on a split): the focus goes to it.
    showSplitCard(true).then(() => {
      splitCard?.refresh();
      focusLater($("split-seen").hidden ? $("split-restore") : $("split-confirm"));
    });
  });
  updateSplitLine();
}

/** What the split card (split-card.js) reads from and does through the page. */
function splitHost() {
  return {
    now: () => {
      const shown = displayed();
      const base = splitBase();
      const { ranges } = shownCuration();
      return {
        key: info().key,
        name: info().name,
        noun: info().noun,
        nouns: info().nouns,
        bundled: Boolean(info().bundled),
        split: info().split ? splitRecord() : null,
        splitWords: info().split ? splitWords(info().split) : "",
        file: { cal: base.study.cal.ids.length, test: base.study.test.ids.length, rows: base.dataset.rows, cols: base.dataset.cols },
        excluded: excludedIdsOf(state.excluded),
        // (A split keeps the preprocessing of its distances as a token, so not the steps of a recipe.)
        recipe: Boolean(shown.recipe),
        model: { preprocess: chainOf(shown).token, from: shown.from, to: shown.to, ranges, text: `${chainOf(shown).text}, ${axisRange(shown.from, shown.to)}${ranges ? ", without excluded variables" : ""}` },
        minCalibration: Math.max(6, state.cvMethod === "loo" ? 2 : state.folds),
        hidden: testHidden(),
        // A change of split now needs the confirmation: test results seen, or a split chosen before.
        seen: splitLate(),
        // The stronger reason, when it is true: test results were seen (not only a split chosen before).
        seenTrue: familySeen(),
        resplit: splitBefore(base.info.key),
        // The file's own test set is blind: no split until it is locked (or blind mode is off).
        fileBlind: base.study.test.ids.length > 0 && recordHidden(base.info.key),
        previewed: previewCount(base.info.key),
        ready: Boolean(result) && !holdWrites && !splitBusy && !outdated,
        // Leaving a split needs no model: one that cannot be fitted must not hold the page.
        leavable: (Boolean(result) || !computing) && !holdWrites && !splitBusy && !outdated,
      };
    },
    select: (def) => splitSelection(def, splitBase().dataset).finally(released), // (the card is above the settings)
    // Every distinct proposal shown is noted (signed), and counted in the entry of the split applied.
    previewed: (testIds) => addNote(splitBase().info.key, "preview", splitDigest(testIds)),
    clean: cleanSplit,
    words: (def) => splitWords(def),
    // The page's PCA scores (the Scores plot's components) of every row on screen, by id.
    scores: () => {
      if (!result) return null;
      const count = result.pca.numComponents;
      const at = (scores, i, pc) => scores[i * count + pc - 1];
      const points = [
        ...study.cal.ids.map((id, i) => ({ id, x: at(result.pca.scores, i, state.pcX), y: at(result.pca.scores, i, state.pcY) })),
        ...study.test.ids.map((id, i) => ({ id, x: at(result.pca.testScores, i, state.pcX), y: at(result.pca.testScores, i, state.pcY) })),
      ];
      return { pcX: state.pcX, pcY: state.pcY, points };
    },
    apply: applySplit,
    restore: restoreFileRoles,
  };
}

// ---------------------------------------------------------------- calibration transfer card (transfer-card.js)

let transferCard = null;
let transferLoading = null;

/** A blind-mode key of the Calibration transfer card: the model's key, then "|transfer:" and a digest of the transfer. */
function isTransferKey(key) {
  return typeof key === "string" && key.includes("|transfer:");
}

/**
 * Log that the Calibration transfer card showed results that use test
 * references (or secondary references outside the model's calibration
 * samples), as the page logs its own test results: once blind mode has
 * been used, while the results may be shown, as "seen after locking" (or
 * "seen without locking"), naming the model and the transfer. Once per
 * transfer key since this browser last locked. Returns whether it logged.
 */
function logTransferExposure(text, key) {
  if (!state.audit || testHidden() || !result || outdated) return false;
  const own = state.exposures.filter(isOwn);
  const lockedAt = own.findLastIndex((entry) => entry.how === "locked");
  if (own.slice(lockedAt + 1).some((entry) => entry.key === key)) return false;
  const how = lockedHere() ? "seen after locking" : "seen without locking";
  state.exposures = [...state.exposures, signEntry({ at: new Date().toISOString(), seq: nextSeq(state.exposures, readRecord()?.exposures), how, model: text.slice(0, 300), key: key.slice(0, 300) })];
  saveExposures();
  updateBlind();
  return true;
}

/** The model on screen for the Calibration transfer card: checkedModel() and what the card needs besides. */
function transferModel() {
  const model = checkedModel();
  if (!model) return null;
  const shown = displayed();
  const excluded = new Set(shownCuration().ids);
  let windowAxis = null;
  Object.defineProperties(model, {
    // The test rows of the window (references included: the card withholds them while hidden); copied when asked for.
    test: { get: () => (hasTest() ? studyDataset.window(shown.from, shown.to).role("test") : null) },
    // The window's axis values, picked as Dataset.window picks them (nearest points), without copying any spectrum.
    windowAxis: {
      get: () => {
        if (windowAxis) return windowAxis;
        const axis = studyDataset.axis;
        const nearest = (value) => {
          let best = 0;
          for (let j = 1; j < axis.length; j++) if (Math.abs(axis[j] - value) < Math.abs(axis[best] - value)) best = j;
          return best;
        };
        const a = nearest(Math.min(shown.from, shown.to));
        const b = nearest(Math.max(shown.from, shown.to));
        return (windowAxis = axis.slice(Math.min(a, b), Math.max(a, b) + 1));
      },
    },
  });
  return Object.assign(model, {
    modelKey: modelKey(),
    studyName: info().name,
    bundled: Boolean(info().bundled),
    studyAxis: { first: study.axis[0], last: study.axis[study.axis.length - 1], unit: info().axisUnit ?? "" },
    calibrationIds: study.cal.ids.slice(),
    // The model's calibration rows (without the excluded ones), in study order.
    modelIds: study.cal.ids.filter((id) => !excluded.has(id)),
    testIds: study.test.ids.slice(),
    hasTest: hasTest(),
    signal: info().signal ?? "Signal",
    // What the model predicts: the study's reference column.
    response: { name: studyDataset.responseName ?? "", unit: studyDataset.responseUnit ?? "" },
  });
}

/** What the Calibration transfer card (transfer-card.js) reads from and does through the page. */
function transferHost() {
  return {
    current: transferModel,
    studyKey: () => info().key,
    // Of a result of the model with this key, which need not be the one on screen any more.
    hidden: (key = null) => testHidden() || (key !== null && isHeldBack(key)),
    log: logTransferExposure,
    digest: digest32,
    // Secondary spectra through the page's own readers ("Open spectra…"), to the card instead of the page.
    open: (list, sink) => openSpectraFiles(list, sink),
    // The secondary files read, attached to the script cell under "secondary/<name>" (or
    // "secondary-2/<name>", … when a different file has that name), so the code reads exactly
    // them, within the limits of Attach files…; `replace`: the card's previous attachments,
    // removed first (the card holds one secondary file at a time). Returns { prefix, names } or { refused }.
    attach: (files, notes = [], replace = []) => {
      for (const name of replace) attachedFiles.delete(name);
      const same = (a, b) =>
        typeof a === "string" || typeof b === "string" ? a === b : a.byteLength === b.byteLength && a.every((value, k) => value === b[k]);
      const names = Object.keys(files);
      let prefix = "secondary/";
      for (let k = 2; names.some((name) => attachedFiles.has(prefix + name) && !same(attachedFiles.get(prefix + name), files[name])); k++) prefix = `secondary-${k}/`;
      const added = names.filter((name) => !attachedFiles.has(prefix + name));
      const total = [...attachedFiles.values(), ...added.map((name) => files[name])].reduce((sum, value) => sum + attachedSize(value), 0);
      if (total > MAX_ATTACHED_BYTES) {
        attachNotes = [`The secondary files were not attached: with them the attached files would be ${(total / 1e6).toFixed(1)} MB, and they may be ${MAX_ATTACHED_BYTES / 1e6} MB in all.`];
        showAttached();
        return { refused: attachNotes[0] };
      }
      for (const name of added) attachedFiles.set(prefix + name, files[name]);
      attachNotes = notes.map((note) => `Secondary spectra: ${note}`);
      showAttached();
      return { prefix, names: names.map((name) => prefix + name) };
    },
    // The card's attachments of a secondary file it no longer holds.
    detach: (names) => {
      if (!names.some((name) => attachedFiles.has(name))) return;
      for (const name of names) attachedFiles.delete(name);
      showAttached();
    },
    // The secondary file read as code, defining `secondary` (the whole axis), from files[prefix + name].
    readCode: ({ plan, fileName }, prefix) =>
      plan
        ? spectraCode(plan, null, { spectra: "secondarySpectra", data: "secondary", prefix })
        : [`const secondary = pw.datasets.fromCSV(files[${JSON.stringify(prefix + fileName)}]);`],
    base: () => new URL("patworks.js", location.href).href,
    csv: { cell: csvCell, num, text: csvText, unitTag },
    exportName: (kind) => exportName(kind),
    download,
  };
}

/**
 * The Calibration transfer card loads its module (transfer-card.js) when
 * first opened, as the Model checks card does; from then on every redraw
 * tells it the model on screen.
 */
function bindTransfer() {
  const panel = $("transfer-panel");
  panel.addEventListener("toggle", () => {
    if (!panel.open || transferCard || transferLoading) return;
    $("transfer-model").textContent = "Loading the transfer card…";
    transferLoading = import("./transfer-card.js")
      .then(({ attachTransferCard }) => {
        transferCard = attachTransferCard(transferHost());
      })
      .catch((error) => {
        $("transfer-model").textContent = `The transfer card could not load (${error?.message ?? error}). Reload the page while online.`;
      })
      .finally(() => {
        transferLoading = null;
      });
  });
}

// ---------------------------------------------------------------- sample diagnostics card

/** Why the model on screen, which only a recipe brings, has no sample diagnostics; null when it can have them. */
const noDiagnostics = () =>
  isRecipeModel(result?.pls.model) ? `Not made: these diagnostics are of PLS and PCR models; the page has none of ${MODEL_NAMES[result.pls.model]}.`
    : result?.pls.model === "pcr" && result.outliers.none ? "Not made: these diagnostics need a PCR with an intercept, and the model of this recipe has none."
      : null;

/** What the Sample diagnostics card (diagnostics-card.js) reads from and does through the page. */
function diagnosticsHost() {
  return {
    // No model for the card while PLS-DA is on screen (the library has no diagnostics of PLS-DA; the card is hidden).
    result: () => (classMode() || noDiagnostics() ? null : result),
    // Why there are none, with a model that only a recipe brings.
    none: noDiagnostics,
    hidden: () => testHidden(),
    studyKey: () => info().key,
    dataset: () => studyDataset,
    ids: () => ({ cal: study.cal.ids, test: study.test.ids }),
    // The model on screen, as the recipe and "Run it here" describe it.
    request: () => {
      const shown = displayed();
      const { ids } = shownCuration();
      const out = new Set(ids);
      return {
        from: shown.from,
        to: shown.to,
        steps: templateFor(result.pls.numComponents).steps.map((step) => ({ ...step })),
        modelIds: study.cal.ids.filter((id) => !out.has(id)),
        excludedIds: study.cal.ids.filter((id) => out.has(id)),
        testIds: study.test.ids.slice(),
      };
    },
    modelText: () => modelText(),
    noun: (plural = false) => (plural ? info().nouns : info().noun),
    isExcluded,
    selected: () => state.selected,
    select,
    hover: () => hover,
    setHover,
    showTip,
    clearHover,
    // The page's own exclusion and restore (checks, reason, curation log, blind-mode log).
    excludeSample: (index, reason) => excludeSample(index, reason, { focus: null }),
    restoreSample: (id) => restoreSample(id),
    // Excluded now, as the curation log says (the model may still be refitting).
    curated: (id) => Boolean(exclusionOf(id)),
    curationStatus: () => $("curation-status").textContent,
    csv: { cell: csvCell, num, flag, beyondFlag, text: csvText },
    exportName,
    download,
    register: (chart) => (charts.diagnostics = chart),
  };
}

/**
 * Load the card's module (on its own, so that a page whose offline copy
 * predates the card still starts; the card then says it is unavailable).
 */
function attachDiagnostics() {
  // Until the module answers, the Export list's button says why nothing happens.
  let unavailable = null;
  $("export-sample-diagnostics").addEventListener("click", () => {
    if (!diagnosticsCard) $("export-status").textContent = unavailable ?? "The Sample diagnostics are still loading; tap again in a moment.";
  });
  import("./diagnostics-card.js").then(
    ({ attachDiagnosticsCard }) => {
      diagnosticsCard = attachDiagnosticsCard(diagnosticsHost());
      if (result) diagnosticsCard.update();
    },
    (error) => {
      unavailable = `Sample diagnostics are not available in this copy of the page (${error?.message ?? error}); open the page once with a network to update it.`;
      $("diagnostics-status").textContent = unavailable;
    },
  );
}

// ---------------------------------------------------------------- start

async function start(saved) {
  try {
    const [json] = await Promise.all([
      fetch("data/beer.json").then((response) => {
        if (!response.ok) throw new Error(`data/beer.json answered HTTP ${response.status}`);
        return response.json();
      }),
      // The extras module is not needed for the page's analysis: it loads
      // when a script first needs it (and the offline copy has it already).
      pw.load({ prefetch: false }),
    ]);
    study = prepareStudy(json);
    studyDataset = pw.datasets.fromJSON(json);
    study.cal.ids = Array.from(study.cal.y, (_, i) => `C${i + 1}`);
    study.test.ids = Array.from(study.test.y, (_, i) => `T${i + 1}`);
    study.info = beerInfo(studyDataset);
    beer = { study, dataset: studyDataset };
    ledeHtml = $("lede").innerHTML;
    // Beer with a split chosen in this page starts with that split (see the split section).
    const resumed = activeSplitStudy({ study, dataset: studyDataset, info: study.info });
    if (resumed) {
      study = resumed.study;
      study.info = resumed.info;
      studyDataset = resumed.dataset;
    }
  } catch (error) {
    $("engine").textContent = "Not running";
    $("app").hidden = true;
    showError(
      "PATworks Online could not start.",
      ` The WebAssembly module or the beer data did not load (${error.message}). Open the page from a web server; it cannot run from a file:// address.`,
    );
    return;
  }
  // A snapshot taken while another study was on screen: keep only the
  // general settings (beer is what starts).
  if (saved?.studyKey && saved.studyKey !== info().key) {
    const keep = ["preprocess", "model", "cvMethod", "folds", "seed", "pcX", "pcY", "view", "showTest"];
    saved = Object.fromEntries(Object.entries(saved).filter(([key]) => keep.includes(key)));
  }
  // The address wins over a saved session: a link opens what it names.
  const session = saved;
  const { blind: asksBlind = false, revealed: _revealed, audit: _audit, ...linked } = settingsFromAddress();
  // (?blind=1 does not take back a lock made here, see below.)
  saved = { ...saved, ...linked };
  for (const key of Object.keys(state)) {
    if (["selected", "exposures", "script", "excluded", "excludedRanges", "curationLog", ...BATCH_SETTINGS].includes(key)) continue;
    if (key === "dragMode" && saved?.dragMode !== "window" && saved?.dragMode !== "exclude") continue;
    if (key === "recipe") {
      // (The address names a preprocessing or a model: not the recipe of the session.)
      if (saved && !Object.keys(linked).some((name) => ["preprocess", "model", "classes", "lv"].includes(name))) state.recipe = keptRecipe(saved.recipe);
      continue;
    }
    if (key === "preprocess" && saved && !isPreprocessToken(saved.preprocess)) continue;
    if (key === "preprocess" && saved) {
      state.preprocess = canonicalPreprocess(saved.preprocess);
      continue;
    }
    if (key === "model" && saved && !isModelKind(saved.model)) continue;
    if (key === "classes") {
      // Beer has no class column: only thresholds; PLS-DA without them is not restored.
      if (saved && canonicalClasses(saved.classes)) state.classes = canonicalClasses(saved.classes);
      continue;
    }
    if (key === "lv" && typeof saved?.lv === "string" && !["auto", "vandervoet"].includes(saved.lv)) continue;
    if (saved && typeof saved[key] === typeof state[key]) state[key] = saved[key];
    else if (saved && key === "lv" && (saved.lv === "auto" || Number.isInteger(saved.lv))) state.lv = saved.lv;
  }
  // (Another model than the recipe's: its number of components is no choice of a person.)
  if (!state.recipe && isRecipeModel(saved?.recipe?.kind) && !Object.hasOwn(linked, "lv")) state.lv = "auto";
  // The exposure log: the union of the session snapshot and local storage.
  // Blind mode survives a reload: an address with ?blind=1 starts blind and
  // hidden, unless a model was locked here (a lock is taken back only by hand;
  // a reload of that address would do it); otherwise the stored state (or the
  // session's) is restored.
  const stored = readStore();
  generations.set(info().key, stored?.generation ?? 0);
  state.exposures = mergeLogs(saved?.exposures, stored?.exposures);
  state.audit = state.audit || Boolean(stored?.audit) || ownExposures().length > 0;
  // (With the blind changes this tab still owes the record, kept across a reload: resolveBlind.)
  const startsBlind = asksBlind && !lockedHere();
  if (startsBlind) Object.assign(state, { blind: true, revealed: false });
  else if ((stored && typeof stored.blind === "boolean") || owedBlind.has(info().key)) {
    const shown = resolveBlind(info().key, stored, { blind: state.blind, revealed: state.revealed });
    state.blind = shown.blind;
    state.revealed = state.blind && shown.revealed;
  }
  if (state.blind) state.audit = true;
  if (startsBlind) saveExposures({ blindChanged: true });
  // Blind changes a reload of this tab left owed: written now (each in its study's lock).
  flushOwedBlind();
  // Curation: what is stored for beer, and the session's own if it has one.
  loadCuration();
  if (saved?.studyKey === info().key && Array.isArray(saved.curationLog)) {
    state.curationLog = mergeCurationLogs(state.curationLog, saved.curationLog);
    Object.assign(state, replayCuration(state.curationLog));
  }
  // A log that an earlier version kept under its own key moves to this page's, also when opening adds no entry to it.
  if (stored && lockedHere() && readRaw(recordKey(info().key)) === null) saveExposures();
  if (state.model === "plsda" && !classesUsable(state.classes)) state.model = "pls";
  // Locked here before: the model that was locked, unless the address names one or this reload brings its own.
  const own = session?.studyKey === info().key && isPreprocessToken(session.preprocess);
  openShownModel({ linked: Object.keys(linked).length > 0, own, kept: own && !Object.hasOwn(linked, "lv") && session.keptCount === state.lv });
  const pick = saved?.selected;
  const size = { cal: study.cal.y.length, test: study.test.y.length };
  if (pick && size[pick.set] && Number.isInteger(pick.index) && pick.index >= 0 && pick.index < size[pick.set]) {
    state.selected = { set: pick.set, index: pick.index };
  }
  try {
    createCharts();
    attachDiagnostics();
    bindControls();
    bindModelChecks();
    bindSplitCard();
    bindTransfer();
    // The worker starts in the background; the first fit runs here, so the
    // page shows results without waiting for it.
    engine.starting = startEngine().finally(() => (engine.starting = null));
    await setWindow(state.from, state.to); // snaps the window to the axis, then fits
    // The van der Voet rule needs the engine's extras module: when that is all that fails,
    // the page starts with the lowest RMSECV and keeps the other settings.
    const words = "the page starts with the lowest RMSECV";
    let ruleLeft = await fitWithoutRule(words); // said when the page starts without the rule
    if (!result) {
      // Saved or linked settings that cannot be fitted: start from the default preprocessing and model.
      const outside = state.recipe ? null : preprocessAxisProblem(state.preprocess, windowContext().axis, info().axisUnit ?? "");
      if (isRecipeModel(state.recipe?.kind)) state.lv = "auto";
      state.recipe = null;
      state.preprocess = "snv";
      state.model = "pls";
      state.classes = null;
      await setWindow(state.from, state.to);
      ruleLeft = (await fitWithoutRule(words)) || ruleLeft;
      // A band or peak normalisation outside the window: say why the page starts with SNV.
      if (outside && result) showError("The linked preprocessing was not fitted; the page starts with SNV and PLS.", ` ${outside}${ruleLeft && ` ${ruleLeft}`}`);
    }
    const said = openedText("Beer").trim();
    if (said && !$("file-status").textContent) $("file-status").textContent = said;
    let storedScript = null;
    try {
      storedScript = localStorage.getItem(storeKey("script"));
    } catch {
      storedScript = null;
    }
    state.script = [saved?.script, storedScript].find((text) => typeof text === "string" && text.trim()) ?? analysisCode({ relative: true });
    scriptCell = attachScriptCell({
      textarea: $("script"),
      run: $("script-run"),
      stop: $("script-stop"),
      status: $("script-status"),
      output: $("script-output"),
      worker: new URL("script-worker.js", import.meta.url),
      onChange: (text) => setScript(text),
      onSelect: selectById,
      files: () => Object.fromEntries(attachedFiles),
      beforeRun: () => {
        // A script can read the test references, and this page may not log it.
        if (outdated) return `Not run: ${OUTDATED}`;
        // A script can read the test references; while blind, say so in the log.
        if (testHidden()) {
          logExposure("script run while blind (a script can read test results)");
          updateBlind();
        }
        // Other blind records a script can read: beer's (its own, and its split's), and the file's own under a split.
        const offscreen = new Set([...hiddenBeerKeys(), ...(info().split && recordHidden(info().split.baseKey) ? [info().split.baseKey] : [])]);
        for (const key of offscreen) if (key !== info().key) logToBeer("script run while blind (a script can read test results)", key);
      },
    });
    scriptCell.setText(state.script);
    $("script-insert").addEventListener("click", () => scriptCell.replace(analysisCode({ relative: true })));
    $("script-files-input").addEventListener("change", async (event) => {
      const list = [...(event.target.files ?? [])];
      event.target.value = "";
      await attachFiles(list);
    });
    $("script-example").addEventListener("click", () => {
      // While blind, the example leaves the test references empty.
      const beerSet = beer.dataset;
      const hideTests = beerHidden();
      // Both Appendix A2's test rows and those of beer's split chosen in the page, while one is in use.
      const hiddenIds = new Set([...beerSet.ids.filter((_, i) => beerSet.roles[i] === "test"), ...(activeSplit("beer")?.entry.split.testIds ?? [])]);
      const example = hideTests ? new pw.Dataset({ ...beerSet, y: beerSet.y.map((v, i) => (hiddenIds.has(beerSet.ids[i]) ? NaN : v)) }) : beerSet;
      download(hideTests ? "beer-blind.csv" : "beer.csv", pw.datasets.toCSV(example), "text/csv");
    });
  } catch (error) {
    $("engine").textContent = "Not running";
    showError("PATworks Online stopped while starting.", ` ${error.message}`);
    return;
  }
  // Read-only handle for automated checks (tools/check_page.mjs): where a
  // beer is drawn in a chart, and what is on screen.
  globalThis.patworksPage = {
    // The curation invariant (the exclusions in use are the replay of the log), checked now; and how often it was checked.
    // modelBehindLog: no fit is under way and the model on screen was fitted
    // with other exclusions than the log's (a curation fit that was too slow).
    invariant: () => ({
      ok: checkInvariant("a check from outside") && (result?.request?.revision !== revision || checkShownModel("a check from outside")),
      checks: invariantChecks,
      modelBehindLog: Boolean(result?.request) && !computing && curationKey(result.request.excluded, result.request.excludedRanges) !== curationKey(state.excluded, state.excludedRanges),
    }),
    // Every line of a log, as the page writes it (a long log draws only what is in view).
    // A log as the CSV file Download the log (CSV) gives.
    logCsv: (which) => logCsv(which),
    logLines: (which) => (which === "blind" ? state.exposures.map(blindLogText) : state.curationLog.map((entry) => curationLogText(entry, shortTime))),
    state: () => structuredClone(state),
    engine: () => ({ worker: Boolean(engine.worker), posted: engine.posted, busy: Boolean(engine.busy), drawn: drawnResults, where: result?.where ?? null, timeouts: engine.timeouts }),
    // For checks: whether two blind-mode keys name the same model.
    sameModelKey: (a, b) => sameModelKey(a, b),
    // For checks: make every request wait `delay` ms in the worker and stop one after `watchdog` ms (0, 0: as normal);
    // with `hold`, what the worker answers waits until a call without it.
    slowWorker: ({ delay = 0, watchdog = 120000, hold = false } = {}) => {
      engine.testDelay = delay;
      watchdogMs = watchdog;
      const held = engine.held ?? [];
      engine.held = hold ? held : null;
      if (!hold) held.forEach(onEngineMessage);
    },
    outliers: () => result?.outliers ?? null,
    // What the Spectra plot draws in its current view (Raw or As modelled), and the model's coefficients.
    spectra: () => {
      if (!result) return null;
      const source = spectraSource();
      return { view: state.view, cols: source.cols, axis: Array.from(source.axis), cal: Array.from(source.cal), test: Array.from(source.test), coef: result.pls.coef ? Array.from(result.pls.coef) : null, intercept: result.pls.intercept ?? null, model: result.pls.model };
    },
    // The Sample diagnostics card: what it shows, at full precision.
    diagnostics: () => diagnosticsCard?.inspect() ?? null,
    // The split chosen in the page (null: the file's roles), and what the split card proposes.
    // The Batches card: every batch with its rows, folds and error, and where it is drawn.
    batches: () => batchCard?.inspect() ?? null,
    // The recipe card: the recipe opened last, what the page said of it, and whether it can be undone.
    recipe: () => recipeCard?.inspect() ?? null,
    // The Stop of a long fit with a recipe: whether it is on screen.
    stopOffered: () => recipeViews?.stopOffered() ?? false,
    split: () => ({ key: info().key, split: info().split ? splitRecord() : null, card: splitCard?.inspect() ?? null, seen: familySeen() }),
    // The numbers on screen at full precision, and the study they belong to.
    // PLS-DA: what the classification view shows, at full precision (null otherwise).
    classes: () => (classMode() ? classView.inspect() : null),
    numbers: () => {
      if (!result || classMode()) return null;
      const lv = result.pls.numComponents;
      return {
        key: info().key,
        ids: [...study.cal.ids, ...study.test.ids],
        lv,
        rmsecv: result.cv.rmsecv[lv - 1],
        // A study with batches: the errors of the count in use in the three units, the unit shown, and the design's batches.
        ...(result.request.batch
          ? {
              batch: { ...structuredClone(result.request.batch), key: modelKey(), text: modelText(), foldIds: includedValues(result.cv.foldIds) },
              units: result.units ? Object.fromEntries(BATCH_UNITS.map((unit) => [unit, { rmsec: result.units[unit].rmsec[lv - 1], rmsecv: result.units[unit].rmsecv[lv - 1], rmsep: hasTest() && !testHidden() ? result.units[unit].rmsep[lv - 1] : null, best: result.units[unit].best, curve: Array.from(result.units[unit].rmsecv), calibrationCurve: Array.from(result.units[unit].rmsec) }])) : null,
              drawn: charts.rmse?.drawn?.map((values) => Array.from(values)) ?? null, // the RMSEC and RMSECV curves of the chart
            }
          : {}),
        rmsep: hasTest() && !testHidden() ? result.pls.rmsep[lv - 1] : null,
        statistics: shownStatistics(),
        vanDerVoet: result.cv.vanDerVoet ? structuredClone(result.cv.vanDerVoet) : null,
        // Out-of-fold predictions of the calibration rows in the model;
        // the excluded rows' predictions as new samples, in study order.
        outOfFold: includedValues(result.cv.outOfFold[lv - 1]),
        excludedIds: excludedIdsOf(displayed().excluded ?? []),
        excludedPredictions: excludedValues(result.pls.excludedPredicted[lv - 1]),
        testPredictions: Array.from(result.pls.predicted[lv - 1]),
      };
    },
    // What the exports are made from, at full precision.
    details: () =>
      result && {
        axis: Array.from(result.axis),
        sourceColumns: sourceColumns(),
        coef: result.pls.coef ? Array.from(result.pls.coef) : null,
        intercept: result.pls.intercept,
        vip: result.pls.vip ? Array.from(result.pls.vip) : null,
        y: Array.from(result.y),
        yTest: Array.from(result.yTest),
        excluded: Array.from(result.excluded),
        foldIds: Array.from(result.cv.foldIds),
        calPredictions: Array.from(calPredictions()),
        testPredictions: Array.from(result.pls.predicted[result.pls.numComponents - 1]),
        outliers: {
          t2: Array.from(result.outliers.t2), q: Array.from(result.outliers.q), dmodx: Array.from(result.outliers.dmodx),
          t2Test: Array.from(result.outliers.t2Test), qTest: Array.from(result.outliers.qTest), dmodxTest: Array.from(result.outliers.dmodxTest),
          limits: { ...result.outliers.limits },
        },
        pca: {
          numComponents: result.pca.numComponents,
          scores: Array.from(result.pca.scores), testScores: Array.from(result.pca.testScores),
          components: Array.from(result.pca.components), mean: Array.from(result.pca.mean),
          calT2: Array.from(result.pca.calT2), calQ: Array.from(result.pca.calQ), testT2: Array.from(result.pca.testT2), testQ: Array.from(result.pca.testQ),
        },
      },
    // Where an x value is drawn in a chart, in page coordinates (to drag across a range).
    at(chartName, x, yFraction = 0.5) {
      const chart = charts[chartName];
      const rect = chart.canvas.getBoundingClientRect();
      const p = chart.plot;
      return { x: rect.left + chart.sx(x), y: rect.top + p.y + p.h * yFraction };
    },
    point(chartName, set, index) {
      if (chartName === "classScores" || chartName === "classCv") return classView.inspect().point(chartName, set, index);
      const chart = charts[chartName];
      const points = { predicted: predictedPoints, residuals: residualPoints, scores: scorePoints, outliers: outlierPoints }[chartName]?.();
      const rect = chart.canvas.getBoundingClientRect();
      if (points) return { x: rect.left + chart.sx(points[set].x[index]), y: rect.top + chart.sy(points[set].y[index]) };
      const source = spectraSource();
      const column = Math.round(source.cols * 0.4);
      return { x: rect.left + chart.sx(source.axis[column]), y: rect.top + chart.sy(source[set][index * source.cols + column]) };
    },
  };
  registerOffline();
  pw.buildId()
    .then((id) => {
      buildId = id;
      if (result) update();
    })
    .catch(() => {});
}

const hot = window.claude?.hot;
if (hot?.ready) hot.ready((data) => start(data ?? {}));
else start(hot?.data ?? {});

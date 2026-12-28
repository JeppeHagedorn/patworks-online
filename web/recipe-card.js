// The recipe card: a recipe opened again in the page. app.js loads this
// module when the first recipe is opened and gives it `host`, what it needs
// of the page.
//
// A recipe (pw.recipe(), or the page's Recipe export) is a method. Opening one
// sets the controls: preprocessing, window, excluded variables, folds, model
// and number of components; of its own study also the excluded samples. It is
// one change: fitted, logged and on screen, or nothing changed; one Undo puts
// back what was there. pw.openRecipe reads the file and refuses what is
// damaged or would not run as it says; this file decides what of it the
// page's controls can show (controlsOf), whether it goes with the study on
// screen (planOf), and says so in words. A recipe whose steps, options or
// model the controls cannot show takes their place (recipeOf): its steps are
// read, not set, and recipe-fit.js fits it. Nothing in a file is ever run, and
// its texts reach the page as text only.
//
// The first part has no DOM dependency: tools/check_recipe_page.mjs runs it
// under Node.

import { countedResponses, declared, planOf as contractOf } from "./contract.js";
import { RECIPE_MODELS, capitalised as capital, canonicalClasses, isClassifier, isPreprocessToken, isRecipeModel, recipeCounts, recipeModelWords, keptRanges, nearestIndex, parseClasses, plainWords, preprocessAxisProblem, preprocessToken } from "./analysis.js";
import { unitKey } from "./csv.js";
import { placedText, placeOf } from "./page-state.js";

export { unitKey };

/** Why the page does not open a recipe that pw.openRecipe reads. `code`: RECIPE_CONTROLS, RECIPE_FIT, RECIPE_RESPONSES, RECIPE_AXIS, RECIPE_CLASSES or RECIPE_ROWS. */
export class RecipeRefusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const refuse = (code, message) => {
  throw new RecipeRefusal(code, message);
};

// ------------------------------------------------------------ the controls

const ORDER = ["spikes", "baseline", "scatter", "filter", "scaling"];
const KINDS = { spikes: "spike filter", baseline: "baseline", scatter: "scatter correction or normalisation", filter: "smoothing or derivative", scaling: "scaling" };
/** k of 10^k, else NaN (which no control has). */
const exponent = (value) => {
  const k = Math.round(Math.log10(value));
  return 10 ** k === value ? k : NaN;
};
// The steps the Preprocessing card has: their place there, and their options as its choices have them.
const CONTROLS = {
  HampelFilter: ["spikes", ({ Window, Threshold }) => ({ method: "hampel", window: Window, threshold: Threshold })],
  MedianFilter: ["spikes", ({ Window }) => ({ method: "median", window: Window })],
  PolynomialBaseline: ["baseline", ({ Order }) => ({ method: "detrend", order: Order })],
  AsLS: ["baseline", ({ Lambda, Asymmetry }) => ({ method: "asls", lambda: exponent(Lambda), p: Asymmetry })],
  ArPLS: ["baseline", ({ Lambda }) => ({ method: "arpls", lambda: exponent(Lambda) })],
  AirPLS: ["baseline", ({ Lambda }) => ({ method: "airpls", lambda: exponent(Lambda) })],
  RubberbandBaseline: ["baseline", () => ({ method: "rubberband" })],
  LinearBaseline: ["baseline", () => ({ method: "linear" })],
  SNV: ["scatter", () => ({ method: "snv" })],
  snv: ["scatter", () => ({ method: "snv" })],
  MSC: ["scatter", () => ({ method: "msc" })],
  EMSC: ["scatter", ({ Order }) => ({ method: "emsc", order: Order })],
  RNV: ["scatter", ({ Percentile }) => ({ method: "rnv", percentile: Percentile })],
  BandNormalizer: ["scatter", ({ Start, End }) => ({ method: "band", start: Start, end: End })],
  PeakNormalizer: ["scatter", ({ Point }) => ({ method: "peak", point: Point })],
  VectorNormalizer: ["scatter", ({ LNorm }) => ({ method: "vector", norm: LNorm })],
  RangeNormalizer: ["scatter", ({ UseMin }) => ({ method: "range", to: UseMin ? "minmax" : "max" })],
  SavGol: ["filter", ({ Window, PolyOrder, Derivative }) => ({ method: "sg", window: Window, order: PolyOrder, derivative: Derivative })],
  NorrisWilliamsDerivative: ["filter", ({ Window, GapSize, Derivative }) => ({ method: "nw", segment: Window, gap: GapSize, derivative: Derivative })],
  WhittakerFilter: ["filter", ({ Lambda, LambdaScope }) => ({ method: "whittaker", lambda: typeof Lambda === "number" ? exponent(Lambda) : Lambda, scope: LambdaScope })],
  MeanFilter: ["filter", ({ Window }) => ({ method: "mean", window: Window })],
  StandardScaler: ["scaling", () => ({ method: "autoscale" })],
  ParetoScaler: ["scaling", () => ({ method: "pareto" })],
};
const MODELS = { pls1: "pls", pcr: "pcr", plsda: "plsda" };
const MODEL_NAMES = { pls: "PLS", pcr: "PCR", plsda: "PLS-DA" };

/** The name of a step in a sentence (the engine writes SNV in small letters). */
const opName = (op) => (op === "snv" ? "SNV" : op);

const plainOf = (value) => JSON.parse(JSON.stringify(value));
/** JSON whatever the order of the keys. */
const inOrder = (value) => JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const brief = (value, most = 40) => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > most ? `${text.slice(0, most)}…` : text;
};

/**
 * The page's controls for the steps of a recipe, as openRecipe's template
 * describes them: { token, ranges, model, components }. `describe` gives the
 * steps those controls make; they must be the recipe's, step for step and
 * option for option, or it is refused with the first difference in words.
 */
export function controlsOf(steps, describe, { components = 10 } = {}) {
  const outside = (message) => refuse("RECIPE_CONTROLS", message);
  const given = plainOf(steps);
  const last = given.pop();
  const chain = {};
  let ranges = null;
  let before = null; // the step that was placed last, and its place
  for (const [k, step] of given.entries()) {
    const name = `Step ${k + 1} (${opName(step.op)})`;
    const known = Object.hasOwn(CONTROLS, step.op) ? CONTROLS[step.op] : null;
    const selects = step.op === "RangeSelector";
    if (!known && !selects) outside(`${name} has no control on this page yet.`);
    const slot = selects ? "ranges" : known[0];
    // The variables left out go before the scaling, after everything else.
    const place = selects ? ORDER.indexOf("scaling") - 0.5 : ORDER.indexOf(slot);
    if (selects ? ranges : chain[slot]) outside(`${name} is the second ${selects ? "choice of variables" : KINDS[slot]}; the controls have one of each kind.`);
    if (before && place < before.place) outside(`${name} comes after ${before.name}; the controls apply ${selects ? "the variables left out before the scaling" : "spikes, baseline, scatter, smoothing and scaling in this order, and leave variables out just before the scaling"}.`);
    before = { place, name: `step ${k + 1} (${opName(step.op)})` };
    if (selects) {
      if (!step.Ranges?.length) outside(`${name} keeps the variables from one position to another; here the window does that.`);
      ranges = step.Ranges;
      continue;
    }
    const part = known[1](step);
    if (!isPreprocessToken(preprocessToken({ [slot]: part }))) {
      // (Those the choice reads.)
      const options = [];
      known[1](new Proxy(step, { get: (from, key) => (options.push([key, from[key]]), from[key]) }));
      outside(`${name}: the control has no choice for ${options.map(([key, value]) => `${key} ${brief(value)}`).join(", ")}.`);
    }
    chain[slot] = part;
  }
  const model = Object.hasOwn(MODELS, last.op) ? MODELS[last.op] : null;
  if (!model) outside(`Its model is ${nameOf(last.op)}, which has no control on this page.`);
  if (!Number.isInteger(last.components) || last.components < 1 || last.components > components) outside(`It has ${brief(last.components)} components, and the page goes to ${components}.`);
  const controls = { token: preprocessToken(chain), ranges, model, components: last.components };
  if (!isPreprocessToken(controls.token)) outside("Its preprocessing is not one the controls can show.");
  // The proof: what these controls make is what the recipe says.
  const made = plainOf(describe(controls));
  const all = [...given, last];
  for (const [k, step] of all.entries()) {
    const mine = made[k] ?? {};
    const same = (key) => inOrder(step[key]) === inOrder(mine[key]);
    const key = [...new Set([...Object.keys(step), ...Object.keys(mine)])].find((name) => !same(name) && !(name === "op" && step.op.toLowerCase() === mine.op?.toLowerCase()));
    if (key) outside(`${k === all.length - 1 ? MODEL_NAMES[model] : `Step ${k + 1} (${opName(step.op)})`}: ${key} ${brief(step[key] ?? null)} has no control on this page (here it is ${brief(mine[key] ?? null)}).`);
  }
  if (made.length !== all.length) outside("Its steps are not those the controls make.");
  return controls;
}

// ------------------------------------------------------------ steps the controls cannot show

/** The kind of a model step here: "pls", "pcr", "plsda", or the step's own name for a model that only a recipe brings; null for any other. */
const kindOf = (op) => (Object.hasOwn(MODELS, op) ? MODELS[op] : isRecipeModel(op) ? op : null);
/** The model's name in a sentence. */
const nameOf = (op) => (isRecipeModel(op) ? RECIPE_MODELS[op].name : (MODEL_NAMES[MODELS[op]] ?? op));
/** An option's value in a line of the step list; a long list by its length. */
const valueWords = (value) => {
  if (Array.isArray(value) && value.length > 8) return `${value.length} values`;
  if (Array.isArray(value)) {
    const range = (item) => Array.isArray(item) && item.length === 2 && item.every((v) => typeof v === "number");
    return value.map((item) => (range(item) ? item.join("–") : valueWords(item))).join("; ");
  }
  if (value && typeof value === "object" && Number.isInteger(value.rows)) return `${value.rows} rows of ${value.cols ?? value.columns ?? "?"}`;
  return typeof value === "string" && value !== "Infinity" ? short(value, 40) : typeof value === "boolean" ? (value ? "yes" : "no") : value === "Infinity" || value === Infinity ? "∞" : brief(value, 80);
};
/** "polyOrder" and "PolyOrder" as "poly order"; "XExternal" as it is. */
const optionWords = (key) => (/^[A-Za-z][a-z]/.test(key) ? key.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase() : key);
/** A step with every option that says something, as the list shows it. */
function stepWords({ op, version: _, ...options }) {
  const { branches, views, components, ...rest } = options;
  const said = Object.entries(rest).filter(([, value]) => value !== null && value !== "" && !(Array.isArray(value) && !value.length));
  const parts = [
    ...(components === undefined || isRecipeModel(op) ? [] : [`${components} ${op === "pcr" ? "principal component" : "latent variable"}${components === 1 ? "" : "s"}`]),
    ...(Array.isArray(views) ? views.slice(0, 8).map((view, k) => `view ${k + 1} (${[view].flat().map((step) => opName(step.op)).join(", ") || "as it is"})`) : []),
    ...(Array.isArray(branches) ? branches.slice(0, 8).map((branch) => `${short(branch.name ?? "branch", 30)} (${(branch.steps ?? []).map((step) => step.op ?? step.step ?? step.kind).join(", ") || "as it is"})`) : []),
    ...said.map(([key, value]) => `${optionWords(key)} ${key === "numNeighbors" && valueWords(value) === "∞" ? "all" : valueWords(value)}`),
  ];
  const name = isRecipeModel(op) ? capital(recipeModelWords({ op, components })) : kindOf(op) ? nameOf(op) : opName(op);
  return parts.length ? `${name}: ${parts.join(", ")}` : name;
}
/** "SavGol + SNV + 2 more": the steps in a sentence. */
const stepNames = (steps) => [...steps.slice(0, 4).map(({ op }) => opName(op)), ...(steps.length > 4 ? [`${steps.length - 4} more`] : [])].join(" + ") || "no steps";

/**
 * The recipe as the page uses it in the place of its controls: { name, steps,
 * model, kind, why, words, text, stored, digest }. Its number of components is
 * the most that can be chosen. Refused when this page cannot fit it.
 */
export function recipeOf(r, name, here, host) {
  const outside = (message) => refuse("RECIPE_FIT", message);
  const steps = plainOf(r.template.describe());
  const model = steps.pop();
  const kind = kindOf(model.op);
  if (!kind) outside(`Its model is ${model.op}, which this page cannot fit.`);
  if (model.missingY === "omit") refuse("RECIPE_RESPONSES", 'It leaves out the samples without a reference value (missingY: "omit"), which this page does not show yet.');
  const unitless = here.axisUnit?.trim() ? undefined : [...steps, ...(model.views ?? []).flat()].find((step) => declared(step).unit);
  if (unitless) outside(`${unitless.op} needs the unit of the axis, and ${here.name} does not say it.`);
  const { refusal } = contractOf(r.template, "crossValidate");
  if (refusal) outside(plainWords(refusal));
  if (String(model.missingX ?? "error").toLowerCase() === "em") outside(`${nameOf(model.op)} with missing values (em) gives no curve over the number of components, which the page shows.`);
  for (const [k, step] of steps.entries()) {
    const does = declared(step);
    const named = `Step ${k + 1} (${step.op})`;
    if (does.mixesRows) outside(`${named} works across the samples, so what it makes of one depends on the others. The page has no such step.`);
    if (does.rows.length && !here.groups) outside(`${named} needs the batch of every sample, and ${here.name} has no batches here. They can be set under ${placeOf("Cross-validation")}.`);
    if (does.columns.length) outside(`${named} reads ${host.listed(does.columns.map((name) => `“${short(name, 40)}”`))} of every sample, and the page gives the steps of a recipe the spectra and the batches, no other column of the file.${step.op === "GroupCenter" ? " Written without groupField, it reads the batches." : ""}`);
  }
  // (The page follows the batches to the steps before the model, not into it.)
  for (const [k, step] of (model.views ?? []).entries()) {
    const reader = [step].flat().find((s) => ((does) => does.rows.length || does.columns.length)(declared(s)));
    if (reader) outside(`View ${k + 1} of ${nameOf(model.op)} has ${reader.op}, which needs more of every sample than its spectrum. The page gives the views the spectra alone; a script can fit it.`);
  }
  let why = "";
  try {
    controlsOf(r.template.describe(), host.describe, host.limits);
  } catch (error) {
    if (error.code !== "RECIPE_CONTROLS") throw error;
    why = error.message;
  }
  const spectra = (r.stored ?? []).map(({ step, spectra: count }) => `Step ${step + 1} uses ${count === 1 ? "one spectrum" : `${count} spectra`} stored in the recipe.`);
  return Object.freeze({
    name, steps, model, kind, why, words: [...steps, model].map(stepWords),
    text: `recipe ${short(name, 40)} (${stepNames(steps)})`,
    stored: spectra.length ? `${spectra.join(" ")} Whether they come from samples it is judged on here cannot be told.` : null,
    digest: host.digest(steps, model),
  });
}

// ------------------------------------------------------------ the study

/** A text of a file as a sentence can hold it. */
const short = (text, most = 60) => (String(text).length > most ? `${String(text).slice(0, most - 1)}…` : String(text));
/** A name with its unit. */
const named = ({ name, unit }, without = "a value without a name") => `${name ? short(name) : without}${unit ? ` (${short(unit, 20)})` : ""}`;
const nameKey = (name) => String(name ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
/** Which rows share a fold, whatever the folds are called. */
const partition = (ids) => {
  const seen = new Map();
  return Array.from(ids, (id) => (seen.has(id) || seen.set(id, seen.size), seen.get(id))).join();
};

/** The part of the axis the window of a recipe names here, with what it leaves out: { from, to, first, last, excludedRanges, columns }. */
function variablesOf({ window, ranges, recorded, same, here, limits, axisRange }) {
  const { axis } = here;
  const off = (message) => refuse("RECIPE_AXIS", message);
  const [low, high] = [Math.min(axis[0], axis[axis.length - 1]), Math.max(axis[0], axis[axis.length - 1])];
  const step = Math.max(Math.abs(axis[1] - axis[0]), Math.abs(axis[axis.length - 1] - axis[axis.length - 2]));
  const [from, to] = window ?? here.window;
  if (Math.min(from, to) <= low - step || Math.max(from, to) >= high + step) off(`Its window, ${axisRange(from, to)}, reaches beyond these spectra (${axisRange(low, high)}).`);
  const [first, last] = [nearestIndex(axis, from), nearestIndex(axis, to)].sort((a, b) => a - b);
  const inside = axis.slice(first, last + 1);
  if (inside.length < limits.columns) off(`Its window, ${axisRange(from, to)}, holds ${inside.length} variables of these spectra; a model here needs at least ${limits.columns}.`);
  const found = { from: axis[first], to: axis[last], axis: inside, columns: inside.length, excludedRanges: [] };
  // (Ranges left out beside the window are kept with their own study.)
  const written = recorded.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]);
  if (!ranges) return { ...found, excludedRanges: same && keptRanges(inside, written) === null ? written.slice(0, limits.ranges) : [] };
  const within = (v) => ranges.some(([a, b]) => v >= Math.min(a, b) && v <= Math.max(a, b));
  const empty = ranges.find(([a, b]) => !inside.some((v) => v >= Math.min(a, b) && v <= Math.max(a, b)));
  if (empty) off(`It keeps the variables ${axisRange(empty[0], empty[1])}, and these spectra have none there.`);
  const kept = inside.filter(within).length;
  if (kept < limits.columns) off(`It keeps ${kept} variables of these spectra; a model here needs at least ${limits.columns}.`);
  if (same && written.length <= limits.ranges && JSON.stringify(keptRanges(inside, written)) === JSON.stringify(ranges)) return { ...found, excludedRanges: written };
  // The runs of variables that no range keeps, by the first and the last of each.
  const out = [];
  inside.forEach((v, j) => {
    if (within(v)) return;
    if (j && !within(inside[j - 1])) out.at(-1)[1] = v;
    else out.push([v, v]);
  });
  if (out.length > limits.ranges) off(`It leaves out ${out.length} ranges of variables; the page keeps up to ${limits.ranges}.`);
  const excludedRanges = out.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]);
  const again = keptRanges(inside, excludedRanges);
  if (excludedRanges.length && inside.some((v) => within(v) !== again.some(([a, b]) => v >= a && v <= b))) off("The variables it leaves out cannot be left out of these spectra.");
  return { ...found, excludedRanges };
}

/** How a recipe weighs its errors, as the page's unit of them (batches.js BATCH_UNITS). */
const UNIT_OF = { "equal-batch": "batch", "equal-row": "row", "mean-batch": "mean" };

/** The cross-validation of a recipe as the page's design: { settings, reason, notes, unused, wanted }. */
function designOf(r, same, here, { limits, batchDesign }) {
  const v = r.validation;
  const notes = [];
  const unused = [];
  const outside = (message) => refuse("RECIPE_CONTROLS", message);
  if (v.weights || v.sampleWeights) outside("It gives its samples weights, which have no control on this page yet.");
  if ((v.scoring && v.scoring !== (r.classes ? "balancedAccuracy" : "rmse")) || (v.aggregation && v.aggregation !== "pooled")) notes.push(`It was scored by ${[v.scoring, v.aggregation].filter(Boolean).join(", ")}; the page shows its own measures.`);
  if (v.wholeGroups) notes.push(`Its script refuses folds that cut a group. The page keeps batches whole where they are set under ${placeOf("Cross-validation")}.`);
  const paged = typeof v.design === "string" && typeof v.split === "string";
  if (!r.cv) return { settings: {}, reason: null, unused, notes: [...notes, "It records no cross-validation, so the one on screen stays."] };
  if (!paged && (v.splits !== undefined || v.foldIds !== undefined)) {
    if (same) outside("Its folds are given sample by sample, which has no control on this page yet.");
    unused.push("its folds, given sample by sample");
    return { settings: {}, reason: null, notes, unused };
  }
  const groups = !paged && v.method === "groups";
  const cvMethod = groups ? "loo" : paged ? v.design : v.method;
  const folds = paged ? v.designFolds : v.folds;
  const seed = paged ? v.designSeed : v.seed;
  const whole = groups || (paged && v.split === "whole-batches");
  if (!Object.hasOwn(limits.methods, cvMethod)) outside(`Its cross-validation is ${brief(cvMethod)}, which has no control on this page.`);
  if (cvMethod !== "loo" && !(Number.isInteger(folds) && folds >= 2 && folds <= limits.folds)) outside(`It has ${brief(folds ?? null)} folds, and the page goes from 2 to ${limits.folds}.`);
  if (!paged && v.blockSize !== undefined && v.blockSize !== 1) outside(`Its venetian blinds take ${brief(v.blockSize)} samples at a time; here it is one.`);
  if (cvMethod === "kfold" && !(Number.isInteger(seed ?? 0) && (seed ?? 0) <= 4294967295)) outside(`Its folds are shuffled with the seed ${brief(seed)}, and the page goes to 4294967295.`);
  const settings = { cvMethod, ...(cvMethod === "loo" ? {} : { folds }), ...(cvMethod === "kfold" ? { seed: seed ?? 0 } : {}) };
  // (A script's recipe says it beside its folds, where "equal-row" is what every recipe says.)
  const asked = paged ? v.unit : UNIT_OF[r.evaluation.weighting] === "row" ? null : UNIT_OF[r.evaluation.weighting];
  const unit = ["batch", "row", "mean"].includes(asked) ? { batchUnit: asked, batchUnitOf: null } : {};
  if (!here.batches) {
    if (whole) notes.push(`It keeps batches whole, and ${here.name} has no batches here: single rows are left out instead, so the error can be too low for a new batch. Batches can be set under ${placeOf("Cross-validation")}.`);
    return { settings, reason: null, notes, unused };
  }
  if (same && paged && !whole) {
    return { settings: { ...settings, ...unit, batchWhole: false, batchSource: v.batchSource === "none" ? "none" : "column", batchReason: null }, reason: v.reason ?? null, notes, unused };
  }
  if (!whole && here.batchesOff) return { settings, reason: null, notes, unused }; // (as set here)
  if (!whole) notes.push(`It leaves out single rows. ${here.name} has batches, so whole batches are left out here (${batchDesign(cvMethod)}).`);
  if (!same && v.reason) unused.push("its reason for splitting batches");
  return { settings: { ...settings, ...unit, batchWhole: true, batchSource: "column", batchReason: null }, reason: null, notes, unused, wanted: { folds: cvMethod === "loo" ? null : folds, foldIds: same && whole && Array.isArray(v.foldIds) ? v.foldIds : null } };
}

/** The classes of a classifier's recipe as the page's token. */
function classesOf(r, same, here, notes) {
  const no = (message) => refuse("RECIPE_CLASSES", message);
  const def = r.classes?.definition ?? {};
  const cuts = def.cuts ? canonicalClasses(`cut:${def.cuts.join(",")}`) : null;
  const token = def.token === undefined ? (cuts ?? "column") : canonicalClasses(def.token);
  if (!token || (def.cuts && token !== cuts)) no("Which classes it means is not clear: its cut points cannot be read.");
  if (parseClasses(token).kind === "cut") {
    const theirs = named({ name: def.from, unit: def.unit }, "a reference value without a name");
    if (!here.response) no(`Its classes are cut points on ${theirs}, and ${here.name} has no numeric reference values.`);
    if (!same && (nameKey(def.from) !== nameKey(here.response.name) || unitKey(def.unit) !== unitKey(here.response.unit))) {
      no(`Its classes are cut points on ${theirs}, and the reference value here is ${named(here.response)}. Choose the classes here by hand, under ${placeOf("Classes")}.`);
    }
    return token;
  }
  const column = def.column ?? r.classes?.name;
  if (!here.classes) no(`It needs a column of classes${column ? ` (“${short(column)}”)` : ""}, and ${here.name} has none.`);
  const theirs = r.classes?.order ?? null;
  if (!same && theirs && JSON.stringify([...theirs].sort()) !== JSON.stringify([...here.classes.labels].sort())) notes.push(`Its classes were ${brief(theirs, 80).slice(1, -1)}; here they are ${brief(here.classes.labels, 80).slice(1, -1)}, from the column “${here.classes.name}”.`);
  return token;
}

/** Steps whose widths count points: what they cover changes with the spacing of the axis. */
const IN_POINTS = { HampelFilter: "Window", MedianFilter: "Window", SavGol: "Window", NorrisWilliamsDerivative: "Window", MeanFilter: "Window" };
const BY_SMOOTHNESS = new Set(["AsLS", "ArPLS", "AirPLS", "WhittakerFilter"]);

/**
 * What opening the recipe `r` (pw.openRecipe) of the file `name` sets on the study `here`:
 * { same, known: it says which spectra it was made from, controls, settings, reason, excluded, excludedRanges, components,
 * notes, split, wanted }. Throws RecipeRefusal when it does not go with it.
 */
export function planOf(r, here, host, name = "a recipe") {
  const { limits, axisRange, listed, plural } = host;
  const { input = {}, selection = {} } = r.recipe;
  const same = typeof r.study.sha256 === "string" && r.study.sha256 === here.digest;
  const theirs = r.study.name ? host.clipped(r.study.name, 80) : null;
  if (input.responses) refuse("RECIPE_RESPONSES", `It predicts ${countedResponses(input.responses.map((response) => short(response.name, 40)), " responses together")}, which this page does not show yet.`);
  // Another unit first: nothing else in the file means the same then.
  const units = [input.axisUnit, here.axisUnit].map((unit) => short(unit ?? "", 20));
  if (units[0] && units[1] && unitKey(input.axisUnit) !== unitKey(here.axisUnit)) refuse("RECIPE_AXIS", `Its positions are in ${units[0]}, and the axis of ${here.name} is in ${units[1]}.`);
  let controls;
  let recipe = null; // in the place of the controls, which cannot show it
  try {
    controls = controlsOf(r.template.describe(), host.describe, limits);
  } catch (error) {
    if (error.code !== "RECIPE_CONTROLS") throw error;
    recipe = recipeOf(r, name, here, host);
    controls = { token: null, ranges: null, model: recipe.kind, components: recipeCounts(recipe) };
  }

  const notes = [];
  const unused = [];
  if (!same) {
    notes.push(
      !r.study.sha256 ? `It does not say which spectra it was made from${theirs ? ` (it names ${theirs})` : ""}. Its method is used here on ${here.name}.`
        : theirs === here.name ? `It was made from another version of ${here.name}. Its method is used here on these spectra.`
          : `It was made from other spectra${theirs ? ` (${theirs})` : ""}. Its method is used here on ${here.name}.`,
    );
    if (units[0] && !units[1]) notes.push(`Its positions are in ${units[0]}. ${here.name} does not say its unit: check that it is the same.`);
    if (!units[0]) notes.push(`It does not say the unit of its positions${units[1] ? `: check that they are in ${units[1]}` : ""}.`);
  }

  const variables = variablesOf({ window: r.window, ranges: controls.ranges, recorded: r.excludedRanges, same, here, limits, axisRange });
  if (!r.window) notes.push(`It names no window, so the one on screen stays (${axisRange(variables.from, variables.to)}).`);
  else if (![variables.from, variables.to].every((v) => r.window.includes(v))) notes.push(`Its window is ${axisRange(...r.window)}; the nearest points here are ${axisRange(variables.from, variables.to)}.`);
  // (Its own steps choose its variables, so none are left out beside them; the fit says when a position is not on this axis.)
  if (recipe) variables.excludedRanges = [];
  const counted = recipe && !same ? recipe.steps.flatMap((step, k) => (step.op === "IndexSelector" || [step.PositionUnits, step.positionUnits].includes("index") || step.indices?.length ? [k + 1] : [])) : [];
  if (counted.length) notes.push(`Step${counted.length > 1 ? "s" : ""} ${listed(counted)} count${counted.length > 1 ? "" : "s"} variables by number, not by position: on these spectra they can lie elsewhere.`);
  const problem = recipe ? null : preprocessAxisProblem(controls.token, variables.axis, here.axisUnit);
  if (problem) refuse("RECIPE_AXIS", problem);
  // The same number of points means something else where they lie closer or further apart.
  if (!same && r.window && input.channels > 1 && input.channels !== variables.columns) {
    const steps = r.recipe.steps.filter(({ op }) => Object.hasOwn(IN_POINTS, op));
    const spacing = (count, from, to) => Math.abs(to - from) / (count - 1);
    const [a, b] = [spacing(input.channels, ...r.window), spacing(variables.columns, variables.from, variables.to)];
    const wide = (points, each) => `${Number(((points - 1) * each).toPrecision(3))}${here.axisUnit || units[0] ? ` ${here.axisUnit || units[0]}` : ""}`;
    const said = [`Its window held ${input.channels} variables; here it holds ${variables.columns}.`];
    for (const step of steps) said.push(`${step[IN_POINTS[step.op]]} points of ${step.op} covered about ${wide(step[IN_POINTS[step.op]], a)}; here they cover ${wide(step[IN_POINTS[step.op]], b)}.`);
    if (r.recipe.steps.some(({ op, Lambda }) => BY_SMOOTHNESS.has(op) && typeof Lambda === "number")) said.push("Its λ also smooths differently.");
    notes.push(said.join(" "));
  }

  let classes = {};
  if (isClassifier(controls.model)) classes = { classes: classesOf(r, same, here, notes) };
  else if (!here.response) refuse("RECIPE_CLASSES", `It predicts a number, and ${here.name} has no numeric reference values.`);
  else if (!same) {
    const was = { name: input.response ?? "", unit: input.responseUnit ?? "" };
    if (nameKey(was.name) !== nameKey(here.response.name) || unitKey(was.unit) !== unitKey(here.response.unit)) notes.push(`It predicted ${named(was)}; here it predicts ${named(here.response)}.`);
  }

  const design = designOf(r, same, here, host);
  notes.push(...design.notes);
  // Errors in a unit that is not the one they are given in here.
  const { weighting } = r.evaluation;
  const weighs = weighting === undefined ? "row" : Object.hasOwn(UNIT_OF, weighting) ? UNIT_OF[weighting] : null;
  const source = design.settings.batchSource ?? (here.batchesOff ? "none" : "column");
  const unit = here.batches && source !== "none" && !isClassifier(controls.model) ? (design.settings.batchUnit ?? here.unit) : "row";
  if (weighs !== "row" && weighs !== unit) {
    notes.push(`It weighs its errors otherwise (${weighs ? host.unitWords(weighs) : `“${short(weighting, 40)}”`}). Here: ${host.unitWords(unit)}${weighs && !here.batches ? `, as ${here.name} has no batches` : ""}.`);
  }
  // Samples left out belong to their own study; there, those that are not calibration rows now stay as they are.
  let excluded = null;
  if (same) {
    const known = new Set(here.calibration);
    const seen = new Set();
    excluded = r.excluded.filter(({ id }) => known.has(id) && !seen.has(id) && seen.add(id));
    const missing = r.excluded.filter(({ id }) => !known.has(id)).map(({ id }) => short(id));
    if (missing.length) notes.push(`It leaves out ${listed(missing.slice(0, 5))}${missing.length > 5 ? ` and ${missing.length - 5} more` : ""}, which ${missing.length === 1 ? "is no calibration sample" : "are no calibration samples"} here.`);
  } else if (r.excluded.length) unused.push(`the exclusion of ${plural(r.excluded.length, "sample")}`);
  const left = here.calibration.length - (excluded ?? here.excluded).length;
  const needed = Math.max(6, design.wanted ? 0 : (design.settings.folds ?? 0));
  if (left < needed) refuse("RECIPE_ROWS", excluded?.length ? `It leaves out ${plural(excluded.length, "calibration sample")}, and ${left} would remain; a model here needs at least ${needed}.` : `Its cross-validation needs at least ${needed} calibration samples, and ${here.name} has ${left}.`);
  // Its calibration and test rows: named, never changed by opening it.
  const split = host.splitOf(selection.split);
  if (!same && selection.split) unused.push("its calibration and test rows");
  if (!same && (r.validation.batches || r.validation.groups)) unused.push("its batches");
  unused.push(...design.unused);
  if (unused.length) notes.push(`Not used, as ${unused.length === 1 && !/ (rows|batches|folds)\b/.test(unused[0]) ? "it belongs" : "they belong"} to its own spectra: ${listed(unused)}.`);
  if (same && !split && here.testIds) notes.push("It was made with the calibration and test rows of the file; those chosen in the page stay.");
  if (same && r.recipe.confirmation?.testResultsShown) notes.push("Its author had seen the test results.");
  // What openRecipe found, without what is said above in the page's words.
  notes.push(...r.notes.filter((note) => !/^(It names no window|It records no folds|Its author had seen)/.test(note)));
  if (r.filled.length) notes.push(`Filled in, as the file leaves it out: ${r.filled.join("; ")}.`);
  return {
    same, known: Boolean(r.study.sha256), controls, components: controls.components, excluded, excludedRanges: variables.excludedRanges, reason: design.reason, wanted: design.wanted ?? null, split: same ? split : null, notes,
    recipe,
    settings: { ...(recipe ? {} : { preprocess: controls.token }), recipe, model: controls.model, ...classes, from: variables.from, to: variables.to, lv: controls.components, ...design.settings },
  };
}

// ------------------------------------------------------------ the card

const MAX_BYTES = 20e6;
const SCRIPT = " A script can still use it: pw.openRecipe, in the script cell.";

export function attachRecipeCard(host) {
  const { $ } = host;
  const card = $("recipe-card");
  const status = $("file-status");
  const say = (text) => (status.textContent = text);
  // The recipe on the card: { name, digest, text, notes, split, key: the settings it made, undo, state }; null: none.
  let current = null;

  const button = (id, text, run) => {
    const out = document.createElement("button");
    Object.assign(out, { type: "button", id, textContent: text });
    out.addEventListener("click", run);
    return out;
  };
  const line = (tag, props = {}) => Object.assign(document.createElement(tag), props);
  const title = line("h2", { id: "recipe-title", tabIndex: -1 });
  const text = line("p", { id: "recipe-text" });
  const notes = line("ul", { id: "recipe-notes" });
  const state = line("p", { id: "recipe-state", className: "hint" });
  const row = line("div", { className: "row" });
  const undo = button("recipe-undo", "Undo", () => takeBack());
  const stop = button("recipe-stop", "Stop", () => host.stop());
  const rows = button("recipe-split", "Show its calibration and test rows", () => current?.split && host.offerSplit(current.split, current.name));
  const close = button("recipe-close", "Close", () => {
    draw(null);
    host.focusLater($("recipe-open"));
  });
  row.append(undo, rows, stop, close);
  card.append(title, text, notes, state, row);

  // Both sentences take their room, so that a result that comes moves nothing below.
  const SAYS = { its: "The settings are those of the recipe. Undo puts back the ones from before.", other: "The settings were changed since, so this is no longer its model, and Undo is off." };
  function drawState() {
    const its = Boolean(current?.undo) && current.key === host.settingsKey();
    undo.disabled = !its;
    const words = its ? SAYS.its : SAYS.other;
    if (state.firstChild?.textContent === words) return;
    state.className = "hint room";
    state.replaceChildren(
      line("span", { textContent: words }),
      ...Object.values(SAYS).filter((said) => said !== words).map((said) => {
        const room = line("i");
        room.dataset.room = said;
        return room;
      }),
    );
  }
  function draw(next) {
    current = next;
    card.hidden = !next;
    if (!next) return;
    title.textContent = `Recipe from ${next.name}`;
    text.textContent = next.text;
    notes.replaceChildren(...next.notes.map((note) => line("li", { textContent: placedText(note) })));
    notes.hidden = !next.notes.length;
    for (const [element, shown] of [[state, !next.fitting], [undo, !next.fitting], [close, !next.fitting], [stop, next.fitting && host.canStop()]]) element.hidden = !shown;
    row.hidden = Boolean(next.fitting) && stop.hidden;
    refresh();
  }
  /** The settings, the study or its rows may have changed. */
  function refresh() {
    if (!current) return;
    const { digest, testIds } = host.here();
    if (digest !== current.digest) return draw(null);
    if (current.fitting) return void (rows.hidden = true); // (those of the recipe before it)
    rows.hidden = !current.split || JSON.stringify(current.split.testIds) === JSON.stringify(testIds);
    drawState();
  }

  /** Open the recipe in `file`. Refused, not fitted or stopped: everything stays as it was, and the status line says why. `begins`: called once the card is there and its model is being fitted. */
  async function open(file, begins = () => {}) {
    const name = host.clipped(host.nameOf(file), 80);
    const not = (why, more = "") => say(`${name} was not opened: ${why.replace(/^[A-Z](?=[a-z]* )/, (c) => c.toLowerCase())}${/[.!?]$/.test(why) ? "" : "."}${more} Nothing changed.`);
    if (file.size > MAX_BYTES) return not(`it is ${(file.size / 1e6).toFixed(0)} MB, and a recipe is far smaller.`);
    const content = await file.text();
    // Nothing comes, and nothing is read of the settings, while a control is pressed (press.js).
    await host.released();
    let plan;
    try {
      const r = host.pw.openRecipe(content);
      plan = planOf(r, host.here(), host, name);
    } catch (error) {
      if (!(error instanceof RecipeRefusal) && !(error instanceof host.pw.PatworksError)) throw error;
      return not(plainWords(error), ["RECIPE_CONTROLS", "RECIPE_FIT", "RECIPE_RESPONSES"].includes(error.code) ? SCRIPT : "");
    }
    const { digest } = host.here();
    const before = current;
    say(`Fitting the model of ${name}…`);
    draw({ name, digest, text: "Fitting its model…", notes: [], fitting: true });
    begins();
    let done;
    try {
      done = await host.change({
        settings: plan.settings, reason: plan.reason, excluded: plan.excluded, excludedRanges: plan.excludedRanges, components: plan.components, holds: true,
        log: { by: `by opening ${name}`, file: name },
      });
    } catch (error) {
      draw(before);
      throw error;
    }
    await host.released();
    if (!done.ok) {
      draw(before);
      return not(done.why);
    }
    const model = host.model();
    // (Settings changed while it was fitted can have put the controls, or nothing of it, in its place.)
    const inUse = plan.recipe && host.recipe() === plan.recipe;
    const said = [...(inUse ? [`The controls cannot show all of its steps. They are listed under ${placeOf("Preprocessing")}, as the recipe has them.`] : []), ...(inUse && isRecipeModel(plan.recipe.kind) ? [`Of ${nameOf(plan.recipe.kind)}, the page shows ${isClassifier(plan.recipe.kind) ? "the predicted classes, class scores and confusion matrices" : "the predictions and errors"}. A card that stays empty says why.`] : []), ...plan.notes, ...host.warnings()];
    if (plan.split && JSON.stringify(plan.split.testIds) !== JSON.stringify(host.here().testIds)) said.unshift(`It was made with other calibration and test rows (${host.splitWords(plan.split)}). Those on screen stay.`);
    if (done.changes.length) said.push(`Opening it changed what is left out, as logged: ${host.listed(done.changes.slice(0, 6))}${done.changes.length > 6 ? ` and ${done.changes.length - 6} more` : ""}.`);
    if (done.superseded) {
      const [when, its] = done.superseded === "fitted" ? ["it was fitted", "its model was fitted"] : ["its exclusions were logged", "its exclusions were logged"];
      said.push(`The settings were changed before ${when}.`);
      draw({ name, digest, text: plan.recipe && !inUse ? `Its steps are not in use: they were left before ${its}.` : `Its settings were taken over, ${done.superseded === "fitted" ? "but its own model was not fitted" : "and then changed"}.`, notes: said, split: plan.split, key: null, undo: null });
      return say(`Opened ${name}, but the settings were changed before ${when}.`);
    }
    if (plan.wanted?.folds && model.folds !== plan.wanted.folds) said.push(`It has ${plan.wanted.folds} folds; the batches here allow ${model.folds}.`);
    else if (plan.wanted?.foldIds && partition(plan.wanted.foldIds) !== partition(model.foldIds)) said.push("Its folds are not those of the batches here, so its errors were others.");
    if (plan.reason) said.push(`Its cross-validation splits batches across folds. Its reason: ${short(plan.reason, 200)}.`);
    draw({ name, digest, text: model.text, notes: said, split: plan.split, key: host.settingsKey(), undo: done.undo });
    say(`Opened ${name}: ${model.text}.${plan.same ? "" : ` ${plan.known ? "It was made from other spectra" : "It does not say which spectra it was made from"}; the Recipe card says what to know.`}${model.hidden ? " The test results of this model were not seen here, so they are hidden: the blind mode box says why." : ""}`);
  }

  /** The one Undo: the settings and exclusions from before the recipe. */
  function takeBack() {
    if (!current) return; // (other spectra waited for this press, and the card went with the study)
    const { name, undo: back } = current;
    return host.inTurn({ name }, async () => {
      if (current?.undo !== back || current.key !== host.settingsKey()) return;
      undo.disabled = true;
      const done = await host.change({ ...back, log: { by: `by undoing ${name}`, reason: `${name} undone` } });
      await host.released();
      if (!done.ok) {
        refresh();
        say(`${name} was not undone: ${done.why} Nothing changed.`);
        return;
      }
      draw(null);
      say(`${name} is undone${done.superseded ? ", and the settings were changed meanwhile" : ": the settings from before are back"}.`);
      host.focusLater($("recipe-open"));
    });
  }

  /** The recipe that a saved analysis holds ({ name, steps, model }), read as a recipe file is; throws when it cannot be used here. `groups`: whether the study has batches once that analysis is open. */
  function read(saved, { groups }) {
    const { name, steps, model } = saved ?? {};
    if (typeof name !== "string" || !Array.isArray(steps)) throw new Error("they cannot be read");
    try {
      return recipeOf(host.pw.openRecipe(JSON.stringify({ schema: "patworks.recipe", version: 1, steps: [...steps, model] })), host.clipped(name, 80), { ...host.here(), groups }, host);
    } catch (error) {
      throw new Error(plainWords(error));
    }
  }

  return {
    open,
    read,
    refresh,
    inspect: () => current && { name: current.name, text: current.text, notes: current.notes.slice(), fitting: Boolean(current.fitting), undo: !undo.hidden && !undo.disabled, state: state.firstChild?.textContent ?? "" },
  };
}

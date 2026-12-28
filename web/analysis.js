// The analysis pipeline: window -> preprocessing -> cross-validated PLS or PCR -> PCA.
// Every numerical step runs in the WebAssembly module (Rust, patworks-core);
// this file only slices arrays, calls the module and times it. It has no DOM
// dependency, so tools/check_wasm.mjs runs the same code under Node. The
// models, their folds and predictions go through fit-core.js, as those of
// patworks.js do; what the page decides for itself stays here (see analyze).

import * as core from "./fit-core.js";
import { BATCH_UNITS, batchScores, bestByUnit, equalBatchScales } from "./batches.js";

const now = () => performance.now();

/** Array of rows -> { data: Float64Array (row-major), rows, cols }. */
export function flatten(rows) {
  const cols = rows[0].length;
  const data = new Float64Array(rows.length * cols);
  rows.forEach((row, i) => data.set(row, i * cols));
  return { data, rows: rows.length, cols };
}

/** Columns first..last (half-open) of a flat row-major matrix. */
export function selectColumns(matrix, first, last) {
  const cols = last - first;
  const data = new Float64Array(matrix.rows * cols);
  for (let i = 0; i < matrix.rows; i++) {
    data.set(matrix.data.subarray(i * matrix.cols + first, i * matrix.cols + last), i * cols);
  }
  return { data, rows: matrix.rows, cols };
}

/** Parse the JSON study written by tools/convert_beer.py. */
export function prepareStudy(json) {
  return {
    meta: json,
    axis: Float64Array.from(json.axis),
    cal: { X: flatten(json.calibration.X), y: Float64Array.from(json.calibration.y) },
    test: { X: flatten(json.test.X), y: Float64Array.from(json.test.y) },
  };
}

/**
 * The same shape from a patworks.js Dataset (for example one read from CSV):
 * rows with role "calibration" and "test", each with its ids. A dataset
 * without test rows gives an empty test set.
 */
export function studyFromDataset(dataset) {
  const part = (role) => {
    const positions = [];
    dataset.roles.forEach((r, i) => r === role && positions.push(i));
    const p = dataset.axis.length;
    const data = new Float64Array(positions.length * p);
    positions.forEach((row, k) => data.set(dataset.X.subarray(row * p, (row + 1) * p), k * p));
    return {
      X: { data, rows: positions.length, cols: p },
      y: Float64Array.from(positions, (row) => dataset.y[row]),
      ids: positions.map((row) => dataset.ids[row]),
      groups: dataset.groups ? positions.map((row) => dataset.groups[row]) : null,
      // Class labels of a class column (PLS-DA), or null.
      classes: dataset.classes ? positions.map((row) => dataset.classes[row]) : null,
    };
  };
  return { meta: null, axis: Float64Array.from(dataset.axis), cal: part("calibration"), test: part("test"), groupName: dataset.groups ? (dataset.groupName ?? null) : null };
}

// ------------------------------------------------------------ spectra with gaps

/**
 * The gaps (NaN) in the spectra of a dataset, null without any:
 *   ends      how many points at each end of the axis have no value in any
 *             spectrum: they are left out, like a smaller window, and what
 *             follows is of the points that stay
 *   cells     the position of every gap in X, in order; `count` of them, in
 *             `spectra` rows
 *   longest   the longest run in one spectrum: { points, from, to }
 *   nowhere   the runs of points inside without a value in any spectrum: [from, to]
 * A spectrum without any value is the caller's to refuse.
 */
export function spectraGaps({ X, rows, cols, axis }) {
  const missing = new Uint32Array(cols);
  let any = false;
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) if (Number.isNaN(X[i * cols + j])) any = Boolean(++missing[j]);
  if (!any) return null;
  let first = 0;
  let last = cols;
  while (first < cols && missing[first] === rows) first++;
  while (last > first && missing[last - 1] === rows) last--;
  const width = last - first;
  const cells = [];
  let spectra = 0;
  let longest = null;
  for (let i = 0; i < rows; i++) {
    const before = cells.length;
    for (let j = first; j < last; j++) {
      if (!Number.isNaN(X[i * cols + j])) continue;
      const from = j;
      for (; j < last && Number.isNaN(X[i * cols + j]); j++) cells.push(i * width + j - first);
      if (j - from > (longest?.points ?? 0)) longest = { points: j - from, from: axis[from], to: axis[j - 1] };
    }
    if (cells.length > before) spectra++;
  }
  const nowhere = [];
  for (let j = first; j < last; j++) if (missing[j] === rows) missing[j - 1] === rows && nowhere.length ? (nowhere.at(-1)[1] = axis[j]) : nowhere.push([axis[j], axis[j]]);
  return { ends: [first, cols - last], cells: Uint32Array.from(cells), count: cells.length, spectra, longest, nowhere };
}

/**
 * The runs of points that test spectra have and no calibration spectrum has,
 * [from, to] each: a model learns there from filled values only. `cells`: the
 * gaps, as positions in the X of a dataset with these roles, columns and axis.
 */
export function onlyInTest({ roles, cols, axis }, cells) {
  const calibration = roles.map((role) => role === "calibration");
  const learned = calibration.filter(Boolean).length;
  const [missing, untested] = [new Uint32Array(cols), new Uint32Array(cols)];
  for (const at of cells) (calibration[Math.floor(at / cols)] ? missing : untested)[at % cols]++;
  const only = (j) => missing[j] === learned && untested[j] < roles.length - learned;
  const runs = [];
  for (let j = 0; j < cols; j++) if (only(j)) j > 0 && only(j - 1) ? (runs.at(-1)[1] = axis[j]) : runs.push([axis[j], axis[j]]);
  return runs;
}

/** A straight line over more points than this may hide a peak. */
const LONG_GAP = 10;
/**
 * What the page says of the gaps of `rows` spectra: `question` (after the
 * file's name and "has"), `filled`, once they are, and `own`, for a model whose
 * first step fills them itself. `unit`: of the axis; `untaught`: onlyInTest();
 * `recipe`: with one in use, which takes no exclusions, the place where the
 * controls are chosen instead. (Not "under Curation": that card is not on
 * screen before the first exclusion.)
 */
export function gapWords({ ends, count, spectra, longest, nowhere }, { rows, unit = "", untaught = [], recipe = "" }) {
  const at = (from, to) => `${[...new Set([from, to])].map((v) => Number(v.toPrecision(8))).join(" to ")}${unit ? ` ${unit}` : ""}`;
  const points = (n) => `${n} point${n === 1 ? "" : "s"}`;
  const sides = [ends[0] ? `the first ${ends[0] === 1 ? "point" : points(ends[0])}` : "", ends[1] ? `the last ${ends[1] === 1 ? "point" : points(ends[1])}` : ""].filter(Boolean).join(" and ");
  const several = ends[0] + ends[1] > 1;
  const without = (runs, any) => {
    const none = runs.map(([from, to]) => at(from, to));
    if (!none.length) return "";
    const [those, them] = none.length > 1 ? ["those ranges", "them"] : ["that range", "it"];
    const how = recipe
      ? `the recipe in use has its own choice of variables: if the model should not use ${those}, narrow the window, or use the controls instead (under ${recipe}) and exclude ${them} there`
      : `exclude ${those} (Drag: Exclude in Spectra, or Exclude by id or range) if the model should not use ${them}`;
    return ` ${none.slice(0, 5).join(", ")}${none.length > 5 ? ", …" : ""} ${none.length > 1 ? "have" : "has"} no value in any ${any}; ${how}.`;
  };
  const inside = `${without(nowhere, "spectrum")}${without(untaught, "calibration spectrum")}`;
  const gone = sides ? `${sides[0].toUpperCase()}${sides.slice(1)} of the axis ${several ? "have" : "has"} no value in any spectrum and ${several ? "are" : "is"} left out.` : "";
  const found = `${points(count)} without a value (${count === 1 ? "a gap" : "gaps"}) in ${spectra} ${spectra === 1 ? "spectrum" : "spectra"} ${count === 1 ? "is" : "are"}`;
  return {
    question: [
      ...(count ? [
        `${points(count)} without a value (${count === 1 ? "a gap" : "gaps"}) in ${spectra} of ${rows} spectra${longest.points > 1 ? `; the longest gap is ${points(longest.points)} (${at(longest.from, longest.to)})` : ""}. `,
        `${count === 1 ? "It" : "They"} can be filled with a straight line between the neighbouring values of the same spectrum (at its ends: with the nearest value).`,
        longest.points > LONG_GAP ? " A straight line may hide a peak there." : "",
        inside,
        gone && ` ${gone}`,
      ] : [`no value at ${sides} of the axis in any spectrum. ${several ? "They" : "It"} can be left out, like a smaller window.`]),
    ].join(""),
    filled: [count ? `${found} filled with a straight line between the neighbouring values of the same spectrum.${inside}` : "", gone].filter(Boolean).join(" "),
    own: [`${found} left as in the file: the first step of this model fills the gaps itself, in every fold.${inside}`, gone].filter(Boolean).join(" "),
  };
}

/** What a saved analysis and a recipe say of the gaps filled at opening (`gaps`: spectraGaps()); null without. */
export const gapsRecord = (gaps) => (gaps ? { filled: "interpolate", count: gaps.count, spectra: gaps.spectra, longest: gaps.longest?.points ?? 0, ends: gaps.ends.slice() } : null);
/**
 * Why a saved analysis does not go with the gaps filled `here` (gapsRecord())
 * in the spectra called `where`, or "". `reader`: who reads it ("this page").
 */
export function gapsDiffer(saved, here, where, reader = "this page") {
  const { gaps } = saved;
  const named = Array.isArray(saved.requires) && saved.requires.includes("filled-gaps");
  if ((gaps !== undefined) !== named) return named ? "it requires filled gaps and does not say which" : "it carries filled gaps but does not list them among what it requires";
  if (!named && !here) return "";
  const whole = (value) => Number.isSafeInteger(value) && value >= 0;
  if (named && !(gaps && typeof gaps === "object" && typeof gaps.filled === "string" && whole(gaps.count) && whole(gaps.spectra) && Array.isArray(gaps.ends) && gaps.ends.length === 2 && gaps.ends.every(whole))) return `what it says of its filled gaps is not in a form ${reader} reads`;
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const words = (g) => (g ? `${plural(g.count, "point")} filled in ${plural(g.spectra, "spectrum", "spectra")}${g.ends[0] + g.ends[1] ? ` and ${plural(g.ends[0] + g.ends[1], "point")} left out at the ends` : ""}` : "no gaps filled");
  if (named && gaps.filled !== "interpolate") return `its gaps were filled in a way ${reader} does not have (${gaps.filled.slice(0, 40)})`;
  const same = named && here && gaps.count === here.count && gaps.spectra === here.spectra && gaps.ends.every((n, k) => n === here.ends[k]);
  return same ? "" : `it was saved with ${words(named ? gaps : null)}, and ${reader.replace("this page", "the page")} has ${words(here)} in ${where}`;
}

/** Spectra with their gaps back: a copy of `X` with NaN at the positions `cells`. */
export function withGaps(X, cells) {
  const out = Float64Array.from(X);
  for (const at of cells) out[at] = NaN;
  return out;
}

/** The positions `cells` in a dataset's X as those in the parts of its study (studyFromDataset): { cal, test }. */
export function gapsOfParts({ roles, cols }, cells) {
  const rows = { calibration: 0, test: 0 };
  const row = roles.map((role) => rows[role]++);
  const of = (role) => Uint32Array.from(cells.filter((at) => roles[Math.floor(at / cols)] === role), (at) => row[Math.floor(at / cols)] * cols + (at % cols));
  return { cal: of("calibration"), test: of("test") };
}

/**
 * Text from a file (a name, a header, a unit, an id) made safe for a comment
 * in generated code: a line terminator there would end the comment and turn
 * the rest into code that runs when the script is.
 */
export const oneLine = (text) => String(text ?? "").replace(/[\r\n\u2028\u2029\u0085\u000b\u000c]+/g, " ");

/**
 * Text with the minus signs people type or paste as "-": U+2212 (as typeset
 * text writes negative numbers, and as the page shows them), the en dash
 * U+2013 (what some keyboards and word processors make of "-"), and the
 * small and full-width hyphen-minus U+FE63, U+FF0D.
 */
const MINUS_SIGNS = /[\u2212\u2013\ufe63\uff0d]/g;
export const asciiMinus = (text) => String(text ?? "").replace(MINUS_SIGNS, "-");

/**
 * Let every number field (<input type="number">) under `root` (a field, or
 * the document: fields added later count too) take those minus signs, typed
 * or pasted, as "-". Without this, Chromium drops the sign from the text
 * inserted (a pasted "−5" becomes 5, also where only positive values are
 * meant, so a field with a minimum then takes a positive number silently)
 * and Safari leaves the field's value empty. The text is rewritten before
 * the field sees it (beforeinput, then insertText, which keeps the undo
 * history); a value below a field's minimum is then the page's to refuse.
 * Text being composed (an input method) and text dropped (whose drop point
 * a number field does not give) are left alone. Text fields keep what was
 * typed: read them with asciiMinus.
 */
export function acceptMinusSign(root) {
  root.addEventListener("beforeinput", (event) => {
    const input = event.target;
    if (input?.tagName !== "INPUT" || input.type !== "number" || !["insertText", "insertFromPaste", "insertReplacementText"].includes(event.inputType)) return;
    const text = event.data ?? event.dataTransfer?.getData("text/plain") ?? null;
    if (!text || asciiMinus(text) === text) return;
    event.preventDefault();
    document.execCommand?.("insertText", false, asciiMinus(text));
  });
}

/**
 * Tell the style sheet how many characters each number field in the document
 * holds (--fit, see style.css), so that a field is as wide as its value also
 * in a browser without CSS field-sizing: at the start, for fields added later,
 * and when a value is set by code. A field with the focus holds its width, in
 * every browser: one that grows as it is typed in moves what is beside it, and
 * itself when its row then wraps (which fields have room depends on the page's
 * width and the font). A longer number scrolls inside it, the end typed last in
 * view. It is fitted on Enter (wider only) and when it is left. Then, and to
 * become narrower, it waits a moment, and as long as something is pressed
 * (pressing a button is what leaves the field, and a button that moves before
 * the release gets no click) or a number field has the focus (another would be
 * moved while it is typed in; this one is fitted when it is left again). The
 * field keeps its very width until then, also when the page corrects its value
 * (the window's limits). The width is in the field's own
 * characters, so it follows the text size by itself. Text that is not a number
 * cannot be read (the value is then empty): the field is widened until it no
 * longer cuts it off.
 */
export function fitNumberFields(document) {
  const isNumber = (node) => node?.tagName === "INPUT" && node.type === "number";
  const fitted = (field) => Number(field.style.getPropertyValue("--fit"));
  const cutsOff = (field) => field.scrollWidth > field.clientWidth;
  const hold = (field) => field.offsetWidth && (field.style.width = `${field.getBoundingClientRect().width}px`);
  const typedIn = () => (isNumber(document.activeElement) ? document.activeElement : null);
  const waiting = new WeakSet();
  const later = (field) => {
    if (waiting.has(field)) return;
    waiting.add(field);
    setTimeout(() => {
      waiting.delete(field);
      if (field === typedIn()) return;
      if (document.querySelector(":active") || typedIn()) return later(field);
      field.style.width = "";
      if (!field.validity.badInput) field.style.setProperty("--fit", field.value.length);
      else for (let n = fitted(field); n < 40 && cutsOff(field); ) field.style.setProperty("--fit", ++n);
    }, 300);
  };
  const fit = (field) => {
    const more = field.value.length - fitted(field);
    const typing = typedIn();
    if (more > 0 && (typing === field || (!typing && !waiting.has(field)))) {
      const { width } = field.style;
      field.style.width = "";
      field.style.setProperty("--fit", field.value.length);
      if (width) hold(field);
    } else if (more) later(field);
  };
  const fitIn = (root) => (isNumber(root) ? [root] : root.getElementsByTagName?.("input") ?? []);
  const fitAll = (roots) => roots.forEach((root) => [...fitIn(root)].filter(isNumber).forEach(fit));
  const fields = document.defaultView.HTMLInputElement.prototype;
  const value = Object.getOwnPropertyDescriptor(fields, "value");
  Object.defineProperty(fields, "value", {
    ...value,
    set(text) {
      value.set.call(this, text);
      if (isNumber(this)) fit(this);
    },
  });
  new MutationObserver((changes) => changes.forEach((change) => fitAll([...change.addedNodes]))).observe(document, { childList: true, subtree: true });
  document.addEventListener("focusin", (event) => isNumber(event.target) && hold(event.target));
  document.addEventListener("focusout", (event) => isNumber(event.target) && later(event.target));
  // On leaving a field, change comes before focusout. Heard before the page's own listeners, which may set the field's value.
  document.addEventListener(
    "change",
    ({ target }) => {
      if (!isNumber(target) || target === document.activeElement) return;
      hold(target);
      later(target);
    },
    true,
  );
  document.addEventListener("keydown", (event) => event.key === "Enter" && isNumber(event.target) && fit(event.target));
  fitAll([document]);
}

/** Index of the axis value nearest to `value`. */
export function nearestIndex(axis, value) {
  let best = 0;
  for (let i = 1; i < axis.length; i++) {
    if (Math.abs(axis[i] - value) < Math.abs(axis[best] - value)) best = i;
  }
  return best;
}

/**
 * The van der Voet rule for the number of components, as PATworks' Model and
 * Compare windows apply it (patworks.app.Compare, candidateSummary): the
 * fewest components whose cross-validation errors are not significantly
 * larger than those at the lowest RMSECV. Each smaller count is tested
 * against that one by the one-sided sign-flip test (randomizationTest,
 * Tail "left", 1999 sign patterns, seed 2300); the first with p >= alpha is
 * taken. Rows of one group (replicates, a batch) keep one sign.
 */
export const VAN_DER_VOET = Object.freeze({ alpha: 0.05, tail: "left", numPermutations: 1999, seed: 2300 });

/** One code per row for the groups of `rows` when some repeat (then rows are not independent), else null; `units`: the independent units. */
export function replicateUnits(groups, rows) {
  const codes = new Map();
  const list = groups ? Uint32Array.from(rows, (i) => codes.set(groups[i], codes.get(groups[i]) ?? codes.size).get(groups[i])) : null;
  return codes.size && codes.size < rows.length ? { codes: list, units: codes.size } : { codes: null, units: rows.length };
}

/**
 * The rule on one cross-validation curve. `pValue(k, best)`: the test of
 * counts k + 1 and best + 1 (0-based positions). Returns the position
 * chosen, that of the lowest RMSECV and the p-values computed (position 0
 * on). With fewer than two independent units there is no test, and the
 * lowest RMSECV is kept (`rule` says which applied).
 */
export function vanDerVoetChoice(rmsecv, units, pValue) {
  let best = 0;
  for (let k = 1; k < rmsecv.length; k++) if (rmsecv[k] < rmsecv[best]) best = k;
  const out = { index: best, best, units, pValues: [], rule: units < 2 ? "lowest" : "vanDerVoet" };
  for (let k = 0; units >= 2 && k < best; k++) {
    out.pValues.push(pValue(k, best));
    if (out.pValues[k] >= VAN_DER_VOET.alpha) {
      out.index = k;
      break;
    }
  }
  return out;
}

/**
 * One preprocessing chain (`pre`, steps of `pw`, the patworks.js module)
 * with one model (`model`, pls or pcr with its largest count), cross-
 * validated with every count on the rows of `data`. A PCR whose training
 * folds have a lower numerical rank is compared up to that rank, as
 * analyze() fits it. Returns { cv, maxComponents }.
 */
export async function candidateCurve(pw, data, pre, model, cv) {
  const run = async (components) => ({ cv: await pw.crossValidate(pw.pipeline(...pre, { ...model, components }), data, cv), maxComponents: components });
  try {
    return await run(model.components);
  } catch (error) {
    const rank = model.op === "pcr" ? rankIn(error) : null;
    if (!rank || rank >= model.components) throw error;
    return run(rank);
  }
}

/**
 * The RMSECV curves of a pw.crossValidate result of `data` in the three
 * units, from its out-of-fold predictions. `batches`: { unit, codes }, a code
 * per row of `data` (batches.js batchCodes).
 */
export const crossValidatedUnits = (data, cv, { codes }) => ({ ...unitCurves(data.y, cv.outOfFold.map((values) => Float64Array.from(values)), codes), row: Float64Array.from(cv.rmsecv) });

/**
 * The van der Voet choice on a pw.crossValidate result of `data` (its groups,
 * when they repeat, keep one sign). With `batches` ({ unit, codes }) it is
 * the rule analyze() applies in that unit: every batch equal scales each
 * row's error to its batch's share; the mean of the batches' errors has no
 * such test, and null is returned.
 */
export async function curveVanDerVoet(pw, data, cv, batches = null) {
  if (batches?.unit === "mean") return null;
  const { codes, units } = replicateUnits(batches ? batches.codes : (data.groups ?? null), Array.from({ length: data.rows }, (_, i) => i));
  const curve = batches ? crossValidatedUnits(data, cv, batches)[batches.unit] : cv.rmsecv;
  const scales = batches?.unit === "batch" ? equalBatchScales(batches.codes) : null;
  const scaled = scales ? (values) => Float64Array.from(values, (value, i) => value * scales[i]) : (values) => values;
  const v = VAN_DER_VOET;
  // vanDerVoetChoice() asks for the p-values one by one; pw's test is asynchronous, so they are looked up.
  const known = [];
  for (;;) {
    let missing = null;
    const choice = vanDerVoetChoice(curve, units, (k, best) => {
      if (k < known.length) return known[k];
      missing = [k, best];
      return 1;
    });
    if (!missing) return { ...choice, components: choice.index + 1, grouped: Boolean(codes) };
    const [k, best] = missing;
    known.push((await pw.randomizationTest(scaled(data.y), scaled(cv.outOfFold[k]), scaled(cv.outOfFold[best]), { ...(codes ? { groups: Array.from(codes) } : {}), tail: v.tail, numPermutations: v.numPermutations, seed: v.seed })).pValue);
  }
}

/**
 * One candidate of the comparison (the page's Compare, PATworks' Compare
 * window): both curves, and what the leaderboard shows for the count each
 * rule chooses. R2CV, bias, reference SD and RPDCV are of the out-of-fold
 * predictions pooled over the folds; RMSEC is of the fit to every row.
 *
 * With `batches` ({ unit, codes }) the curves, the counts chosen and the
 * RMSECV and RMSEC are in that unit, as on the page, and each choice has the
 * three RMSECVs (`units`); R2CV, bias, SEP and RPDCV stay per row. With the
 * mean of the batches' errors there is no van der Voet choice (null).
 */
export async function compareCandidate(pw, data, pre, model, cv, batches = null) {
  const curve = await candidateCurve(pw, data, pre, model, cv);
  const voet = await curveVanDerVoet(pw, data, curve.cv, batches);
  const units = batches ? crossValidatedUnits(data, curve.cv, batches) : null;
  const rmsecv = units ? units[batches.unit] : curve.cv.rmsecv;
  const rmsec = batches && batches.unit !== "row" ? await fittedCurve(pw, data, pre, model, curve.maxComponents, batches) : curve.cv.rmsec;
  const best = units ? bestByUnit(units)[batches.unit] : curve.cv.bestComponents;
  const at = async (count) => {
    const s = (await pw.regressionStatistics(data.y, curve.cv.outOfFold[count - 1])).summary[0];
    return { components: count, rmsecv: rmsecv[count - 1], rmsec: rmsec[count - 1], ...(units ? { units: Object.fromEntries(BATCH_UNITS.map((unit) => [unit, units[unit][count - 1]])) } : {}), r2cv: s.r2, biasCv: s.bias, sepCv: s.sep, referenceSD: s.referenceSD, rpdcv: s.rpd };
  };
  return {
    status: "done",
    maxComponents: curve.maxComponents,
    rmsecv: Array.from(rmsecv),
    rmsec: Array.from(rmsec),
    choices: { auto: await at(best), vandervoet: voet && { ...(await at(voet.components)), test: { best: voet.best + 1, pValues: voet.pValues, units: voet.units, grouped: voet.grouped, rule: voet.rule } } },
    warnings: curve.cv.warnings ?? [],
  };
}

/** The RMSEC of 1 to `count` components in the unit of `batches`: the fits to every row (the preprocessing once). */
async function fittedCurve(pw, data, pre, model, count, { unit, codes }) {
  const prepared = pre.length ? await pw.preprocess(data, pre) : data;
  const curve = [];
  for (let components = 1; components <= count; components++) {
    const fitted = await pw.pipeline({ ...model, components }).fit(prepared);
    try {
      const { values } = await fitted.predict(prepared);
      curve.push(batchScores(Float64Array.from(values, (v, i) => v - data.y[i]), codes)[unit]);
    } finally {
      fitted.dispose();
    }
  }
  return curve;
}

/**
 * The leaderboard under a rule ("auto" or "vandervoet"): the finished
 * candidates by RMSECV at the count the rule chose (ties keep their order),
 * numbered, then the failed ones and those not run. `candidates`: the
 * results of compareCandidate, { status: "failed", message } or null. A
 * finished candidate without a choice under the rule (van der Voet with the
 * mean of the batches' errors) has no rank.
 */
export function leaderboard(candidates, rule) {
  const rows = candidates.map((c, index) => ({ index, status: c?.status ?? "not run", message: c?.message ?? null, choice: c?.choices?.[rule] ?? null }));
  const order = { done: 0, failed: 1, "not run": 2 };
  rows.sort((a, b) => order[a.status] - order[b.status] || (a.choice ? a.choice.rmsecv - b.choice.rmsecv : 0) || a.index - b.index);
  return rows.map((row, k) => ({ rank: row.choice ? k + 1 : null, ...row }));
}

/** Largest component count the folds allow: smallest training set, or the variable count. */
export function componentLimit(foldIds, cols) {
  const sizes = new Map();
  for (const id of foldIds) sizes.set(id, (sizes.get(id) || 0) + 1);
  const largestFold = core.greatest(sizes.values());
  // One less than the smallest training set: centring uses up one degree of freedom.
  return Math.max(1, Math.min(foldIds.length - largestFold - 1, cols));
}

// ------------------------------------------------------------ preprocessing
//
// The page's preprocessing is one string, kept in the address, saved
// analyses and blind records: "none", or up to one step from each of five
// slots joined by ">", always in this order:
//
//   spikes     hampel(window,k)            HampelFilter: odd window 3-21,
//                                          threshold k 2-6 robust SDs
//              median(window)              MedianFilter: odd window 3-21
//   baseline   detrend(order)              PolynomialBaseline, order 1-3
//              asls(1eK,p)                 AsLS, lambda 10^K (K 2-9), asymmetry p
//              arpls(1eK)  airpls(1eK)     ArPLS, AirPLS, lambda 10^K (K 2-9)
//              rubberband                  RubberbandBaseline
//              linear                      LinearBaseline (line through the ends)
//   scatter    snv  msc                    SNV, MSC (MSC learns its reference)
//              emsc(order)                 EMSC, polynomial order 0-3 (learns its reference)
//              rnv(percentile)             RNV
//              band(start,end)             BandNormalizer: divide by the mean
//                                          over start-end, in axis units
//              peak(point)                 PeakNormalizer: divide by the value
//                                          at the axis value nearest point
//              vector(L)                   VectorNormalizer, L1 or L2 norm
//              range(minmax)  range(max)   RangeNormalizer: to [0, 1], or
//                                          divided by the maximum
//   filter     sg(window,order,derivative) Savitzky-Golay: odd window 5-51,
//                                          polynomial order 2-4, derivative 0-2
//              nw(segment,gap,derivative)  Norris-Williams: odd segment and
//                                          gap 3-31, derivative 1 or 2
//              whittaker(1eK)              WhittakerFilter, lambda 10^K (K 0-8)
//              whittaker(gcv|cv)           lambda chosen per spectrum by GCV or
//                                          leave-one-out CV
//              whittaker(gcv|cv,cal)       one lambda chosen on the calibration
//                                          rows (refitted in every CV fold)
//              mean(window)                MeanFilter: odd window 3-51
//   scaling    autoscale  pareto           StandardScaler, ParetoScaler (learn
//                                          from the calibration rows)
//
// e.g. "snv", "msc>sg(21,2,2)", "asls(1e5,0.01)>snv>sg(15,2,1)>autoscale",
// "hampel(7,3)>linear>band(1100,1300)>whittaker(gcv)".
//
// Why this order. Spikes first: a cosmic-ray spike or a dead pixel is a
// property of one measurement, and every later step spreads it (a baseline
// fit bends towards it, SNV and the normalisations divide by statistics it
// inflates, a smoother or derivative smears it over its window), so it is
// removed while it is still a few points. Then the baseline, an additive
// offset or curve, before the scatter correction and normalisations, whose
// scale factors it would otherwise distort (detrend here precedes SNV,
// unlike Barnes' SNV + detrend). The scatter correction or normalisation
// before smoothing and derivatives, as before: the derivatives of a
// normalised spectrum are normalised derivatives, while a band, peak or
// vector norm of a derivative is near zero and meaningless. Scaling last,
// on the variables that reach the model. Intensity conversion
// (transmittance or reflectance to absorbance), which would come before
// everything, is not offered: it describes the file rather than a choice
// to compare (pw.convertIntensity in a script does it).
//
// Band and peak positions are axis values (nm on beer) checked against the
// window the model uses (preprocessAxisProblem): a band or point outside
// it is refused with that message, not moved. They have four decimals at
// most; an axis value with more is written rounded outwards (a band start
// down, its end up, a point to the nearest), which names the same variables
// for axis steps above 0.0002, so one unit of the fourth decimal beyond the
// window is allowed.
//
// Every token of the first grammar ("none", "snv", "msc", "sg(w,2,d)" with
// d 1-2, a scatter correction then a derivative) and of the first card
// (four slots) means what it always meant. A step without its slot's
// options, a slot twice, slots out of order or an option the page's
// controls cannot show is refused (null): a link or file with one would
// otherwise change silently on the next click.

/** The choices the page offers, which the grammar accepts exactly. */
export const PREPROCESS_CHOICES = Object.freeze({
  lambdaExponents: [2, 3, 4, 5, 6, 7, 8, 9],
  aslsP: [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1],
  detrendOrders: [1, 2, 3],
  emscOrders: [0, 1, 2, 3],
  rnvPercentiles: [10, 20, 25, 30, 40, 50],
  sgOrders: [2, 3, 4],
  sgWindow: [5, 51],
  nwSize: [3, 31],
  spikeWindow: [3, 21],
  hampelThresholds: [2, 3, 4, 5, 6],
  whittakerExponents: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  meanWindow: [3, 51],
  vectorNorms: [1, 2],
  // Band and peak positions: axis values below 1e6 in magnitude, at most four decimals.
  positionLimit: 1e6,
  positionDecimals: 4,
});
const C = PREPROCESS_CHOICES;
/** Longer tokens are refused: the longest canonical one has 89 characters (every slot at its longest). */
export const MAX_PREPROCESS_LENGTH = 100;
const SLOTS = ["spikes", "baseline", "scatter", "filter", "scaling"];
const odd = (v, [low, high]) => Number.isInteger(v) && v % 2 === 1 && v >= low && v <= high;
const whole = (text) => (/^\d+$/.test(text) ? Number(text) : NaN);
/** A band or peak position: a plain decimal (no exponent), |v| < 1e6, at most four decimals; NaN otherwise. */
const position = (text) => {
  if (!/^-?\d+(\.\d+)?$/.test(text)) return NaN;
  const value = Number(text) + 0; // -0 is 0
  const ok = Math.abs(value) < C.positionLimit && Number(value.toFixed(C.positionDecimals)) === value;
  return ok ? value : NaN;
};

/** One part of a token: [slot, parsed step] or null. */
function parsePart(part) {
  let m;
  if (part === "snv" || part === "msc") return ["scatter", { method: part }];
  if (part === "rubberband" || part === "linear") return ["baseline", { method: part }];
  if (part === "autoscale" || part === "pareto") return ["scaling", { method: part }];
  if ((m = /^detrend\((\d+)\)$/.exec(part))) {
    const order = whole(m[1]);
    return C.detrendOrders.includes(order) ? ["baseline", { method: "detrend", order }] : null;
  }
  if ((m = /^asls\(1e(\d+),([0-9.]+)\)$/.exec(part))) {
    const lambda = whole(m[1]);
    const p = Number(m[2]);
    return C.lambdaExponents.includes(lambda) && C.aslsP.includes(p) && String(p) === m[2] ? ["baseline", { method: "asls", lambda, p }] : null;
  }
  if ((m = /^(arpls|airpls)\(1e(\d+)\)$/.exec(part))) {
    const lambda = whole(m[2]);
    return C.lambdaExponents.includes(lambda) ? ["baseline", { method: m[1], lambda }] : null;
  }
  if ((m = /^emsc\((\d+)\)$/.exec(part))) {
    const order = whole(m[1]);
    return C.emscOrders.includes(order) ? ["scatter", { method: "emsc", order }] : null;
  }
  if ((m = /^rnv\((\d+)\)$/.exec(part))) {
    const percentile = whole(m[1]);
    return C.rnvPercentiles.includes(percentile) ? ["scatter", { method: "rnv", percentile }] : null;
  }
  if ((m = /^hampel\((\d+),(\d+)\)$/.exec(part))) {
    const [window, threshold] = m.slice(1).map(whole);
    return odd(window, C.spikeWindow) && C.hampelThresholds.includes(threshold) ? ["spikes", { method: "hampel", window, threshold }] : null;
  }
  if ((m = /^median\((\d+)\)$/.exec(part))) {
    const window = whole(m[1]);
    return odd(window, C.spikeWindow) ? ["spikes", { method: "median", window }] : null;
  }
  if ((m = /^band\(([-0-9.]+),([-0-9.]+)\)$/.exec(part))) {
    const [start, end] = m.slice(1).map(position);
    return Number.isFinite(start) && Number.isFinite(end) && start < end ? ["scatter", { method: "band", start, end }] : null;
  }
  if ((m = /^peak\(([-0-9.]+)\)$/.exec(part))) {
    const point = position(m[1]);
    return Number.isFinite(point) ? ["scatter", { method: "peak", point }] : null;
  }
  if ((m = /^vector\((\d+)\)$/.exec(part))) {
    const norm = whole(m[1]);
    return C.vectorNorms.includes(norm) ? ["scatter", { method: "vector", norm }] : null;
  }
  if ((m = /^range\((minmax|max)\)$/.exec(part))) return ["scatter", { method: "range", to: m[1] }];
  if ((m = /^whittaker\(1e(\d+)\)$/.exec(part))) {
    const lambda = whole(m[1]);
    return C.whittakerExponents.includes(lambda) ? ["filter", { method: "whittaker", lambda }] : null;
  }
  if ((m = /^whittaker\((gcv|cv)(,cal)?\)$/.exec(part))) return ["filter", { method: "whittaker", lambda: m[1], scope: m[2] ? "calibration" : "spectrum" }];
  if ((m = /^mean\((\d+)\)$/.exec(part))) {
    const window = whole(m[1]);
    return odd(window, C.meanWindow) ? ["filter", { method: "mean", window }] : null;
  }
  if ((m = /^sg\((\d+),(\d+),(\d+)\)$/.exec(part))) {
    const [window, order, derivative] = m.slice(1).map(whole);
    const valid = odd(window, C.sgWindow) && C.sgOrders.includes(order) && order < window && derivative >= 0 && derivative <= 2;
    return valid ? ["filter", { method: "sg", window, order, derivative }] : null;
  }
  if ((m = /^nw\((\d+),(\d+),(\d+)\)$/.exec(part))) {
    const [segment, gap, derivative] = m.slice(1).map(whole);
    const valid = odd(segment, C.nwSize) && odd(gap, C.nwSize) && (derivative === 1 || derivative === 2);
    return valid ? ["filter", { method: "nw", segment, gap, derivative }] : null;
  }
  return null;
}

/**
 * The token's parts, { spikes, baseline, scatter, filter, scaling }, each null or
 * { method, ...options }; null if the token is invalid.
 */
export function parsePreprocess(token) {
  if (typeof token !== "string" || token.length > MAX_PREPROCESS_LENGTH) return null;
  const chain = { spikes: null, baseline: null, scatter: null, filter: null, scaling: null };
  if (token === "none") return chain;
  let previous = -1;
  for (const part of token.split(">")) {
    const parsed = parsePart(part);
    if (!parsed) return null;
    const slot = SLOTS.indexOf(parsed[0]);
    // In slot order, each slot at most once.
    if (slot <= previous) return null;
    previous = slot;
    chain[parsed[0]] = parsed[1];
  }
  return chain;
}

export const isPreprocessToken = (token) => parsePreprocess(token) !== null;

/**
 * The canonical spelling of a token (no leading zeros: "sg(015,2,1)" is
 * "sg(15,2,1)"; positions as JavaScript writes the number: "band(1100.50,01300)"
 * is "band(1100.5,1300)"), or null if it is invalid. The page keeps only canonical
 * tokens, so one model has one key in the blind-mode log.
 */
export function canonicalPreprocess(token) {
  const chain = parsePreprocess(token);
  return chain ? preprocessToken(chain) : null;
}

/** One slot's step as token text. */
function partText(step) {
  switch (step.method) {
    case "detrend":
      return `detrend(${step.order})`;
    case "asls":
      return `asls(1e${step.lambda},${step.p})`;
    case "arpls":
    case "airpls":
      return `${step.method}(1e${step.lambda})`;
    case "emsc":
      return `emsc(${step.order})`;
    case "rnv":
      return `rnv(${step.percentile})`;
    case "sg":
      return `sg(${step.window},${step.order},${step.derivative})`;
    case "nw":
      return `nw(${step.segment},${step.gap},${step.derivative})`;
    case "hampel":
      return `hampel(${step.window},${step.threshold})`;
    case "median":
    case "mean":
      return `${step.method}(${step.window})`;
    case "band":
      return `band(${step.start},${step.end})`;
    case "peak":
      return `peak(${step.point})`;
    case "vector":
      return `vector(${step.norm})`;
    case "range":
      return `range(${step.to})`;
    case "whittaker":
      return typeof step.lambda === "number" ? `whittaker(1e${step.lambda})` : `whittaker(${step.lambda}${step.scope === "calibration" ? ",cal" : ""})`;
    default:
      return step.method; // snv, msc, rubberband, linear, autoscale, pareto
  }
}

/** The token built from its parts (the inverse of parsePreprocess). */
export function preprocessToken(chain) {
  const parts = SLOTS.flatMap((slot) => (chain?.[slot] ? [partText(chain[slot])] : []));
  return parts.length ? parts.join(">") : "none";
}

/**
 * The chain as public-API calls: [{ fn, options }] in order, where fn names a
 * function of patworks.js (pw[fn](options)); with `ranges` (keptRanges), the
 * RangeSelector that keeps them goes after the row-wise steps and before the
 * scaling, which then learns from the variables that reach the model only
 * (the same numbers either way: scaling is per variable).
 */
export function preprocessCalls(token, ranges = null) {
  const chain = parsePreprocess(token);
  if (!chain) throw new Error(`Unknown preprocessing "${token}".`);
  const calls = [];
  const k = chain.spikes;
  if (k?.method === "hampel") calls.push({ fn: "hampel", options: { window: k.window, threshold: k.threshold } });
  if (k?.method === "median") calls.push({ fn: "medianFilter", options: { window: k.window } });
  const b = chain.baseline;
  if (b?.method === "detrend") calls.push({ fn: "detrend", options: { order: b.order } });
  if (b?.method === "asls") calls.push({ fn: "asls", options: { lambda: 10 ** b.lambda, asymmetry: b.p } });
  if (b?.method === "arpls") calls.push({ fn: "arpls", options: { lambda: 10 ** b.lambda } });
  if (b?.method === "airpls") calls.push({ fn: "airpls", options: { lambda: 10 ** b.lambda } });
  if (b?.method === "rubberband") calls.push({ fn: "rubberband", options: null });
  if (b?.method === "linear") calls.push({ fn: "linearBaseline", options: null });
  const s = chain.scatter;
  if (s?.method === "snv") calls.push({ fn: "snv", options: null });
  if (s?.method === "msc") calls.push({ fn: "msc", options: null });
  if (s?.method === "emsc") calls.push({ fn: "emsc", options: { order: s.order } });
  if (s?.method === "rnv") calls.push({ fn: "rnv", options: { percentile: s.percentile } });
  if (s?.method === "band") calls.push({ fn: "bandNormalize", options: { start: s.start, end: s.end } });
  if (s?.method === "peak") calls.push({ fn: "peakNormalize", options: { point: s.point } });
  if (s?.method === "vector") calls.push({ fn: "vectorNormalize", options: { lNorm: s.norm } });
  if (s?.method === "range") calls.push({ fn: "rangeNormalize", options: { useMin: s.to === "minmax" } });
  const f = chain.filter;
  if (f?.method === "sg") calls.push({ fn: "savgol", options: { window: f.window, polyOrder: f.order, derivative: f.derivative } });
  if (f?.method === "nw") calls.push({ fn: "norrisWilliams", options: { window: f.segment, gapSize: f.gap, derivative: f.derivative } });
  if (f?.method === "whittaker") {
    calls.push({ fn: "whittaker", options: typeof f.lambda === "number" ? { lambda: 10 ** f.lambda } : { lambda: f.lambda, lambdaScope: f.scope } });
  }
  if (f?.method === "mean") calls.push({ fn: "meanFilter", options: { window: f.window } });
  if (ranges?.length) calls.push({ fn: "selectRange", options: { ranges: ranges.map((r) => r.slice()) } });
  if (chain.scaling?.method === "autoscale") calls.push({ fn: "standardScale", options: null });
  if (chain.scaling?.method === "pareto") calls.push({ fn: "paretoScale", options: null });
  return calls;
}

// The engine's step names and option names (crates/patworks-core/src/preprocess.rs).
const ENGINE = {
  detrend: (o) => ({ step: "PolynomialBaseline", Order: o.order }),
  asls: (o) => ({ step: "AsLS", Lambda: o.lambda, Asymmetry: o.asymmetry }),
  arpls: (o) => ({ step: "ArPLS", Lambda: o.lambda }),
  airpls: (o) => ({ step: "AirPLS", Lambda: o.lambda }),
  rubberband: () => ({ step: "RubberbandBaseline" }),
  linearBaseline: () => ({ step: "LinearBaseline" }),
  hampel: (o) => ({ step: "HampelFilter", Window: o.window, Threshold: o.threshold }),
  medianFilter: (o) => ({ step: "MedianFilter", Window: o.window }),
  bandNormalize: (o) => ({ step: "BandNormalizer", Start: o.start, End: o.end }),
  peakNormalize: (o) => ({ step: "PeakNormalizer", Point: o.point }),
  vectorNormalize: (o) => ({ step: "VectorNormalizer", LNorm: o.lNorm }),
  rangeNormalize: (o) => ({ step: "RangeNormalizer", UseMin: o.useMin }),
  whittaker: (o) => ({ step: "WhittakerFilter", Lambda: o.lambda, ...(o.lambdaScope ? { LambdaScope: o.lambdaScope } : {}) }),
  meanFilter: (o) => ({ step: "MeanFilter", Window: o.window }),
  snv: () => ({ step: "SNV" }),
  msc: () => ({ step: "MSC" }),
  emsc: (o) => ({ step: "EMSC", Order: o.order }),
  rnv: (o) => ({ step: "RNV", Percentile: o.percentile }),
  savgol: (o) => ({ step: "SavGol", Window: o.window, PolyOrder: o.polyOrder, Derivative: o.derivative, PaddingMode: "nearest" }),
  norrisWilliams: (o) => ({ step: "NorrisWilliamsDerivative", Window: o.window, GapSize: o.gapSize, Derivative: o.derivative }),
  selectRange: (o) => ({ step: "RangeSelector", Ranges: o.ranges }),
  standardScale: () => ({ step: "StandardScaler" }),
  paretoScale: () => ({ step: "ParetoScaler" }),
};

/** Engine step specifications of the chain (and of `ranges`, see preprocessCalls). */
export function preprocessSteps(token, ranges = null) {
  return preprocessCalls(token, ranges).map(({ fn, options }) => ENGINE[fn](options ?? {}));
}

const ORDINAL = ["", "1st", "2nd"];
const SUPERSCRIPT = (k) => String(k).replace(/\d/g, (d) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d]);

/** Words for one slot's step. */
function stepWords(step) {
  switch (step.method) {
    case "detrend":
      return `detrend (order ${step.order})`;
    case "asls":
      return `AsLS baseline (λ 10${SUPERSCRIPT(step.lambda)}, p ${step.p})`;
    case "arpls":
      return `ArPLS baseline (λ 10${SUPERSCRIPT(step.lambda)})`;
    case "airpls":
      return `AirPLS baseline (λ 10${SUPERSCRIPT(step.lambda)})`;
    case "rubberband":
      return "rubber-band baseline";
    case "linear":
      return "linear baseline";
    case "hampel":
      return `Hampel despiking (window ${step.window}, k ${step.threshold} robust SD)`;
    case "median":
      return `median despiking (window ${step.window})`;
    case "band":
      return `band-normalised (${step.start}–${step.end})`;
    case "peak":
      return `peak-normalised (at ${step.point})`;
    case "vector":
      return `vector-normalised (L${step.norm})`;
    case "range":
      return step.to === "minmax" ? "range-normalised (min–max)" : "range-normalised (maximum)";
    case "whittaker":
      return typeof step.lambda === "number"
        ? `smoothing (Whittaker λ 10${SUPERSCRIPT(step.lambda)})`
        : `smoothing (Whittaker, λ by ${step.lambda.toUpperCase()}${step.scope === "calibration" ? " on the calibration rows" : " per spectrum"})`;
    case "mean":
      return `smoothing (moving mean ${step.window})`;
    case "emsc":
      return `EMSC (order ${step.order})`;
    case "rnv":
      return `RNV (${step.percentile}th percentile)`;
    case "sg":
      return step.derivative
        ? `${ORDINAL[step.derivative]} derivative (SG ${step.window}, order ${step.order})`
        : `smoothing (SG ${step.window}, order ${step.order})`;
    case "nw":
      return `${ORDINAL[step.derivative]} derivative (Norris–Williams, segment ${step.segment}, gap ${step.gap})`;
    case "autoscale":
      return "autoscaled";
    case "pareto":
      return "Pareto-scaled";
    default:
      return step.method.toUpperCase(); // SNV, MSC
  }
}

/** Words for the token, e.g. "SNV, 1st derivative (SG 15, order 2)". */
export function describePreprocess(token) {
  const chain = parsePreprocess(token);
  const steps = chain ? SLOTS.flatMap((slot) => (chain[slot] ? [chain[slot]] : [])) : [];
  if (!steps.length) return "no preprocessing";
  return steps.map(stepWords).join(", ");
}

/** Whether the token is one the first grammar (before the preprocessing card) reads: a page from then can open it. */
export function isFirstGrammarToken(token) {
  const chain = parsePreprocess(token);
  if (!chain || chain.spikes || chain.baseline || chain.scaling) return false;
  if (chain.scatter && chain.scatter.method !== "snv" && chain.scatter.method !== "msc") return false;
  const f = chain.filter;
  return !f || (f.method === "sg" && f.order === 2 && f.derivative >= 1);
}

/**
 * Whether the token is one the first preprocessing card (four slots, before
 * the spike filters, the linear baseline, the normalisations, Whittaker and
 * the moving mean) reads: a page from then can open it.
 */
export function isFirstCardToken(token) {
  const chain = parsePreprocess(token);
  if (!chain || chain.spikes) return false;
  const later = { baseline: ["linear"], scatter: ["band", "peak", "vector", "range"], filter: ["whittaker", "mean"] };
  return Object.entries(later).every(([slot, methods]) => !methods.includes(chain[slot]?.method));
}

/** An axis value for messages: up to 12 significant digits (11600.123056, not 11600.123055999999). */
export const formatPosition = (value) => String(Number(value.toPrecision(12)));

/** One unit in the last place of x (the engine's slack around positions). */
const ulp = (x) => (x === 0 ? Number.MIN_VALUE : 2 ** (Math.floor(Math.log2(Math.abs(x))) - 52));

/**
 * The variables (0-based, in axis order) a band or peak normalisation of
 * `token` divides by on `axis`, by the engine's rule (BandNormalizer: every
 * axis value from start to end, a few ulps of slack; PeakNormalizer: the
 * first variable nearest the point); null for other tokens.
 */
export function positionSelection(token, axis) {
  const s = parsePreprocess(token)?.scatter;
  if (!axis?.length || (s?.method !== "band" && s?.method !== "peak")) return null;
  const values = Array.from(axis);
  if (s.method === "peak") {
    let best = 0;
    values.forEach((v, j) => Math.abs(v - s.point) < Math.abs(values[best] - s.point) && (best = j));
    return [best];
  }
  const slack = 4 * ulp(Math.max(Math.abs(s.start), Math.abs(s.end)));
  return values.flatMap((v, j) => (v >= s.start - slack && v <= s.end + slack ? [j] : []));
}

/**
 * Why band and peak positions cannot be written for `axis`, or null: with a
 * step below 0.0002 and values of more than four decimals, a position
 * written with four decimals may name a neighbouring variable.
 */
export function positionResolutionProblem(axis, unit = "") {
  if (!axis?.length) return null;
  const sorted = Float64Array.from(axis).sort();
  let step = Infinity;
  for (let j = 1; j < sorted.length; j++) step = Math.min(step, sorted[j] - sorted[j - 1]);
  const exact = sorted.every((v) => Number(v.toFixed(C.positionDecimals)) === v);
  if (exact || !(step < 2 * 10 ** -C.positionDecimals * (1 - 1e-6))) return null;
  return `This axis is finer than band and peak positions can be written (four decimals; its step is ${Number(step.toPrecision(6))}${unit ? ` ${unit}` : ""}): use the script cell, where pw.bandNormalize and pw.peakNormalize take positions as indices (positionUnits: "index").`;
}

/**
 * Why the token cannot be fitted on a window with axis `axis` (the axis
 * values of the window's variables), or null. For a band or peak
 * normalisation:
 * - the axis must not be finer than positions can be written: with a step
 *   below 0.0002 and values of more than four decimals, a written position
 *   may name a neighbouring variable, so band and peak are refused there
 *   (the script cell takes positions as indices);
 * - a band must lie inside the window and hold at least one of its
 *   variables, a peak's point must lie inside it, give or take one unit of
 *   the fourth decimal (an axis value with more decimals is written rounded
 *   outwards: a band start down, its end up, a point to the nearest), and
 *   never more than half an axis step (as the engine allows).
 * Positions are never moved to fit: the window changed, the step is refused
 * with this message (`unit` names the axis unit in it, e.g. "nm").
 */
export function preprocessAxisProblem(token, axis, unit = "") {
  const chain = parsePreprocess(token);
  const s = chain?.scatter;
  if (!s || (s.method !== "band" && s.method !== "peak") || !axis?.length) return null;
  const sorted = Float64Array.from(axis).sort();
  const [low, high] = [sorted[0], sorted[sorted.length - 1]];
  const u = unit ? ` ${unit}` : "";
  const window = `the window (${formatPosition(low)}–${formatPosition(high)}${u})`;
  const unitOfFourth = 10 ** -C.positionDecimals;
  const fine = positionResolutionProblem(axis, unit);
  if (fine) return fine;
  const edge = (outerStep) => Math.min(unitOfFourth * (1 + 1e-6), sorted.length > 1 ? outerStep / 2 : unitOfFourth);
  const [below, above] = [edge(sorted[1] - sorted[0]), edge(sorted[sorted.length - 1] - sorted[sorted.length - 2])];
  if (s.method === "peak") {
    return s.point < low - below || s.point > high + above
      ? `The peak normalisation point, ${s.point}${u}, lies outside ${window}: choose a point inside the window, or widen the window.`
      : null;
  }
  if (s.start < low - below || s.end > high + above) {
    return `The normalisation band ${s.start}–${s.end}${u} reaches outside ${window}: choose a band inside the window, or widen the window.`;
  }
  if (!positionSelection(token, axis).length) {
    return `The normalisation band ${s.start}–${s.end}${u} holds no variable of ${window}: widen the band.`;
  }
  return null;
}

/**
 * The page's models: PLS1 (the default) and PCR, as patworks.js names them
 * for crossValidateModel, and the classifier PLS-DA (pw.plsda(), with a
 * class definition: see parseClasses).
 */
export const MODELS = Object.freeze(["pls", "pcr", "plsda"]);
export const isModelKind = (value) => MODELS.includes(value);
/**
 * The models that only a recipe brings (settings.recipe), by the name of their
 * step, which is their kind here too. The page shows less of them: their
 * predictions and errors, or their classes (recipe-views.js). They have one
 * model where PLS has one per number of components: `pls.maxComponents` is 1.
 */
export const RECIPE_MODELS = Object.freeze({
  mlr: { name: "MLR" },
  knnRegression: { name: "k-NN regression", short: "k-NN" },
  HuberPLS: { name: "Huber PLS" },
  KernelPLS: { name: "kernel PLS", short: "Kernel PLS" },
  LocallyWeightedPLS: { name: "locally weighted PLS", short: "LW-PLS" },
  LSSVM: { name: "LS-SVM" },
  SPORT: { name: "SPORT" },
  cls: { name: "CLS" },
  pacls: { name: "PACLS" },
  simca: { name: "SIMCA", classes: true, unit: "principal component", per: " per class" },
  knn: { name: "k-NN", classes: true },
  discriminantAnalysis: { name: "discriminant analysis", short: "DA", classes: true },
});
export const isRecipeModel = (kind) => typeof kind === "string" && Object.hasOwn(RECIPE_MODELS, kind);
/** A model that gives classes: PLS-DA, or one of a recipe. */
export const isClassifier = (kind) => kind === "plsda" || (isRecipeModel(kind) && RECIPE_MODELS[kind].classes === true);
/** The most components that can be chosen with a recipe: its own number, or 1 where there is nothing to choose. */
export const recipeCounts = ({ kind, model }) => (isRecipeModel(kind) ? 1 : model.components);
/** "Huber PLS with 3 latent variables", "k-NN with 5 neighbours", "MLR": the model step of a recipe in words. */
export function recipeModelWords({ op, components, neighbors }) {
  const { name, unit = "latent variable", per = "" } = RECIPE_MODELS[op];
  const counts = [components ?? []].flat();
  if (counts.length) return `${name} with ${counts.join(", ")} ${unit}${counts.length === 1 && counts[0] === 1 ? "" : "s"}${per}`;
  return Number.isInteger(neighbors) ? `${name} with ${neighbors} neighbour${neighbors === 1 ? "" : "s"}` : name;
}
const modelKind = (value, made) => {
  if (value === undefined || value === null) return "pls";
  if (!isModelKind(value) && !(made && isRecipeModel(value))) throw new Error(`Unknown model "${value}".`);
  return value;
};
/** The page's models as pls(), pcr() and plsda() of patworks.js make them: never scaled, always with an intercept. */
const MODEL_STEPS = {
  pls: (components) => ({ op: "pls1", components, scale: false }),
  pcr: (components) => ({ op: "pcr", components, fitIntercept: true, scale: false }),
  plsda: (components) => ({ op: "plsda", components, scale: false, algorithm: 1 }),
};
/** The rank an engine TooManyComponents error names, or null. */
const rankIn = (error) => {
  const m = /numerical rank \((\d+)\)/.exec(String(error?.message ?? error));
  return m ? Number(m[1]) : null;
};

// ------------------------------------------------------------ the words of an API error on a card
//
// The messages of the API are for scripts too: they name its options, its
// functions and PATworks' ids. A recipe can bring any of them onto a card.

const MODEL_WORDS = { pls: "PLS", pcr: "PCR", mlr: "MLR", cls: "CLS", pacls: "PACLS", plsda: "PLS-DA", simca: "SIMCA", knn: "k-NN", pca: "PCA" };
const API_WORDS = [
  [/ ?\(patworks:[\w:]+\)/g, ""],
  // Advice on options and on functions to use instead.
  [/ ?Positions are axis values here; pass PositionUnits="index" to give variable indices\.?/, ""],
  [/ groupCenterStep\(.*$/s, ""],
  [/(counts as wrong\.) predictionRule: .*$/s, "$1"],
  [/; OSC, OPLSFilter and DirectOrthogonalization work in pipelines ending with .*$/s, "."],
  [/ Use (?:foldPLSSelector [^.]*?, or )?spaSelector \(it learns no response\), or select the variables first .*$/s, ""],
  [/ Set ZeroScale to "zero" to return zeros for such spectra\./, ""],
  [/ Use \{ method: "groups" \} to hold out whole groups\./, ""],
  [/ Inspect with extract\./, ""],
  [/ Leave pureSpectra out \(the library is then learned from the references\), or the step\./, ""],
  [/\bwith pureSpectra\b/g, "with stored pure spectra"],
  // Numbers of components, and the names of batches.
  [/\bNumComponents (?:\(\d+\) exceeds|must be between 1 and|cannot exceed) min\(samples, features\) = (\d+)\./, "a model can have no more components than there are rows, or variables that the steps keep: here at most $1."],
  [/\bNumComponents \((\d+)\) exceeds\b/, "the number of components ($1) exceeds"],
  [/\bNumComponents\b/g, "the number of components"],
  [/\bProvide one known group ID per row \(groups\)\./, "a step needs the batch of every sample, and these have no batches."],
  [/\bgroupField "(.*?)" is not this dataset's groups \(they are called "(.*?)"\)/, "a step draws the samples by the batches “$1”, and those here are called “$2”"],
  [/\b([a-z]\w*)\(\)/g, (_, name) => MODEL_WORDS[name] ?? capitalised(name)],
];
/** What an API error, or a warning, says to somebody who uses the page. */
export function plainWords(error) {
  const said = String(error?.message ?? error);
  const text = API_WORDS.reduce((words, [what, instead]) => words.replace(what, instead), said);
  return /^[A-Z]/.test(said) ? capitalised(text) : text;
}

// ------------------------------------------------------------ classes
//
// PLS-DA needs a class per row. The page's class definition is one token,
// kept in the address, saved analyses and blind records:
//   column                 the study's class column (a CSV or reference
//                          table column headed class, classe, category or
//                          label, or a response column of text labels)
//   cut:a,b,...            thresholds on the numeric response: 1-4 cut
//                          points, strictly increasing; a value equal to a
//                          cut point goes to the class above it
// Threshold classes are named, from the lowest: low, high (one cut); low,
// medium, high (two, the README's beer example); low, medium-low,
// medium-high, high (three); very low, low, medium, high, very high (four).

/** At most this many cut points (five classes). */
export const MAX_CUTS = 4;
const CUT_NAMES = {
  1: ["low", "high"],
  2: ["low", "medium", "high"],
  3: ["low", "medium-low", "medium-high", "high"],
  4: ["very low", "low", "medium", "high", "very high"],
};
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** { kind: "column" } or { kind: "cut", cuts: [...] }, or null if the token is invalid. */
export function parseClasses(token) {
  if (typeof token !== "string" || token.length > MAX_PREPROCESS_LENGTH) return null;
  if (token === "column") return { kind: "column" };
  const m = /^cut:(.+)$/.exec(token);
  if (!m) return null;
  const parts = m[1].split(",");
  if (parts.length < 1 || parts.length > MAX_CUTS || !parts.every((part) => DECIMAL.test(part))) return null;
  const cuts = parts.map(Number);
  if (!cuts.every(Number.isFinite) || cuts.some((v, k) => k > 0 && !(v > cuts[k - 1]))) return null;
  return { kind: "cut", cuts };
}

export const isClassesToken = (token) => parseClasses(token) !== null;

/** The token in its canonical spelling ("cut:10.60,011.5" is "cut:10.6,11.5"), or null. */
export function canonicalClasses(token) {
  const def = parseClasses(token);
  if (!def) return null;
  return def.kind === "column" ? "column" : `cut:${def.cuts.map(String).join(",")}`;
}

/** Names of the classes of `cuts`, from the lowest. */
export const thresholdNames = (cuts) => CUT_NAMES[cuts.length].slice();

/** The class of a response value under `cuts` (null for a value that is not finite). */
export function thresholdClass(cuts, value) {
  if (!Number.isFinite(value)) return null;
  let k = 0;
  while (k < cuts.length && value >= cuts[k]) k++;
  return CUT_NAMES[cuts.length][k];
}

/** Each threshold class with its range: [{ name, low, high }] (low inclusive, high exclusive; null: open). */
export const thresholdRanges = (cuts) => CUT_NAMES[cuts.length].map((name, k) => ({ name, low: k ? cuts[k - 1] : null, high: k < cuts.length ? cuts[k] : null }));

/**
 * The class labels of a block of rows under a class definition: the
 * thresholds applied to `y`, or the class column `labels`. Throws, naming the
 * problem, when the rows have none.
 */
export function classLabelsOf(def, y, labels) {
  if (def.kind === "column") {
    if (!labels) throw new Error("This study has no class column: classify by thresholds on the response instead.");
    return Array.from(labels);
  }
  return Array.from(y, (value, i) => {
    const name = thresholdClass(def.cuts, value);
    if (name === null) throw new Error(`Row ${i + 1} has no reference value to classify.`);
    return name;
  });
}

/**
 * The page's order of class labels, a natural one that depends on no other
 * label (so a class only test rows have changes no other class's place):
 * labels that are plain numbers first, by value ("2" before "10"), then by
 * spelling ("01" before "1"); then the others by UTF-16 code units.
 */
const NUMERIC_LABEL = /^[+-]?(\d+\.?\d*|\.\d+)$/;
export function compareClasses(a, b) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const [x, y] = [String(a), String(b)];
  const [nx, ny] = [NUMERIC_LABEL.test(x), NUMERIC_LABEL.test(y)];
  if (nx && ny && Number(x) !== Number(y)) return Number(x) - Number(y);
  if (nx !== ny) return nx ? -1 : 1;
  return x < y ? -1 : x > y ? 1 : 0;
}
const sortClasses = (list) => [...new Set(list)].sort(compareClasses);

/** Confidence of the outlier limits shown in the page. */
export const OUTLIER_CONFIDENCE = 0.95;

/** Rows `positions` of a flat row-major matrix. */
export function takeRows(matrix, positions) {
  const data = new Float64Array(positions.length * matrix.cols);
  positions.forEach((row, k) => data.set(matrix.data.subarray(row * matrix.cols, (row + 1) * matrix.cols), k * matrix.cols));
  return { data, rows: positions.length, cols: matrix.cols };
}

/**
 * The axis values to keep inside the window, as RangeSelector ranges
 * ([[low, high], ...], each inclusive, in axis order), when `excluded` (pairs of
 * axis values) removes some of them; null when nothing in the window is
 * excluded. `axis` is the window's axis.
 */
export function keptRanges(axis, excluded) {
  if (!excluded?.length) return null;
  const out = (value) => excluded.some(([a, b]) => value >= Math.min(a, b) && value <= Math.max(a, b));
  const runs = [];
  let start = -1;
  for (let j = 0; j <= axis.length; j++) {
    const keep = j < axis.length && !out(axis[j]);
    if (keep && start < 0) start = j;
    if (!keep && start >= 0) {
      runs.push([Math.min(axis[start], axis[j - 1]), Math.max(axis[start], axis[j - 1])]);
      start = -1;
    }
  }
  if (runs.length === 1 && runs[0][0] === Math.min(axis[0], axis[axis.length - 1]) && runs[0][1] === Math.max(axis[0], axis[axis.length - 1])) return null;
  return runs;
}

/** Folds made by the caller (whole batches), checked: one number per row of the model, 0 to K - 1, every fold with rows. */
function suppliedFolds(ids, n) {
  if (ids.length !== n) throw new Error(`${ids.length} fold numbers for ${n} calibration rows of the model.`);
  const used = new Set(ids);
  if (used.size < 2) throw new Error("Cross-validation needs at least two folds.");
  for (let fold = 0; fold < used.size; fold++) if (!used.has(fold)) throw new Error(`The folds are not numbered 0 to ${used.size - 1}: fold ${fold} has no rows.`);
  return Uint32Array.from(ids);
}

/** The batches of settings.batches and the unit, checked; null without batches. `cal`: the codes of the rows of the model. */
function batchSettings({ batches, unit }, nAll, nTest, included) {
  if (!batches) {
    if (unit !== undefined) throw new Error("A scoring unit needs batches.");
    return null;
  }
  if (batches.cal.length !== nAll || batches.test.length !== nTest) throw new Error(`Batches for ${batches.cal.length} calibration and ${batches.test.length} test rows; the study has ${nAll} and ${nTest}.`);
  // A name would become code 0 in the Uint32Array below, and with it every batch the same one.
  for (const [side, codes] of [["calibration", batches.cal], ["test", batches.test]]) {
    const wrong = Array.from(codes).findIndex((code) => !(Number.isInteger(code) && code >= 0 && code <= 0xffffffff));
    if (wrong >= 0) throw new Error(`The batch of ${side} row ${wrong + 1} is ${JSON.stringify(codes[wrong])}, not a code (a whole number from 0, as batches.js batchCodes gives).`);
  }
  if (!BATCH_UNITS.includes(unit)) throw new Error(`Unknown scoring unit "${unit}".`);
  return { unit, cal: Uint32Array.from(included, (i) => batches.cal[i]), test: batches.test };
}

/** The error of every component count in the three units: { batch, row, mean }, each a Float64Array. */
function unitCurves(reference, predictions, codes) {
  const scores = predictions.map((values) => batchScores(values.map((v, i) => v - reference[i]), codes));
  return Object.fromEntries(BATCH_UNITS.map((unit) => [unit, Float64Array.from(scores, (s) => s[unit])]));
}

/**
 * Run the whole analysis: the numbers of pw.crossValidate and of a pipeline's
 * fit, predictPath and diagnostics, bit for bit (fit-core.js). The page's own
 * rules, where a script gets an error or a warning: components beyond the
 * rank (PCR) or the smallest training fold are not tried (rankLimit,
 * componentLimit); one spectrum that cannot be preprocessed refuses the fit,
 * unless it is an excluded one (excludedNotes); a gap in a variable that does
 * not reach the model is no error; PLS-DA needs two classes, shown in the
 * page's order; without test rows the test results are empty.
 *
 * settings: {
 *   model              "pls" (default) or "pcr": the regression model
 *   first, last        column window, half-open, 0-based
 *   preprocess         a preprocessing token (see parsePreprocess)
 *   ranges             null, or the axis values kept inside the window as
 *                      [[low, high], ...]: a RangeSelector after the
 *                      baseline, scatter correction and derivative and
 *                      before the scaling (keptRanges, preprocessCalls)
 *   excluded           calibration rows (0-based) left out of every fit and
 *                      of the cross-validation; they are predicted, scored
 *                      and projected as new samples
 *   cv                 { method: "venetian"|"contiguous"|"kfold"|"loo", folds, blockSize, seed },
 *                      or { foldIds }: a fold (0-based) for every
 *                      calibration row of the model, excluded rows left out
 *                      (whole batches: batches.js wholeBatchFolds)
 *   batches            only for a study with batches: { cal, test }, a code
 *                      per calibration row (excluded ones too) and per test
 *                      row, the same code for the same batch (batches.js
 *                      batchCodes)
 *   unit               with batches: "batch", "row" or "mean", the error
 *                      that chooses the number of components (batchScores)
 *   maxComponents      largest model tried (PLS latent variables or PCR
 *                      principal components)
 *   numComponents      "auto" (lowest RMSECV), "vandervoet" (the van der
 *                      Voet rule; needs `extra`, the extras module) or a number
 *   pcaComponents      PCA components kept
 *   pcaSolver          PCA's Solver: "auto" (default) or "full" (the exact
 *                      SVD only, for certified results)
 * }
 *
 * Arrays over the calibration rows (y, X, cv.outOfFold, cv.foldIds,
 * pls.excludedPredicted, outliers.t2/q/dmodx, pca.scores, pca.calT2/calQ)
 * hold every calibration row of the study, excluded or not, in study order;
 * `excluded` marks the excluded ones (1). Out-of-fold predictions and fold
 * ids exist only for the rows that were cross-validated (NaN and -1
 * elsewhere); excludedPredicted only for the excluded rows (NaN elsewhere).
 *
 * With batches the result also has units = { batch, row, mean }, each
 * { rmsec, rmsecv, rmsep, best } over the component counts, and cv.best is
 * the count with the lowest RMSECV in the unit asked for. cv.rmsec,
 * cv.rmsecv, pls.rmsep and pls.stats give every row the same weight in any
 * unit. PLS-DA takes the folds; its scores stay per row, without units.
 *
 * `made`: the chain, the cross-validation and the models of a recipe that the
 * controls cannot show, from recipe-fit.js; settings.preprocess, ranges and the
 * page's model steps then have no part. After steps that compute features the
 * result has their names (`features`), and its axis counts them from 1.
 */
export function analyze(wasm, study, settings, extra = null, made = null) {
  const timings = {};
  const start = now();
  let mark = start;
  const lap = (name) => {
    const t = now();
    timings[name] = t - mark;
    mark = t;
  };

  const { first, last } = settings;
  const nAll = study.cal.X.rows;
  const out = new Set(settings.excluded ?? []);
  const included = [];
  const excludedRows = [];
  for (let i = 0; i < nAll; i++) (out.has(i) ? excludedRows : included).push(i);
  const curated = excludedRows.length > 0;
  const n = included.length;
  const nOut = excludedRows.length;
  const nTest = study.test.X.rows;
  const width = last - first;
  const windowed = selectColumns(study.cal.X, first, last);
  const raw = curated ? takeRows(windowed, included).data : windowed.data;
  const rawOut = takeRows(windowed, excludedRows).data;
  const yAll = Float64Array.from(study.cal.y);
  const y = curated ? Float64Array.from(included, (i) => yAll[i]) : yAll;
  const yTest = study.test.y;
  let X = raw;
  let XTest = selectColumns(study.test.X, first, last).data;
  const windowAxis = Float64Array.from(study.axis.subarray(first, last));
  const axisProblem = made ? null : preprocessAxisProblem(settings.preprocess, windowAxis, settings.axisUnit ?? "");
  if (axisProblem) throw new Error(axisProblem);
  const calIds = (rows) => rows.map((i) => study.cal.ids?.[i] ?? `C${i + 1}`);
  lap("window");

  // Preprocessing fitted on the calibration rows (MSC learns its reference
  // there) and applied to the test rows. Cross-validation refits it per fold.
  // Excluded variable ranges: a RangeSelector after the baseline, scatter
  // correction and derivative, so that they still see whole spectra, and
  // before the scaling (see preprocessCalls).
  const steps = made ? [] : preprocessSteps(settings.preprocess, settings.ranges);
  const stepsJson = JSON.stringify(steps);
  // Engine errors name a row of the block they came from; name the sample.
  const named = (block, ids, prefix) => (error) => {
    const message = String(error?.message ?? error).replace(/(r|R)ow (\d+) \(0-based\)/, (_, first, k) => `${first === "R" ? capitalised(block) : block} sample ${ids?.[Number(k)] ?? `${prefix}${Number(k) + 1}`}`);
    return new Error(message);
  };
  let p = width;
  let kept = null; // window columns that reach the model, when a selector drops some
  // Excluded rows that could be preprocessed (a flat spectrum cannot be
  // after SNV; it stays excluded, without prediction).
  let outOk = excludedRows.map((_, k) => k);
  let XOut = rawOut;
  const outNotes = [];
  // Two stages: the leading row-wise steps (each output row depends on its
  // own spectrum alone: the baselines, SNV, RNV, the derivatives, the
  // RangeSelector), then the rest (steps that learn from the calibration
  // rows, and whatever follows them). The cross-validation below takes the
  // output of the first stage with the steps of the second: the engine
  // applies leading row-wise steps once to all rows anyway, so the numbers
  // are the same bit for bit, and a slow baseline runs once, not twice.
  const rowwise = steps.length ? wasm.rowwiseSteps(stepsJson) : new Uint8Array(0);
  let lead = 0;
  while (lead < steps.length && rowwise[lead]) lead++;
  const stages = made ? [made.chain].filter(Boolean) : [steps.slice(0, lead), steps.slice(lead)].filter((stage) => stage.length);
  let cvInput = { steps: stepsJson, data: { X: raw, y, rows: n, cols: width, axis: windowAxis } };
  let stageAxis = windowAxis;
  // Excluded rows still in the chain, as row-major spectra of the current stage.
  let outRows = excludedRows.map((_, k) => rawOut.subarray(k * width, (k + 1) * width));
  for (const [s, stage] of stages.entries()) {
    let pre;
    try {
      pre = made ? stage : core.fitChain(wasm, JSON.stringify(stage), { X, rows: n, cols: p, axis: stageAxis });
    } catch (error) {
      throw named("calibration", curated ? calIds(included) : study.cal.ids, "C")(error);
    }
    try {
      const cols = pre.outputColumns;
      if (made) kept = pre.kept && Int32Array.from(pre.kept);
      else if (cols !== p) {
        const stageKept = pre.kept;
        kept = Int32Array.from(stageKept, (j) => (kept ? kept[j] : j));
      }
      X = pre.transformed;
      stageAxis = Float64Array.from(pre.axis);
      if (nTest) {
        try {
          XTest = pre.transform(XTest, nTest, made && study.test.groups);
        } catch (error) {
          throw named("test", study.test.ids, "T")(error);
        }
      }
      if (nOut) {
        // One at a time, so that one excluded spectrum the chain cannot take
        // (such as a flat one before SNV) does not stop the others.
        const okNow = [];
        const rowsNow = [];
        outOk.forEach((k, j) => {
          try {
            rowsNow.push(pre.transform(outRows[j], 1, made && study.cal.groups && [study.cal.groups[excludedRows[k]]]));
            okNow.push(k);
          } catch (error) {
            const id = calIds([excludedRows[k]])[0];
            outNotes.push({ id, message: String(error?.message ?? error).replace(/row \d+ \(0-based\)/, `excluded sample ${id}`) });
          }
        });
        outOk = okNow;
        outRows = rowsNow;
      }
      p = cols;
      // The first stage done, cross-validation starts from its output.
      if (s === 0 && lead > 0) cvInput = { steps: JSON.stringify(steps.slice(lead)), data: { X, y, rows: n, cols: p, axis: stageAxis } };
    } finally {
      pre.free();
    }
  }
  if (stages.length && nOut) {
    XOut = new Float64Array(outOk.length * p);
    outRows.forEach((values, k) => XOut.set(values, k * p));
  }
  const features = made?.features ?? null;
  const axis = features ? Float64Array.from(features, (_, j) => j + 1) : kept ? Float64Array.from(kept, (j) => windowAxis[j]) : windowAxis;
  const nOk = outOk.length;
  lap("preprocess");

  // Every calibration row in study order: included rows from `values` (one
  // per included row), excluded rows from `outValues` (one per excluded row
  // that could be preprocessed), NaN elsewhere.
  const spread = (values, outValues, width = 1, fill = NaN) => {
    if (!curated && width === 1) return values;
    const all = new Float64Array(nAll * width).fill(fill);
    included.forEach((row, k) => all.set(values.subarray(k * width, (k + 1) * width), row * width));
    if (outValues) outOk.forEach((k, j) => all.set(outValues.subarray(j * width, (j + 1) * width), excludedRows[k] * width));
    return all;
  };

  const { method, folds, blockSize, seed } = settings.cv;
  const foldIds = made ? made.foldIds : settings.cv.foldIds ? suppliedFolds(settings.cv.foldIds, n) : wasm.makeFoldIds(n, method, folds, blockSize, seed);
  const batches = batchSettings(settings, nAll, nTest, included);
  // (Of a recipe: what these rows and the window allow other models, as Compare asks for it. Its own count is settled in recipe-fit.js.)
  const limit = componentLimit(foldIds, made ? width : p);
  let maxComponents = Math.min(settings.maxComponents, limit);
  const kind = modelKind(settings.model, made);
  if (isClassifier(kind)) {
    lap("crossValidation");
    return classify(wasm, extra, study, settings, {
      made, features, timings, lap, start, X, XTest, XOut, n, nAll, nTest, nOk, p, axis, kept, included, excludedRows, outOk, outNotes, curated, out, yAll, yTest, foldIds, cvInput, maxComponents, limit, spread,
    });
  }

  // The engine's fold loop, as patworks.js crossValidate calls it: steps
  // that learn from the data (MSC, EMSC, the scalers) and the model's
  // centring are fitted inside every training fold. PCR refuses more
  // components than the numerical rank of a training fold (after SNV, for
  // example, a narrow window has rank one below its variable count): the
  // curve then stops at that rank, which the engine names.
  let rankLimit = null;
  const crossValidate = (count) => core.crossValidateRegression(wasm.crossValidateModel, cvInput.steps, MODEL_STEPS[kind](count), cvInput.data, foldIds);
  let cvOut;
  try {
    cvOut = made ? made.cv : crossValidate(maxComponents);
  } catch (error) {
    const rank = kind === "pcr" ? rankIn(error) : null;
    if (!rank || rank >= maxComponents) throw error;
    rankLimit = rank;
    maxComponents = rank;
    cvOut = crossValidate(maxComponents);
  }
  const { outOfFold } = cvOut;
  const cv = {
    foldIds: curated ? (() => {
      const all = new Int32Array(nAll).fill(-1);
      included.forEach((row, k) => (all[row] = foldIds[k]));
      return all;
    })() : foldIds,
    numFolds: cvOut.numFolds,
    best: cvOut.best,
    rmsecv: cvOut.rmsecv,
    rmsec: cvOut.rmsec,
    r2cv: cvOut.r2cv,
    biasCv: cvOut.biasCv,
    outOfFold: outOfFold.map((row) => spread(row, null)),
  };
  let unitCv = null;
  if (batches) {
    unitCv = { ...unitCurves(y, outOfFold, batches.cal), row: cv.rmsecv };
    cv.best = bestByUnit(unitCv)[batches.unit];
  }
  if (settings.numComponents === "vandervoet") {
    if (!extra) throw new Error("The van der Voet rule needs the engine's extras module.");
    if (batches?.unit === "mean") throw new Error("The van der Voet rule has no form for the mean of the batches' errors.");
    const { codes, units } = batches ? replicateUnits(batches.cal, Array.from(batches.cal.keys())) : replicateUnits(study.cal.groups ?? null, Array.from(included));
    const v = VAN_DER_VOET;
    // Every batch equal: the test compares sums over rows, so each row's error is scaled to its batch's share.
    const scales = batches?.unit === "batch" ? equalBatchScales(batches.cal) : null;
    const scaled = scales ? (values) => values.map((value, i) => value * scales[i]) : (values) => values;
    const chosen = vanDerVoetChoice(batches ? unitCv[batches.unit] : cv.rmsecv, units, (k, best) => extra.randomizationTest(scaled(y), scaled(outOfFold[k]), scaled(outOfFold[best]), n, 1, codes ?? new Uint32Array(0), "squared", v.tail, v.numPermutations, v.seed)[0]);
    cv.vanDerVoet = { ...chosen, components: chosen.index + 1, grouped: Boolean(codes) };
  }
  lap("crossValidation");

  const numComponents =
    settings.numComponents === "auto" ? cv.best : settings.numComponents === "vandervoet" ? cv.vanDerVoet.components : Math.max(1, Math.min(settings.numComponents, maxComponents));
  const fitModel = (count) => {
    const step = MODEL_STEPS[kind](count);
    return core.REGRESSIONS[step.op].fit(wasm, step, X, y, n, p);
  };
  const model = made ? made.full : fitModel(maxComponents);
  // (A model without a number of components: recipe-fit.js has predicted every row with it.)
  const values = made?.values;
  const predictCounts = (part, rows, count) => (values ? [values[part]] : core.predictCounts(model, rows, count, maxComponents));
  const fitted = predictCounts("cal", X, n);
  // Without test rows there is nothing to predict: empty rows, NaN metrics.
  const predicted = nTest ? predictCounts("test", XTest, nTest) : core.perCount(new Float64Array(0), maxComponents, 0);
  const testMetrics = predicted.map((row) => (nTest ? wasm.regressionMetrics(yTest, row) : [NaN, NaN, NaN]));
  // Excluded rows: predicted as new samples by the model of the others.
  const outPredicted = !nOk ? null : values ? [Float64Array.from(outOk, (k) => values.out[k])] : predictCounts("out", XOut, nOk);
  const excludedPredicted = Array.from({ length: maxComponents }, (_, a) => {
    const all = new Float64Array(nAll).fill(NaN);
    if (outPredicted) outOk.forEach((k, j) => (all[excludedRows[k]] = outPredicted[a][j]));
    return all;
  });
  // The chosen model's errors with their SEP and RPD (the reference SD of the
  // same rows over their RMSE): calibration fit, cross-validation and test.
  const statistics = (reference, values) => {
    const [, rmse, , r2, sep, , , bias, rpd, , referenceSD] = wasm.regressionScores(reference, values, new Float64Array(0), true);
    return { n: reference.length, rmse, bias, sep, r2, referenceSD, rpd };
  };
  const stats = {
    calibration: statistics(y, fitted[numComponents - 1]),
    crossValidation: statistics(y, outOfFold[numComponents - 1]),
    test: nTest ? statistics(yTest, predicted[numComponents - 1]) : null,
  };
  let unitResult = null;
  if (batches) {
    const unitC = { ...unitCurves(y, fitted, batches.cal), row: cv.rmsec };
    const rmsep = Float64Array.from(testMetrics, (m) => m[0]);
    const unitP = nTest ? { ...unitCurves(yTest, predicted, batches.test), row: rmsep } : { batch: rmsep, row: rmsep, mean: rmsep };
    const best = bestByUnit(unitCv);
    unitResult = Object.fromEntries(BATCH_UNITS.map((unit) => [unit, { rmsec: unitC[unit], rmsecv: unitCv[unit], rmsep: unitP[unit], best: best[unit] }]));
  }
  // PCR: the share of the y variance its calibration fit explains is its
  // calibration R² (as PLS's explainedY), one increment per component.
  const r2Cal = kind === "pcr" ? fitted.map((row) => wasm.regressionMetrics(y, row)[1]) : null;
  // `pls` holds the regression model on screen, PLS or PCR (`model`).
  const pls = {
    model: kind,
    rankLimit,
    maxComponents,
    numComponents,
    maxStableComponents: kind === "pls" ? model.maxStableComponents : null,
    fitted,
    predicted,
    excludedPredicted,
    rmsep: Float64Array.from(testMetrics, (m) => m[0]),
    r2Test: Float64Array.from(testMetrics, (m) => m[1]),
    biasTest: Float64Array.from(testMetrics, (m) => m[2]),
    coef: values ? made.coef : model.coef(numComponents),
    intercept: values ? made.intercept : model.intercept(numComponents),
    stats,
    explainedX: values ? new Float64Array(1).fill(NaN) : kind === "pcr" ? Float64Array.from(model.explainedVarianceRatio) : model.explainedX,
    explainedY: values ? new Float64Array(1).fill(NaN) : kind === "pcr" ? Float64Array.from(r2Cal, (r2, a) => r2 - (a ? r2Cal[a - 1] : 0)) : model.explainedY,
  };
  if (!made) model.free();
  lap("pls");

  // Outlier statistics of the chosen model (PATworks sampleDiagnostics'
  // T², Q and DModX): calibration rows as the model's own rows, test rows
  // and excluded rows as new samples; limits at 95 %. A PCR's are those of
  // the PCA of the spectra it regresses on. VIP of the same model (PLS only).
  const chosen = values ? null : made ? made.chosen : fitModel(numComponents);
  const other = new Float64Array((nTest + nOk) * p);
  if (nTest) other.set(XTest);
  if (nOk) other.set(XOut, nTest * p);
  const { limits, own, other: asNew } = made?.withoutOutliers ? noOutliers(n, nTest + nOk) : core.outlierStatistics(chosen, X, n, other, nTest + nOk, OUTLIER_CONFIDENCE);
  const outliers = {
    ...(made?.withoutOutliers ? { none: made.withoutOutliers } : {}),
    confidence: OUTLIER_CONFIDENCE,
    components: numComponents,
    // Calibration rows: excluded ones scored as new samples (see `excluded`).
    t2: spread(own.t2, asNew.t2.subarray(nTest)),
    t2Test: asNew.t2.subarray(0, nTest),
    q: spread(own.q, asNew.q.subarray(nTest)),
    qTest: asNew.q.subarray(0, nTest),
    dmodx: spread(own.dmodx, asNew.dmodx.subarray(nTest)),
    dmodxTest: asNew.dmodx.subarray(0, nTest),
    limits,
  };
  if (kind === "pls") {
    const vipOut = chosen.vip(1);
    pls.vip = Float64Array.from(vipOut.scores);
    vipOut.free();
  } else {
    pls.vip = null;
  }
  if (!made) chosen.free();
  lap("outliers");

  const pcaComponents = Math.max(2, Math.min(settings.pcaComponents, n - 1, p));
  const pcaModel = wasm.PcaModel.fit(X, n, p, pcaComponents, settings.pcaSolver ?? "auto");
  const calDiagnostics = pcaModel.diagnostics(X, n);
  const testDiagnostics = nTest ? pcaModel.diagnostics(XTest, nTest) : new Float64Array(0);
  const outDiagnostics = nOk ? pcaModel.diagnostics(XOut, nOk) : new Float64Array(0);
  const pca = {
    numComponents: pcaComponents,
    scores: spread(pcaModel.scores, nOk ? pcaModel.transform(XOut, nOk) : null, pcaComponents),
    testScores: nTest ? pcaModel.transform(XTest, nTest) : new Float64Array(0),
    explainedVariance: pcaModel.explainedVariance,
    explainedVarianceRatio: pcaModel.explainedVarianceRatio,
    components: pcaModel.components,
    mean: pcaModel.mean,
    calT2: spread(calDiagnostics.subarray(0, n), outDiagnostics.subarray(0, nOk)),
    calQ: spread(calDiagnostics.subarray(n), outDiagnostics.subarray(nOk)),
    testT2: testDiagnostics.subarray(0, nTest),
    testQ: testDiagnostics.subarray(nTest),
  };
  pcaModel.free();
  lap("pca");
  timings.total = now() - start;

  return {
    settings,
    axis,
    // Window columns (0-based) that reach the model; null when all do.
    kept,
    ...(features ? { features } : {}),
    ...(made?.notes.length ? { notes: made.notes } : {}),
    n: nAll,
    nIncluded: n,
    nTest,
    p,
    X: spread(X, XOut, p),
    XTest,
    y: yAll,
    yTest,
    excluded: Uint8Array.from({ length: nAll }, (_, i) => (out.has(i) ? 1 : 0)),
    excludedNotes: outNotes,
    cv,
    ...(unitResult ? { units: unitResult } : {}),
    pls,
    pca,
    outliers,
    componentLimit: limit,
    timings,
  };
}

/** Outlier statistics that do not exist, in the form of core.outlierStatistics. */
function noOutliers(n, others) {
  const none = (length) => ({ t2: new Float64Array(length).fill(NaN), q: new Float64Array(length).fill(NaN), dmodx: new Float64Array(length).fill(NaN) });
  return { limits: { t2: NaN, t2Calibration: NaN, q: NaN, qChiSquare: NaN, qPercentile: NaN, dmodx: NaN }, own: none(n), other: none(others) };
}

/** Why a saved analysis of a later format than 4, the last one that this version reads, does not open; "" for any other file. */
export const newerFormat = (saved, name) =>
  saved?.schema === "patworks.analysis" && Number.isSafeInteger(saved.version) && saved.version > 4
    ? `${name} was saved by a newer version of this page (format ${saved.version}). Open it with the page online, so that it updates; nothing changed.`
    : "";

const NOISE_REMOVED = "Older versions left rounding noise at the last point after a linear baseline, and Autoscale made it a predictor. It is now exactly 0.";
const CONSTANT_RULE = "This version treats constant channels in another way, as PATworks 1.2.0; that can be the reason.";
const KEEP_ZERO = ["BandNormalizer", "PeakNormalizer", "VectorNormalizer", "RangeNormalizer", "RangeSelector", "IndexSelector"]; // (a zero stays 0)
const SCALED = ["mlr", "pcr", "knn", "knnRegression", "LSSVM", "HuberPLS", "KernelPLS", "LocallyWeightedPLS", "simca"];
/** An option of a step as it is saved: a file has it as it was written, in capitals or not. */
const optionOf = (step, name) => Object.entries(step).find(([key]) => key.toLowerCase() === name)?.[1];
/** The derivative that a filter takes, 0 of any other step: a script's step has it only where it is not the default. */
const derivativeOf = (step) => (["SavGol", "NorrisWilliamsDerivative"].includes(step.op) ? optionOf(step, "derivative") ?? (step.op === "SavGol" ? 0 : 1) : 0);
/** Whether a step divides each channel by a spread or a size of its own, which gives rounding noise full size. */
const scalesChannels = (step) => (step.op === "StandardScaler" && optionOf(step, "withstd") !== false) || optionOf(step, "pooledscale") === true || ["sample-std", "range", "maxabs", "rms", "level", "vast"].includes(optionOf(step, "scaling"));
/**
 * CORRECTIONS[0]: of the chain of the page's controls (a token), or of the
 * steps of a recipe as they are saved, its model last. NOISE_REMOVED where the noise was always there: after
 * a linear baseline, unless a scatter correction or a filter comes between it
 * and the scaling (CONSTANT_RULE after a filter that changes nothing: the
 * last point is not exactly 0 then). (A min-max normalisation keeps the 0 only of spectra that
 * lie above their baseline; of others the numbers do not change, and then
 * there is no difference to explain: ask only about numbers that differ.) For
 * a recipe that scales in another way it depends on the spectra, so the
 * sentence says "can be".
 */
function linearNoise(token, steps) {
  if (!steps) {
    const chain = parsePreprocess(token);
    const kept = chain && (!chain.scatter || ["band", "peak", "vector", "range"].includes(chain.scatter.method));
    if (!kept || chain.baseline?.method !== "linear" || chain.scaling?.method !== "autoscale") return "";
    // (A smoothing through every point of its window leaves the spectra as they are, but for rounding.)
    const { filter } = chain;
    return !filter ? NOISE_REMOVED : filter.method === "sg" && filter.derivative === 0 && filter.order >= filter.window - 1 ? CONSTANT_RULE : "";
  }
  let noise = false; // the last point is 0 but for rounding, since a linear baseline
  let ends = false; // ... or other points are, or could be
  for (const step of steps) {
    const { op, ...o } = step;
    const scales = scalesChannels(step) || op === "ParetoScaler";
    if (noise && op === "StandardScaler" && scales) return NOISE_REMOVED;
    if ((ends && (scales || o.scale === true)) || (SCALED.includes(op) && o.scale === true) || (scales && !["StandardScaler", "ParetoScaler"].includes(op))) return CONSTANT_RULE;
    noise = op === "LinearBaseline" || (noise && KEEP_ZERO.includes(op));
    ends ||= noise || op === "SplineBaseline" || op === "SNIPBaseline" || (derivativeOf(step) % 2 === 1 && ["mirror", "reflect"].includes(optionOf(step, "paddingmode")));
  }
  return "";
}

const HULL_REMOVED = "Older versions left rounding noise at the last point after a rubber band, and scaling made it a predictor. It is now exactly 0.";
const HULL_RULE = "Older versions could leave rounding noise at the last point after a rubber band, and scaling made it a predictor; that can be the reason.";
// What the noise goes through as it is, each channel by itself: all of these with the numbers of beer.
const KEEP_NOISE = [...KEEP_ZERO, "NonNegativeClip", "StandardScaler", "MeanCenter", "ParetoScaler", "MinMaxScaler", "VastScaler", "PoissonScaler", "BlockScaler", "MedianFilter", "HampelFilter", "PQN", "ReferenceBaseline", "FittedImputer"];
// What makes one number of several channels, or takes a level off each spectrum: nothing of the noise is left at the last point.
const END_NOISE = ["snv", "MSC", "EMSC", "EISC", "RNV", "SubsetSNV", "CenteredVectorNormalizer", "VSN", "SavGol", "NorrisWilliamsDerivative", "SIMCADerivative", "MeanFilter", "WhittakerFilter", "GaussianSmoother", "PSplineSmoother", "WaveletDenoiser", "PolynomialBaseline", "AsLS", "ArPLS", "AirPLS", "ConstantBaseline", "IModPolyBaseline", "SNIPBaseline", "BackgroundFit", "PCA"];
// What leaves the two ends of a spectrum as far apart as they are, but for a little: a filter that takes no derivative, along the axis.
const KEEP_ENDS = ["VectorNormalizer", "HampelFilter", "FittedImputer", "SavGol", "MeanFilter", "MedianFilter", "GaussianSmoother", "WhittakerFilter", "LOWESSSmoother", "PSplineSmoother", "ModifiedSincFilter", "WaveletDenoiser"];
/**
 * CORRECTIONS[1]. The noise was there for spectra whose last two corners
 * differ by more than a factor 2 or in sign. After snv() or msc() that is the
 * rule (HULL_REMOVED), of others it depends on the spectra (HULL_RULE), as
 * with the controls, whose rubber band comes first, and after a step that can bring the ends to one level, a
 * baseline or a derivative for one. A step that is in neither of the first two lists above may keep it (HULL_RULE), as a
 * top-hat baseline and LOWESS do with some spectra. pls1 and
 * plsda with a scale of their own, and Pareto do not make a predictor of it.
 */
function hullNoise(token, steps) {
  if (!steps) {
    const chain = parsePreprocess(token);
    const kept = !chain?.scatter || ["band", "peak", "vector", "range"].includes(chain.scatter.method);
    return kept && chain?.baseline?.method === "rubberband" && !chain.filter && chain.scaling?.method === "autoscale" ? HULL_RULE : "";
  }
  let levelled = false; // each spectrum by itself, so that its ends lie on both sides of 0
  let noise = "";
  for (const step of steps) {
    const { op } = step;
    if (noise && (scalesChannels(step) || (SCALED.includes(op) && step.scale === true))) return noise;
    // (The branches of a union, the views of a SPORT.)
    const inner = [step.branches, step.views].flat(3).flatMap((one) => one?.steps ?? one ?? []).filter((one) => one?.op);
    if (inner.some((one) => one.op === "RubberbandBaseline")) {
      if (inner.some(scalesChannels)) return HULL_RULE;
      noise ||= HULL_RULE;
    } else if (op === "RubberbandBaseline") noise = levelled ? HULL_REMOVED : HULL_RULE;
    else if (END_NOISE.includes(op) && optionOf(step, "dimension") !== 1) noise = "";
    else if (!KEEP_NOISE.includes(op) || (op !== "BandNormalizer" && ["start", "end", "ranges", "features"].some((name) => (optionOf(step, name) ?? null) !== null))) noise &&= HULL_RULE; // (it can spread, or leave with its channel; a band is only what a spectrum is divided by)
    levelled = op === "snv" || op === "MSC" || (levelled && KEEP_ENDS.includes(op) && derivativeOf(step) === 0 && optionOf(step, "dimension") !== 1);
  }
  return "";
}

/**
 * The corrections of the engine that change the numbers of a model saved
 * before them, oldest first. `at`: when it was published; `builds`: the
 * engines published before it, since the correction before (of the first one
 * the last two; their buildId): an offline copy went on with those for a while; `reason`: why such a model, a chain or the steps of
 * a recipe, gives other numbers, or ""; `certain`: the reason that is the
 * cause and not only a possible one; `after`: what left the noise.
 */
const CORRECTIONS = [
  // PATworks 1.2.0's rule for channels that repeat one value: before it, rounding noise was left where a step gives exactly 0, and a scaler made a predictor of it.
  { at: "2026-12-24T13:57:34Z", builds: ["41c1ac688f38", "cb7d3c99f29d"], reason: linearNoise, certain: NOISE_REMOVED, after: "a linear baseline" },
  // The rubber band is exactly 0 at the corners of its hull, the last point among them.
  // A lock says its time alone: `at` is never to be before the publication, or a lock made in between is told nothing; one
  // made soon after it is told that its result "can differ". check_offline.mjs refuses a time that has passed while this is not on main.
  { at: "2026-12-28T20:00:00Z", builds: ["d6a39539c17b", "8d5a86fdf2c3", "42ce60f23ff0", "598599ecefb1", "253e5b72891c", "6b242d96de59", "84d23a7ec230"], reason: hullNoise, certain: HULL_REMOVED, after: "a rubber band" },
];
/** Whether a log entry (its `at`), or a saved analysis (its savedAt and app.build), is from before a correction (the first one). False when it does not say. */
export const beforeCorrection = (at, build = null, which = 0) => Date.parse(at) < Date.parse(CORRECTIONS[which].at) || CORRECTIONS.slice(0, which + 1).some(({ builds }) => builds.includes(build));
/** Why a model of before a correction (the first one) gives other numbers now, or "": of a chain of the page's controls, or of the steps of a recipe as they are saved, its model last. Ask only about numbers that differ. */
export const changedNumbers = (token, steps = null, which = 0) => CORRECTIONS[which].reason(token, steps);
/** What was corrected since a model was saved or locked (`at`, `build`; `recipe`: null for a chain of the controls): { reason ("" for nothing), after: what left the noise, for the corrections that are the cause for certain }. */
export function correctedSince({ at, build = null, preprocess, recipe = null }) {
  const steps = recipe && [...recipe.steps, recipe.model];
  const found = CORRECTIONS.map((correction, k) => [beforeCorrection(at, build, k) ? changedNumbers(preprocess, steps, k) : "", correction]).filter(([reason]) => reason);
  return { reason: found.map(([reason]) => reason).join(" "), after: found.filter(([reason, { certain }]) => reason === certain).map(([, { after }]) => after) };
}

/**
 * A sentence for each 95 % limit of T² and Q that a model does not have: no
 * line is drawn and nothing is flagged, which looks like "all is well".
 * `limits` as core.outlierStatistics and diagnostics() give them. `own`: the
 * calibration rows are judged too, by a limit of their own.
 */
export function undefinedLimits(limits, { rows, components, own = false }) {
  const none = [limits.t2, ...(own ? [limits.t2Calibration] : [])].map((value) => !Number.isFinite(value));
  const whose = own && !none[0] ? " for the calibration" : "";
  return [
    ...(none.includes(true) ? [`No T² limit${whose}: ${rows} calibration rows are too few for ${components} component${components === 1 ? "" : "s"}.`] : []),
    ...(Number.isFinite(limits.q) ? [] : ["No Q limit: this model leaves no residual variation."]),
  ];
}

/** A text as the start of a sentence (k-NN stays as it is). */
export const capitalised = (text) => (text.startsWith("k-NN") ? text : text.charAt(0).toUpperCase() + text.slice(1));

function classDefinition(settings) {
  const def = parseClasses(settings.classes);
  if (!def) throw new Error(`Unknown class definition "${settings.classes}".`);
  return def;
}

/** The class of every calibration row of the model (`included`, their positions); refused with fewer than two classes. */
export function calibrationClasses(study, settings, included) {
  const def = classDefinition(settings);
  const all = classLabelsOf(def, study.cal.y, study.cal.classes);
  const labels = included.length === all.length ? all : included.map((i) => all[i]);
  const present = sortClasses(labels);
  if (present.length < 2) {
    throw new Error(`${isRecipeModel(settings.model) ? capitalised(RECIPE_MODELS[settings.model].name) : "PLS-DA"} needs at least two classes among the calibration rows of the model; ${present.length ? `they are all "${present[0]}"` : "there are none"}.${def.kind === "cut" ? " Move the cut points inside the range of the calibration references." : ""}`);
  }
  return labels;
}

/** The class of a row that a SIMCA assigns to none: no class of a study is called "". (null: a row without a prediction.) */
export const NOT_ASSIGNED = "";

/**
 * The PLS-DA branch of analyze(): the classes of the rows, the engine's
 * cross-validation over 1..maxComponents (plsdaPathSearch with one
 * candidate, exactly as pw.crossValidate of a plsda() pipeline calls it:
 * steps that learn from the data refitted in every training fold, scored by
 * balanced accuracy on all held-out rows together, the highest score with
 * the fewest components chosen), the model fitted on every calibration row
 * of the model (PlsdaModel, as plsda().fit), its class of each test and
 * excluded row for every count (predictClassPath: the components are
 * nested, so the classes with k components are those of a k-component
 * model), the classification metrics and report (the engine's), and the PCA.
 */
function classify(wasm, extra, study, settings, c) {
  if (!extra && !c.made) throw new Error("PLS-DA needs the engine's extras module, which is not loaded.");
  const def = classDefinition(settings);
  const { timings, lap, X, XTest, XOut, n, nAll, nTest, nOk, p, included, excludedRows, outOk, curated, foldIds, cvInput, spread } = c;
  let maxComponents = c.maxComponents;
  const calAll = classLabelsOf(def, study.cal.y, study.cal.classes);
  const cal = calibrationClasses(study, settings, included);
  const testTruth = nTest ? classLabelsOf(def, c.yTest, study.test.classes) : [];
  // Display order: the thresholds from the lowest, or the engine's order. NOT_ASSIGNED (a SIMCA's) comes last.
  const named = def.kind === "cut" ? thresholdNames(def.cuts) : null;
  const inOrder = (labels) => (named ? named.filter((name) => labels.includes(name)) : sortClasses(labels));
  const ordered = (labels) => (labels.includes(NOT_ASSIGNED) ? [...inOrder(labels.filter((label) => label !== NOT_ASSIGNED)), NOT_ASSIGNED] : inOrder(labels));
  const cuts = def.kind === "cut" ? def.cuts : null;

  // Cross-validation: plsdaPathSearch over 1..maxComponents, one candidate (the steps after the row-wise ones).
  const components = Float64Array.from({ length: maxComponents }, (_, a) => a + 1);
  const step = MODEL_STEPS.plsda(maxComponents);
  const { summary, scores: cvScores, outOfFold } =
    c.made?.search ?? core.readClassSearch(core.searchClasses(extra, `[${cvInput.steps}]`, step, cvInput.data, cal, foldIds, components, { scoring: "balancedAccuracy", errorAction: "error" }), maxComponents);
  // Rows that are assigned to no class count as wrong: scored as pw.evaluate does it, every label as text and "" one more class.
  const asScored = (truth, labels) => (labels.includes(NOT_ASSIGNED) ? [truth.map(String), labels.map(String)] : [truth, labels]);
  const curve = (truth, path) => core.classCurves((t, labels, metric) => core.classMetric(wasm, ...asScored(t, labels), metric), truth, path);
  const cvCurve = curve(cal, outOfFold);
  const best = summary.bestNumComponents;
  lap("crossValidation");

  const numComponents = settings.numComponents === "auto" ? best : Math.max(1, Math.min(settings.numComponents, maxComponents));
  const model = c.made ? c.made.full : core.fitClasses(extra, step, X, cal, n, p);
  let classes;
  let path;
  let scores;
  let centroids;
  let maxStable;
  let explainedX;
  const values = c.made?.values;
  if (values) {
    // A classifier without a number of components: recipe-fit.js has classified every row with it.
    classes = values.classes;
    path = { test: [values.test], out: [outOk.map((k) => values.out[k])] };
    scores = { cal: new Float64Array(n).fill(NaN), test: new Float64Array(nTest).fill(NaN), out: new Float64Array(nOk).fill(NaN) };
    centroids = new Float64Array(classes.length).fill(NaN);
    maxStable = null;
    explainedX = new Float64Array(1).fill(NaN);
  } else try {
    classes = JSON.parse(model.classes);
    const classPath = (x, rows) => (rows ? core.labelCounts(model, classes, x, rows, maxComponents) : Array.from(components, () => []));
    path = { test: classPath(XTest, nTest), out: classPath(XOut, nOk) };
    // Scores (rows x components) of the calibration rows of the model, then of the test and excluded rows.
    scores = { cal: Float64Array.from(model.scores), test: nTest ? model.transform(XTest, nTest) : new Float64Array(0), out: nOk ? model.transform(XOut, nOk) : new Float64Array(0) };
    centroids = Float64Array.from(model.centroids);
    maxStable = model.maxStableComponents;
    explainedX = Float64Array.from(model.explainedX);
  } finally {
    if (!c.made) model.free();
  }
  const testCurve = nTest ? curve(testTruth, path.test) : { accuracy: new Float64Array(maxComponents).fill(NaN), balancedAccuracy: new Float64Array(maxComponents).fill(NaN), mcc: new Float64Array(maxComponents).fill(NaN) };
  // The confusion matrix (true classes in rows) and the report of one count, over the classes present, in display order.
  const scoreOf = (...labels) => {
    const [truth, predicted] = asScored(...labels);
    const order = ordered([...truth, ...predicted]);
    const details = core.classMetric(wasm, truth, predicted, "accuracy", undefined, order);
    const report = JSON.parse(wasm.classificationReport(core.labelJSON(truth), core.labelJSON(predicted), core.labelJSON(order), new Uint8Array(0), 0));
    return { classes: details.classOrder, confusion: details.confusionMatrix, report };
  };
  // Every calibration row in study order: out-of-fold (rows of the model) or as a new sample (excluded rows; null without one).
  const calLabels = (a) => {
    const all = new Array(nAll).fill(null);
    included.forEach((row, k) => (all[row] = outOfFold[a][k]));
    outOk.forEach((k, j) => (all[excludedRows[k]] = path.out[a][j]));
    return all;
  };
  lap("pls");

  // The PCA of the preprocessed calibration rows, as for the regression models.
  const pcaComponents = Math.max(2, Math.min(settings.pcaComponents, n - 1, p));
  const pcaModel = wasm.PcaModel.fit(X, n, p, pcaComponents, settings.pcaSolver ?? "auto");
  const calDiagnostics = pcaModel.diagnostics(X, n);
  const testDiagnostics = nTest ? pcaModel.diagnostics(XTest, nTest) : new Float64Array(0);
  const outDiagnostics = nOk ? pcaModel.diagnostics(XOut, nOk) : new Float64Array(0);
  const pca = {
    numComponents: pcaComponents,
    scores: spread(pcaModel.scores, nOk ? pcaModel.transform(XOut, nOk) : null, pcaComponents),
    testScores: nTest ? pcaModel.transform(XTest, nTest) : new Float64Array(0),
    explainedVariance: pcaModel.explainedVariance,
    explainedVarianceRatio: pcaModel.explainedVarianceRatio,
    components: pcaModel.components,
    mean: pcaModel.mean,
    calT2: spread(calDiagnostics.subarray(0, n), outDiagnostics.subarray(0, nOk)),
    calQ: spread(calDiagnostics.subarray(n), outDiagnostics.subarray(nOk)),
    testT2: testDiagnostics.subarray(0, nTest),
    testQ: testDiagnostics.subarray(nTest),
  };
  pcaModel.free();
  lap("pca");
  timings.total = performance.now() - c.start;

  const width = maxComponents;
  return {
    settings,
    axis: c.axis,
    kept: c.kept,
    ...(c.features ? { features: c.features } : {}),
    ...(c.made?.notes.length ? { notes: c.made.notes } : {}),
    n: nAll,
    nIncluded: n,
    nTest,
    p,
    X: spread(X, XOut, p),
    XTest,
    y: c.yAll,
    yTest: c.yTest,
    excluded: Uint8Array.from({ length: nAll }, (_, i) => (c.out.has(i) ? 1 : 0)),
    excludedNotes: c.outNotes,
    cv: {
      foldIds: curated ? (() => {
        const all = new Int32Array(nAll).fill(-1);
        included.forEach((row, k) => (all[row] = foldIds[k]));
        return all;
      })() : foldIds,
      numFolds: summary.numFolds,
      best,
      // The curves over 1..maxComponents of the out-of-fold classes (rows of the model).
      ...cvCurve,
      // The selection score of the engine's search (balanced accuracy), as pw.crossValidate's `scores`.
      scores: cvScores,
    },
    // `pls` holds the model on screen (as for PLS and PCR): here the classifier.
    pls: {
      model: settings.model,
      rankLimit: null,
      maxComponents,
      numComponents,
      maxStableComponents: maxStable,
      explainedX,
    },
    classes: {
      definition: canonicalClasses(settings.classes),
      cuts,
      // Every class the model knows (the engine's order), and the display order of the calibration classes.
      model: classes,
      order: ordered(calAll),
      // Every calibration row's true class (study order); the test rows' (hidden while blind on the page).
      truth: calAll,
      testTruth,
      // Per count: every calibration row's class (out-of-fold, or as a new sample), the test rows' classes.
      calibration: Array.from(components, (_, a) => calLabels(a)),
      test: path.test,
      testCurve,
      // The confusion matrices and reports with the chosen count.
      cvScore: scoreOf(cal, outOfFold[numComponents - 1]),
      testScore: nTest ? scoreOf(testTruth, path.test[numComponents - 1]) : null,
      // Scores of the model (rows x maxComponents): calibration rows of the model, test rows, excluded rows; and the class centroids.
      scores: { columns: width, cal: spread(scores.cal, scores.out, width), test: scores.test },
      centroids,
      // How clearly each row is of its own class, for a classifier of a recipe: calibration rows in study order, test rows.
      ...(values ? { own: { measure: values.measure, cal: spread(values.ownCal, Float64Array.from(outOk, (k) => values.ownOut[k])), test: values.ownTest } } : {}),
    },
    pca,
    outliers: null,
    componentLimit: c.limit,
    timings,
  };
}

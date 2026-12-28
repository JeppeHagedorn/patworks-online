// The functions of pw.plots: PATworks' plots (patworks.plot, and the classes of
// patworks.plotting that show the same) as figures. A figure is plain data (its
// form stands at the head of figure.js); in the script cell plot(figure) draws
// it, and a script may read it or change it before that:
//
//   const figure = await pw.plots.spectra(cal, { colorBy: "role" });
//   figure.panels[0].y.label = "Absorbance";
//   plot(figure);
//
// Loads with the first of them; patworks.js holds only their names. What is the
// same for all of them:
//   - they are asynchronous and work on copies of what they are given, so that
//     a script may go on changing its data;
//   - `title` and `subtitle` take the place of the figure's own;
//   - names and units come from the data. PATworks' options that only write
//     another label or place the window (YLabel, Axis, Parent, Visible, ...)
//     are refused by name, as any option that is not there;
//   - `figure.tables` holds the numbers that were drawn (PATworks' Data) and
//     `figure.info` what was computed beside them (its Info).

import { STEPS, stepName } from "./contract.js";
import { outlierStatistics } from "./fit-core.js";

const FORM = 1;
/** Of a figure, as figure.js has them (check_plots.mjs holds the two alike). */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Lines in a panel, unless `maxLines` says otherwise, and the most it may say. */
const LINES = { usual: 200, most: 1000 };
/** Points drawn in a panel, and those outside a limit whose names are written beside them. */
const POINTS = { most: 20000, named: 12 };

/** `needs`: what they take from patworks.js. */
export function functions({ Dataset, PatworksError, engineCall, fitSteps, formatG, modelInput, onlyOptions, pcr, pipeline, predictionMetrics, preparedRows, residualControlChart, sameAxis, scoreEllipse, shown, stable }) {
  /** An error with PATworks' identifier at its end, as the engine gives them. */
  const refuse = (code, message, id) => new PatworksError(code, `${message}${id ? ` (${id})` : ""}`);

  // ------------------------------------------------------------- what all use

  /** The options every figure takes, checked: { title, subtitle }, its own in their place where they are left out. */
  function headings(name, { title, subtitle }, own) {
    for (const [option, value] of [["title", title], ["subtitle", subtitle]]) if (value !== undefined && typeof value !== "string") throw refuse("INVALID_OPTION", `${option} of ${name} is text; got ${shown(value)}.`);
    return { title: title ?? own.title, subtitle: subtitle ?? own.subtitle };
  }

  function datasetOf(name, data) {
    if (data instanceof Dataset) return data;
    throw refuse("INVALID_OPTION", `${name} takes a dataset (cal, pw.datasets.load, new pw.Dataset({ ids, axis, X, y, ... })); got ${data === null || typeof data !== "object" ? shown(data) : Array.isArray(data) || ArrayBuffer.isView(data) ? "a list" : "an object that is none"}.`, "patworks:plot:Data");
  }

  const rounded = (value, figures) => +value.toPrecision(figures);
  const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const withUnit = (name, unit) => (unit ? `${name} (${unit})` : name);
  const axisLabel = ({ axisName, axisUnit }) => withUnit(capital(axisName || "variable"), axisUnit);
  const responseLabel = ({ responseName, responseUnit }) => withUnit(responseName || "response", responseUnit);

  /** Whether the values are still those of the files after a step: it leaves out columns, or fills gaps. */
  const keepsValues = (op) => {
    const facts = STEPS[stepName(op)];
    return ["subset", "chosen"].includes(facts?.output) || facts?.missing === "accepts";
  };
  /** Whether spectra went through a step that changed their values (patworks.js sourceAfter), one of several joined datasets too. */
  const isPreprocessed = (source) => Boolean(source?.preprocessing?.some((op) => !keepsValues(op)) || source?.parts?.some(isPreprocessed));
  /** What the spectra hold, as far as their files say: the units that all of them name (JCAMP-DX), "Intensity" over a Raman shift, else "Signal". Nothing is called absorbance that does not say so, nor what preprocessing has made of it. */
  function signalLabel(dataset) {
    if (isPreprocessed(dataset.source)) return "Preprocessed signal";
    const units = new Set((dataset.source?.spectra ?? []).map((spectrum) => (typeof spectrum?.yUnits === "string" ? spectrum.yUnits.trim() : "")));
    const [only] = units;
    if (units.size === 1 && only && only.length <= 40) return capital(only.toLowerCase());
    return /raman/i.test(dataset.axisName ?? "") ? "Intensity" : "Signal";
  }

  /** "beer (calibration, n = 40)". */
  function describeData({ name, roles, rows }) {
    const text = [...(new Set(roles).size === 1 ? [roles[0]] : []), `n = ${rows}`].join(", ");
    return name ? `${name} (${text})` : text;
  }

  const MODEL_NAMES = { pls1: "PLS", pcr: "PCR", mlr: "MLR", plsda: "PLS-DA", knnRegression: "KNN", simca: "SIMCA", knn: "KNN", discriminantAnalysis: "discriminant analysis" };
  const STEP_NAMES = { snv: "SNV", MeanCenter: "MC", RangeSelector: "Range", IndexSelector: "Selected" };
  /** A step in as few letters as a subtitle has room for: SG15 d1. */
  function stepText({ op, window, derivative, withStd }) {
    const own = String(op).split(".").at(-1);
    if (own === "SavGol") return `SG${window ?? ""}${derivative > 0 ? ` d${derivative}` : ""}`;
    if (own === "StandardScaler") return withStd === false ? "MC" : "Autoscale";
    return STEP_NAMES[own] ?? own;
  }
  /** What a fitted model is: "PLS  ·  4 LV  ·  SNV + SG15 d1". `count`: its components, of the kind `unit`. */
  function describeModel({ modelType, steps = [] }, count, unit = "LV") {
    const before = steps.slice(0, -1).map(stepText);
    return [MODEL_NAMES[modelType] ?? modelType, ...(Number.isInteger(count) ? [`${count} ${unit}`] : []), ...(before.length ? [before.join(" + ")] : [])].join("  ·  ");
  }

  const isPlain = (value) => value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
  /** "T3, T9 and 4 more". */
  const someOf = (list, count = 5) => (list.length > count + 1 ? `${list.slice(0, count).join(", ")} and ${list.length - count} more` : list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list.join(""));
  const percent = (share) => `${+(100 * share).toPrecision(6)} %`;

  /** The lowest and the highest finite value of several lists; null when there is none. */
  function rangeOf(...lists) {
    let [low, high] = [Infinity, -Infinity];
    for (const list of lists) {
      for (const value of list) {
        if (!Number.isFinite(value)) continue;
        if (value < low) low = value;
        if (value > high) high = value;
      }
    }
    return low <= high ? [low, high] : null;
  }
  /** The domain of an axis that shows these values with some room on both sides. */
  function roomy(range, share = 0.05) {
    if (!range) return [0, 1];
    const [low, high] = range;
    const room = (high - low) * share || Math.abs(high) * share || 1;
    return [low - room, high + room];
  }

  /** The domain of an axis of samples in their order, with room for the first and the last point. */
  function inOrderFrom(first, last) {
    const room = Math.max(1, 0.03 * (last - first));
    return [first - room, last + room];
  }

  // ----------------------------------------------------------------- colours

  const MISSING = "(missing)";
  const STANDARD = ["calibration", "train", "training", "validation", "val", "test"];
  /** The place of a part of a study among the others: calibration first, what has no such name after them. */
  const rankOf = (group) => (STANDARD.indexOf(group.toLowerCase()) + STANDARD.length + 1) % (STANDARD.length + 1);
  /** The colour that a part of a study has everywhere on the page. */
  const COLOUR_OF_ROLE = new Map(Object.entries({ calibration: 1, cal: 1, train: 1, training: 1, validation: 2, val: 2, test: 3, prediction: 3, external: 3 }));
  const HOUR = 3600000;

  /** The values that `colorBy`, or another `option` of that kind, asks for: { values, label, text(i) }. */
  function askedFor(name, dataset, colorBy, option = "colorBy", id = "patworks:plot:ColorBy") {
    const { groups, classes, groupName, className, rows, responseNames } = dataset;
    if (typeof colorBy !== "string") {
      if (!Array.isArray(colorBy) && !ArrayBuffer.isView(colorBy)) throw refuse("INVALID_OPTION", `${option} of ${name} is the name of a column, "role", "response", or a list with one value per sample; got ${shown(colorBy)}.`, id);
      if (colorBy.length !== rows) throw refuse("SHAPE_MISMATCH", `${option} of ${name} needs one value per sample: ${rows}, not ${colorBy.length}.`, id);
      return { values: Array.from(colorBy), label: "" };
    }
    const lower = colorBy.toLowerCase();
    // (With several responses "response" is refused, as `y` and `responseName` are; the name of one is that one.)
    const response = (of = dataset) => ({ values: Array.from(of.y), label: responseLabel(of) });
    if (lower === "role") return { values: dataset.roles, label: "Role" };
    const called = responseNames.find((one) => one && lower === one.toLowerCase());
    if (called) return response(responseNames.length > 1 ? dataset.response(called) : dataset);
    try {
      const { name: found, unit, values, type, text } = dataset.column(colorBy);
      return { values: type === "time" ? values.map((at) => new Date(at)) : Array.from(values), label: withUnit(found, type === "time" ? "" : unit), text };
    } catch (error) {
      if (lower === "response" || lower === "y") return response();
      if (lower === "group" && groups) return { values: groups, label: groupName ?? "Group" };
      if (lower === "class" && classes) return { values: classes, label: className ?? "Class" };
      if (error?.code !== "NO_COLUMN") throw error;
      const columns = error.details?.columns ?? [];
      throw refuse("NO_COLUMN", `${option} of ${name}: ${shown(colorBy)} is not ${responseNames.length > 1 ? `a response (${responseNames.join(", ")})` : `the response (${responseNames[0] || "it has no name"})`} nor a column of the samples (${columns.slice(0, 20).join(", ")}${columns.length > 20 ? ", ..." : ""}).`, id);
    }
  }

  /**
   * How `colorBy` colours the samples, by PATworks' rule: text, and whole
   * numbers of at most 10 different values, are groups; other numbers lie on a
   * scale. Gives { kind: "none", "categorical" or "continuous", values (the
   * group of each sample, or its number), groups (in the order of the legend:
   * parts of a study first, numbers by size, text as it comes; "(missing)"
   * last), label, missing (true for a sample without a value) }. A sample
   * without a value is grey, never the lowest on the scale. `more`: the option
   * and the identifier of a refusal, of another option of that kind.
   */
  function colouring(name, dataset, colorBy, ...more) {
    if (colorBy === undefined || colorBy === null) return { kind: "none", values: null, groups: [], label: "", missing: null };
    let { values, label, text } = askedFor(name, dataset, colorBy, ...more);
    const absent = (value) => value === null || value === undefined || Number.isNaN(value) || (typeof value === "string" && value.trim() === "") || (value instanceof Date && Number.isNaN(value.getTime()));
    const missing = values.map(absent);
    const there = values.filter((_, i) => !missing[i]);
    if (there.length && there.every((value) => value instanceof Date)) {
      // Times: hours (days, in a longer study) after the first.
      const first = there.reduce((least, value) => Math.min(least, value.getTime()), Infinity);
      const long = there.some((value) => value.getTime() - first > 72 * HOUR);
      const start = text ? text(values.findIndex((value, i) => !missing[i] && value.getTime() === first)) : new Date(first).toISOString();
      return { kind: "continuous", values: values.map((value, i) => (missing[i] ? NaN : (value.getTime() - first) / (long ? 24 * HOUR : HOUR))), groups: [], label: `${label || "Time"}: ${long ? "days" : "hours"} after ${start}`, missing };
    }
    const numeric = there.every((value) => typeof value === "number");
    if (numeric && (there.some((value) => !Number.isInteger(value)) || new Set(there).size > 10)) {
      const numbers = values.map((value, i) => (missing[i] || !Number.isFinite(value) ? NaN : value));
      return { kind: "continuous", values: numbers, groups: [], label, missing: numbers.map(Number.isNaN) };
    }
    const names = values.map((value, i) => (missing[i] ? MISSING : String(value)));
    const found = [...new Set(names.filter((_, i) => !missing[i]))];
    if (numeric) found.sort((a, b) => a - b);
    const groups = found.map((group) => [rankOf(group), group]).sort(([a], [b]) => a - b).map(([, group]) => group); // (a sort keeps the order of equal ones)
    return { kind: "categorical", values: names, groups: missing.includes(true) ? [...groups, MISSING] : groups, label, missing };
  }

  /**
   * The colour of each group, as a Map: calibration, validation and test have
   * theirs, the others those that are left, in order. What is beyond the
   * seventh series stands together in grey ("muted").
   */
  function coloursOf(groups) {
    const standard = (group) => COLOUR_OF_ROLE.get(group.toLowerCase());
    const free = groups.some(standard) ? [4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7];
    const taken = new Set();
    return new Map(groups.map((group) => {
      if (group === MISSING) return [group, "missing"];
      const own = standard(group);
      if (own && !taken.has(own)) return taken.add(own), [group, own];
      return [group, free.shift() ?? "muted"];
    }));
  }

  /**
   * The colour and the shape of each group of points, as a Map. Points of any
   * two groups may lie side by side, where only the first three colours stay
   * apart for everyone: so those three with four shapes, for nine groups.
   * Calibration, validation and test have theirs everywhere on the page; what
   * is beyond the ninth stands together in grey. `roles`, a Map: the part of a
   * study that a group is of where its own name does not say it. The second
   * of one part has its colour too, in another shape.
   */
  function stylesOf(groups, roles = new Map()) {
    const shapes = ["circle", "square", "triangle", "diamond"];
    const own = { 1: "circle", 2: "triangle", 3: "diamond" };
    const all = Array.from({ length: 9 }, (_, k) => ({ colour: (k % 3) + 1, shape: shapes[((k % 3) + Math.floor(k / 3)) % 4] }));
    const taken = new Set();
    const key = ({ colour, shape }) => `${colour} ${shape}`;
    const styles = new Map();
    const take = (group, style) => (styles.set(group, style), taken.add(key(style)));
    for (const group of groups) {
      const colour = COLOUR_OF_ROLE.get((roles.get(group) ?? group).toLowerCase());
      if (colour && !taken.has(key({ colour, shape: own[colour] }))) take(group, { colour, shape: own[colour] });
    }
    for (const [group, role] of roles) {
      const next = styles.has(group) ? null : all.find((style) => style.colour === COLOUR_OF_ROLE.get(role.toLowerCase()) && !taken.has(key(style)));
      if (next) take(group, next);
    }
    const free = all.filter((style) => !taken.has(key(style)));
    for (const group of groups) if (!styles.has(group)) styles.set(group, group === MISSING ? { colour: "missing", shape: "circle" } : free.shift() ?? { colour: "muted", shape: "circle" });
    return styles;
  }

  /** The entries of the legend for groups, `look` giving the colour and the shape of each: none for a single group; those without a colour of their own are one. */
  function legendOf(groups, look, label = (group) => group) {
    if (groups.length < 2) return [];
    const others = groups.filter((group) => look(group).colour === "muted");
    const entry = (group) => ({ label: label(group), ...look(group) });
    return [...groups.filter((group) => look(group).colour !== "muted" && group !== MISSING).map(entry), ...(others.length ? [{ label: others.length > 1 ? `Other (${others.length} groups)` : label(others[0]), ...look(others[0]) }] : []), ...(groups.includes(MISSING) ? [entry(MISSING)] : [])];
  }

  /** What a table says of the colours: the value and whether it is missing, with `colorBy`. */
  const colourColumns = ({ kind, values, label, missing }) => (kind === "none" ? [] : [{ name: label && label !== "Sample" ? label : "Colour", values }, { name: "Missing", values: missing, quiet: true }]);
  /** The words of `says` for the colours. */
  const colouredBy = ({ kind, label, groups }) => (kind === "none" ? "" : `, coloured by ${label || "values that were given"}${kind === "categorical" ? `: ${groups.slice(0, 7).join(", ")}${groups.length > 7 ? " and others" : ""}` : ""}`);

  // ----------------------------------------------------------------- spectra

  /** Ranges of the axis to shade, as a list of [low, high]. */
  function rangesOf(name, exclude) {
    if (exclude === undefined || exclude === null) return [];
    const list = Array.isArray(exclude) || ArrayBuffer.isView(exclude) ? Array.from(exclude) : null;
    const pairs = list?.length === 2 && list.every((value) => typeof value === "number") ? [list] : list;
    if (!pairs?.every((pair) => pair?.length === 2 && Array.from(pair).every(Number.isFinite))) throw refuse("INVALID_OPTION", `exclude of ${name} is a range of the axis, [1720, 1898], or a list of ranges.`);
    return pairs.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]);
  }

  /** The mark for such ranges on an axis of this domain, cut to it, and its entry of the legend: { marks, legend }, empty when none is seen. */
  function shaded(ranges, domain) {
    const [from, to] = domain[0] < domain[1] ? domain : [domain[1], domain[0]];
    const seen = ranges.map(([low, high]) => [Math.max(low, from), Math.min(high, to)]).filter(([low, high]) => low <= high);
    return seen.length ? { marks: [{ mark: "span", from: seen.map(([low]) => low), to: seen.map(([, high]) => high), colour: "muted" }], legend: [{ label: "Excluded", colour: "muted", shape: "area" }] } : { marks: [], legend: [] };
  }

  const spectraHave = (count) => (count === 1 ? "1 spectrum has" : `${count} spectra have`);
  const lineOf = (colours) => (group) => ({ colour: colours.get(group), shape: "line" });

  /** The mean and the standard deviation (n - 1; 0 for a single row, NaN for none) of some rows, column by column. A gap in one of them is a gap in both. */
  function meanAndSD(X, cols, rows) {
    const [mean, sd] = [new Float64Array(cols), new Float64Array(cols)];
    for (const i of rows) for (let j = 0; j < cols; j++) mean[j] += X[i * cols + j];
    for (let j = 0; j < cols; j++) mean[j] /= rows.length;
    for (const i of rows) for (let j = 0; j < cols; j++) sd[j] += (X[i * cols + j] - mean[j]) ** 2;
    for (let j = 0; j < cols; j++) sd[j] = rows.length > 1 ? Math.sqrt(sd[j] / (rows.length - 1)) : rows.length ? 0 : NaN;
    return { mean, sd };
  }

  /** `count` of the rows, spread evenly over each group of them by its size, none of the groups left out as long as there is room. */
  function spread(groups, count) {
    const all = groups.reduce((sum, rows) => sum + rows.length, 0);
    if (all <= count) return groups.flat().sort((a, b) => a - b);
    const some = groups.filter((rows) => rows.length).slice(0, count);
    const share = some.map((rows) => (rows.length / all) * count);
    const quota = share.map((v, k) => Math.min(some[k].length, Math.max(1, Math.floor(v))));
    let left = count - quota.reduce((a, b) => a + b, 0);
    // What is left goes to those that lost most by rounding; what is too much comes from the largest.
    const order = share.map((v, k) => k).sort((a, b) => share[b] - Math.floor(share[b]) - (share[a] - Math.floor(share[a])) || a - b);
    for (let k = 0; left > 0; k = (k + 1) % order.length) if (quota[order[k]] < some[order[k]].length) quota[order[k]]++, left--;
    for (; left < 0; left++) quota[quota.indexOf(Math.max(...quota))]--;
    return some.flatMap((rows, k) => Array.from({ length: quota[k] }, (_, i) => rows[quota[k] > 1 ? Math.round((i * (rows.length - 1)) / (quota[k] - 1)) : 0])).sort((a, b) => a - b);
  }

  /**
   * spectra(dataset, { colorBy, summary, exclude, maxLines, title, subtitle }):
   * every spectrum over the axis (patworks.plot.spectra, plotting.SpectraPlot).
   * `colorBy`: "role", "response" or its name, "group", "class", a column of
   * the samples, or a list with one value per sample. `summary: "mean"` draws
   * the mean +- 1 standard deviation of each group in place of the spectra.
   * `exclude`: ranges of the axis to shade. Of more than `maxLines` (200)
   * spectra so many are drawn, evenly spread, with the mean +- SD of all; the
   * table has every one.
   */
  function spectra(data, options = {}) {
    const name = "plots.spectra()";
    const dataset = datasetOf(name, data);
    onlyOptions(name, options, ["colorBy", "summary", "exclude", "maxLines", "title", "subtitle"]);
    const { colorBy, summary = "none", exclude, maxLines = LINES.usual } = options;
    if (!["none", "mean"].includes(summary)) throw refuse("INVALID_OPTION", `summary of ${name} must be "none" or "mean"; got ${shown(summary)}.`);
    if (!Number.isInteger(maxLines) || maxLines < 1 || maxLines > LINES.most) throw refuse("INVALID_OPTION", `maxLines of ${name} must be a whole number from 1 to ${LINES.most}; got ${shown(maxLines)}.`);
    const { X, axis, rows, cols, ids } = dataset;
    if (!rows || !cols) throw refuse("EMPTY", `${name} needs at least one spectrum of one value; this dataset has ${rows} of ${cols}.`, "patworks:plot:Data");
    const ranges = rangesOf(name, exclude);
    const colour = colouring(name, dataset, colorBy);
    const { title, subtitle: said } = headings(name, options, { title: "Spectra" });
    const own = [describeData(dataset)];
    const notes = [];
    const marks = [];
    const legend = [];
    const signal = signalLabel(dataset);
    const lines = (y, count, more) => ({ mark: "lines", x: axis, y, count, ...more });

    const [first, last] = rangeOf(axis) ?? [NaN, NaN];
    const falling = axis[cols - 1] < axis[0];
    const domain = first < last ? [first, last] : [first - 0.5, last + 0.5];
    const excluded = shaded(ranges, domain);
    marks.push(...excluded.marks);

    const gaps = Array.from({ length: rows }, (_, i) => X.subarray(i * cols, (i + 1) * cols).reduce((sum, value) => sum + !Number.isFinite(value), 0));
    const broken = gaps.filter((count) => count > 0).length;
    const empty = gaps.filter((count) => count === cols).length;
    // A spectrum without any value has no part in a mean, which would have none either.
    const withValues = (list) => list.filter((i) => gaps[i] < cols);
    const rowsOf = new Map(colour.groups.map((group) => [group, []]));
    if (colour.kind === "categorical") colour.values.forEach((group, i) => rowsOf.get(group).push(i));
    // So many lines, whatever is asked for, that the figure stays within what one may hold; five more are for a mean, its band and the edges of that.
    const room = Math.max(1, Math.min(maxLines, Math.floor(LIMITS.values / cols) - 5));
    let tables;
    let scale;
    let drawn = rows;
    let banded = [];
    let averaged = false;
    if (summary === "mean") {
      const groups = colour.kind === "categorical" ? colour.groups : ["All"];
      const colours = coloursOf(groups);
      const of = groups.map((group) => withValues(rowsOf.get(group) ?? ids.map((_, i) => i)));
      const [means, sds] = [new Float64Array(groups.length * cols), new Float64Array(groups.length * cols)];
      of.forEach((list, k) => {
        const { mean, sd } = meanAndSD(X, cols, list);
        means.set(mean, k * cols);
        sds.set(sd, k * cols);
      });
      const counts = of.map((list) => list.length);
      const label = (group) => `${group} (n = ${counts[groups.indexOf(group)]})`;
      // A band for each group with a colour of its own; those that share the grey have their mean alone.
      banded = groups.map((group, k) => k).filter((k) => colours.get(groups[k]) !== "muted" && counts[k] > 1);
      const shownGroups = groups.map((group, k) => k).slice(0, Math.max(1, Math.min(maxLines, Math.floor(LIMITS.values / cols) - 2 * banded.length)));
      for (const k of banded) marks.push({ mark: "band", x: axis, low: Float64Array.from({ length: cols }, (_, j) => means[k * cols + j] - sds[k * cols + j]), high: Float64Array.from({ length: cols }, (_, j) => means[k * cols + j] + sds[k * cols + j]), colour: colours.get(groups[k]) });
      marks.push(lines(shownGroups.length === groups.length ? means : means.slice(0, shownGroups.length * cols), shownGroups.length, { colour: shownGroups.map((k) => colours.get(groups[k])), names: shownGroups.map((k) => label(groups[k])) }));
      legend.push(...legendOf(groups, lineOf(colours), label));
      const columns = [{ name: "Group", values: groups }, { name: "N", values: counts }];
      tables = [{ name: "Mean", columns, matrix: { columns: axis, values: means } }, { name: "SD", columns, matrix: { columns: axis, values: sds } }];
      own.push(banded.length ? "mean ± 1 SD" : "mean");
      drawn = shownGroups.length;
      if (drawn < groups.length) notes.push(`The means of ${drawn} of ${groups.length} groups are drawn; the tables have all.`);
      else if ([...colours.values()].filter((value) => value === "muted").length) notes.push("The groups in grey are drawn without their standard deviation; the tables have it.");
      if (broken > empty) notes.push(`${spectraHave(broken - empty)} gaps; where one has, the mean of its group has one too.`);
      if (empty) notes.push(`${spectraHave(empty)} no value at all, and no part in the mean.`);
    } else {
      const colours = coloursOf(colour.groups);
      const chosen = spread(colour.kind === "categorical" ? [...rowsOf.values()] : [ids.map((_, i) => i)], room);
      const picked = new Set(chosen);
      drawn = chosen.length;
      const y = drawn === rows ? X : new Float64Array(drawn * cols);
      if (drawn < rows) chosen.forEach((row, k) => y.set(X.subarray(row * cols, (row + 1) * cols), k * cols));
      const more = { names: chosen.map((i) => ids[i]), rows: chosen };
      if (colour.kind === "categorical") {
        more.colour = chosen.map((i) => colours.get(colour.values[i]));
        legend.push(...legendOf(colour.groups, lineOf(colours)));
      } else if (colour.kind === "continuous") {
        more.values = Float64Array.from(chosen, (i) => colour.values[i]);
        scale = { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label };
        if (colour.missing.includes(true)) legend.push({ label: MISSING, colour: "missing", shape: "line" });
      } else more.colour = 1;
      marks.push(lines(y, drawn, more));
      tables = [];
      if (drawn < rows) {
        const n = rows - empty;
        const { mean, sd } = meanAndSD(X, cols, withValues(ids.map((_, i) => i)));
        averaged = mean.some(Number.isFinite);
        const [low, high] = [mean.map((value, j) => value - sd[j]), mean.map((value, j) => value + sd[j])];
        const edges = new Float64Array(2 * cols);
        edges.set(low);
        edges.set(high, cols);
        // (So many lines hide the band behind them: its edges are over them.)
        if (averaged) {
          const name = empty ? `Mean of ${n}` : `Mean of all ${n}`;
          marks.push({ mark: "band", x: axis, low, high, colour: "ink" }, lines(edges, 2, { colour: "ink", thin: true, quiet: true }), lines(mean, 1, { colour: "ink", names: [name], quiet: true }));
          legend.push({ label: name, colour: "ink", shape: "line" }, { label: empty ? `± 1 SD of ${n}` : "± 1 SD of all", colour: "ink", shape: "band" });
        }
        const both = new Float64Array(2 * cols);
        both.set(mean);
        both.set(sd, cols);
        tables.push({ name: "Mean and SD", columns: [{ name: "Of all", values: ["Mean", "SD"] }, { name: "N", values: [n, n] }], matrix: { columns: axis, values: both } });
        own.push(`${drawn} of ${rows} drawn`);
        notes.push(`${drawn} of ${rows} spectra are drawn, evenly spread${colour.kind === "categorical" && colour.groups.length > 1 ? " over each group" : ""}; the table has all.${drawn === maxLines && maxLines < LINES.most ? ` maxLines draws up to ${LINES.most}.` : ""}`);
      }
      if (broken > empty) notes.push(`${spectraHave(broken - empty)} gaps, where ${broken - empty === 1 ? "its line breaks" : "their lines break"}.`);
      if (empty) notes.push(`${spectraHave(empty)} no value at all, and no line${drawn < rows ? " or part in the mean" : ""}.`);
      if (broken > empty && drawn < rows) notes.push(averaged ? "Where one has a gap, the mean of all has one too." : "One or another has a gap at every place of the axis, so there is no mean of all.");
      tables.unshift({ name: "Spectra", columns: [{ name: "Sample", values: ids }, ...colourColumns(colour), ...(drawn < rows ? [{ name: "Drawn", values: ids.map((_, i) => picked.has(i)), quiet: true }] : [])], matrix: { columns: axis, values: X } });
    }
    if (colour.kind === "continuous" && summary === "mean") notes.push("These values are no groups, so all spectra are in one mean.");
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    legend.push(...excluded.legend);

    const extent = rangeOf(...marks.flatMap(({ mark, y, low, high }) => (mark === "lines" ? [y] : mark === "band" ? [low, high] : [])));
    const told = rangeOf(marks.find(({ mark }) => mark === "lines").y); // (of what is drawn, not of the mean and its band beside it)
    const count = `${rows} ${rows === 1 ? "spectrum" : "spectra"}`;
    const what = summary === "mean" ? `The mean of ${drawn > 1 ? `${drawn} groups of ` : empty ? `${rows - empty} of ` : rows > 1 ? "all " : ""}${count}${banded.length ? ", with ± 1 standard deviation," : ""}` : `${drawn < rows ? `${drawn} of ` : ""}${count}`;
    const by = summary === "mean" && drawn === 1 ? "" : colouredBy(colour);
    return {
      figure: FORM,
      kind: "spectra",
      title,
      subtitle: said ?? own.join("  ·  "),
      panels: [{
        x: { label: axisLabel(dataset), domain: falling ? [domain[1], domain[0]] : domain },
        y: { label: signal, domain: roomy(extent) },
        ...(scale && { scale }),
        marks,
      }],
      legend,
      ...(notes.length && { note: notes.join(" ") }),
      says: `${what}${dataset.name ? ` of ${dataset.name}` : ""} over ${axisLabel(dataset)} from ${rounded(axis[0], 6)} to ${rounded(axis[cols - 1], 6)}, with values ${told ? `from ${rounded(told[0], 4)} to ${rounded(told[1], 4)}` : "that are all missing"}${by}.`,
      tables,
      info: { numSpectra: rows, numDrawn: drawn, axisRange: [first, last], exclude: ranges, colorKind: colour.kind },
    };
  }

  // ------------------------------------------------------------------ scores

  /** Numbers from the front of a list, so many at a time. */
  const taker = (list, at = 0) => (count) => list.slice(at, (at += count));

  /**
   * The latent variables of a fitted model: { text, unit ("LV" or "PC"), cols,
   * calibration (the scores of the samples it was fitted on, flat by row; null
   * of huberPls(), which does not keep them), ids, explainedX, explainedY,
   * loadings and weights (variables x components, flat by row; undefined where
   * it has none), of: what gives the scores of a dataset, unscaled as the
   * calibration's are }. `turned`: also of the models that have loadings and
   * no limits here, rotated, sparse and robust ones.
   */
  async function latentOf(name, model, { turned = false, what = "scores", id = "patworks:plot:NoScores" } = {}) {
    if (typeof model?.then === "function") throw refuse("INVALID_OPTION", `The model given to ${name} is a promise: write await before the call that makes it.`, id);
    const type = model?.modelType;
    if (typeof model?.fit === "function" && !model.rotation) throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, id === "patworks:plot:NoScores" ? id : "patworks:plot:NotFitted");
    // (Rows without a reference value, which pls({ missingY: "omit" }) left out, have no scores.)
    const ids = model?.calibration?.ids ?? model?.trainIds;
    if (typeof model?.transformLatent === "function") return { text: describeModel({ modelType: "PCA" }, model.numComponentsFitted, "PC"), unit: "PC", cols: model.numComponentsFitted, calibration: model.scores, ids, explainedX: model.explainedVarianceRatio, loadings: model.loadings, of: (data) => model.transformLatent(data) };
    if (type === "pls1" || type === "pcr") {
      const { numComponents: cols, xScores: calibration, xLoadings: loadings, xWeights: weights, explainedXVarianceRatio, explainedVarianceRatio, explainedYVarianceRatio: explainedY } = await model.latentVariables();
      const unit = type === "pcr" ? "PC" : "LV";
      return { text: describeModel(model, cols, unit), unit, cols, calibration, ids, explainedX: explainedXVarianceRatio ?? explainedVarianceRatio, explainedY, loadings, weights, of: (data) => model.transform(data) };
    }
    if (type === "plsda") {
      if (!model.model) throw refuse("STALE_HANDLE", "This fitted pipeline was disposed.");
      const state = model.model.latentState();
      const [n, p, cols] = state;
      const take = taker(state, 3);
      const [weights, , loadings, , , explainedX, explainedY] = [p * cols, p * cols, p * cols, model.classes.length * cols, n * cols, cols, cols].map(take);
      return { text: describeModel(model, cols), unit: "LV", cols, calibration: model.scores, ids, explainedX, explainedY, loadings, weights, of: async (data) => { const { scores: found, components: columns, warnings } = await model.predict(data); return { scores: found, columns, warnings }; } };
    }
    if (!turned && (type === "KernelPLS" || type === "HuberPLS")) {
      const { numComponentsFitted: cols, xScores } = model.details;
      return { text: describeModel(model, cols), unit: "LV", cols, calibration: xScores ? Float64Array.from(xScores.flat()) : null, ids, of: (data) => model.transform(data) };
    }
    if (turned && type === "RobustPLS") {
      const { numComponentsFitted: cols, xLoadings } = model.details;
      return { text: describeModel(model, cols), unit: "LV", cols, ids, loadings: Float64Array.from(xLoadings.flat()) };
    }
    if (turned && ArrayBuffer.isView(model?.loadings) && model.steps) {
      // (what rotatedPca(), sparsePca(), robustPca() and rotatedPredictor() give)
      const { base, numComponents: cols, loadings, weights } = model;
      const unit = base && base.modelType !== "pcr" ? "LV" : "PC";
      return { text: base ? `${describeModel(base, cols, unit)}  ·  rotated` : describeModel({ modelType: model.steps[0].op }, cols, unit), unit, cols, ids, explainedX: model.explainedVarianceRatio, explainedY: model.explainedYVarianceRatio, loadings, weights };
    }
    const have = turned ? "pls(), pcr(), plsda(), robustPls() and pw.pca(), and of a rotated, sparse or robust PCA" : what === "scores" ? "pls(), pcr(), plsda(), kernelPls(), huberPls() and pw.pca()" : "pls(), pcr(), plsda() and pw.pca()";
    throw refuse("UNSUPPORTED_MODEL", `${name} shows the ${what} of ${have}; ${type ? `${type} has none` : `got ${model !== null && typeof model === "object" ? "an object that is none of them" : shown(model)}`}.`, id);
  }

  const inPercent = (list, c) => (Number.isFinite(list?.[c - 1]) ? `${(100 * list[c - 1]).toFixed(1)} %` : "");
  /** "LV1 (31.2 % X, 58.4 % Y)", "PC2 (12.0 %)": a component and its share of the variance, as far as the model says it. */
  function componentName({ unit, explainedX, explainedY }, c) {
    const [ofX, ofY] = [inPercent(explainedX, c), inPercent(explainedY, c)];
    return `${unit}${c}${ofX ? ` (${ofY ? `${ofX} X, ${ofY} Y` : ofX})` : ""}`;
  }

  /** What `colorBy` makes of some samples as points, `chosen` of the rows: { fields (of the mark), scale, legend }. */
  function pointColours(colour, styles, chosen) {
    if (colour.kind === "categorical") {
      const of = (field) => chosen.map((i) => styles.get(colour.values[i])[field]);
      return { fields: { colour: of("colour"), shape: of("shape") }, legend: legendOf(colour.groups, (group) => styles.get(group)) };
    }
    if (colour.kind === "none") return { fields: {}, legend: [] };
    return { fields: { values: Float64Array.from(chosen, (i) => colour.values[i]) }, scale: { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label }, legend: colour.missing.includes(true) ? [{ label: MISSING, colour: "missing", shape: "circle" }] : [] };
  }

  /**
   * The ellipse that holds the share `confidence` of a normal distribution with
   * the mean and the covariance of some points (plotting.addConfidenceEllipse:
   * chi-square with two degrees of freedom, sqrt(-2 ln(1 - confidence))). Its
   * axes come from the covariance in closed form.
   */
  function dataEllipse(x, y, rows, confidence) {
    const n = rows.length;
    const mean = (list) => rows.reduce((sum, i) => sum + list[i], 0) / n;
    const center = [mean(x), mean(y)];
    const about = (u, v, a, b) => rows.reduce((sum, i) => sum + (u[i] - a) * (v[i] - b), 0) / (n - 1);
    const [sxx, sxy, syy] = [about(x, x, center[0], center[0]), about(x, y, ...center), about(y, y, center[1], center[1])];
    const half = Math.hypot((sxx - syy) / 2, sxy);
    const [long, short] = [half, -half].map((part) => Math.sqrt(Math.max(0, (sxx + syy) / 2 + part)));
    const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
    const radius = Math.sqrt(-2 * Math.log(1 - confidence));
    const at = Array.from({ length: 257 }, (_, k) => (2 * Math.PI * k) / 256);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return {
      n,
      center,
      width: 2 * radius * long,
      height: 2 * radius * short,
      angle: ((angle * 180) / Math.PI + 180) % 180,
      covariance: [[sxx, sxy], [sxy, syy]],
      curve: { x: Float64Array.from(at, (t) => center[0] + radius * (long * Math.cos(t) * cos - short * Math.sin(t) * sin)), y: Float64Array.from(at, (t) => center[1] + radius * (long * Math.cos(t) * sin + short * Math.sin(t) * cos)) },
    };
  }

  /**
   * scores(model, dataset, { components, colorBy, ellipse, confidence, title,
   * subtitle }): the samples on two components of a fitted model, with the
   * Hotelling T2 limit for new samples (patworks.plot.scores), or with an
   * ellipse around each group (plotting.ScoresPlot, addConfidenceEllipse).
   * Without a dataset, scores(model, { ... }), those it was fitted on. A model
   * with one component is drawn over the number of the sample, whatever
   * `components` says.
   */
  async function scores(model, data, options) {
    const name = "plots.scores()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["components", "colorBy", "ellipse", "confidence", "title", "subtitle"]);
    const { components = [1, 2], colorBy, ellipse = true, confidence = 0.95 } = options;
    if (![true, false, "group"].includes(ellipse)) throw refuse("INVALID_OPTION", `ellipse of ${name} is true (the limit of the model), "group" (an ellipse around each group) or false; got ${shown(ellipse)}.`);
    if (!(typeof confidence === "number" && confidence > 0 && confidence < 1)) throw refuse("INVALID_OPTION", `confidence of ${name} is a number between 0 and 1; got ${shown(confidence)}.`);
    const wanted = Array.isArray(components) || ArrayBuffer.isView(components) ? Array.from(components) : [];
    if (wanted.length !== 2 || !wanted.every((c) => Number.isInteger(c) && c >= 1)) throw refuse("INVALID_OPTION", `components of ${name} are two whole numbers from 1, [1, 2]; got ${shown(ArrayBuffer.isView(components) ? wanted : components)}.`);
    const dataset = data === undefined || data === null ? null : datasetOf(name, data);
    const { title, subtitle: said } = headings(name, options, { title: "Scores" });
    const latent = await latentOf(name, model);
    const { unit, cols, calibration } = latent;
    const single = cols === 1;
    if (!single && wanted.some((c) => c > cols)) throw refuse("INVALID_OPTION", `The model has ${cols} components; ${name} was asked for ${wanted.join(" and ")}.`, "patworks:plot:Components");
    if (!single && wanted[0] === wanted[1]) throw refuse("INVALID_OPTION", `components of ${name} are two different ones; got ${wanted.join(" and ")}.`, "patworks:plotting:InvalidComponents");
    const shownOnes = single ? [1] : wanted;
    if (!calibration && (ellipse === true || !dataset)) throw refuse("UNSUPPORTED_MODEL", `huberPls() does not keep the scores of its calibration samples, from which their figure and the limit are made: give ${name} the samples, and ellipse: "group" or false.`, "patworks:plot:NoScores");

    let T = calibration;
    let ids = latent.ids.slice(); // (the figure is the script's to change, the model is not)
    const notes = [];
    if (dataset) {
      if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one sample; this dataset has none.`, "patworks:plot:Data");
      const found = await latent.of(dataset);
      T = found.scores;
      ids = dataset.ids;
      notes.push(...(found.warnings ?? []));
    } else if (typeof colorBy === "string") throw refuse("INVALID_OPTION", `colorBy: ${shown(colorBy)} of ${name} is a column of the samples: give them as the second argument, scores(fitted, cal, { colorBy }).`, "patworks:plot:ColorBy");
    const rows = ids.length;
    const colour = colouring(name, dataset ?? { rows }, colorBy);
    const column = (c) => Float64Array.from({ length: rows }, (_, i) => T[i * cols + c - 1]);
    const [x, y] = single ? [Float64Array.from({ length: rows }, (_, i) => i + 1), column(1)] : shownOnes.map(column);
    const labels = single ? ["Sample number", componentName(latent, 1)] : shownOnes.map((c) => componentName(latent, c));

    const marks = [...(single ? [] : [{ mark: "rule", axis: "x", at: 0 }]), { mark: "rule", axis: "y", at: 0 }];
    const legend = [];
    const styles = stylesOf(colour.groups);
    const rowsOf = new Map(colour.groups.map((group) => [group, []]));
    if (colour.kind === "categorical") colour.values.forEach((group, i) => rowsOf.get(group).push(i));
    const all = ids.map((_, i) => i);
    const info = { components: shownOnes, numSamples: rows };
    let outside = null;
    let ofAll = false; // (an ellipse of all samples, not of a group)
    const curves = [];
    if (ellipse === true) {
      const n = calibration.length / cols;
      if (n <= shownOnes.length) throw refuse("TOO_FEW_ROWS", `The limit needs more calibration samples (${n}) than components (${shownOnes.length}); ellipse: false leaves it out.`, "patworks:plot:TooFewSamples");
      const limit = await scoreEllipse({ X: calibration, rows: n, cols }, { components: shownOnes, confidence, points: { X: T, rows, cols } });
      outside = limit.outside;
      Object.assign(info, { confidence, t2Limit: limit.limit, ellipseRadii: limit.radii, ellipseCenter: limit.center, covariance: limit.covariance, numOutside: outside.filter(Boolean).length });
      if (single) for (const at of limit.curve) marks.push({ mark: "rule", axis: "y", at, colour: "limit", dash: true });
      curves.push(single ? { x: [], y: limit.curve } : { x: Float64Array.from(limit.curve, ([v]) => v), y: Float64Array.from(limit.curve, ([, v]) => v), colour: "limit", quiet: true });
    } else if (ellipse === "group") {
      if (single) throw refuse("INVALID_OPTION", `An ellipse needs two components, and the model has one: ellipse of ${name} is true or false here.`, "patworks:plotting:InvalidEllipse");
      const groups = colour.kind === "categorical" ? colour.groups.filter((group) => typeof styles.get(group).colour === "number") : ["All"];
      const large = groups.filter((group) => (rowsOf.get(group) ?? all).length >= 3);
      if (!large.length) throw refuse("TOO_FEW_ROWS", `An ellipse needs at least three samples, and ${groups.length > 1 ? "no group has so many" : `there ${rows === 1 ? "is" : "are"} ${rows}`}; ellipse: false leaves it out.`, "patworks:plotting:InvalidEllipse");
      info.confidence = confidence;
      ofAll = groups[0] === "All" && !rowsOf.has("All");
      // Several groups share a colour from the fourth on: each ellipse has the name of its group beside it, and a tap says whose it is.
      info.ellipses = large.map((group, k) => {
        const { curve, ...found } = dataEllipse(x, y, rowsOf.get(group) ?? all, confidence);
        curves.push({ ...curve, colour: ofAll ? "limit" : styles.get(group).colour, names: [`Ellipse of ${ofAll ? "the samples" : group}`], table: 1, rows: [k], ...(large.length > 1 && { labels: [group] }) });
        return { group, ...found };
      });
      const small = groups.filter((group) => !large.includes(group));
      if (small.length) notes.push(`${someOf(small)} ${small.length > 1 ? "have" : "has"} fewer than three samples, and no ellipse.`);
      if (groups.length < colour.groups.length) notes.push("What is grey has no ellipse.");
    }
    if (!single) for (const curve of curves) marks.push({ mark: "lines", count: 1, dash: true, ...curve });

    // The samples outside: the names of the farthest are written beside them.
    const beyond = outside ? all.filter((i) => outside[i]) : [];
    if (beyond.length > POINTS.named) {
      const { ellipseCenter: [cx, cy], covariance: [[a, b], [, d] = []] } = info;
      const far = (i) => (single ? Math.abs(y[i] - cx) : (d * (x[i] - cx) ** 2 - 2 * b * (x[i] - cx) * (y[i] - cy) + a * (y[i] - cy) ** 2) / (a * d - b * b));
      beyond.sort((i, j) => far(j) - far(i));
    }
    const named = new Set(beyond.slice(0, POINTS.named));
    if (beyond.length > named.size) notes.push(`The names of the ${named.size} farthest of the ${beyond.length} samples outside are written, as far as there is room; the table has all.`);

    // Those with a name are drawn, whatever is left out.
    const others = (colour.kind === "categorical" ? [...rowsOf.values()] : [all]).map((list) => list.filter((i) => !named.has(i)));
    const picked = new Set([...named, ...spread(others, POINTS.most - named.size)]);
    const chosen = all.filter((i) => picked.has(i));
    const pick = (list) => (chosen.length === rows ? list : Float64Array.from(chosen, (i) => list[i]));
    const points = { mark: "points", x: pick(x), y: pick(y), names: chosen.map((i) => ids[i]), rows: chosen };
    const { fields, scale, legend: colours } = pointColours(colour, styles, chosen);
    Object.assign(points, fields);
    legend.push(...colours);
    if (named.size) points.labels = chosen.map((i) => (named.has(i) ? ids[i] : ""));
    marks.push(points);
    if (ellipse === true) legend.push({ label: `${percent(confidence)} T² limit`, colour: "limit", shape: "dash" });
    if (ellipse === "group") legend.push({ label: `${percent(confidence)} ellipse of ${info.ellipses.length > 1 ? "each group" : ofAll ? "the samples" : info.ellipses[0].group}`, colour: "limit", shape: "dash" });
    if (chosen.length < rows) notes.push(`${chosen.length} of ${rows} samples are drawn, evenly spread; the table has all.`);
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");

    const names = beyond.map((i) => ids[i]);
    return {
      figure: FORM,
      kind: "scores",
      title,
      subtitle: said ?? [latent.text, dataset ? describeData(dataset) : `calibration, n = ${rows}`].join("  ·  "),
      panels: [{
        height: 380,
        x: { label: labels[0], domain: single ? [0, rows + 1] : roomy(rangeOf(x, ...curves.map((curve) => curve.x))), ...(single && { whole: true }) },
        y: { label: labels[1], domain: roomy(rangeOf(y, ...curves.map((curve) => curve.y))) },
        ...(scale && { scale }),
        marks,
      }],
      legend,
      ...(notes.length && { note: notes.join(" ") }),
      says: `The scores of ${rows} ${rows === 1 ? "sample" : "samples"} on ${single ? labels[1] : labels.join(" and ")}${colouredBy(colour)}${outside ? `; ${names.length ? `${names.length} ${names.length === 1 ? "is" : "are"} outside the ${percent(confidence)} limit: ${someOf(names)}` : `none is outside the ${percent(confidence)} limit`}` : ""}.`,
      tables: [{ name: "Scores", columns: [
        { name: "Sample", values: ids },
        ...(single ? [{ name: labels[0], values: x, quiet: true }] : []),
        ...shownOnes.map((c, k) => ({ name: `${unit}${c}`, values: single ? y : [x, y][k] })),
        ...(outside ? [{ name: "Outside limit", values: outside }] : []),
        ...colourColumns(colour),
        ...(chosen.length < rows ? [{ name: "Drawn", values: all.map((i) => picked.has(i)), quiet: true }] : []),
      ] }, ...(info.ellipses ? [{ name: "Ellipses", columns: [
        { name: "Group", values: info.ellipses.map(({ group }) => group), quiet: true },
        { name: "N", values: info.ellipses.map(({ n }) => n) },
        ...shownOnes.map((c, k) => ({ name: `Centre ${unit}${c}`, values: info.ellipses.map(({ center }) => center[k]) })),
        ...["width", "height", "angle"].map((field) => ({ name: capital(field), values: info.ellipses.map((found) => found[field]), quiet: true })),
      ] }] : [])],
      info: { ...info, colorKind: colour.kind },
    };
  }

  // --------------------------------------------------------------- predicted

  /** A number of a card, of three figures: 1.84, 1834, "n/a" for one that is not defined (plot.internal.formatValue). `unit` follows a number alone. */
  function numberText(value, unit = "") {
    if (Number.isNaN(value)) return "n/a";
    if (!Number.isFinite(value)) return value < 0 ? "−∞" : "∞";
    const size = Math.abs(value);
    let text = size >= 999.5 ? value.toFixed(0) : value === 0 ? "0" : formatG(value, 3);
    // (0.9996 is not 1: more figures until it says so.)
    for (let figures = 4; size < 1 && Math.abs(Number(text)) === 1 && figures <= 6; figures++) text = formatG(value, figures);
    return `${text.replaceAll("-", "−")}${unit && ` ${unit}`}`;
  }

  const isList = (value) => Array.isArray(value) || ArrayBuffer.isView(value);
  const isPredictions = (value) => value !== null && typeof value === "object" && Array.isArray(value.ids) && isList(value.values);
  /** The name of the error of a set, by what the set is called: RMSEC, RMSEP, RMSEV, RMSECV, else RMSE. */
  function errorName(set) {
    const names = { RMSEC: ["calibration", "train", "training", "cal"], RMSEP: ["test", "prediction", "external"], RMSEV: ["validation", "val"], RMSECV: ["cv", "cross-validation", "crossvalidation"] };
    return Object.keys(names).find((name) => names[name].includes(set.toLowerCase())) ?? "RMSE";
  }

  /** What `make` gives for the set of this name, and its refusals with the name in front of them. */
  async function inSet(set, make) {
    try {
      return await make();
    } catch (error) {
      throw error instanceof PatworksError ? new PatworksError(error.code, `The set ${shown(set)}: ${error.message}`, error.details) : error;
    }
  }

  /**
   * What a result of the library gives to compare: { by } (what
   * predictionsOf() takes), and of a cross-validation also `validated`: that
   * result. null for what is none. Refused, with what to give in its place,
   * where a sample has no one prediction.
   */
  function resultOf(name, given) {
    if (given === null || typeof given !== "object" || isList(given) || isPredictions(given) || typeof given.predict === "function" || typeof given.fit === "function") return null;
    const { predictions, testCounts } = given;
    const validated = ["foldIds", "foldScores", "testCounts"].some((key) => key in given) && given;
    if (validated && isPredictions(predictions)) return { by: predictions, validated };
    if (!predictions && (given.bestCV || given.bestIndex !== undefined)) throw refuse("INVALID_OPTION", `${name} got the result of a search: give ${given.bestCV ? "its bestCV, the cross-validation of the best, or " : ""}its bestEstimator, the model.`, "patworks:plot:Prediction");
    if (isList(predictions?.labels)) throw refuse("UNSUPPORTED_MODEL", `${name} compares predicted numbers with reference values; this cross-validation predicts classes.`, "patworks:plot:Prediction");
    if (isPredictions(given.pooledPredictions) && isList(testCounts)) {
      // Splits that do not test each sample just once: those tested once have a prediction, one that was tested again has several.
      const again = testCounts.filter((count) => count > 1).length;
      if (again) throw refuse("INVALID_OPTION", `This cross-validation tested ${again === 1 ? "1 sample" : `${again} samples`} more than once, and has no one prediction for ${again === 1 ? "it" : "each"}: give ${name} one of its splits by the name of what it is, as in { "cross-validation": cv.splitPredictions[0] } with cal.take(cv.splits[0].testIndices), or a cross-validation with { folds }.`, "patworks:plot:Prediction");
      return { by: given.pooledPredictions, validated };
    }
    if (isList(given.rows) && given.rmse !== undefined) throw refuse("INVALID_OPTION", `${name} got the errors that evaluate() gives: give it the model, or what its predict() gives.`, "patworks:plot:Prediction");
    if (isList(given.values)) throw refuse("INVALID_OPTION", `The predictions given to ${name} have no ids, which say whose they are: give { ids, values }, or the values alone, one per sample.`, "patworks:plot:Prediction");
    return null;
  }

  /**
   * The predictions of every row of `dataset` by `source`: a fitted regression
   * model, predictions with their ids ({ ids, values }: of predict() or of a
   * cross-validation), which are found by the ids, or a list, one per row.
   * `partly`: NaN for a row that has none, in place of a refusal.
   */
  async function predictionsOf(name, source, dataset, partly = false) {
    const { rows, ids } = dataset;
    const several = source?.responseNames;
    if (several?.length > 1) throw refuse("SEVERAL_RESPONSES", `${name} compares the values of one response, and these predictions are of ${several.length} (${several.map((one) => JSON.stringify(one)).join(", ")}): give it a model fitted on data.response(${JSON.stringify(several[0])}).`, "patworks:plot:Prediction");
    const sameResponse = (other) => {
      const [a, b] = [other, dataset.responseName].map((text) => (typeof text === "string" ? text.trim().toLowerCase() : ""));
      if (a && b && a !== b) throw refuse("RESPONSE_MISMATCH", `The predictions are of ${other}, and the reference values of ${dataset.name || "the dataset"} of ${dataset.responseName}.`, "patworks:plot:ResponseMismatch");
    };
    if (isList(source)) {
      if (source.length !== rows) throw refuse("SHAPE_MISMATCH", `Got ${source.length} predictions for ${rows} samples.`, "patworks:plot:Prediction");
      if (!Array.prototype.every.call(source, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `The predictions given to ${name} are numbers, one per sample.`, "patworks:plot:Prediction");
      return { values: Float64Array.from(source, (value) => value ?? NaN) };
    }
    if (typeof source?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:Prediction");
    if (typeof source?.predict === "function") {
      const found = await source.predict(dataset);
      if (!isList(found?.values)) throw refuse("UNSUPPORTED_MODEL", `${name} compares predicted numbers with reference values; ${source.modelType ?? "this model"} predicts none.`, "patworks:plot:Prediction");
      sameResponse(source.responseName);
      return found;
    }
    if (!isPredictions(source)) throw refuse("INVALID_OPTION", `${name} takes a fitted regression model, predictions, a cross-validation or a list with one number per sample; got ${source !== null && typeof source === "object" ? "an object that is none of them" : shown(source)}.`, "patworks:plot:Prediction");
    sameResponse(source.responseName);
    if (source.ids.length !== source.values.length) throw refuse("SHAPE_MISMATCH", `Got ${source.values.length} predictions for ${source.ids.length} ids.`, "patworks:plot:Prediction");
    if (source.ids.length === rows && source.ids.every((id, i) => id === ids[i])) return source;
    const place = new Map(source.ids.map((id, i) => [id, i]));
    if (place.size < source.ids.length) throw refuse("INVALID_OPTION", `An id occurs twice among the predictions given to ${name}, and cannot say which sample each belongs to: give them as a list, in the order of the samples.`, "patworks:plot:Prediction");
    const without = ids.filter((id) => !place.has(id));
    if (without.length === rows || (without.length && !partly)) throw refuse("SHAPE_MISMATCH", `There ${without.length === 1 ? "is no prediction" : "are no predictions"} for ${someOf(without)}: got ${source.ids.length} predictions for ${rows} samples. Give the samples that have one, as in cal.take(rows), or a list with null for the others; predictions of samples that were left out by that name, as in { "cross-validation": predictions }.`, "patworks:plot:Prediction");
    return { values: Float64Array.from(ids, (id) => source.values[place.get(id)] ?? NaN), warnings: source.warnings };
  }

  /**
   * predicted(model, dataset, more, { metrics, colorBy, title, subtitle }):
   * predicted against reference values with the 1:1 line, and the errors of
   * each set (patworks.plot.predicted, plotting.PredictedVsActualPlot). The
   * model is a fitted one, its predictions, a cross-validation, a list with
   * one number per sample, or several of these by name, { calibration: fitted,
   * "cross-validation": cv }, each a set of its own over the same samples. A
   * dataset with calibration and test samples is two sets; `more` is another
   * dataset. The name of a set says the name of its error: RMSEC, RMSEP,
   * RMSECV. Samples without a reference value are left out.
   */
  async function predicted(model, data, more, options) {
    const name = "plots.predicted()";
    if (options === undefined && isPlain(more)) [more, options] = [undefined, more];
    options ??= {};
    onlyOptions(name, options, ["metrics", "colorBy", "title", "subtitle"]);
    const { metrics: written = "full", colorBy } = options;
    if (!["full", "compact", "none"].includes(written)) throw refuse("INVALID_OPTION", `metrics of ${name} must be "full", "compact" or "none"; got ${shown(written)}.`);
    const dataset = datasetOf(name, data);
    const datasets = [dataset, ...(more === undefined || more === null ? [] : [datasetOf(name, more)])];
    const { title, subtitle: said } = headings(name, options, { title: "Predicted vs reference" });

    // What predicts, for each dataset: { by, set, validated } with the name of the set where that is given, not the roles of the samples.
    const isModel = typeof model?.predict === "function" || typeof model?.fit === "function";
    const result = resultOf(name, model);
    let sources;
    let byName = false;
    if (result) sources = [{ ...result, set: "cross-validation" }];
    else if (!isModel && isPlain(model) && !isPredictions(model)) {
      sources = [];
      byName = true;
      for (const [set, by] of Object.entries(model)) sources.push({ ...(await inSet(set, () => resultOf(name, by) ?? { by })), set });
      if (!sources.length) throw refuse("INVALID_OPTION", `${name} got no model: { calibration: fitted, "cross-validation": cv } names each.`, "patworks:plot:Prediction");
    } else sources = [{ by: model, set: null }];
    if (datasets.length > 1 && byName) throw refuse("INVALID_OPTION", `Sets that are given by name are compared on one dataset, and ${name} got two: give one of them, or one fitted model without a name for both.`, "patworks:plot:NoModel");
    if (datasets.length > 1 && !isModel) throw refuse("INVALID_OPTION", `Predictions that were made before are those of one dataset: ${name} cannot show those of ${datasets[1].name ? `a second one, ${datasets[1].name},` : "a second one"} without a model.`, "patworks:plot:NoModel");

    const notes = [];
    const sets = [];
    const narrowed = new Set();
    const weighted = []; // the RMSE that a cross-validation has of its own
    const lacking = []; // the sets without a prediction for samples that another set may show
    let leftOut = 0;
    for (const d of datasets) {
      const { y, ids, roles, rows } = d;
      const known = Array.from(y, Number.isFinite);
      if (!known.includes(true)) throw refuse("MISSING_RESPONSES", `${d.name || "The dataset"} has no reference values to compare predictions with.`, "patworks:plot:NoReference");
      const there = [...new Set(roles)].sort((a, b) => rankOf(a) - rankOf(b));
      const drawn = new Set();
      const absent = [];
      for (const { by, set, validated } of sources) {
        const find = () => predictionsOf(name, by, d, Boolean(validated));
        const { values, warnings = [] } = await (sources.length > 1 ? inSet(set, find) : find());
        notes.push(...warnings.filter((text) => !notes.includes(text)));
        // Its sets: { set (the name), role (what it is of a study), of (the roles whose samples it has) }.
        let parts = [{ set, role: set, of: there }];
        if (set === null) parts = there.map((role) => ({ set: role, role, of: [role] }));
        else if (there.length > 1 && !validated && errorName(set) !== "RMSECV") {
          // An error over the samples that a model was fitted on and others together is neither RMSEC nor RMSEP: a set named as one of the roles has the samples of that role, another name is a set for each.
          const own = there.filter((role) => role.toLowerCase() === set.toLowerCase() || (errorName(set) !== "RMSE" && errorName(role) === errorName(set)));
          if (!own.length) parts = there.map((role) => ({ set: `${set}, ${role}`, role, of: [role] }));
          else if (own.length < there.length) parts[0].of = own, narrowed.add(set);
        }
        let found = 0;
        for (const { of, ...part } of parts) {
          const all = Array.from({ length: rows }, (_, i) => i).filter((i) => of.includes(roles[i]));
          const has = (i) => known[i] && Number.isFinite(values[i]);
          const kept = all.filter(has);
          if (kept.length) {
            sets.push({ ...part, error: errorName(part.role), dataset: d, rows: kept, ids: kept.map((i) => ids[i]), reference: Float64Array.from(kept, (i) => y[i]), predictions: Float64Array.from(kept, (i) => values[i]) });
            for (const i of kept) drawn.add(i);
          }
          if (kept.length < all.length) absent.push({ set: kept.length ? sets.at(-1) : part, role: part.role, whole: !kept.length, rows: all.filter((i) => !has(i)) });
          found += kept.length;
        }
        if (validated && found === values.filter(Number.isFinite).length) {
          // (Its own RMSE may count the samples by their weights.)
          const { predictions: p, reference } = sets.at(-1);
          const rmse = Math.sqrt(p.reduce((sum, value, i) => sum + (value - reference[i]) ** 2, 0) / found);
          if (Math.abs(validated.rmse - rmse) > 1e-9 * rmse) weighted.push({ set, text: numberText(validated.rmse, d.responseUnit) });
        }
        if (!found) throw refuse("MISSING_RESPONSES", `${d.name || "The dataset"} has no sample with both a reference value and a prediction.`, "patworks:plot:NoReference");
      }
      // Each sample that no set shows is told once: with its role where no set shows any of that role, else in the count. What one set shows and another has no prediction for is said of that set.
      const told = new Set();
      for (const { role, whole, rows: without } of absent) {
        if (!whole || without.some((i) => drawn.has(i) || told.has(i))) continue;
        for (const i of without) told.add(i);
        const text = without.length === 1 ? `The one ${role} sample has no reference value or no prediction, and is not shown.` : `The ${without.length} ${role} samples have no reference values or no predictions, and are not shown.`;
        if (!notes.includes(text)) notes.push(text);
      }
      const missing = new Set();
      for (const { set, rows: without } of absent) {
        const elsewhere = without.filter((i) => drawn.has(i)).length;
        if (elsewhere) lacking.push({ set, count: elsewhere });
        for (const i of without) if (!drawn.has(i) && !told.has(i)) missing.add(i);
      }
      leftOut += missing.size;
    }
    if (weighted.length) notes.push(`${weighted.length > 1 ? "The cross-validations themselves give" : "The cross-validation itself gives"} an RMSE of ${weighted.length > 1 ? someOf(weighted.map(({ set, text }) => `${text} (${set})`)) : weighted[0].text}, with ${weighted.length > 1 ? "their" : "its"} weights or for other reference values; here every sample counts once.`);
    if (narrowed.size) notes.push(`The ${narrowed.size > 1 ? "sets" : "set"} ${someOf([...narrowed])} ${narrowed.size > 1 ? "have the samples of their names" : "has the samples of its name"} alone.`);
    if (leftOut) notes.push(`${leftOut === 1 ? "1 sample" : `${leftOut} samples`} without a reference value or a prediction ${leftOut === 1 ? "is" : "are"} left out.`);
    for (const { set, count } of lacking) notes.push(`The set ${set.set} has no prediction for ${count} of the samples shown.`);
    const errors = sets.map(({ error }) => error);
    // Two sets of one name: all are numbered, or no one could tell them apart.
    if (new Set(sets.map(({ set }) => set)).size < sets.length) sets.forEach((s, k) => (s.set = `${s.set} (${k + 1})`));

    const metrics = [];
    for (const [k, { set, reference, predictions }] of sets.entries()) {
      const { numSamples: n, rmse, sep, bias, r2, slope, intercept, syx, referenceSD, rpd } = await predictionMetrics(reference, predictions);
      metrics.push({ set, metric: errors[k], n, rmse, sep, bias, r2, slope, intercept, syx, rpdLabel: errors[k].replace("RMSE", "RPD"), referenceSD, rpd });
    }
    const flat = (get) => sets.flatMap((s, k) => Array.from(get(s, k)));
    const [set, ids] = [flat((s) => s.ids.map(() => s.set)), flat((s) => s.ids)];
    const [x, y] = [flat((s) => s.reference), flat((s) => s.predictions)].map((list) => Float64Array.from(list));
    const rows = ids.length;
    const from = rangeOf(x, y);
    const room = 0.05 * (from[1] - from[0] || Math.max(Math.abs(from[0]), 1));
    const limits = [from[0] - room, from[1] + room];

    // The colours: those of the sets, or of one set by what is asked for.
    const legend = [];
    const points = { mark: "points", x, y, names: ids };
    let scale;
    let colour = { kind: "none" };
    if (colorBy !== undefined && colorBy !== null) {
      if (sets.length > 1) throw refuse("INVALID_OPTION", `colorBy of ${name} colours the samples of one set, and there are ${sets.length} (${sets.map((s) => s.set).join(", ")}): give one of them.`, "patworks:plot:ColorBy");
      const asked = colouring(name, dataset, colorBy);
      const values = sets[0].rows.map((i) => asked.values[i]);
      colour = { ...asked, values, missing: sets[0].rows.map((i) => asked.missing[i]), groups: asked.groups.filter((group) => values.includes(group)) };
      if (colour.kind === "continuous") {
        points.values = Float64Array.from(values);
        scale = { map: "sequential", domain: rangeOf(values) ?? [0, 0], label: colour.label };
        if (colour.missing.includes(true)) legend.push({ label: MISSING, colour: "missing", shape: "circle" });
      }
    } else colour = { kind: "none", groups: sets.map((s) => s.set) };
    const names = colour.kind === "categorical" ? colour.values : set;
    const styles = stylesOf(colour.groups, colour.kind === "none" ? new Map(sets.map((s) => [s.set, s.role])) : undefined);
    if (colour.kind !== "continuous") {
      points.colour = names.map((group) => styles.get(group).colour);
      points.shape = names.map((group) => styles.get(group).shape);
      const count = (group) => names.reduce((sum, other) => sum + (other === group), 0);
      legend.push(...legendOf(colour.groups, (group) => styles.get(group), colour.kind === "none" ? (group) => `${group} (n = ${count(group)})` : undefined));
    }
    legend.push({ label: "Predicted = reference", colour: "reference", shape: "line" });
    if (rows > POINTS.most) {
      const rowsOf = new Map(colour.groups.map((group) => [group, []]));
      if (colour.kind === "continuous") rowsOf.set("", ids.map((_, i) => i));
      else names.forEach((group, i) => rowsOf.get(group).push(i));
      const chosen = spread([...rowsOf.values()], POINTS.most);
      for (const field of ["x", "y", "names", "values", "colour", "shape"]) if (points[field]) points[field] = ArrayBuffer.isView(points[field]) ? Float64Array.from(chosen, (i) => points[field][i]) : chosen.map((i) => points[field][i]);
      points.rows = chosen;
      notes.push(`${chosen.length} of ${rows} samples are drawn, evenly spread; the table has all.`);
    }

    // The card: two lines for each of at most two sets, one for each of more.
    const { responseUnit: unit } = dataset;
    const largest = Math.max(...rangeOf(x).map(Math.abs));
    const small = (bias) => (Math.abs(bias) < 1e-12 * largest ? 0 : bias); // (zero but for rounding, as of the calibration)
    const brief = written === "compact" || metrics.length > 2;
    const told = metrics.length < 3 && new Set(errors).size === errors.length; // (the name of the error says which set it is of)
    const card = written === "none" ? [] : metrics.flatMap((m) => (brief
      ? [`${m.metric} ${numberText(m.rmse, unit)}  ·  R² ${numberText(m.r2)}  ·  Bias ${numberText(small(m.bias), unit)}`]
      : [`${m.metric} ${numberText(m.rmse, unit)}  ·  SEP ${numberText(m.sep, unit)}  ·  Bias ${numberText(small(m.bias), unit)}`, `R² ${numberText(m.r2)}  ·  Slope ${numberText(m.slope)}  ·  Syx ${numberText(m.syx, unit)}  ·  ${m.rpdLabel} (SD/RMSE) ${numberText(m.rpd)}`]
    ).map((line) => (told ? line : `${m.set}: ${line}`)));
    if (card.length > LIMITS.card) notes.push(`Above are the errors of the first ${LIMITS.card} of ${metrics.length} sets; the table Metrics has all.`);

    // What the model is, where the figure is of one model; of a corrected one (biasCorrected()) the model within it, and that it is corrected.
    const models = [...new Set(sources.map(({ by }) => by).filter((by) => typeof by?.predict === "function"))];
    const described = models.length === 1 ? describePredictor(models[0]) : "";
    const about = sets.length > 1 ? dataset.name : dataset.name ? `${dataset.name} (${sets[0].set}, n = ${rows})` : `${sets[0].set}, n = ${rows}`;
    const response = responseLabel(dataset);
    return {
      figure: FORM,
      kind: "predicted",
      title,
      subtitle: said ?? [described, about].filter(Boolean).join("  ·  "),
      panels: [{
        height: 420,
        aspect: "equal",
        x: { label: `Reference ${response}`, domain: limits },
        y: { label: `Predicted ${response}`, domain: limits.slice() },
        ...(scale && { scale }),
        marks: [{ mark: "rule", slope: 1, intercept: 0, colour: "reference" }, points],
      }],
      legend,
      card: card.slice(0, LIMITS.card),
      ...(notes.length && { note: notes.join(" ") }),
      says: `Predicted against reference values of ${response}, ${rows} ${rows === 1 ? "sample" : "samples"}: ${metrics.slice(0, 5).map((m) => `${m.set}, ${m.metric} ${numberText(m.rmse, unit)}, n = ${m.n}`).join("; ")}${metrics.length > 5 ? "; and others" : ""}${colour.kind === "none" ? "" : colouredBy(colour)}.`,
      tables: [
        { name: "Predicted", columns: [{ name: "Set", values: set }, { name: "Sample", values: ids }, { name: "Reference", values: x }, { name: "Predicted", values: y }, { name: "Residual", values: y.map((value, i) => value - x[i]) }, ...(colour.kind === "none" ? [] : colourColumns(colour))] },
        { name: "Metrics", columns: [["Set", "set"], ["Metric", "metric"], ["N", "n"], ["RMSE", "rmse"], ["SEP", "sep"], ["Bias", "bias"], ["R2", "r2"], ["Slope", "slope"], ["Intercept", "intercept"], ["Syx", "syx"], ["Reference SD", "referenceSD"], ["RPD", "rpd"]].map(([column, field]) => ({ name: column, values: metrics.map((m) => m[field]) })) },
      ],
      info: { metrics, limits, numLeftOut: leftOut },
    };
  }

  // ------------------------------------------------ what a model is made of

  const rising = (list) => Array.prototype.every.call(list, (v, k) => k === 0 || (v - list[k - 1]) * (list[list.length - 1] - list[0]) > 0);
  /** The outer ends of cells or lines at these places: half a step beyond the first and the last. */
  const outerEnds = (places) => {
    const n = places.length;
    return n > 1 ? [places[0] - (places[1] - places[0]) / 2, places[n - 1] + (places[n - 1] - places[n - 2]) / 2] : [places[0] - 0.5, places[0] + 0.5];
  };
  /** Named variables that an axis has room to name. */
  const NAMED_VARIABLES = 40;

  /**
   * The variables that reach a model, or of a dataset alone: { count, at
   * (where each stands), names (what a tap or a label calls it), column (for a
   * table), axis (label and domain, `wide` the one of cells), numbered (they
   * have no place of their own, and stand in their order), spaced(values,
   * count): `count` lines over them, with a gap where the steps before the
   * model left variables out }.
   */
  function variablesOf(name, model, dataset) {
    const source = model ?? dataset;
    if (model && dataset && !sameAxis(dataset.axis, model.axis)) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} is not on the model's axis: it has ${dataset.cols} variables, and the model was fitted on ${model.axis.length}.`, "patworks:plot:Data");
    const of = model?.base ?? model;
    const kept = !model || of.keptColumns === undefined ? Array.from(source.axis, (_, j) => j) : of.keptColumns && Array.from(of.keptColumns);
    const computed = kept ? null : of.features.map((feature) => feature.name);
    const places = kept ? kept.map((j) => source.axis[j]) : of.outputAxis && Array.from(of.outputAxis);
    const count = (kept ?? computed).length;
    // The columns of a table of measures have names (fromTable() and others keep them).
    const given = dataset?.source?.featureNames ?? dataset?.source?.import?.featureNames;
    const own = kept && Array.isArray(given) && given.length === dataset.cols ? kept.map((j) => String(given[j])) : null;
    const numbered = !places || (!kept && new Set(places).size < count) || !rising(places) || (own !== null && count <= NAMED_VARIABLES);
    const at = numbered ? Float64Array.from({ length: count }, (_, k) => k + 1) : Float64Array.from(places);
    const names = own ?? (numbered && computed ? computed : Array.from(places, (v) => String(rounded(v, 6))));
    const label = numbered ? "Variable" : dataset ? axisLabel(dataset) : withUnit("Spectral axis", model.axisUnit);
    const categories = numbered && count <= NAMED_VARIABLES ? { categories: names.slice() } : {};
    const wide = outerEnds(at);
    const spaced = (values, lines) => {
      const after = new Set(numbered || !kept ? [] : kept.flatMap((j, k) => (k && Math.abs(j - kept[k - 1]) > 1 ? [k] : [])));
      if (!after.size) return { x: at.slice(), values };
      // Two places without a value where variables are missing: the first and the last of those (one of a single one).
      const x = [];
      const from = [];
      for (let k = 0; k < count; k++) {
        if (after.has(k)) {
          const way = Math.sign(kept[k] - kept[k - 1]);
          for (const j of new Set([kept[k - 1] + way, kept[k] - way])) x.push(source.axis[j]), from.push(-1);
        }
        x.push(at[k]);
        from.push(k);
      }
      return { x: Float64Array.from(x), values: Float64Array.from({ length: lines * x.length }, (_, i) => (from[i % x.length] < 0 ? NaN : values[Math.floor(i / x.length) * count + from[i % x.length]])) };
    };
    return { count, at, names, column: { name: label, values: numbered || own ? names : at }, axis: { label, domain: numbered || count === 1 ? wide : [at[0], at[count - 1]], ...categories }, wide, numbered, spaced };
  }

  /** The components that are asked for, a number or a list; `usual`: how many of the first without it. */
  function componentsOf(name, components, cols, usual) {
    if (components === undefined || components === null) return Array.from({ length: Math.min(usual, cols) }, (_, k) => k + 1);
    const list = isList(components) ? Array.from(components) : [components];
    if (!list.length || !list.every((c) => Number.isInteger(c) && c >= 1)) throw refuse("INVALID_OPTION", `components of ${name} are whole numbers from 1, [1, 2, 3]; got ${shown(ArrayBuffer.isView(components) ? list : components)}.`);
    if (list.some((c) => c > cols)) throw refuse("INVALID_OPTION", `The model has ${cols} ${cols === 1 ? "component" : "components"}; ${name} was asked for ${someOf(list)}.`, "patworks:plot:Components");
    return list;
  }

  /** Two different components, for the functions that draw one over the other. */
  function pairOf(name, components, cols) {
    const pair = componentsOf(name, components ?? [1, 2], Infinity);
    if (pair.length !== 2) throw refuse("INVALID_OPTION", `components of ${name} are two whole numbers from 1, [1, 2]; got ${shown(components)}.`, "patworks:plot:Components");
    if (cols < 2) throw refuse("INVALID_OPTION", `${name} needs a model with at least two components; this one has ${cols}.`, "patworks:plot:Components");
    componentsOf(name, pair, cols);
    if (pair[0] === pair[1]) throw refuse("INVALID_OPTION", `components of ${name} are two different ones; got ${pair.join(" and ")}.`, "patworks:plot:Components");
    return pair;
  }

  /** What loadings() and loadingsHeatmap() have in common: the options, the model and the rows of the matrix that is drawn, components x variables. */
  async function componentRows(name, model, data, options, own, usual) {
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["components", "kind", ...own, "title", "subtitle"]);
    const { kind = "loadings", components } = options;
    if (!["loadings", "weights"].includes(kind)) throw refuse("INVALID_OPTION", `kind of ${name} must be "loadings" or "weights"; got ${shown(kind)}.`);
    const dataset = data === undefined || data === null ? null : datasetOf(name, data);
    const heading = headings(name, options, { title: capital(kind) });
    const latent = await latentOf(name, model, { turned: true, what: "loadings", id: "patworks:plot:NoLoadings" });
    const matrix = latent[kind];
    if (!matrix) throw refuse("UNSUPPORTED_MODEL", `Weights are those of pls() and plsda(), and this model is ${latent.text.split("  ·  ")[0]}: kind: "loadings" of ${name}.`, "patworks:plot:NoWeights");
    const list = componentsOf(name, components, latent.cols, usual);
    const variables = variablesOf(name, model, dataset);
    const values = Float64Array.from({ length: list.length * variables.count }, (_, i) => matrix[(i % variables.count) * latent.cols + list[Math.floor(i / variables.count)] - 1]);
    const shares = [["explainedX", "Explained X (%)"], ["explainedY", "Explained Y (%)"]].filter(([field]) => latent[field]?.length).map(([field, column]) => ({ field, name: column, values: list.map((c) => 100 * latent[field][c - 1]) }));
    return {
      options, kind, latent, list, variables, values, heading,
      preprocessed: (model.base ?? model).steps?.length > 1,
      about: [latent.text, ...(dataset ? [describeData(dataset)] : [])],
      columns: [{ name: "Component", values: list.map((c) => `${latent.unit}${c}`) }, ...shares.map(({ field: _, ...column }) => column)],
      info: { kind, components: list, ...Object.fromEntries(shares.map(({ field, values: share }) => [field, share.slice()])) },
      note: variables.numbered && variables.count > NAMED_VARIABLES ? "The variables stand in the order in which they reach the model, not on an axis." : "",
    };
  }
  /** What a number of such a figure is called: "Loading". */
  const singular = (kind) => (kind === "weights" ? "Weight" : "Loading");
  const PREPROCESSED = " (preprocessed)";

  /**
   * loadings(model, dataset, { components, kind, exclude, title, subtitle }):
   * the loadings of a model over the axis, a line for each component
   * (patworks.plot.loadings, plotting.LoadingsPlot). `components`: the first
   * three, or those that are named, at most seven. `kind: "weights"` draws the
   * X weights of pls() and plsda(). `exclude`: ranges of the axis to shade. The
   * dataset, one on the axis of the model, gives the axis its name; without
   * it, loadings(model, { ... }). A line has a gap where the steps before the
   * model left variables out.
   */
  async function loadings(model, data, given) {
    const name = "plots.loadings()";
    const { options, kind, latent, list, variables, values, heading, preprocessed, about, columns, info, note } = await componentRows(name, model, data, given, ["exclude"], 3);
    if (list.length > 7) throw refuse("INVALID_OPTION", `${name} draws at most seven lines, which is what can be told apart, and was asked for ${list.length}: plots.loadingsHeatmap() shows more components.`, "patworks:plot:Components");
    const ranges = rangesOf(name, options.exclude);
    const { marks: spans, legend: excluded } = shaded(ranges, variables.axis.domain);
    // A component has the colour of its number, whichever are drawn with it, as long as there are so many colours.
    const colours = list.every((c) => c <= 7) ? list.slice() : list.map((_, k) => k + 1);
    const names = list.map((c) => componentName(latent, c));
    const { x, values: y } = variables.spaced(values, list.length);
    const top = list.map((_, k) => {
      const row = values.subarray(k * variables.count, (k + 1) * variables.count);
      return row.reduce((best, v, j) => (Math.abs(v) > Math.abs(row[best]) ? j : best), 0);
    });
    return {
      figure: FORM,
      kind: "loadings",
      title: heading.title,
      subtitle: heading.subtitle ?? about.join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: `${singular(kind)}${preprocessed ? PREPROCESSED : ""}`, domain: roomy(rangeOf(values, [0])) },
        marks: [...spans, { mark: "rule", axis: "y", at: 0 }, { mark: "lines", x, y, count: list.length, colour: colours, names, rows: list.map((_, k) => k) }],
      }],
      legend: [...(list.length > 1 ? names.map((label, k) => ({ label, colour: colours[k], shape: "line" })) : []), ...excluded],
      ...(note && { note }),
      says: `The ${kind} of ${someOf(names, 7)} over ${variables.count} variables; largest ${someOf(list.map((c, k) => `${rounded(values[k * variables.count + top[k]], 3)} at ${variables.names[top[k]]} (${latent.unit}${c})`), 7)}.`,
      tables: [{ name: capital(kind), columns: columns.map((column) => ({ ...column, quiet: true })), matrix: { columns: variables.column.values, values } }],
      info: { ...info, exclude: ranges },
    };
  }

  /**
   * loadingsHeatmap(model, dataset, { components, kind, normalize, title,
   * subtitle }): the loadings of many components as a map, the axis across and
   * a row for each component (patworks.plot.loadingsHeatmap): blue below zero,
   * red above it. `components`: all, at most the first ten, or those that are
   * named. `normalize: "component"` divides each by its largest absolute value.
   */
  async function loadingsHeatmap(model, data, given) {
    const name = "plots.loadingsHeatmap()";
    const { options, kind, latent, list, variables, values, heading, preprocessed, about, columns, info, note } = await componentRows(name, model, data, given, ["normalize"], 10);
    const { normalize = "none" } = options;
    if (!["none", "component"].includes(normalize)) throw refuse("INVALID_OPTION", `normalize of ${name} must be "none" or "component"; got ${shown(normalize)}.`);
    const { count } = variables;
    const divisors = list.map((_, k) => {
      const [low, high] = rangeOf(values.subarray(k * count, (k + 1) * count)) ?? [0, 0];
      return normalize === "component" ? Math.max(-low, high) || 1 : 1;
    });
    const shares = normalize === "component" ? values.map((v, i) => v / divisors[Math.floor(i / count)]) : values;
    const [low, high] = rangeOf(shares) ?? [0, 0];
    const top = Math.max(-low, high) || 1;
    const names = list.map((c) => `${latent.unit}${c}${inPercent(latent.explainedX, c) && ` (${inPercent(latent.explainedX, c)})`}`);
    const { x, values: cells } = variables.spaced(shares, list.length);
    const what = singular(kind);
    return {
      figure: FORM,
      kind: "loadingsHeatmap",
      title: heading.title,
      subtitle: heading.subtitle ?? [...about, ...(normalize === "component" ? ["each component divided by its largest"] : [])].join("  ·  "),
      panels: [{
        height: Math.max(170, 60 + 30 * Math.min(list.length, 25)),
        x: { ...variables.axis, domain: variables.wide },
        y: { label: "Component", domain: [list.length + 0.5, 0.5], categories: names },
        scale: { map: "diverging", domain: [-top, top], label: `${what}${preprocessed ? PREPROCESSED : ""}${normalize === "component" ? ` / largest |${what.toLowerCase()}|` : ""}` },
        marks: [{ mark: "cells", x, y: list.map((_, k) => k + 1), values: cells }],
      }],
      legend: [],
      ...(note && { note }),
      says: `A map of the ${kind} of ${list.length} ${list.length === 1 ? "component" : "components"} (${someOf(names, 9)}) over ${count} variables, from ${rounded(low, 3)} to ${rounded(high, 3)}.`,
      tables: [{ name: capital(kind), columns: [...columns, ...(normalize === "component" ? [{ name: "Divided by", values: divisors }] : [])], matrix: { columns: variables.column.values, values: shares } }],
      info: { ...info, normalize, colorLimits: [-top, top] },
    };
  }

  /**
   * scree(model, { threshold, title, subtitle }): the share of the variance
   * that each component explains, as bars, and its sum so far as a line, of X
   * and, where the model says it, of Y (patworks.plot.scree,
   * plotting.ExplainedVariancePlot). `threshold`, a share such as 0.95, draws a
   * line and says how many components reach it.
   */
  async function scree(model, options = {}) {
    const name = "plots.scree()";
    onlyOptions(name, options, ["threshold", "title", "subtitle"]);
    const { threshold = null } = options;
    if (threshold !== null && !(typeof threshold === "number" && threshold > 0 && threshold <= 1)) throw refuse("INVALID_OPTION", `threshold of ${name} is a share of the variance, above 0 and at most 1; got ${shown(threshold)}.`, "patworks:plotting:InvalidThreshold");
    const { title, subtitle: said } = headings(name, options, { title: "Explained variance" });
    const latent = await latentOf(name, model, { turned: true, what: "explained variance", id: "patworks:plot:NoExplainedVariance" });
    const { unit, cols, explainedX, explainedY } = latent;
    if (!explainedX?.length) throw refuse("UNSUPPORTED_MODEL", `This model (${latent.text.split("  ·  ")[0]}) does not say how much of the variance each component explains.`, "patworks:plot:NoExplainedVariance");
    const blocks = [["X", explainedX], ...(explainedY?.length ? [["Y", explainedY]] : [])].map(([block, shares], k, all) => {
      let sum = 0;
      return { block, colour: k + 1, shape: ["circle", "square"][k], apart: all.length > 1 ? [-0.18, 0.18][k] : 0, explained: Float64Array.from(shares, (v) => 100 * v), cumulative: Float64Array.from(shares, (v) => 100 * (sum += v)) };
    });
    const several = blocks.length > 1;
    const count = Array.from({ length: cols }, (_, k) => k + 1);
    const marks = blocks.map(({ colour, explained, apart }, b) => ({ mark: "bars", at: count.map((c) => c + apart), to: explained, thick: several ? 0.32 : 0.6, colour, names: count.map((c) => `${unit}${c}${several ? `, ${blocks[b].block}` : ""}`), rows: count.map((_, k) => b * cols + k) }));
    for (const [b, { colour, shape, cumulative, apart }] of blocks.entries()) {
      const at = count.map((c) => c + apart);
      marks.push({ mark: "lines", x: at, y: cumulative, count: 1, colour, quiet: true }, { mark: "points", x: at, y: cumulative, colour, shape, names: marks[b].names, rows: marks[b].rows });
    }
    // (A sum that rounding leaves just under what it reaches has reached it.)
    const reached = threshold === null ? null : Object.fromEntries(blocks.map(({ block, cumulative }) => [block, cumulative.findIndex((v) => v >= 100 * threshold - 1e-9) + 1 || null]));
    if (threshold !== null) marks.push({ mark: "rule", axis: "y", at: 100 * threshold, colour: "limit", dash: true });
    const [least, most] = rangeOf([0, 100], ...blocks.flatMap(({ explained, cumulative }) => [explained, cumulative]));
    const ends = blocks.map(({ block, cumulative }) => `${cumulative.at(-1).toFixed(1)} % of ${block}`);
    const counted = (c) => `${c} ${c === 1 ? "component" : "components"}`;
    return {
      figure: FORM,
      kind: "scree",
      title,
      subtitle: said ?? latent.text,
      panels: [{
        x: { label: unit === "PC" ? "Principal component (PC)" : "Latent variable (LV)", domain: [0.4, cols + 0.6], whole: true },
        y: { label: "Explained variance (%)", domain: [1.05 * least, 1.05 * most] },
        marks,
      }],
      legend: [
        ...blocks.map(({ block, colour }) => ({ label: several ? `${block} per component` : "Per component", colour, shape: "square" })),
        ...blocks.map(({ block, colour }) => ({ label: several ? `${block}, sum so far` : "Sum so far", colour, shape: "line" })),
        ...(threshold === null ? [] : [{ label: percent(threshold), colour: "limit", shape: "dash" }]),
      ],
      ...(reached && { card: blocks.map(({ block, cumulative }) => (reached[block] ? `${counted(reached[block])} ${reached[block] === 1 ? "explains" : "explain"} ${percent(threshold)} of ${block}` : `${percent(threshold)} of ${block} is not reached: ${counted(cols)} ${cols === 1 ? "explains" : "explain"} ${cumulative.at(-1).toFixed(1)} %`)) }),
      says: `The share of the variance that each of ${counted(cols)} explains; together ${ends.join(" and ")}.`,
      tables: [{ name: "Explained variance", columns: [
        { name: "Block", values: blocks.flatMap(({ block }) => count.map(() => block)), quiet: true },
        { name: "Component", values: blocks.flatMap(() => count), quiet: true },
        { name: "Explained (%)", values: blocks.flatMap(({ explained }) => Array.from(explained)) },
        { name: "Sum so far (%)", values: blocks.flatMap(({ cumulative }) => Array.from(cumulative)) },
      ] }],
      info: { numComponents: cols, explainedX: blocks[0].explained.slice(), cumulativeX: blocks[0].cumulative.slice(), ...(several && { explainedY: blocks[1].explained.slice(), cumulativeY: blocks[1].cumulative.slice() }), ...(reached && { threshold, reachedX: reached.X, ...(several && { reachedY: reached.Y }) }) },
    };
  }

  /**
   * Pearson's r of each column of X (flat by row) with y, over the rows where
   * both have a value: { r, n }. NaN with fewer than three such rows, and where
   * the column or y does not vary (1e-12 of its size counts as nothing).
   */
  function correlationsWith(X, cols, y) {
    const list = () => new Float64Array(cols);
    const [n, meanX, meanY, topX, topY, sxx, syy, sxy] = Array.from({ length: 8 }, list);
    const each = (put) => {
      for (let i = 0; i < y.length; i++) if (Number.isFinite(y[i])) for (let j = 0; j < cols; j++) if (Number.isFinite(X[i * cols + j])) put(j, X[i * cols + j], y[i]);
    };
    each((j, x, v) => {
      n[j]++;
      meanX[j] += x;
      meanY[j] += v;
      topX[j] = Math.max(topX[j], Math.abs(x));
      topY[j] = Math.max(topY[j], Math.abs(v));
    });
    for (let j = 0; j < cols; j++) (meanX[j] /= n[j] || 1), (meanY[j] /= n[j] || 1);
    each((j, x, v) => {
      const [a, b] = [x - meanX[j], v - meanY[j]];
      sxx[j] += a * a;
      syy[j] += b * b;
      sxy[j] += a * b;
    });
    const flat = (sum, top, j) => Math.sqrt(sum[j]) <= 1e-12 * Math.sqrt(n[j]) * top[j];
    return { n, r: list().map((_, j) => (n[j] < 3 || flat(sxx, topX, j) || flat(syy, topY, j) ? NaN : Math.min(1, Math.max(-1, sxy[j] / (Math.sqrt(sxx[j]) * Math.sqrt(syy[j])))))) };
  }

  /**
   * correlation(dataset, { y, exclude, title, subtitle }): the correlation r of
   * each variable with the response over the axis (patworks.plot.correlation).
   * With a fitted pipeline before the dataset, correlation(model, dataset),
   * that of the spectra as they reach its model. `y`: a column of the samples,
   * the name of a response, or a list with one value per sample. Samples
   * without a value are left out; a gap in one variable leaves the sample out
   * of that variable alone.
   */
  async function correlation(first, second, third) {
    const name = "plots.correlation()";
    const isModel = first !== null && typeof first === "object" && !(first instanceof Dataset) && (typeof first.predict === "function" || typeof first.fit === "function");
    const [model, data, options = {}] = isModel ? [first, second, third] : [null, first, second];
    onlyOptions(name, options, ["y", "exclude", "title", "subtitle"]);
    const dataset = datasetOf(name, data);
    const { title, subtitle: said } = headings(name, options, { title: "Correlation with the response" });
    if (model && typeof model.predict !== "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:NotFitted");
    if (model && !Array.isArray(model.steps)) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pipeline, whose steps prepare the spectra, or the dataset alone.`, "patworks:plot:Data");
    const ranges = rangesOf(name, options.exclude);
    const asked = askedFor(name, dataset, options.y ?? "response", "y", "patworks:plot:Response");
    const absent = (value) => value === null || value === undefined;
    if (!asked.values.every((value) => absent(value) || typeof value === "number" || value instanceof Date)) throw refuse("INVALID_OPTION", `y of ${name} are numbers, one per sample${typeof options.y === "string" ? `; ${asked.label || options.y} is text` : ""}.`, "patworks:plot:Response");
    const y = Float64Array.from(asked.values, (value) => (absent(value) ? NaN : Number(value)));
    const used = y.filter(Number.isFinite).length;
    const response = asked.label || "the values given";
    if (used < 3) throw refuse(used ? "TOO_FEW_ROWS" : "MISSING_RESPONSES", `A correlation needs at least three samples with a value of ${response}; ${dataset.name || "the dataset"} has ${used}.`, "patworks:plot:TooFewSamples");
    const X = model ? preparedRows(model, dataset) : dataset.X;
    const variables = variablesOf(name, model, dataset);
    const { r, n } = correlationsWith(X, variables.count, y);
    const best = r.reduce((at, v, j) => (Math.abs(v) > Math.abs(r[at]) || (Number.isNaN(r[at]) && !Number.isNaN(v)) ? j : at), 0);
    const known = Number.isFinite(r[best]);
    const undefinedOnes = r.filter(Number.isNaN).length;
    const partly = n.filter((count) => count < used).length;
    const notes = [];
    if (undefinedOnes) notes.push(`${undefinedOnes === r.length ? "No variable has" : undefinedOnes === 1 ? "1 variable has no" : `${undefinedOnes} variables have no`}${undefinedOnes === r.length ? " a" : ""} correlation: ${undefinedOnes === r.length ? "they do, or the response does," : undefinedOnes === 1 ? "it does" : "they do"} not vary, or fewer than three samples have a value.`);
    if (partly) notes.push(`${partly === 1 ? "1 variable has" : `${partly} variables have`} gaps, and fewer samples than the others; the table has their numbers.`);
    if (variables.numbered && variables.count > NAMED_VARIABLES) notes.push("The variables stand in the order in which they reach the model, not on an axis.");
    const { marks: spans, legend } = shaded(ranges, variables.axis.domain);
    const { x, values } = variables.spaced(r, 1);
    const written = (v) => v.toFixed(3).replace("-", "−");
    const prepared = model ? describeModel({ modelType: "", steps: model.steps }).split("  ·  ").at(-1) : "";
    return {
      figure: FORM,
      kind: "correlation",
      title,
      subtitle: said ?? [response, describeData(dataset), ...(prepared ? [prepared] : []), ...(used < dataset.rows ? [`${used} with a value`] : [])].join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: `Correlation r with ${response}`, domain: [-1.05, 1.05] },
        marks: [...spans, { mark: "rule", axis: "y", at: 0 }, { mark: "lines", x, y: values, count: 1, colour: 1 }, ...(known ? [{ mark: "points", x: [variables.at[best]], y: [r[best]], colour: 1, names: [`Largest: ${variables.names[best]}`], labels: [`${written(r[best])} at ${variables.names[best]}`], rows: [best] }] : [])],
      }],
      legend,
      ...(notes.length && { note: notes.join(" ") }),
      says: `The correlation of ${variables.count} variables with ${response}, ${used} samples${known ? `; the largest is ${written(r[best])} at ${variables.names[best]}` : ""}.`,
      tables: [{ name: "Correlation", columns: [variables.column, { name: "r", values: r }, { name: "N", values: n }] }],
      info: { responseName: response, n: used, maxAbsR: known ? Math.abs(r[best]) : NaN, axisAtMaxAbsR: known ? variables.column.values[best] : null, exclude: ranges },
    };
  }

  /** The names that a script gives the variables, or their own. */
  function variableNames(name, given, { count, names }) {
    if (given === undefined || given === null) return names;
    if (!isList(given) || given.length !== count) throw refuse("SHAPE_MISMATCH", `variableLabels of ${name} needs one label for each variable of the model (${count})${isList(given) ? `, not ${given.length}` : `; got ${shown(given)}`}.`, "patworks:plot:VariableLabels");
    return Array.from(given, String);
  }

  /** A domain with room for what is written beside the marks, the shorter of the two made longer so that a panel of equal axes is neither a slit nor a tower. */
  function evenly(x, y) {
    const [a, b] = [roomy(x, 0.1), roomy(y, 0.1)];
    const [wide, high] = [a, b].map(([low, up]) => up - low);
    const longer = ([low, up], length) => [(low + up - length) / 2, (low + up + length) / 2];
    return [high > 1.2 * wide ? longer(a, high / 1.2) : a, wide > 1.8 * high ? longer(b, wide / 1.8) : b];
  }

  const SCALINGS = { symmetric: 0.5, scores: 1, loadings: 0 };
  /** Variables of a biplot, unless `maxVariables` says otherwise; of more, asked for as "all", a line is drawn in place of arrows. */
  const ARROWS = 30;

  /**
   * biplot(model, dataset, { components, scaling, colorBy, maxVariables,
   * variableLabels, showArrows, title, subtitle }): the samples and the
   * variables on two components of a fitted model in one figure
   * (patworks.plot.biplot; Gabriel 1971). With the scores T = U S and the
   * loadings P of the two, the points are U S^a and the arrows P S^(1 - a), so
   * that their products give T P'; a is 0.5 with scaling "symmetric", 1 with
   * "scores", 0 with "loadings". All arrows are drawn longer or shorter by one
   * factor, which the figure says. Drawn are the `maxVariables` (30) variables
   * with the longest arrows, or "all".
   */
  async function biplot(model, data, options) {
    const name = "plots.biplot()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["components", "scaling", "colorBy", "maxVariables", "variableLabels", "showArrows", "title", "subtitle"]);
    const { components, scaling = "symmetric", colorBy, maxVariables = ARROWS, variableLabels, showArrows = true } = options;
    if (!Object.hasOwn(SCALINGS, scaling)) throw refuse("INVALID_OPTION", `scaling of ${name} must be "symmetric", "scores" or "loadings"; got ${shown(scaling)}.`);
    if (maxVariables !== "all" && !(Number.isInteger(maxVariables) && maxVariables >= 1)) throw refuse("INVALID_OPTION", `maxVariables of ${name} is a whole number from 1, or "all"; got ${shown(maxVariables)}.`, "patworks:plot:MaxVariables");
    if (typeof showArrows !== "boolean") throw refuse("INVALID_OPTION", `showArrows of ${name} must be true or false; got ${shown(showArrows)}.`);
    const dataset = data === undefined || data === null ? null : datasetOf(name, data);
    const { title, subtitle: said } = headings(name, options, { title: "Biplot" });
    const latent = await latentOf(name, model, { what: "loadings", id: "patworks:plot:NoLoadings" });
    const { unit, cols, calibration, loadings: P } = latent;
    if (!P || !calibration) throw refuse("UNSUPPORTED_MODEL", `${name} needs loadings and the scores of the calibration, as pls(), pcr(), plsda() and pw.pca() have them; ${model.modelType} has not both.`, P ? "patworks:plot:NoScores" : "patworks:plot:NoLoadings");
    const pair = pairOf(name, components, cols);
    const notes = [];
    let [T, ids] = [calibration, latent.ids.slice()];
    if (dataset) {
      if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one sample; this dataset has none.`, "patworks:plot:Data");
      const found = await latent.of(dataset);
      [T, ids] = [found.scores, dataset.ids];
      notes.push(...(found.warnings ?? []));
    } else if (typeof colorBy === "string") throw refuse("INVALID_OPTION", `colorBy: ${shown(colorBy)} of ${name} is a column of the samples: give them as the second argument, biplot(fitted, cal, { colorBy }).`, "patworks:plot:ColorBy");
    const rows = ids.length;
    const variables = variablesOf(name, model, dataset);
    const labels = variableNames(name, variableLabels, variables);
    const colour = colouring(name, dataset ?? { rows }, colorBy);

    const alpha = SCALINGS[scaling];
    const singularValues = pair.map((c) => {
      let sum = 0;
      for (let i = c - 1; i < calibration.length; i += cols) sum += calibration[i] ** 2;
      return Math.sqrt(sum) || 1; // (a component of nothing stays as it is)
    });
    const taken = (matrix, count, power) => pair.map((c, k) => Float64Array.from({ length: count }, (_, i) => matrix[i * cols + c - 1] * singularValues[k] ** power));
    const [x, y] = taken(T, rows, alpha - 1);
    const [u, v] = taken(P, variables.count, 1 - alpha);
    const lengths = u.map((a, j) => Math.hypot(a, v[j]));
    const every = maxVariables === "all";
    const selected = every ? Array.from(lengths, (_, j) => j) : Array.from(lengths, (_, j) => j).sort((a, b) => lengths[b] - lengths[a] || a - b).slice(0, maxVariables).sort((a, b) => a - b);
    const asLine = every && variables.count > ARROWS;
    const arrows = showArrows && !asLine;
    const farthest = x.reduce((most, a, i) => Math.max(most, Math.hypot(a, y[i])), 0);
    const longest = selected.reduce((most, j) => Math.max(most, lengths[j]), 0);
    const factor = farthest > 0 && longest > 0 && Number.isFinite(farthest / longest) ? (0.8 * farthest) / longest : 1;
    const [endX, endY] = [u, v].map((list) => Float64Array.from(selected, (j) => factor * list[j]));

    const styles = stylesOf(colour.groups);
    const all = ids.map((_, i) => i);
    const rowsOf = new Map(colour.groups.map((group) => [group, []]));
    if (colour.kind === "categorical") colour.values.forEach((group, i) => rowsOf.get(group).push(i));
    const chosen = spread(colour.kind === "categorical" ? [...rowsOf.values()] : [all], POINTS.most);
    const pick = (list) => (chosen.length === rows ? list : Float64Array.from(chosen, (i) => list[i]));
    const { fields, scale, legend } = pointColours(colour, styles, chosen);
    const what = { names: selected.map((j) => labels[j]), rows: selected, table: 1, colour: "muted" };
    const beside = { labels: selected.map((j) => labels[j]) };
    const marks = [
      { mark: "rule", axis: "x", at: 0 }, { mark: "rule", axis: "y", at: 0 },
      asLine ? { mark: "lines", x: endX, y: endY, count: 1, colour: "muted", thin: true, quiet: true } : null,
      asLine ? { mark: "points", x: endX, y: endY, shape: "circle", thin: true, ...what } : arrows ? { mark: "arrows", x: endX, y: endY, ...what, ...beside } : { mark: "points", x: endX, y: endY, shape: "diamond", ...what, ...beside },
      { mark: "points", x: pick(x), y: pick(y), names: chosen.map((i) => ids[i]), rows: chosen, ...fields },
    ].filter(Boolean);
    if (chosen.length < rows) notes.push(`${chosen.length} of ${rows} samples are drawn, evenly spread; the table has all.`);
    if (selected.length < variables.count) notes.push(`Of ${variables.count} variables the ${selected.length === 1 ? "one that reaches" : `${selected.length} that reach`} farthest ${selected.length === 1 ? "is" : "are"} drawn; the table has all.`);
    if (asLine) notes.push(`More than ${ARROWS} variables are one line, from the first to the last.`);
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    const [acrossDomain, upDomain] = evenly(rangeOf(x, endX, [0]), rangeOf(y, endY, [0]));
    const axes = pair.map((c) => componentName(latent, c));
    const longestOne = selected.reduce((best, j) => (lengths[j] > lengths[best] ? j : best), selected[0]);
    const times = numberText(factor);
    return {
      figure: FORM,
      kind: "biplot",
      title,
      subtitle: said ?? [latent.text, dataset ? describeData(dataset) : `calibration, n = ${rows}`, scaling].join("  ·  "),
      panels: [{
        height: 480,
        aspect: "equal",
        x: { label: axes[0], domain: acrossDomain },
        y: { label: axes[1], domain: upDomain },
        ...(scale && { scale }),
        marks,
      }],
      legend: [...(legend.length ? legend : colour.kind === "continuous" ? [] : [{ label: "Samples", colour: 1, shape: "circle" }]), { label: `Variables × ${times}`, colour: "muted", shape: arrows ? "line" : asLine ? "circle" : "diamond" }],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${rows} ${rows === 1 ? "sample" : "samples"} and ${selected.length} of ${variables.count} variables on ${axes.join(" and ")}${colouredBy(colour)}; the longest arrow is that of ${labels[longestOne]}.`,
      tables: [
        { name: "Samples", columns: [{ name: "Sample", values: ids }, ...pair.map((c, k) => ({ name: `${unit}${c}`, values: [x, y][k] })), ...colourColumns(colour), ...(chosen.length < rows ? [{ name: "Drawn", values: ((some) => all.map((i) => some.has(i)))(new Set(chosen)), quiet: true }] : [])] },
        { name: "Variables", columns: [{ name: "Variable", values: labels }, ...pair.map((c, k) => ({ name: `${unit}${c}`, values: [u, v][k] })), { name: "Length", values: lengths }, { name: "Drawn", values: ((some) => labels.map((_, j) => some.has(j)))(new Set(selected)), quiet: true }] },
      ],
      info: { components: pair, scaling, alpha, explainedVariance: pair.map((c) => 100 * (latent.explainedX?.[c - 1] ?? NaN)), singularValues, selected: selected.slice(), loadingDisplayFactor: factor, arrows, colorKind: colour.kind },
    };
  }

  /** Variables whose names correlationLoadings() writes by itself. */
  const OUTER = { share: 0.5, named: 20 };

  /**
   * correlationLoadings(model, dataset, { components, colorBy, highlight,
   * variableLabels, showResponses, title, subtitle }): the correlation of each
   * variable with the scores of two components (patworks.plot.correlationLoadings;
   * Martens and Martens 2001). r1² + r2² is the share of a variable that the
   * two explain: all of it on the outer circle, half on the inner one. The
   * dataset is the one the model was fitted on, or one like it. `highlight`:
   * whose names are written, "outer" (those beyond the inner circle, at most
   * 20), "all", "none", or a list of labels or places on the axis.
   */
  async function correlationLoadings(model, data, options = {}) {
    const name = "plots.correlationLoadings()";
    onlyOptions(name, options, ["components", "colorBy", "highlight", "variableLabels", "showResponses", "title", "subtitle"]);
    const { components, colorBy = "explained", highlight = "outer", variableLabels, showResponses = true } = options;
    if (!["explained", "none"].includes(colorBy)) throw refuse("INVALID_OPTION", `colorBy of ${name} must be "explained" or "none"; got ${shown(colorBy)}.`);
    if (typeof showResponses !== "boolean") throw refuse("INVALID_OPTION", `showResponses of ${name} must be true or false; got ${shown(showResponses)}.`);
    const dataset = datasetOf(name, data);
    const { title, subtitle: said } = headings(name, options, { title: "Correlation loadings" });
    const latent = await latentOf(name, model, { what: "loadings", id: "patworks:plot:NoLoadings" });
    if (!latent.loadings) throw refuse("UNSUPPORTED_MODEL", `${name} is for pls(), pcr(), plsda() and pw.pca(); ${model.modelType} has no loadings.`, "patworks:plot:NoLoadings");
    const { unit, cols } = latent;
    const pair = pairOf(name, components, cols);
    if (dataset.rows < 3) throw refuse("TOO_FEW_ROWS", `${name} needs at least three samples; this dataset has ${dataset.rows}.`, "patworks:plot:TooFewSamples");
    const variables = variablesOf(name, model, dataset);
    const { count } = variables;
    const labels = variableNames(name, variableLabels, variables);
    const { scores: T, warnings = [] } = await latent.of(dataset);
    const X = Array.isArray(model.steps) ? preparedRows(model, dataset) : dataset.X;
    const scoresOf = pair.map((c) => Float64Array.from({ length: dataset.rows }, (_, i) => T[i * cols + c - 1]));
    // (A variable with a gap has no correlation, as in PATworks: the scores come from filled spectra.)
    const [x, y] = scoresOf.map((t) => { const { r, n } = correlationsWith(X, count, t); return r.map((value, j) => (n[j] < dataset.rows ? NaN : value)); });
    const explained = x.map((r, j) => r * r + y[j] ** 2);
    const beyond = Array.from(explained, (_, j) => j).filter((j) => explained[j] >= OUTER.share);

    let named;
    if (highlight === "outer") named = beyond.slice().sort((a, b) => explained[b] - explained[a] || a - b).slice(0, OUTER.named);
    else if (highlight === "all") named = labels.map((_, j) => j);
    else if (highlight === "none") named = [];
    else {
      const asked = isList(highlight) ? Array.from(highlight) : typeof highlight === "string" || typeof highlight === "number" ? [highlight] : null;
      if (!asked?.every((one) => typeof one === "string" || Number.isFinite(one))) throw refuse("INVALID_OPTION", `highlight of ${name} is "outer", "all", "none", or a list of labels or places on the axis; got ${shown(highlight)}.`, "patworks:plot:Highlight");
      const place = new Map(labels.map((label, j) => [label, j]));
      const lacking = asked.filter((one) => !place.has(typeof one === "number" ? String(rounded(one, 6)) : one));
      if (lacking.length) throw refuse("INVALID_OPTION", `highlight of ${name}: no variable is called ${someOf(lacking.map(String))} (${someOf(labels, 4)}).`, "patworks:plot:Highlight");
      named = asked.map((one) => place.get(typeof one === "number" ? String(rounded(one, 6)) : one));
    }
    const written = new Set(named.filter((j) => Number.isFinite(explained[j])));

    // The responses: the reference values of a pls(), or whether a sample is of each class of a plsda().
    let responses = [];
    if (showResponses && model.modelType === "pls1") responses = dataset.responseNames.map((response, k) => { const one = dataset.responseNames.length > 1 ? dataset.response(k) : dataset; return { name: response || "response", y: one.y }; });
    else if (showResponses && model.modelType === "plsda" && dataset.classes) responses = model.classes.map((label) => ({ name: `Class ${label}`, y: Float64Array.from(dataset.classes, (own) => Number(String(own) === String(label))) }));
    responses = responses.map(({ name: response, y: values }) => ({ name: response, r: scoresOf.map((t) => correlationsWith(t, 1, values).r[0]) })).filter(({ r }) => r.every(Number.isFinite));

    const turn = Array.from({ length: 361 }, (_, k) => (Math.PI * k) / 180);
    const circle = (radius, more) => ({ mark: "lines", x: Float64Array.from(turn, (t) => radius * Math.cos(t)), y: Float64Array.from(turn, (t) => radius * Math.sin(t)), count: 1, colour: "reference", thin: true, quiet: true, ...more });
    const inner = Math.sqrt(OUTER.share);
    const lacking = explained.filter(Number.isNaN).length;
    const notes = [...warnings];
    if (lacking) notes.push(`${lacking === 1 ? "1 variable does" : `${lacking} variables do`} not vary or ${lacking === 1 ? "has" : "have"} gaps: no correlation, and not drawn.`);
    if (highlight === "outer" && beyond.length > OUTER.named) notes.push(`The names of the ${OUTER.named} best explained of the ${beyond.length} variables beyond the inner circle are written, as far as there is room.`);
    const axes = pair.map((c) => componentName(latent, c));
    const best = explained.reduce((at, value, j) => (value > explained[at] || Number.isNaN(explained[at]) ? j : at), 0);
    return {
      figure: FORM,
      kind: "correlationLoadings",
      title,
      subtitle: said ?? [latent.text, describeData(dataset), `${beyond.length} of ${count} variables beyond 50 %`].join("  ·  "),
      panels: [{
        height: 480,
        aspect: "equal",
        x: { label: `Correlation with ${axes[0]}`, domain: [-1.05, 1.05] },
        y: { label: `Correlation with ${axes[1]}`, domain: [-1.05, 1.05] },
        ...(colorBy === "explained" && { scale: { map: "sequential", domain: [0, 1], label: "Explained share r1² + r2²" } }),
        marks: [
          { mark: "rule", axis: "x", at: 0 }, { mark: "rule", axis: "y", at: 0 },
          circle(1), circle(inner, { dash: true }),
          { mark: "points", x, y, names: labels, rows: labels.map((_, j) => j), ...(count > 100 && { thin: true }), ...(colorBy === "explained" ? { values: explained } : { colour: 1 }), ...(written.size && { labels: labels.map((label, j) => (written.has(j) ? label : "")) }) },
          ...(responses.length ? [{ mark: "points", x: responses.map(({ r }) => r[0]), y: responses.map(({ r }) => r[1]), colour: 2, shape: "diamond", names: responses.map((one) => one.name), labels: responses.map((one) => one.name), table: 1, rows: responses.map((_, k) => k) }] : []),
        ],
      }],
      legend: [...(colorBy === "none" ? [{ label: "Variables", colour: 1, shape: "circle" }] : []), ...(responses.length ? [{ label: model.modelType === "plsda" ? "Classes" : responses.length > 1 ? "Responses" : "Response", colour: 2, shape: "diamond" }] : []), { label: "100 % explained", colour: "reference", shape: "line" }, { label: "50 % explained", colour: "reference", shape: "dash" }],
      ...(notes.length && { note: notes.join(" ") }),
      says: `The correlation of ${count} variables with ${axes.join(" and ")}; the two explain more than half of ${beyond.length}${Number.isFinite(explained[best]) ? `, most of ${labels[best]} (${(100 * explained[best]).toFixed(1)} %)` : ""}.`,
      tables: [
        { name: "Variables", columns: [{ name: "Variable", values: labels }, ...pair.map((c, k) => ({ name: `r with ${unit}${c}`, values: [x, y][k] })), { name: "Explained share", values: explained }, { name: "Highlighted", values: labels.map((_, j) => written.has(j)), quiet: true }] },
        ...(responses.length ? [{ name: "Responses", columns: [{ name: "Response", values: responses.map((one) => one.name) }, ...pair.map((c, k) => ({ name: `r with ${unit}${c}`, values: responses.map(({ r }) => r[k]) }))] }] : []),
      ],
      info: { components: pair, innerRadius: inner, outerRadius: 1, numOuter: beyond.length, responseNames: responses.map((one) => one.name), responseCorrelations: responses.map(({ r }) => r.slice()), n: dataset.rows },
    };
  }

  // ----------------------------------------------------- what the model uses

  /** Refuse what is no fitted model: a promise of one, a template that was not fitted, or nothing. */
  function fittedOne(name, model, id) {
    if (typeof model?.then === "function") throw refuse("INVALID_OPTION", `The model given to ${name} is a promise: write await before the call that makes it.`, id);
    if (typeof model?.fit === "function" && !model.rotation) throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, id);
    if (model === null || typeof model !== "object" || model instanceof Dataset) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted model first; got ${model instanceof Dataset ? "a dataset" : shown(model)}.`, id);
  }
  /** What a fitted model is, in a line: its kind, its number of components and the steps before it. */
  function modelText(model) {
    const { components, details, modelType } = model.base ?? model;
    return describeModel({ modelType, steps: (model.base ?? model).steps }, components ?? details?.numComponentsFitted, modelType === "pcr" ? "PC" : "LV") + (model.base ? "  ·  rotated" : "");
  }
  const hasSteps = (model) => (model.base ?? model).steps?.length > 1;
  /** Data and options of a call that may leave the data out: f(model, { ... }). */
  const dataFirst = (data, options) => (options === undefined && isPlain(data) ? [undefined, data] : [data, options ?? {}]);
  const optionalData = (name, data) => (data === undefined || data === null ? null : datasetOf(name, data));
  const NUMBERED = "The variables stand in the order in which they reach the model, not on an axis.";
  const isNumbered = ({ numbered, count }) => numbered && count > NAMED_VARIABLES;
  /** The place of the highest value of a list, the first of equal ones; NaN is none. */
  const highest = (list) => list.reduce((best, v, j) => (v > list[best] || (Number.isNaN(list[best]) && !Number.isNaN(v)) ? j : best), 0);
  /** Lists of numbers one after the other. */
  function joined(...lists) {
    const all = new Float64Array(lists.reduce((sum, list) => sum + list.length, 0));
    let at = 0;
    for (const list of lists) all.set(list, at), (at += list.length);
    return all;
  }
  const counted = (count, one) => `${count} ${one}${count === 1 ? "" : "s"}`;

  /** Which of the responses of a model is asked for by its name: its place among them. */
  function responseOf(name, model, asked, what) {
    const names = (model.responseNames ?? [model.responseName ?? ""]).map((one) => one ?? "");
    const said = names.map((one) => JSON.stringify(one)).join(", ");
    if (asked === undefined || asked === null) {
      if (names.length > 1) throw refuse("SEVERAL_RESPONSES", `${name} draws ${what} of one response, and this model has ${names.length} (${said}): say which, as in { response: ${JSON.stringify(names[0])} }.`, "patworks:plot:Response");
      return { at: 0, label: names[0] };
    }
    const at = typeof asked === "string" ? names.findIndex((one) => one.trim().toLowerCase() === asked.trim().toLowerCase()) : -1;
    if (at < 0) throw refuse("INVALID_OPTION", `response of ${name} is the name of a response of the model (${names.some(Boolean) ? said : "its one response has no name: leave response out"}); got ${shown(asked)}.`, "patworks:plot:Response");
    return { at, label: names[at] };
  }

  /**
   * coefficients(model, dataset, { response, exclude, title, subtitle }): the
   * regression vector of a fitted model over the axis (patworks.plot.coefficients),
   * of every regression that has one: pls(), pcr(), mlr(), robustPls(),
   * huberPls(), predictorEnvelope(), and svr() and lssvm() with a linear
   * kernel. The coefficients apply to the spectra after the steps before the
   * model. `response`: of a model of several, the name of the one that is
   * drawn. The dataset gives the axis its name; without it,
   * coefficients(model, { ... }).
   */
  async function coefficients(model, data, given) {
    const name = "plots.coefficients()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["response", "exclude", "title", "subtitle"]);
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Regression vector" });
    const ranges = rangesOf(name, options.exclude);
    fittedOne(name, model, "patworks:plot:NoCoefficients");
    const B = model.coef ?? model.details?.coef;
    if (!isList(B) || !B.length || !isList(model.axis)) throw refuse("UNSUPPORTED_MODEL", `${name} needs a regression with one coefficient for each variable, as pls(), pcr(), mlr(), robustPls(), huberPls(), predictorEnvelope(), and svr() and lssvm() with kernel: "linear"; ${model.modelType ?? "this model"} has none.`, "patworks:plot:NoCoefficients");
    const { at, label: response } = responseOf(name, model, options.response, "the coefficients");
    const variables = variablesOf(name, model, dataset);
    const b = Float64Array.from({ length: variables.count }, (_, j) => B[at * variables.count + j]);
    const constant = model.intercept ?? model.details?.intercept;
    // (That of a predictorEnvelope() is the prediction at the mean spectrum; here it is the one that these coefficients ask for: spectrum times b, plus it.)
    const { center } = model.modelType === "PredictorEnvelope" ? model.details : {};
    const intercept = (isList(constant) ? constant[at] : constant ?? NaN) - (center ? b.reduce((sum, v, j) => sum + v * center[j], 0) : 0);
    const preprocessed = hasSteps(model);
    const { marks: spans, legend } = shaded(ranges, variables.axis.domain);
    const { x, values: y } = variables.spaced(b, 1);
    const top = highest(b.map(Math.abs));
    return {
      figure: FORM,
      kind: "coefficients",
      title: heading.title,
      subtitle: heading.subtitle ?? [...(response ? [response] : []), modelText(model), ...(preprocessed ? ["applies after preprocessing"] : []), ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: `Coefficient${preprocessed ? PREPROCESSED : ""}`, domain: roomy(rangeOf(b, [0])) },
        marks: [...spans, { mark: "rule", axis: "y", at: 0 }, { mark: "lines", x, y, count: 1, colour: 1 }],
      }],
      legend,
      ...(isNumbered(variables) && { note: NUMBERED }),
      says: `The regression coefficients${response ? ` for ${response}` : ""} of ${counted(variables.count, "variable")}; the largest is ${rounded(b[top], 3)} at ${variables.names[top]}.`,
      tables: [{ name: "Coefficients", columns: [variables.column, { name: "Coefficient", values: b }] }],
      info: { response, intercept, preprocessed, exclude: ranges },
    };
  }

  /**
   * importance(model, dataset, { method, threshold, exclude, title, subtitle }):
   * how much a fitted pls() relies on each variable, over the axis
   * (patworks.plot.importance). `method: "vip"`, its VIP (model.vip()), with a
   * dashed line at 1, the average; or "sr", the selectivity ratio
   * (model.selectivityRatio()), without a line: of the samples in the dataset,
   * without one of those the model was fitted on. `threshold`: another line,
   * and how many variables are above it; null for none.
   */
  async function importance(model, data, given) {
    const name = "plots.importance()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["method", "threshold", "exclude", "title", "subtitle"]);
    const { method = "vip", threshold = method === "vip" ? 1 : null } = options;
    if (!["vip", "sr"].includes(method)) throw refuse("INVALID_OPTION", `method of ${name} must be "vip" or "sr" (the selectivity ratio); got ${shown(method)}.`);
    if (threshold !== null && !Number.isFinite(threshold)) throw refuse("INVALID_OPTION", `threshold of ${name} is a number, or null for no line; got ${shown(threshold)}.`);
    const dataset = optionalData(name, rows);
    const vip = method === "vip";
    const heading = headings(name, options, { title: vip ? "Variable importance (VIP)" : "Selectivity ratio" });
    const ranges = rangesOf(name, options.exclude);
    const id = "patworks:plot:NotFitted";
    fittedOne(name, model, id);
    const how = vip ? "vip" : "selectivityRatio";
    if (typeof model[how] !== "function") throw refuse("UNSUPPORTED_MODEL", `${name} is for pls(); ${model.modelType ?? "this model"} has no ${vip ? "VIP" : "selectivity ratio"}.`, id);
    const variables = variablesOf(name, model, dataset);
    let { scores: values } = await model[how]();
    const notes = [];
    if (!vip && dataset) {
      const X = preparedRows(model, dataset);
      const out = engineCall("SELECTION_FAILED", () => model.model.selectivityRatio(X, dataset.rows, 1, true));
      values = Float64Array.from(out.scores);
      out.free();
      const { ids } = model.calibration;
      if (ids.length !== dataset.rows || ids.some((own, i) => own !== dataset.ids[i])) notes.push(`The ratio is that of the ${counted(dataset.rows, "sample")} given, not of the ${ids.length} the model was fitted on.`);
    }
    const what = vip ? "VIP" : "Selectivity ratio";
    const lacking = values.reduce((sum, v) => sum + !Number.isFinite(v), 0);
    if (lacking) notes.push(`${counted(lacking, "variable")} ${lacking === 1 ? "has" : "have"} no finite value, and ${lacking === 1 ? "is" : "are"} not drawn.`);
    if (isNumbered(variables)) notes.push(NUMBERED);
    const above = Array.from(values, (v) => threshold !== null && v > threshold);
    const numAbove = above.filter(Boolean).length;
    const [least, most] = rangeOf(values.map((v) => (Number.isFinite(v) ? v : 0)), [0, Number.EPSILON, threshold ?? 0]);
    const { marks: spans, legend: excluded } = shaded(ranges, variables.axis.domain);
    const { x, values: y } = variables.spaced(values, 1);
    const top = highest(values);
    return {
      figure: FORM,
      kind: "importance",
      title: heading.title,
      subtitle: heading.subtitle ?? [modelText(model), ...(dataset ? [describeData(dataset)] : []), ...(threshold === null ? [] : [`${numAbove} of ${values.length} above ${numberText(threshold)}`])].join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: `${what}${hasSteps(model) ? PREPROCESSED : ""}`, domain: [1.08 * least, 1.08 * most] },
        marks: [...spans, { mark: "lines", x, y, count: 1, colour: 1 }, ...(threshold === null ? [] : [{ mark: "rule", axis: "y", at: threshold, colour: "limit", dash: true }])],
      }],
      legend: [...(threshold === null ? [] : [{ label: what, colour: 1, shape: "line" }, { label: `Threshold ${numberText(threshold)}`, colour: "limit", shape: "dash" }]), ...excluded],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${vip ? "The VIP" : "The selectivity ratio"} of ${counted(values.length, "variable")}; the largest is ${rounded(values[top], 3)} at ${variables.names[top]}${threshold === null ? "" : `, and ${numAbove} are above ${numberText(threshold)}`}.`,
      tables: [{ name: what, columns: [variables.column, { name: what, values }, ...(threshold === null ? [] : [{ name: "Above", values: above }])] }],
      info: { method, threshold, numAbove, preprocessed: hasSteps(model), exclude: ranges },
    };
  }

  /** The place of the one sample that `row` names: text is its id; a number its place, counted from 1, unless it is the id of another one. */
  function sampleOf(name, { ids, rows }, row) {
    const no = (text) => refuse("INVALID_OPTION", text, "patworks:plot:Sample");
    if (typeof row === "string") {
      const hits = ids.flatMap((id, i) => (id === row ? [i] : []));
      if (hits.length > 1) throw no(`row of ${name}: ${shown(row)} is the name of ${hits.length} samples, those at ${someOf(hits.map((i) => i + 1))}: give the number of one.`);
      if (!hits.length) throw no(`row of ${name}: no sample is called ${shown(row)} (${someOf(ids, 4)}).`);
      return hits[0];
    }
    if (typeof row !== "number") throw no(`${name} draws one sample: give row, its name as in { row: ${JSON.stringify(ids[0] ?? "S1")} }, or its number, counted from 1${row === undefined ? "" : `; got ${shown(row)}`}.`);
    const isPlace = Number.isInteger(row) && row >= 1 && row <= rows;
    const hits = ids.flatMap((id, i) => (id.trim() !== "" && Number(id) === row ? [i] : []));
    if (hits.length === 1 && isPlace && hits[0] !== row - 1) throw refuse("INVALID_OPTION", `row of ${name}: ${row} is the name of the sample at ${hits[0] + 1}, and also the number of ${JSON.stringify(ids[row - 1])}: give the name as text, { row: ${JSON.stringify(ids[hits[0]])} } or { row: ${JSON.stringify(ids[row - 1])} }.`, "patworks:plot:AmbiguousSample");
    if (hits.length > 1) throw no(`row of ${name}: ${row} is the name of ${hits.length} samples, those at ${someOf(hits.map((i) => i + 1))}.`);
    if (hits.length) return hits[0];
    if (!isPlace) throw no(`row of ${name}: ${row} is neither the name of a sample nor a number from 1 to ${rows}.`);
    return row - 1;
  }

  /**
   * contributions(model, dataset, { row, statistic, calibration, exclude, title,
   * subtitle }): what each variable adds to the Q residual of one sample, or to
   * its T2, beside what it adds on average (patworks.plot.contributions; the
   * numbers of model.modelContributions()). `row`: the name of the sample, or
   * its number, counted from 1. The average is that of the dataset
   * `calibration`, without it of the calibration samples among the data, and
   * without those of all of them. The numbers are those of the spectra as they
   * reach the model.
   */
  async function contributions(model, data, options = {}) {
    const name = "plots.contributions()";
    onlyOptions(name, options, ["row", "statistic", "calibration", "exclude", "title", "subtitle"]);
    const { row, statistic = "q", calibration, exclude } = options;
    if (!["q", "t2"].includes(statistic)) throw refuse("INVALID_OPTION", `statistic of ${name} must be "q" or "t2"; got ${shown(statistic)}.`);
    const dataset = datasetOf(name, data);
    const ofQ = statistic === "q";
    const symbol = ofQ ? "Q" : "T²";
    const heading = headings(name, options, { title: `${symbol} contributions` });
    const ranges = rangesOf(name, exclude);
    const at = sampleOf(name, dataset, row);
    const sample = dataset.ids[at];
    const given = calibration === undefined || calibration === null ? null : datasetOf(name, calibration);
    const own = dataset.roles.flatMap((role, i) => (role.toLowerCase() === "calibration" ? [i] : []));
    const reference = given ?? (own.length ? dataset.take(own) : dataset);
    if (!reference.rows) throw refuse("EMPTY", `calibration of ${name} has no sample.`, "patworks:plot:Data");
    const average = `Mean of ${given ? `the ${counted(reference.rows, "sample")} given for it` : own.length ? `the calibration (n = ${reference.rows})` : `all ${counted(reference.rows, "sample")}`}`;

    const id = "patworks:plot:UnsupportedModel";
    fittedOne(name, model, id);
    if (typeof model.modelContributions !== "function" || model.modelType === "simca") throw refuse("UNSUPPORTED_MODEL", `${name} is for pls(), pcr(), pw.pca() and what rotatedPca(), sparsePca() and rotatedPredictor() give; ${model.modelType ?? "this model"} ${model.modelType === "simca" ? "has a PCA for each class: model.modelContributions(data, { class }) has the numbers of one" : "is none of them"}.`, id);
    const one = await model.modelContributions(dataset.take([at]));
    if (!ofQ && !one.definedT2) throw refuse("UNSUPPORTED_MODEL", "T² contributions are undefined for this model: the scores of one of its components do not vary.", "patworks:plot:UndefinedT2");
    const all = await model.modelContributions(reference);
    const { text } = await latentOf(name, model, { turned: true, what: "contributions", id });
    const [amplitude, contribution, several, total, totals] = ofQ ? [one.qAmplitude[0], one.qContributions[0], all.qContributions, one.qResiduals[0], all.qResiduals] : [one.t2Amplitude[0], one.t2Contributions[0], all.t2Contributions, one.hotellingT2[0], all.hotellingT2];
    const values = Float64Array.from(contribution);
    const mean = new Float64Array(values.length);
    for (const each of several) for (let j = 0; j < mean.length; j++) mean[j] += each[j] / several.length;
    const averageTotal = totals.reduce((sum, v) => sum + v, 0) / totals.length;

    const variables = variablesOf(name, model, dataset);
    const top = Array.from(values.keys()).sort((a, b) => values[b] - values[a] || a - b).slice(0, 5);
    const places = top.map((j) => variables.column.values[j]);
    const { marks: spans, legend: excluded } = shaded(ranges, variables.axis.domain);
    const { x, values: y } = variables.spaced(joined(mean, values), 2);
    return {
      figure: FORM,
      kind: "contributions",
      title: heading.title,
      subtitle: heading.subtitle ?? [`Sample ${sample}`, text, describeData(dataset)].join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: `${symbol} contribution`, domain: roomy(rangeOf(values, mean, [0])) },
        marks: [...spans, { mark: "lines", x, y, count: 2, colour: ["reference", 1], names: [average, `Sample ${sample}`], table: 1 }, { mark: "points", x: [variables.at[top[0]]], y: [values[top[0]]], colour: 1, names: [`Largest: ${variables.names[top[0]]}`], labels: [variables.names[top[0]]], rows: [top[0]] }],
      }],
      legend: [{ label: `Sample ${sample}`, colour: 1, shape: "line" }, { label: average, colour: "reference", shape: "line" }, ...excluded],
      card: [`${symbol} ${numberText(total)}  ·  on average ${numberText(averageTotal)}`],
      ...(isNumbered(variables) && { note: NUMBERED }),
      says: `What each of ${counted(values.length, "variable")} adds to the ${symbol} of sample ${sample}, ${numberText(total)} in all, where it is ${numberText(averageTotal)} on average; most at ${someOf(top.map((j) => variables.names[j]))}.`,
      tables: [{ name: `${symbol} contributions`, columns: [variables.column, { name: "Contribution", values }, { name: "Amplitude", values: Float64Array.from(amplitude) }, { name: average, values: mean }] }, { name: "Totals", columns: [{ name: "Of", values: [average, `Sample ${sample}`] }, { name: symbol, values: [averageTotal, total] }] }],
      info: { sample, row: at + 1, statistic, total, averageTotal, top5: places, average, exclude: ranges },
    };
  }

  /**
   * The variables of a result that names them itself, for variablesOf():
   * `axis`, a value for each column, or `kept`, the columns that are in it,
   * with their places `at`, or `features`, the names of computed ones. The
   * dataset is the one the result was made from: of the same axis there.
   */
  function variablesOfResult(name, { axis, kept, at, features, label }, dataset) {
    let full = axis;
    if (kept) {
      // (Without the dataset the places of the columns that were left out lie evenly between their neighbours.)
      const places = Array(kept.reduce((most, j) => Math.max(most, j), 0) + 1).fill(NaN);
      kept.forEach((j, k) => {
        const [before, way] = k ? [kept[k - 1], Math.sign(j - kept[k - 1])] : [j, 1];
        for (let i = before + way; k && i !== j; i += way) places[i] = at[k - 1] + ((at[k] - at[k - 1]) * (i - before)) / (j - before);
        places[j] = at[k];
      });
      full = places;
    }
    const lacks = dataset && (axis ? !sameAxis(dataset.axis, axis) : kept?.some((j, k) => dataset.axis[j] !== at[k]));
    if (lacks) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} is not the one this result was made from: it has ${counted(dataset.cols, "variable")}${dataset.cols === (axis ?? kept).length ? ", at other places of the axis" : `, and the result is of ${(axis ?? kept).length}`}.`, "patworks:plot:Axis");
    const model = { axis: dataset && !features ? dataset.axis : full, ...(features ? { keptColumns: null, outputAxis: null, features: features.map((one) => ({ name: one })) } : kept ? { keptColumns: kept } : {}) };
    const variables = variablesOf(name, model, features ? null : dataset);
    if (!dataset && !variables.numbered) variables.axis.label = variables.column.name = label;
    return variables;
  }

  /** Variables of which stability() draws bars; of more an area. */
  const BARS = 150;

  /**
   * stability(result, dataset, { threshold, meanSpectrum, title, subtitle }):
   * in how large a share of the resamples a selection chose each variable
   * (patworks.plot.stability): a result of pw.selectionStability(), or a list
   * of such shares, 0 to 1. `threshold`: a line, and which variables reach it;
   * that of the result unless it says otherwise, null for none. The dataset,
   * the one the selection ran on, names the axis, and its mean spectrum stands
   * behind, scaled from 0 to 1, unless `meanSpectrum` is false.
   */
  function stability(result, data, given) {
    const name = "plots.stability()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["threshold", "meanSpectrum", "title", "subtitle"]);
    const id = "patworks:plot:StabilityResult";
    if (typeof result?.then === "function") throw refuse("INVALID_OPTION", `The result given to ${name} is a promise: write await before the call that makes it.`, id);
    const ofRun = !isList(result);
    const frequency = ofRun ? result?.selectionFrequency : result;
    if (!isList(frequency) || !frequency.length || !Array.prototype.every.call(frequency, (v) => typeof v === "number")) throw refuse("INVALID_OPTION", `${name} takes the result of pw.selectionStability(), or a list with the share of the resamples that chose each variable; got ${result === null || typeof result !== "object" ? shown(result) : isList(result) ? "a list that is not of numbers" : "an object that is none"}.`, id);
    if (!Array.prototype.every.call(frequency, (v) => v >= 0 && v <= 1)) throw refuse("INVALID_OPTION", `The shares given to ${name} are not all from 0 to 1.`, id);
    const { threshold = (ofRun ? result.threshold : null) ?? null, meanSpectrum = true } = options;
    if (threshold !== null && !(typeof threshold === "number" && threshold >= 0 && threshold <= 1)) throw refuse("INVALID_OPTION", `threshold of ${name} is a share of the resamples, from 0 to 1, or null for no line; got ${shown(threshold)}.`);
    if (typeof meanSpectrum !== "boolean") throw refuse("INVALID_OPTION", `meanSpectrum of ${name} must be true or false; got ${shown(meanSpectrum)}.`);
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Selection frequency" });
    const values = Float64Array.from(frequency);
    const p = values.length;
    if (dataset && dataset.cols !== p) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} has ${dataset.cols} variables, and the result is of ${p}.`, "patworks:plot:Axis");
    const own = ofRun ? result.axis ?? result.xAxis : null;
    const variables = variablesOfResult(name, { axis: own?.length === p ? own : dataset?.axis ?? values.map((_, j) => j + 1), label: "Variable" }, dataset);
    const stable = Array.from(values, (v) => threshold !== null && v >= threshold);
    const numStable = stable.filter(Boolean).length;

    // The mean spectrum, of the values that are there, from its lowest (0) to its highest (1).
    let spectrum = null;
    if (dataset && meanSpectrum) {
      const mean = values.map((_, j) => {
        let [sum, n] = [0, 0];
        for (let i = 0; i < dataset.rows; i++) if (Number.isFinite(dataset.X[i * p + j])) (sum += dataset.X[i * p + j]), n++;
        return n ? sum / n : NaN;
      });
      const [low, high] = rangeOf(mean) ?? [0, 0];
      if (high > low) spectrum = mean.map((v) => (v - low) / (high - low));
    }
    const bars = p <= BARS;
    const { at } = variables;
    const step = at.reduce((least, v, j) => (j ? Math.min(least, Math.abs(v - at[j - 1])) : least), p > 1 ? Infinity : 1);
    const marks = bars
      ? [{ mark: "bars", at, to: values, thick: step, touching: true, colour: 1, names: variables.names.slice(), rows: Array.from(values.keys()) }]
      : [{ mark: "band", x: at, low: new Float64Array(p), high: values, colour: 1 }, { mark: "lines", x: at.slice(), y: values.slice(), count: 1, colour: 1 }];
    if (spectrum) marks.push({ mark: "lines", x: at.slice(), y: spectrum, count: 1, colour: "muted", thin: true, quiet: true });
    if (threshold !== null) marks.push({ mark: "rule", axis: "y", at: threshold, colour: "limit", dash: true });
    const { successfulResamples, failedResamples, meanPairwiseJaccard, chanceAdjustedStability } = ofRun ? result : {};
    const top = highest(values);
    return {
      figure: FORM,
      kind: "stability",
      title: heading.title,
      subtitle: heading.subtitle ?? [...(successfulResamples === undefined ? [] : [`${counted(successfulResamples, "resample")}${failedResamples > 0 ? ` (${failedResamples} failed)` : ""}`]), counted(p, "variable"), ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: [{
        x: bars ? { ...variables.axis, domain: variables.wide } : variables.axis,
        y: { label: "Share of the resamples", domain: [0, 1.05] },
        marks,
      }],
      legend: spectrum || threshold !== null ? [{ label: "Selection frequency", colour: 1, shape: bars ? "square" : "band" }, ...(spectrum ? [{ label: "Mean spectrum (scaled)", colour: "muted", shape: "line" }] : []), ...(threshold === null ? [] : [{ label: `Threshold ${numberText(threshold)}`, colour: "limit", shape: "dash" }])] : [],
      card: [
        ...(threshold === null ? [] : [`${numStable} of ${counted(p, "variable")} chosen in at least ${numberText(threshold)} of the resamples`]),
        ...(Number.isFinite(meanPairwiseJaccard) ? [`Mean Jaccard index of two resamples ${numberText(meanPairwiseJaccard)}`] : []),
        ...(Number.isFinite(chanceAdjustedStability) ? [`Stability, adjusted for chance ${numberText(chanceAdjustedStability)}`] : []),
      ],
      ...(isNumbered(variables) && { note: NUMBERED }),
      says: `How often each of ${counted(p, "variable")} was chosen; most often ${variables.names[top]}, in ${percent(rounded(values[top], 4))} of the resamples${threshold === null ? "" : `; ${numStable} in at least ${percent(threshold)}`}.`,
      tables: [{ name: "Selection frequency", columns: [variables.column, { name: "Frequency", values: values.slice() }, ...(threshold === null ? [] : [{ name: "Stable", values: stable }]), ...(spectrum ? [{ name: "Mean spectrum (scaled)", values: spectrum.slice(), quiet: true }] : [])] }],
      info: { threshold, numStable, stableIndices: stable.flatMap((yes, j) => (yes ? [j] : [])), numVariables: p, ...(successfulResamples === undefined ? {} : { numResamples: successfulResamples }), ...(meanPairwiseJaccard === undefined ? {} : { meanPairwiseJaccard }), ...(chanceAdjustedStability === undefined ? {} : { chanceAdjustedStability }) },
    };
  }

  /** Steps that choose among the variables, as PATworks' getSupport() has them (not a derivative that only loses the ends). */
  const choosing = (op) => stepName(op) !== "SIMCADerivative" && ["subset", "chosen"].includes(STEPS[stepName(op)]?.output);

  /**
   * Which variables of `dataset` a selection kept: { mask, text (what it is),
   * more (of an interval search: its intervals, components and score) }.
   */
  async function supportOf(name, selector, dataset) {
    const p = dataset.cols;
    const id = "patworks:plot:NoSelection";
    const maskOf = (columns) => { const mask = Array(p).fill(false); for (const j of columns) mask[j] = true; return mask; };
    const wrong = (count) => refuse("SHAPE_MISMATCH", `The selection is of ${counted(count, "variable")}, and the dataset given to ${name} has ${p}.`, "patworks:plot:SupportSize");
    if (typeof selector?.then === "function") throw refuse("INVALID_OPTION", `The selection given to ${name} is a promise: write await before the call that makes it.`, id);
    if (isList(selector)) {
      const list = Array.from(selector);
      if (!list.length || !(list.every((v) => typeof v === "boolean") || (selector instanceof Uint8Array && list.every((v) => v < 2)))) throw refuse("INVALID_OPTION", `A selection given to ${name} as a list has true or false for each variable${list.every(Number.isInteger) ? "; one of columns is { selected: { columns } }" : ""}.`, id);
      if (list.length !== p) throw wrong(list.length);
      return { mask: list.map(Boolean), text: "Variables given" };
    }
    const steps = selector?.base?.steps ?? selector?.steps;
    if (typeof selector?.fit === "function" || typeof selector?.op === "string") throw refuse("NOT_FITTED", `${name} takes what a selection has chosen: a fitted model, or (await pw.fitSteps([step], cal)) of a step alone.`, id);
    if (Array.isArray(steps)) {
      const model = selector.base ?? selector;
      if (!sameAxis(dataset.axis, model.axis)) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} is not on the axis of the model: it has ${counted(p, "variable")}, and the model was fitted on ${model.axis.length}.`, "patworks:plot:SupportSize");
      const known = steps.findIndex(({ op }) => STEPS[stepName(op)]?.output === "features");
      const before = known < 0 ? steps : steps.slice(0, known);
      if (!before.some(({ op }) => choosing(op))) throw refuse("INVALID_OPTION", `No step ${known < 0 ? "of this model" : `before ${stepText(steps[known])}, whose outputs stand at no wavelength,`} chooses variables.`, id);
      let kept = model.keptColumns ?? model.kept;
      if (!kept) {
        // Computed features do not say which variables they came from: the steps before them do, where their choice is no matter of the samples.
        if (before.some(({ op }) => STEPS[stepName(op)]?.output === "chosen")) throw refuse("UNSUPPORTED_MODEL", `This model computes its variables (${stepText(steps[known])}) from those that a step before it chose, and does not keep which: fit that step alone, await pw.fitSteps([...], cal), and give ${name} the result.`, id);
        const fitted = await fitSteps(before.filter(({ op }) => STEPS[stepName(op)]?.output === "subset"), dataset);
        kept = fitted.kept;
        fitted.dispose();
      }
      const isModel = typeof model.predict === "function";
      return { mask: maskOf(kept), text: isModel ? modelText(selector) : before.map(stepText).join(" + ") };
    }
    const columns = selector?.selected?.columns;
    const support = selector?.supportMask ?? (Array.isArray(columns) ? maskOf(columns) : null);
    if (!isList(support)) throw refuse("INVALID_OPTION", `${name} takes a fitted model with a step that chooses variables, the result of an interval search or of a selector (pw.carsSelect() and others, model.vip()), or a list with true or false for each variable; ${selector?.selectionFrequency ? "how often each was chosen is drawn by plots.stability()" : `got ${selector !== null && typeof selector === "object" ? "an object that is none of them" : shown(selector)}`}.`, id);
    if (selector.supportMask && support.length !== p) throw wrong(support.length);
    const places = selector.selected?.axis;
    if (Array.isArray(columns) && columns.some((j, k) => j >= p || (places && places[k] !== dataset.axis[j]))) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} is not on the axis of the one that the selection was made on.`, "patworks:plot:SupportSize");
    const mask = Array.from(support, Boolean);
    if (!Array.isArray(selector.intervals)) return { mask, text: selector.kind ?? { vip: `VIP above ${numberText(selector.threshold)}`, sr: `Selectivity ratio above ${numberText(selector.threshold)}` }[selector.method] ?? "Selection" };
    const { selectedIntervals, bestInterval, bestComponents, bestScore, scoring, strategy } = selector;
    const intervals = selectedIntervals ?? [bestInterval];
    const text = [selectedIntervals ? `Interval PLS, ${strategy}` : "Interval PLS", `${intervals.length} of ${selector.intervals.length} intervals`, `${bestComponents} LV`].join("  ·  ");
    return { mask, text, more: { intervals: Array.from(intervals), components: bestComponents, score: bestScore, scoreName: scoring === "rmse" ? "RMSECV" : `Score of the cross-validation (${scoring})` } };
  }

  /**
   * regions(selection, dataset, { title, subtitle }): the mean spectrum of the
   * dataset with the ranges of the axis shaded that a selection kept
   * (patworks.plot.regions, and what it left out as in
   * plotting.FeatureSelectionPlot). The selection: a fitted model with steps
   * that choose variables, one after the other brought back to the axis of the
   * data; what pw.fitSteps() gives; a result of pw.intervalPLSSearch(),
   * pw.multiIntervalPLSSearch(), pw.carsSelect() and the like, or of
   * model.vip(); or a list with true or false for each variable. A shade
   * reaches half a step beyond its variables, and not beyond the axis.
   */
  async function regions(selector, data, options = {}) {
    const name = "plots.regions()";
    onlyOptions(name, options, ["title", "subtitle"]);
    const dataset = datasetOf(name, data);
    if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one spectrum; this dataset has none.`, "patworks:plot:Data");
    const heading = headings(name, options, { title: "Selected regions" });
    const { mask, text, more } = await supportOf(name, selector, dataset);
    const variables = variablesOf(name, null, dataset);
    const { at, count: p } = variables;
    const [from, to] = [...variables.axis.domain].sort((a, b) => a - b);
    const [first, last] = variables.wide;
    /** The runs of variables that are in the selection, or that are not: { low, high (their places), from, to (as they are shaded), first, last (columns) }. */
    const runs = (wanted) => {
      const starts = mask.flatMap((v, j) => (v === wanted && (j === 0 || mask[j - 1] !== wanted) ? [j] : []));
      return starts.map((a) => {
        let b = a;
        while (b + 1 < p && mask[b + 1] === wanted) b++;
        const edges = [a ? (at[a - 1] + at[a]) / 2 : first, b < p - 1 ? (at[b] + at[b + 1]) / 2 : last].sort((u, v) => u - v);
        const [low, high] = [at[a], at[b]].sort((u, v) => u - v);
        return { low, high, from: Math.max(from, edges[0]), to: Math.min(to, edges[1]), first: a, last: b };
      });
    };
    const [chosen, left] = [runs(true), runs(false)];
    const { mean } = meanAndSD(dataset.X, p, dataset.ids.map((_, i) => i));
    const numSelected = mask.filter(Boolean).length;
    const label = `Selected (${numSelected} of ${counted(p, "variable")})`;
    const range = ({ first: a, last: b }) => (a === b ? variables.names[a] : `${variables.names[a]} to ${variables.names[b]}`);
    const list = (get) => chosen.map(get);
    const gaps = mean.reduce((sum, v) => sum + Number.isNaN(v), 0);
    const notes = [...(numSelected ? [] : ["No variable is selected."]), ...(gaps ? [`Where a spectrum has a gap, the mean has one too (${counted(gaps, "variable")}).`] : [])];
    return {
      figure: FORM,
      kind: "regions",
      title: heading.title,
      subtitle: heading.subtitle ?? [text, describeData(dataset)].join("  ·  "),
      panels: [{
        x: variables.axis,
        y: { label: signalLabel(dataset), domain: roomy(rangeOf(mean)) },
        marks: [...(chosen.length ? [{ mark: "span", from: list((run) => run.from), to: list((run) => run.to), colour: 1 }] : []), { mark: "lines", x: at, y: mean, count: 1, colour: "ink" }],
      }],
      legend: [{ label: `Mean spectrum (n = ${dataset.rows})`, colour: "ink", shape: "line" }, ...(chosen.length ? [{ label, colour: 1, shape: "area" }] : [])],
      card: [`${numSelected} of ${counted(p, "variable")} selected (${numberText((100 * numSelected) / p)} %), in ${counted(chosen.length, "region")}`, ...(more && Number.isFinite(more.score) ? [`${more.scoreName} ${numberText(more.score, more.scoreName === "RMSECV" ? dataset.responseNames.length === 1 && dataset.responseUnit : "")}  ·  ${more.components} LV`] : [])],
      ...(notes.length && { note: notes.join(" ") }),
      says: `The mean of ${counted(dataset.rows, "spectrum").replace("spectrums", "spectra")}, with ${numSelected} of ${counted(p, "variable")} selected${chosen.length ? `, in ${counted(chosen.length, "region")}: ${someOf(chosen.map(range))}` : ""}.`,
      tables: [
        { name: "Regions", columns: [{ name: "Region", values: list((_, k) => k + 1) }, { name: "From", values: list((run) => run.low) }, { name: "To", values: list((run) => run.high) }, { name: "Variables", values: list((run) => run.last - run.first + 1) }] },
        { name: "Mean spectrum", columns: [variables.column, { name: "Mean", values: mean.slice() }, { name: "Selected", values: mask.slice() }] },
      ],
      info: { supportMask: mask, numSelected, numVariables: p, regions: list(({ first: a, last: b, low, high }) => ({ first: a, last: b, low, high })), leftOut: left.map(({ low, high }) => [low, high]), ...more },
    };
  }

  /** The quantities of a bootstrap in the order in which bootstrap() looks for one: [the option, the field, what one value is called]. */
  const QUANTITIES = [["vip", "vip", "VIP"], ["coefficients", "regressionCoefficients", "Regression coefficient"], ["loadings", "loadings", "Loading"], ["weights", "weights", "Weight"], ["scores", "scores", "Score"]];
  /** Columns of a quantity in one figure, a panel each (MaxPlots of plotting.plotBootstrapCI). */
  const COLUMNS = 6;

  /**
   * bootstrap(result, dataset, { quantity, column, bands, threshold, title,
   * subtitle }): an estimate of pw.bootstrapPLS() or pw.bootstrapPCA() with its
   * intervals over the axis (patworks.plot.bootstrap, plotting.plotBootstrapCI).
   * `quantity`: "vip", "coefficients", "loadings", "weights" or "scores", else
   * the first of these that the result has. `column`: the component of
   * loadings, weights and scores, or a list of at most six, a panel each.
   * `bands`: "pointwise" (each variable by itself), "simultaneous" (all of them
   * together) or "both". Marked are the variables whose interval, the narrower
   * one that is drawn, lies above `threshold` (1 for the VIP), or leaves out
   * zero where there is none. The dataset is the one that was resampled.
   */
  function bootstrap(result, data, given) {
    const name = "plots.bootstrap()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["quantity", "column", "bands", "threshold", "title", "subtitle"]);
    const { quantity = "auto", column = 1, bands = "both", threshold: asked = null } = options;
    const id = "patworks:plot:BootstrapResult";
    if (typeof result?.then === "function") throw refuse("INVALID_OPTION", `The result given to ${name} is a promise: write await before the call that makes it.`, id);
    const present = QUANTITIES.filter(([, field]) => isList(result?.[field]?.original?.values));
    if (!present.length || !Number.isFinite(result.confidence)) throw refuse("INVALID_OPTION", `${name} takes the result of pw.bootstrapPLS() or pw.bootstrapPCA(); got ${result !== null && typeof result === "object" ? "an object that is none of them" : shown(result)}.`, id);
    const names = [...QUANTITIES.map(([one]) => one), "auto", "reg"];
    if (!names.includes(quantity)) throw refuse("INVALID_OPTION", `quantity of ${name} must be one of ${names.map((one) => JSON.stringify(one)).join(", ")}; got ${shown(quantity)}.`);
    if (!["both", "pointwise", "simultaneous"].includes(bands)) throw refuse("INVALID_OPTION", `bands of ${name} must be "both", "pointwise" or "simultaneous"; got ${shown(bands)}.`);
    if (asked !== null && !Number.isFinite(asked)) throw refuse("INVALID_OPTION", `threshold of ${name} is a number; got ${shown(asked)}.`);
    const wanted = quantity === "auto" ? present[0][0] : quantity === "reg" ? "coefficients" : quantity;
    const found = present.find(([one]) => one === wanted);
    if (!found) throw refuse("INVALID_OPTION", `This result has no ${wanted}: it was made of ${someOf(present.map(([one]) => one))} (quantities of ${result.type === "PCA" ? "pw.bootstrapPCA()" : "pw.bootstrapPLS()"}).`, id);
    const [, field, label] = found;
    const block = result[field];
    const { rows: p, cols } = block.original;
    const columns = isList(column) ? Array.from(column) : [column];
    if (!columns.length || columns.length > COLUMNS || !columns.every((c) => Number.isInteger(c) && c >= 1)) throw refuse("INVALID_OPTION", `column of ${name} is a whole number from 1, or a list of at most ${COLUMNS}; got ${shown(ArrayBuffer.isView(column) ? columns : column)}.`, "patworks:plot:Column");
    if (columns.some((c) => c > cols)) throw refuse("INVALID_OPTION", `There ${cols === 1 ? "is one column" : `are ${cols} columns`} of ${wanted} in this result; ${name} was asked for ${someOf(columns)}.`, "patworks:plot:Column");
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: `${label} with bootstrap bands` });
    const of = (matrix, c) => (isList(matrix?.values) ? Float64Array.from({ length: p }, (_, j) => matrix.values[j * cols + c - 1] ?? NaN) : new Float64Array(p).fill(NaN));
    if (bands === "simultaneous" && columns.every((c) => of(block.simultaneousLower, c).every(Number.isNaN))) throw refuse("UNSUPPORTED_MODEL", `This result has no simultaneous bands of ${wanted}: bands: "pointwise".`, "patworks:plot:NoSimultaneous");

    const ofSamples = field === "scores";
    if (ofSamples && dataset && !(dataset.rows === p && dataset.ids.every((one, i) => one === result.ids[i]))) throw refuse("SHAPE_MISMATCH", `The dataset given to ${name} does not have the ${p} samples that were resampled.`, "patworks:plot:Axis");
    const variables = ofSamples ? null : variablesOfResult(name, { kept: result.keptColumns, at: result.featureAxis, features: result.featureNames, label: axisLabel(result) }, dataset);
    const threshold = asked ?? (field === "vip" ? 1 : null);
    const unit = result.type === "PCA" ? "PC" : "LV";
    const byComponent = ["loadings", "weights", "scores"].includes(field);
    const level = percent(result.confidence);
    const method = String(result.method).toUpperCase().replace("BCA", "BCa").replace("PERCENTILE", "percentile").replace("BASIC", "basic");
    const clear = (low, high) => Array.from(low, (v, j) => (threshold === null ? v > 0 || high[j] < 0 : v > threshold));
    const count = (list) => list.reduce((sum, yes) => sum + yes, 0);
    const together = bands !== "pointwise";
    const alone = bands !== "simultaneous";
    const places = ofSamples ? Array.from({ length: p }, (_, i) => i + 1) : variables.at;
    const place = ofSamples ? { name: "Sample", values: result.ids.slice() } : variables.column;
    const callIt = ofSamples ? result.ids : variables.names;

    const parts = columns.map((c, k) => {
      const [estimate, low, high, lowAll, highAll] = [block.original, block.lower, block.upper, block.simultaneousLower, block.simultaneousUpper].map((matrix) => of(matrix, c));
      const [pointwise, simultaneous] = [clear(low, high), clear(lowAll, highAll)];
      const significant = alone ? pointwise : simultaneous;
      const marked = ofSamples ? [] : significant.flatMap((yes, j) => (yes && Number.isFinite(estimate[j]) ? [j] : []));
      const band = (a, b, colour) => (([one, two]) => ({ mark: "band", x: one.x, low: one.values, high: two.values, colour }))([variables.spaced(a, 1), variables.spaced(b, 1)]);
      const between = (a, b, colour) => ({ mark: "errors", x: places, y: estimate, low: a, high: b, colour, names: callIt.slice(), table: k, quiet: true });
      const draw = ofSamples ? between : band;
      const line = ofSamples ? null : variables.spaced(estimate, 1);
      const limits = ofSamples && result.scoreGlobalLimits ? ["lower", "upper"].map((side) => result.scoreGlobalLimits[side][c - 1]).filter(Number.isFinite) : [];
      const marks = [
        ...(together ? [draw(lowAll, highAll, "muted")] : []),
        ...(alone ? [draw(low, high, 1)] : []),
        ...(threshold === null || field === "vip" ? [] : [{ mark: "rule", axis: "y", at: 0 }]),
        threshold === null ? { mark: "rule", axis: "y", at: 0 } : { mark: "rule", axis: "y", at: threshold, colour: "limit", dash: true },
        ...limits.map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true })),
        ...(line ? [{ mark: "lines", x: line.x, y: line.values, count: 1, colour: 1 }] : []),
        ...(marked.length ? [{ mark: "points", x: marked.map((j) => places[j]), y: marked.map((j) => estimate[j]), colour: 2, ...(p > 100 && { thin: true }), names: marked.map((j) => callIt[j]), rows: marked, table: k }] : []),
        ...(ofSamples ? [{ mark: "points", x: places, y: estimate, colour: 1, names: callIt.slice(), table: k }] : []),
      ];
      const seen = [estimate, ...(alone ? [low, high] : []), ...(together ? [lowAll, highAll] : []), limits, [threshold ?? 0]];
      return { c, title: byComponent ? `${unit}${c}` : label, estimate, low, high, lowAll, highAll, significant, marks, limits, domain: roomy(rangeOf(...seen)), numSignificant: count(significant), numAlone: count(pointwise), numTogether: count(simultaneous) };
    });
    const several = parts.length > 1;
    const where = threshold === null ? "Interval without zero" : `Interval above ${numberText(threshold)}`;
    const how = ({ numAlone, numTogether }) => [...(alone ? [`${numAlone} each by itself`] : []), ...(together ? [`${numTogether} all together`] : [])].join(", ");
    const what = byComponent ? `${label} of ` : label;
    const has = (part) => parts.some((one) => one[part].some(Number.isFinite));
    const limited = parts.some(({ limits }) => limits.length);
    const notes = [...(result.warnings ?? []), ...(variables && isNumbered(variables) ? [NUMBERED] : [])];
    return {
      figure: FORM,
      kind: "bootstrap",
      title: heading.title,
      subtitle: heading.subtitle ?? [`${result.type}  ·  ${result.numComponents} ${unit}`, ...(byComponent && !several ? [parts[0].title] : []), ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: parts.map(({ title, marks, domain, ...part }) => ({
        ...(several && { title: ofSamples ? title : `${title}: ${how(part)}` }),
        x: ofSamples ? { label: "Sample number", domain: [0, p + 1], whole: true } : variables.axis,
        y: { label: byComponent ? `${what}${title}` : what, domain },
        marks,
      })),
      legend: [
        { label: "Estimate", colour: 1, shape: ofSamples ? "circle" : "line" },
        ...(alone && has("low") ? [{ label: `${level} pointwise (${method})`, colour: 1, shape: ofSamples ? "line" : "band" }] : []),
        ...(together && has("lowAll") ? [{ label: `${level} simultaneous (sup-t)`, colour: "muted", shape: ofSamples ? "line" : "band" }] : []),
        ...(parts.some(({ marks }) => marks.some(({ mark, colour }) => mark === "points" && colour === 2)) ? [{ label: where, colour: 2, shape: "circle" }] : []),
        ...(threshold === null ? [] : [{ label: `${label} = ${numberText(threshold)}`, colour: "limit", shape: "dash" }]),
        ...(limited ? [{ label: `${level} of the scores of all samples`, colour: "limit", shape: "dash" }] : []),
      ],
      card: [...(several || ofSamples ? [] : [`${where}, of ${counted(p, "variable")}: ${how(parts[0])}`]), ...(result.numValid === undefined ? [] : [`${result.numValid} bootstrap fits  ·  ${method}`])],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${heading.title}: ${ofSamples ? counted(p, "sample") : `${where}, of ${counted(p, "variable")}: ${parts.map((part) => `${several ? `${part.title} ` : ""}${how(part)}`).join("; ")}`}.`,
      tables: parts.map(({ title, estimate, low, high, lowAll, highAll, significant }) => ({ name: several ? `${label} ${title}` : capital(wanted), columns: [place, ...[["Estimate", estimate], ["Lower", low], ["Upper", high], ["Simultaneous lower", lowAll], ["Simultaneous upper", highAll]].map(([own, values]) => ({ name: own, values })), ...(ofSamples ? [] : [{ name: "Significant", values: significant }])] })),
      info: {
        quantity: wanted, columns, confidence: result.confidence, method: result.method, bands, threshold,
        ...(ofSamples ? {} : { numSignificant: parts.map((part) => part.numSignificant), numPointwise: parts.map((part) => part.numAlone), numSimultaneous: parts.map((part) => part.numTogether) }),
        simultaneousCriticalValue: columns.map((c) => block.simultaneousCriticalValue?.[c - 1] ?? NaN),
        ...(result.numValid === undefined ? {} : { numBootstraps: result.numValid }),
      },
    };
  }

  // ---------------------------------- residuals, agreement, intervals, scores

  /** What a fitted regression is, for a subtitle; "" for what is none. Of a corrected one (biasCorrected()) or one with intervals (splitConformal()) the model within it. */
  function describePredictor(by) {
    const one = by?.modelType ? by : by?.model;
    if (!one?.modelType) return "";
    const corrected = one === by ? undefined : by.statistics?.usedSlope;
    return [describeModel(one, one.components, one.modelType === "pcr" ? "PC" : "LV"), ...(corrected === undefined ? [] : [corrected ? "slope and bias corrected" : "bias corrected"])].join("  ·  ");
  }

  /** A bias that is zero but for rounding, as that of a calibration, reads 0. */
  const nearZero = (bias, reference) => (Math.abs(bias) < 1e-12 * Math.max(...(rangeOf(reference) ?? [0]).map(Math.abs)) ? 0 : bias);
  const samplesOf = (count) => (count === 1 ? "1 sample" : `${count} samples`);

  /**
   * One model's predictions of the samples of a dataset that have a reference
   * value too: { dataset, rows (their places), ids, reference, predictions,
   * notes, subtitle }. `model` as in predicted(), one set alone.
   */
  async function pairsOf(name, model, data) {
    const dataset = datasetOf(name, data);
    let set = null;
    let source = model;
    if (isPlain(model) && !isPredictions(model) && !resultOf(name, model)) {
      const sets = Object.keys(model);
      const inner = sets.length === 1 ? model[sets[0]] : null;
      if (sets.length > 1 && sets.every((key) => model[key] !== null && typeof model[key] === "object")) throw refuse("INVALID_OPTION", `${name} shows one set, and got ${sets.length} (${someOf(sets)}): give one of them, and draw a figure for each.`, "patworks:plot:Prediction");
      if (inner !== null && typeof inner === "object") [set, source] = [sets[0], inner];
    }
    const result = resultOf(name, source);
    if (result) set ??= "cross-validation";
    const { y, ids, rows: all } = dataset;
    if (!Array.prototype.some.call(y, Number.isFinite)) throw refuse("MISSING_RESPONSES", `${dataset.name || "The dataset"} has no reference values to compare predictions with.`, "patworks:plot:NoReference");
    const { values, warnings = [] } = await predictionsOf(name, result?.by ?? source, dataset, Boolean(result));
    const rows = ids.map((_, i) => i).filter((i) => Number.isFinite(y[i]) && Number.isFinite(values[i]));
    if (!rows.length) throw refuse("MISSING_RESPONSES", `${dataset.name || "The dataset"} has no sample with both a reference value and a prediction.`, "patworks:plot:NoReference");
    const unassayed = all - Array.prototype.filter.call(y, Number.isFinite).length;
    // (One error of both parts is neither RMSEC nor RMSEP; those of a cross-validation were all left out once.)
    const parts = [...new Set(rows.map((i) => dataset.roles[i]))].sort((a, b) => rankOf(a) - rankOf(b));
    const about = set === null ? describeData(dataset) : dataset.name ? `${dataset.name} (${set}, n = ${all})` : `${set}, n = ${all}`;
    return {
      dataset,
      rows,
      ids: rows.map((i) => ids[i]),
      reference: Float64Array.from(rows, (i) => y[i]),
      predictions: Float64Array.from(rows, (i) => values[i]),
      notes: [...warnings, ...(parts.length > 1 && !result ? [`The numbers are of the ${someOf(parts)} samples together: those of one part come from data.role(${JSON.stringify(parts.at(-1))}).`] : [])],
      subtitle: [describePredictor(source), about, ...(rows.length < all ? [`${rows.length} with ${all - rows.length === unassayed ? "reference" : "reference and prediction"}`] : [])].filter(Boolean).join("  ·  "),
    };
  }

  /** What `colouring` gives for all samples, of these rows alone, with the groups that they have. */
  function coloursAt(colour, rows) {
    if (colour.kind === "none") return colour;
    const values = rows.map((i) => colour.values[i]);
    const there = new Set(values);
    return { ...colour, values, missing: rows.map((i) => colour.missing[i]), groups: colour.groups.filter((group) => there.has(group)) };
  }

  /**
   * The points of samples of which each has its row in the first table (from
   * the row `first` on): { points, scale, legend, notes }. `beyond`: the
   * places of those outside a limit, the farthest first, of whom so many have
   * their names written beside them (`most`). `styles`: of the groups, where
   * several panels share them. `area`: how many times as large each is.
   */
  function pointsAt({ x, y, ids, colour, beyond = [], most = POINTS.named, first = 0, styles = stylesOf(colour.groups), area }) {
    const n = ids.length;
    const all = ids.map((_, i) => i);
    const named = new Set(beyond.slice(0, most));
    const rowsOf = new Map(colour.groups.map((group) => [group, []]));
    if (colour.kind === "categorical") colour.values.forEach((group, i) => rowsOf.get(group).push(i));
    let chosen = all;
    if (n > POINTS.most) {
      const others = (colour.kind === "categorical" ? [...rowsOf.values()] : [all]).map((list) => list.filter((i) => !named.has(i)));
      const picked = new Set([...named, ...spread(others, POINTS.most - named.size)]);
      chosen = all.filter((i) => picked.has(i));
    }
    const pick = (list) => Float64Array.from(chosen, (i) => list[i]);
    const points = { mark: "points", x: pick(x), y: pick(y), names: chosen.map((i) => ids[i]), rows: chosen.map((i) => first + i), ...(area && { area: chosen.map((i) => area[i]) }) };
    const legend = [];
    let scale;
    if (colour.kind === "categorical") {
      points.colour = chosen.map((i) => styles.get(colour.values[i]).colour);
      points.shape = chosen.map((i) => styles.get(colour.values[i]).shape);
      legend.push(...legendOf(colour.groups, (group) => styles.get(group)));
    } else if (colour.kind === "continuous") {
      points.values = Float64Array.from(chosen, (i) => colour.values[i]);
      scale = { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label };
      if (colour.missing.includes(true)) legend.push({ label: MISSING, colour: "missing", shape: "circle" });
    }
    if (named.size) points.labels = chosen.map((i) => (named.has(i) ? ids[i] : ""));
    const notes = [];
    if (named.size && beyond.length > named.size) notes.push(namesWritten(named.size, beyond.length));
    if (chosen.length < n) notes.push(`${chosen.length} of ${n} samples are drawn, evenly spread; the table has all.`);
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    return { points, scale, legend, notes };
  }
  const namesWritten = (count, all) => (count === 1 ? `The name of the farthest of the ${all} samples outside is written; the table has all.` : `The names of the ${count} farthest of the ${all} samples outside are written, as far as there is room; the table has all.`);
  /** The places where `outside` is true, by how far `apart` says that each is. */
  const farthest = (outside, apart) => Array.from(outside.keys()).filter((i) => outside[i]).sort((i, j) => apart[j] - apart[i] || i - j);
  const withNote = (notes) => (notes.length ? { note: notes.join(" ") } : {});

  /** Where `versus` puts the samples: { x (one per row of the dataset), label, whole }. */
  function placesOf(name, dataset, versus, timeColumn) {
    const { rows } = dataset;
    if (isList(versus)) {
      if (versus.length !== rows) throw refuse("SHAPE_MISMATCH", `versus of ${name} needs one number per sample: ${rows}, not ${versus.length}.`, "patworks:plotting:ShapeMismatch");
      if (!Array.prototype.every.call(versus, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `versus of ${name} is a list of numbers, one per sample.`, "patworks:plotting:ShapeMismatch");
      return { x: Array.from(versus, (value) => value ?? NaN), label: "Value given" };
    }
    if (versus !== "time") return { x: Array.from({ length: rows }, (_, i) => i + 1), label: "Sample order", whole: true };
    let column;
    try {
      column = dataset.column(timeColumn ?? "Time");
    } catch (error) {
      if (error?.code !== "NO_COLUMN") throw error;
      const columns = (error.details?.columns ?? []).slice(0, 20).join(", ");
      throw refuse("NO_COLUMN", timeColumn === undefined ? `The samples have no column Time: name the one that ${name} is to use with timeColumn (${columns}).` : `timeColumn of ${name}: the samples have no column ${shown(timeColumn)} (${columns}).`, "patworks:plot:TimeColumn");
    }
    if (column.type === "text") throw refuse("INVALID_OPTION", `timeColumn of ${name}: ${column.name} holds text; it needs numbers or times.`, "patworks:plot:TimeColumn");
    if (column.type !== "time") return { x: Array.from(column.values), label: withUnit(column.name, column.unit) };
    const start = rangeOf(column.values)?.[0];
    return { x: Array.from(column.values, (at) => (at - start) / HOUR), label: `${column.name} (h from start)` };
  }

  /**
   * residuals(model, dataset, { versus, timeColumn, limits,
   * addConfidenceBand, colorBy, title, subtitle }): predicted minus reference
   * of each sample (patworks.plot.residuals, plotting.YResidualsPlot).
   * `model` as in predicted(), one set. `versus`: "predicted", "reference",
   * "order" (the row in the dataset, from 1), "time" (the column `timeColumn`,
   * "Time" if not said: hours after the first where it holds times) or a list
   * with one number per sample. `limits: true`: lines at the bias and at 2
   * standard deviations (n - 1) around it. `addConfidenceBand`: a band of so
   * many standard deviations (true: 2; with n, as YResidualsPlot) around zero.
   *
   * residuals(statistics, { response, cohorts, unit, title, subtitle }), of
   * what regressionStatistics() gives: a panel for each cohort, on the same
   * axes, coloured by batch (plotting.plotRegressionResiduals).
   */
  async function residuals(model, data, options) {
    const name = "plots.residuals()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    const statistics = isPlain(model) && isList(model.observed) && isList(model.residuals) && isList(model.cohorts);
    if (statistics && (data === undefined || data === null)) return cohortResiduals(name, model, options);
    if (statistics) throw refuse("INVALID_OPTION", `What regressionStatistics() gives holds its reference values: ${name} takes no dataset beside it.`, "patworks:plotting:RegressionStatistics");
    onlyOptions(name, options, ["versus", "timeColumn", "limits", "addConfidenceBand", "colorBy", "title", "subtitle"]);
    const { versus = "predicted", timeColumn, limits: limited = false, addConfidenceBand: band = false, colorBy } = options;
    if (!isList(versus) && !["predicted", "reference", "order", "time"].includes(versus)) throw refuse("INVALID_OPTION", `versus of ${name} must be "predicted", "reference", "order", "time" or a list with one number per sample; got ${shown(versus)}.`);
    if (timeColumn !== undefined && typeof timeColumn !== "string") throw refuse("INVALID_OPTION", `timeColumn of ${name} is the name of a column of the samples; got ${shown(timeColumn)}.`, "patworks:plot:TimeColumn");
    if (typeof limited !== "boolean") throw refuse("INVALID_OPTION", `limits of ${name} is true or false; got ${shown(limited)}.`);
    if (typeof band !== "boolean" && !(Number.isFinite(band) && band > 0)) throw refuse("INVALID_OPTION", `addConfidenceBand of ${name} is true (2 standard deviations), a number of them above 0, or false; got ${shown(band)}.`);
    const pairs = await pairsOf(name, model, data);
    const { dataset, notes } = pairs;
    const { title, subtitle } = headings(name, options, { title: "Residuals", subtitle: pairs.subtitle });
    const asked = colouring(name, dataset, colorBy);
    const response = responseLabel(dataset);
    const own = { predicted: [pairs.predictions, `Predicted ${response}`], reference: [pairs.reference, `Reference ${response}`] }[versus];
    const place = own ? null : placesOf(name, dataset, versus, timeColumn);
    // (A sample at no place, without a time, cannot be drawn.)
    const at = pairs.rows.map((_, k) => k).filter((k) => own || Number.isFinite(place.x[pairs.rows[k]]));
    if (!at.length) throw refuse("MISSING_RESPONSES", `No sample with a reference value and a prediction has a value in ${place.label}.`, "patworks:plot:NoReference");
    if (at.length < pairs.rows.length) notes.push(`${samplesOf(pairs.rows.length - at.length)} without a value in ${place.label} ${pairs.rows.length - at.length === 1 ? "is" : "are"} left out.`);
    const rows = at.map((k) => pairs.rows[k]);
    const ids = at.map((k) => pairs.ids[k]);
    const [reference, predictions] = [pairs.reference, pairs.predictions].map((list) => Float64Array.from(at, (k) => list[k]));
    const x = own ? Float64Array.from(at, (k) => own[0][k]) : Float64Array.from(rows, (i) => place.x[i]);
    const xLabel = own ? own[1] : place.label;
    const residual = predictions.map((value, i) => value - reference[i]);
    const n = rows.length;
    const { rmse, bias, sep } = await predictionMetrics(reference, predictions);
    const sd = n > 1 ? sep : 0;

    const marks = [{ mark: "rule", axis: "y", at: 0 }];
    const legend = [];
    let limits = [];
    let outside = null;
    if (limited) {
      limits = [bias - 2 * sd, bias + 2 * sd];
      outside = Array.from(residual, (value) => value > limits[1] || value < limits[0]);
      marks.push({ mark: "rule", axis: "y", at: bias, colour: "reference" }, ...limits.map((value) => ({ mark: "rule", axis: "y", at: value, colour: "limit", dash: true })));
      legend.push({ label: "Bias", colour: "reference", shape: "line" }, { label: "Bias ± 2 SD", colour: "limit", shape: "dash" });
    }
    const colour = coloursAt(asked, rows);
    const drawn = pointsAt({ x, y: residual, ids, colour, beyond: outside ? farthest(outside, residual.map((value) => Math.abs(value - bias))) : [] });
    notes.push(...drawn.notes);
    const domain = place?.whole ? inOrderFrom(1, dataset.rows) : roomy(rangeOf(x));
    let bandLimits = [];
    if (band !== false) {
      const multiple = band === true ? 2 : band;
      const half = multiple * sd * Math.sqrt((n - 1) / n);
      bandLimits = [-half, half];
      marks.unshift({ mark: "band", x: domain.slice(), low: [-half, -half], high: [half, half], colour: "muted" });
      legend.push({ label: `± ${rounded(multiple, 6)} SD around 0`, colour: "muted", shape: "area" });
    }
    const unit = dataset.responseUnit;
    const beyond = outside ? ids.filter((_, i) => outside[i]) : [];
    return {
      figure: FORM,
      kind: "residuals",
      title,
      subtitle,
      panels: [{
        x: { label: xLabel, domain, ...(place?.whole && { whole: true }) },
        y: { label: `Residual ${response}`, domain: roomy(rangeOf(residual, [0], limits, bandLimits)) },
        ...(drawn.scale && { scale: drawn.scale }),
        marks: [...marks, drawn.points],
      }],
      legend: [...drawn.legend, ...legend],
      card: [`RMSE ${numberText(rmse, unit)}  ·  Bias ${numberText(nearZero(bias, reference), unit)}  ·  n = ${n}`],
      ...withNote(notes),
      says: `The residuals (predicted minus reference) of ${samplesOf(n)} over ${xLabel}, from ${fromTo(residual)}${colouredBy(colour)}${outside ? `; ${beyond.length ? `${beyond.length} ${beyond.length === 1 ? "is" : "are"} outside bias ± 2 SD: ${someOf(beyond)}` : "none is outside bias ± 2 SD"}` : ""}.`,
      tables: [{ name: "Residuals", columns: [
        { name: "Sample", values: ids },
        { name: "Row", values: rows.map((i) => i + 1), quiet: true },
        ...(own || place.whole ? [] : [{ name: xLabel, values: x }]),
        { name: "Reference", values: reference },
        { name: "Predicted", values: predictions },
        { name: "Residual", values: residual },
        ...(outside ? [{ name: "Outside limit", values: outside }] : []),
        ...colourColumns(colour),
      ] }],
      info: { versus: isList(versus) ? "values" : versus, n, rmse, bias, sd, limits, numOutside: beyond.length, band: bandLimits, numLeftOut: dataset.rows - n, colorKind: colour.kind },
    };
  }
  /** "-0.31 to 0.42", for `says`. */
  const fromTo = (values) => rangeOf(values).map((value) => numberText(value)).join(" to ");

  /** residuals() of what regressionStatistics() gives. */
  async function cohortResiduals(name, statistics, options) {
    onlyOptions(`${name} of what regressionStatistics() gives`, options, ["response", "cohorts", "unit", "title", "subtitle"]);
    const { response, cohorts: chosen, unit = "scan" } = options;
    const { observed, residuals: errors, cohorts, batches, responseNames, specimenMeans } = statistics;
    const count = responseNames?.length;
    if (!count || !cohorts.length || observed.length !== cohorts.length * count || errors.length !== observed.length || (batches && batches.length !== cohorts.length)) throw refuse("INVALID_OPTION", `The statistics given to ${name} are not those that regressionStatistics() gave: their lists do not have one length.`, "patworks:plotting:RegressionStatistics");
    if (!["scan", "specimen"].includes(unit)) throw refuse("INVALID_OPTION", `unit of ${name} must be "scan" or "specimen"; got ${shown(unit)}.`);
    if (response === undefined && count > 1) throw refuse("SEVERAL_RESPONSES", `These statistics are of ${count} responses (${someOf(responseNames)}), and a figure shows one: name it, as in { response: ${JSON.stringify(responseNames[0])} }.`, "patworks:plotting:RegressionResponse");
    const j = response === undefined ? 0 : responseNames.indexOf(response);
    if (j < 0) throw refuse("INVALID_OPTION", `response of ${name} is the name of one (${someOf(responseNames)}); got ${shown(response)}.`, "patworks:plotting:RegressionResponse");
    let records;
    if (unit === "specimen") {
      if (!specimenMeans?.length) throw refuse("INVALID_OPTION", `unit: "specimen" of ${name} needs statistics that were made with specimenIds.`, "patworks:plotting:RegressionSpecimens");
      records = specimenMeans.filter((row) => row.response === responseNames[j]).map((row) => ({ name: row.specimenId, cohort: row.cohort, x: row.observed, y: row.residual }));
    } else records = cohorts.map((cohort, i) => ({ name: `row ${i + 1}`, cohort, batch: batches?.[i], x: observed[i * count + j], y: errors[i * count + j] }));
    const available = [...new Set(records.map(({ cohort }) => cohort))];
    let wanted = available;
    if (chosen !== undefined && chosen !== null) {
      wanted = [chosen].flat().map(String);
      const odd = wanted.find((cohort, k) => !available.includes(cohort) || wanted.indexOf(cohort) !== k);
      if (!wanted.length || odd !== undefined) throw refuse("INVALID_OPTION", `cohorts of ${name} are different ones of ${someOf(available, 12)}; got ${shown(chosen)}.`, "patworks:plotting:RegressionCohorts");
    }
    const notes = [];
    if (wanted.length > LIMITS.panels) notes.push(`The first ${LIMITS.panels} of ${wanted.length} cohorts are drawn; name others with cohorts.`);
    wanted = wanted.slice(0, LIMITS.panels);
    const { title, subtitle } = headings(name, options, { title: "Residuals", subtitle: [responseNames[j], ...(unit === "specimen" ? ["means of each specimen"] : [])].join("  ·  ") });

    const byBatch = unit === "scan" && Boolean(batches);
    const names = byBatch ? [...new Set(records.filter(({ cohort }) => wanted.includes(cohort)).map(({ batch }) => batch))] : [];
    const styles = stylesOf(names);
    const sets = wanted.map((cohort) => records.filter((row) => row.cohort === cohort && Number.isFinite(row.x) && Number.isFinite(row.y)));
    const rows = sets.flat();
    const domains = ["x", "y"].map((axis) => roomy(rangeOf(rows.map((row) => row[axis]), axis === "y" ? [0] : [])));
    const summary = [];
    const panels = [];
    let first = 0;
    for (const [k, set] of sets.entries()) {
      const marks = [{ mark: "rule", axis: "y", at: 0 }];
      const [x, y] = [set.map((row) => row.x), Float64Array.from(set, (row) => row.y)];
      const { rmse, bias } = set.length ? await predictionMetrics(new Float64Array(set.length), y) : { rmse: NaN, bias: NaN };
      summary.push({ cohort: wanted[k], n: set.length, rmse, bias, shownBias: nearZero(bias, x) });
      if (set.length) {
        const colour = byBatch ? { kind: "categorical", values: set.map(({ batch }) => batch), groups: names } : { kind: "none", groups: [] };
        const drawn = pointsAt({ x, y, ids: set.map((row) => row.name), colour, first, styles });
        marks.push(drawn.points);
        notes.push(...drawn.notes.map((text) => `${wanted[k]}: ${text}`));
      }
      first += set.length;
      panels.push({ title: `${wanted[k]}${set.length ? `  (n = ${set.length})` : ": no reference value with a prediction"}`, x: { label: `Reference ${responseNames[j]}`, domain: domains[0].slice() }, y: { label: `Residual ${responseNames[j]}`, domain: domains[1].slice() }, marks });
    }
    const card = summary.map(({ cohort, n, rmse, shownBias }) => `${wanted.length > 1 ? `${cohort}: ` : ""}RMSE ${numberText(rmse)}  ·  Bias ${numberText(shownBias)}  ·  n = ${n}`);
    if (card.length > LIMITS.card) notes.push(`Above are the errors of the first ${LIMITS.card} of ${card.length} cohorts; the table Cohorts has all.`);
    return {
      figure: FORM,
      kind: "residuals",
      title,
      subtitle,
      panels,
      legend: legendOf(names, (batch) => styles.get(batch)),
      card: card.slice(0, LIMITS.card),
      ...withNote(notes),
      says: `The residuals (predicted minus reference) of ${responseNames[j]} over its reference values, ${wanted.length === 1 ? "of the cohort" : "a panel for each of the cohorts"} ${someOf(wanted)}${names.length > 1 ? `, coloured by batch: ${someOf(names, 7)}` : ""}.`,
      tables: [
        { name: "Residuals", columns: [
          { name: unit === "specimen" ? "Specimen" : "Row", values: rows.map((row) => row.name) },
          { name: "Cohort", values: rows.map(({ cohort }) => cohort) },
          ...(byBatch ? [{ name: "Batch", values: rows.map(({ batch }) => batch) }] : []),
          { name: "Reference", values: rows.map((row) => row.x) },
          { name: "Predicted", values: rows.map((row) => row.x + row.y) },
          { name: "Residual", values: rows.map((row) => row.y) },
        ] },
        { name: "Cohorts", columns: [["Cohort", "cohort"], ["N", "n"], ["RMSE", "rmse"], ["Bias", "bias"]].map(([column, field]) => ({ name: column, values: summary.map((row) => row[field]) })) },
      ],
      info: { response: responseNames[j], unit, cohorts: summary.map(({ cohort, n, rmse, bias }) => ({ cohort, n, rmse, bias })), batchNames: names },
    };
  }

  /**
   * blandAltman(model, dataset, { colorBy, title, subtitle }): the difference
   * predicted - reference of each sample over the mean of the two, with the
   * bias and the limits of agreement, bias +- 1.96 standard deviations (n - 1)
   * (patworks.plot.blandAltman). `model` as in predicted(), one set. Two lists
   * of numbers, blandAltman(first, second), are two methods, instruments or
   * models on the same samples: first - second.
   */
  async function blandAltman(model, data, options) {
    const name = "plots.blandAltman()";
    options ??= {};
    onlyOptions(name, options, ["colorBy", "title", "subtitle"]);
    const { colorBy } = options;
    let pairs;
    let colour;
    let [xLabel, yLabel, unit] = ["Mean of both", "Difference (first − second)", ""];
    const series = isList(data);
    if (series) {
      if (!isList(model) || model.length !== data.length) throw refuse("SHAPE_MISMATCH", `${name} compares two lists of numbers for the same samples; got ${isList(model) ? `one of ${model.length} and one of ${data.length}` : "one list, and a first argument that is none"}.`, "patworks:plot:Prediction");
      const [a, b] = [model, data].map((list) => {
        if (!Array.prototype.every.call(list, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `The lists given to ${name} hold numbers, one per sample.`, "patworks:plot:Prediction");
        return Float64Array.from(list, (value) => value ?? NaN);
      });
      if (typeof colorBy === "string") throw refuse("INVALID_OPTION", `colorBy: ${shown(colorBy)} of ${name} is a column of a dataset; of two lists it is a list too, with one value per sample.`, "patworks:plot:ColorBy");
      const rows = Array.from(a.keys()).filter((i) => Number.isFinite(a[i]) && Number.isFinite(b[i]));
      const left = a.length - rows.length;
      pairs = { rows, ids: rows.map((i) => `Sample ${i + 1}`), predictions: Float64Array.from(rows, (i) => a[i]), reference: Float64Array.from(rows, (i) => b[i]), notes: left ? [`${samplesOf(left)} without a value in both ${left === 1 ? "is" : "are"} left out.`] : [], subtitle: `n = ${rows.length}` };
      colour = colouring(name, { rows: a.length }, colorBy);
    } else {
      pairs = await pairsOf(name, model, data);
      const response = responseLabel(pairs.dataset);
      [xLabel, yLabel, unit] = [`Mean of predicted and reference ${response}`, `Predicted − reference ${response}`, pairs.dataset.responseUnit];
      colour = colouring(name, pairs.dataset, colorBy);
    }
    const { rows, ids, reference, predictions, notes } = pairs;
    const n = rows.length;
    if (n < 2) throw refuse("TOO_FEW_ROWS", `Limits of agreement need at least two samples with ${series ? "both values" : "a reference value and a prediction"}; there ${n === 1 ? "is 1" : "are none"}.`, "patworks:plot:NoReference");
    const { title, subtitle } = headings(name, options, { title: "Bland-Altman agreement", subtitle: pairs.subtitle });
    colour = coloursAt(colour, rows);
    const mean = reference.map((value, i) => (value + predictions[i]) / 2);
    const difference = predictions.map((value, i) => value - reference[i]);
    const { bias, sep: sd } = await predictionMetrics(reference, predictions);
    const limits = [bias - 1.96 * sd, bias + 1.96 * sd];
    const outside = Array.from(difference, (value) => value < limits[0] || value > limits[1]);
    const drawn = pointsAt({ x: mean, y: difference, ids, colour, beyond: farthest(outside, difference.map((value) => Math.abs(value - bias))) });
    notes.push(...drawn.notes);
    const beyond = ids.filter((_, i) => outside[i]);
    const [first, second] = series ? ["First", "Second"] : ["Predicted", "Reference"];
    return {
      figure: FORM,
      kind: "blandAltman",
      title,
      subtitle,
      panels: [{
        height: 380,
        x: { label: xLabel, domain: roomy(rangeOf(mean)) },
        y: { label: yLabel, domain: roomy(rangeOf(difference, limits, [0])) },
        ...(drawn.scale && { scale: drawn.scale }),
        marks: [{ mark: "rule", axis: "y", at: 0 }, { mark: "rule", axis: "y", at: bias, colour: "reference" }, ...limits.map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true })), drawn.points],
      }],
      legend: [...drawn.legend, { label: "Bias", colour: "reference", shape: "line" }, { label: "Bias ± 1.96 SD", colour: "limit", shape: "dash" }],
      card: [`Bias ${numberText(nearZero(bias, reference), unit)}  ·  SD ${numberText(sd, unit)}`, `95 % limits ${numberText(limits[0])} to ${numberText(limits[1], unit)}  ·  n = ${n}`],
      ...withNote(notes),
      says: `The difference ${first.toLowerCase()} minus ${second.toLowerCase()} of ${samplesOf(n)} over the mean of both: bias ${numberText(nearZero(bias, reference), unit)}, limits of agreement ${numberText(limits[0])} to ${numberText(limits[1], unit)}${colouredBy(colour)}; ${beyond.length ? `${beyond.length} ${beyond.length === 1 ? "is" : "are"} outside: ${someOf(beyond)}` : "none is outside"}.`,
      tables: [{ name: "Agreement", columns: [{ name: "Sample", values: ids }, { name: second, values: reference }, { name: first, values: predictions }, { name: "Mean", values: mean }, { name: "Difference", values: difference }, { name: "Outside limit", values: outside }, ...colourColumns(colour)] }],
      info: { n, bias, sd, limits, multiplier: 1.96, numOutside: beyond.length, colorKind: colour.kind },
    };
  }

  /** The residuals to look at: predicted minus reference as pairsOf() has them, or without a dataset a list of them: { values, ids, label, notes, subtitle }. */
  async function residualsGiven(name, model, data) {
    let found;
    if (data === undefined || data === null) {
      if (!isList(model)) throw refuse("INVALID_OPTION", `${name} takes a list of residuals, or a model and the samples it is to predict, ${name.replace("()", "(fitted, cal)")}; got ${model !== null && typeof model === "object" ? "an object without a dataset" : shown(model)}.`, "patworks:plot:Prediction");
      const odd = Array.prototype.findIndex.call(model, (value) => typeof value !== "number" || !Number.isFinite(value));
      if (odd >= 0) throw refuse("INVALID_OPTION", `The residuals given to ${name} are finite numbers; the one at place ${odd + 1} is ${shown(model[odd])}. Leave out what is missing.`, "patworks:plotting:InvalidData");
      found = { values: Float64Array.from(model), ids: Array.from(model, (_, i) => `Sample ${i + 1}`), label: "Residual", notes: [], subtitle: `n = ${model.length}`, whole: /^(Big)?(Ui|I)nt/.test(model.constructor.name) };
    } else {
      const pairs = await pairsOf(name, model, data);
      found = { values: pairs.predictions.map((value, i) => value - pairs.reference[i]), ids: pairs.ids, label: `Residual ${responseLabel(pairs.dataset)}`, notes: pairs.notes, subtitle: pairs.subtitle, whole: false };
    }
    if (found.values.length < 3) throw refuse("TOO_FEW_ROWS", `${name} needs at least three residuals; got ${found.values.length}.`, "patworks:plotting:TooFewSamples");
    return found;
  }

  /** The value below which a share p of a normal distribution lies (AS 241 of Wichura 1988, PPND16: 16 figures). */
  function normalQuantile(p) {
    const ratio = (above, below, r) => above.reduceRight((sum, c) => sum * r + c, 0) / below.reduceRight((sum, c) => sum * r + c, 0);
    const q = p - 0.5;
    if (Math.abs(q) <= 0.425) {
      return q * ratio(
        [3.387132872796366608, 133.14166789178437745, 1971.5909503065514427, 13731.693765509461125, 45921.953931549871457, 67265.770927008700853, 33430.575583588128105, 2509.0809287301226727],
        [1, 42.313330701600911252, 687.1870074920579083, 5394.1960214247511077, 21213.794301586595867, 39307.89580009271061, 28729.085735721942674, 5226.495278852854561],
        0.180625 - q * q,
      );
    }
    const r = Math.sqrt(-Math.log(q < 0 ? p : 1 - p));
    const value = r <= 5
      ? ratio(
        [1.42343711074968357734, 4.6303378461565452959, 5.7694972214606914055, 3.64784832476320460504, 1.27045825245236838258, 0.24178072517745061177, 0.0227238449892691845833, 7.7454501427834140764e-4],
        [1, 2.05319162663775882187, 1.6763848301838038494, 0.68976733498510000455, 0.14810397642748007459, 0.0151986665636164571966, 5.475938084995344946e-4, 1.05075007164441684324e-9],
        r - 1.6,
      )
      : ratio(
        [6.6579046435011037772, 5.4637849111641143699, 1.7848265399172913358, 0.29656057182850489123, 0.026532189526576123093, 0.0012426609473880784386, 2.71155556874348757815e-5, 2.01033439929228813265e-7],
        [1, 0.59983220655588793769, 0.13692988092273580531, 0.0148753612908506148525, 7.868691311456132591e-4, 1.8463183175100546818e-5, 1.4215117583164458887e-7, 2.04426310338993978564e-15],
        r - 5,
      );
    return q < 0 ? -value : value;
  }

  /**
   * qq(residuals, { addConfidenceBand, title, subtitle }), or qq(model,
   * dataset, { ... }) with `model` as in predicted(), one set: the residuals in
   * order against the quantiles of a normal distribution (plotting.QQPlot).
   * The places are the medians of the order statistics by Filliben (1975), the
   * line is the least-squares fit of the residuals on the quantiles.
   * `addConfidenceBand`: a probability (true: 0.95) that each point has of
   * lying in the band at its own place, a + b q -+ z (b / phi(q))
   * sqrt(p (1 - p) / n) (Fox 2016); not one that all of them have together.
   */
  async function qq(model, data, options) {
    const name = "plots.qq()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["addConfidenceBand", "title", "subtitle"]);
    const { addConfidenceBand: band = false } = options;
    if (typeof band !== "boolean" && !(typeof band === "number" && band > 0 && band < 1)) throw refuse("INVALID_OPTION", `addConfidenceBand of ${name} is true (0.95), a number between 0 and 1, or false; got ${shown(band)}.`);
    const { values, ids: given, label, notes, subtitle: about } = await residualsGiven(name, model, data);
    const { title, subtitle } = headings(name, options, { title: "Normal Q-Q", subtitle: about });
    const n = values.length;
    const order = Array.from(values.keys()).sort((i, j) => values[i] - values[j] || i - j);
    const ids = order.map((i) => given[i]);
    const y = Float64Array.from(order, (i) => values[i]);
    const last = 0.5 ** (1 / n);
    const p = Float64Array.from(y, (_, i) => (i === 0 ? 1 - last : i === n - 1 ? last : (i + 1 - 0.3175) / (n + 0.365)));
    const x = p.map(normalQuantile);
    const mean = (list) => list.reduce((sum, value) => sum + value, 0) / n;
    const [mx, my] = [mean(x), mean(y)];
    let [sxx, sxy, syy] = [0, 0, 0];
    // (Residuals that are all the same have no deviation, whatever their mean is rounded to.)
    if (y[n - 1] > y[0]) for (let i = 0; i < n; i++) [sxy, syy] = [sxy + (x[i] - mx) * (y[i] - my), syy + (y[i] - my) ** 2];
    for (let i = 0; i < n; i++) sxx += (x[i] - mx) ** 2;
    const slope = sxy / sxx;
    const intercept = my - slope * mx;
    const rValue = sxy / Math.sqrt(sxx * syy);
    const ends = [x[0], x[n - 1]];
    const line = ends.map((at) => intercept + slope * at);
    const lineLabel = `Normal line${Number.isNaN(rValue) ? "" : ` (R² = ${(rValue ** 2).toFixed(3)})`}`;
    const marks = [{ mark: "lines", x: ends, y: line, count: 1, colour: "reference", names: ["Normal line"], quiet: true }];
    const legend = [{ label: lineLabel, colour: "reference", shape: "line" }];
    let limits = null;
    let outside = null;
    const level = band === true ? 0.95 : band;
    if (level) {
      const z = normalQuantile((1 + level) / 2);
      const half = x.map((q, i) => z * (Math.abs(slope) / (Math.exp((-q * q) / 2) / Math.sqrt(2 * Math.PI))) * Math.sqrt((p[i] * (1 - p[i])) / n));
      limits = [-1, 1].map((side) => x.map((q, i) => intercept + slope * q + side * half[i]));
      outside = Array.from(y, (value, i) => value < limits[0][i] || value > limits[1][i]);
      marks.unshift({ mark: "band", x, low: limits[0], high: limits[1], colour: "muted" });
      legend.push({ label: `${percent(level)} pointwise normal band`, colour: "muted", shape: "area" });
    }
    const drawn = pointsAt({ x, y, ids, colour: { kind: "none", groups: [] }, beyond: outside ? farthest(outside, y.map((value, i) => Math.abs(value - intercept - slope * x[i]))) : [] });
    notes.push(...drawn.notes);
    const beyond = outside ? ids.filter((_, i) => outside[i]) : [];
    return {
      figure: FORM,
      kind: "qq",
      title,
      subtitle,
      panels: [{ height: 380, x: { label: "Normal quantile", domain: roomy(ends) }, y: { label, domain: roomy(rangeOf(y, line, ...(limits ?? []))) }, marks: [...marks, drawn.points] }],
      legend,
      card: [`n = ${n}  ·  R² ${numberText(rValue ** 2)}  ·  Slope ${numberText(slope)}`],
      ...withNote(notes),
      says: `${samplesOf(n)} by the size of their residuals, from ${fromTo(y)}, against the quantiles of a normal distribution; R² of the line ${numberText(rValue ** 2)}${outside ? `; ${beyond.length ? `${beyond.length} ${beyond.length === 1 ? "is" : "are"} outside the band: ${someOf(beyond)}` : "none is outside the band"}` : ""}.`,
      tables: [{ name: "Quantiles", columns: [{ name: "Sample", values: ids }, { name: "Normal quantile", values: x }, { name: "Residual", values: y }, ...(limits ? [{ name: "Band lower", values: limits[0] }, { name: "Band upper", values: limits[1] }, { name: "Outside band", values: outside }] : [])] }],
      info: { n, slope, intercept, rValue, confidenceLevel: level || null, numOutside: beyond.length },
    };
  }

  const BIN_RULES = ["auto", "fd", "doane", "scott", "rice", "sturges", "sqrt", "stone"];
  /** Bars in a histogram: more than a figure can show, and a rule for a width can ask for millions. */
  const MOST_BINS = 10000;

  /** How many of the numbers in order lie below `edge`, or at it too. */
  function countBelow(sorted, edge, at = false) {
    let [low, high] = [0, sorted.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle] < edge || (at && sorted[middle] === edge)) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  /** How many lie in each bin; the last one has its right edge too. */
  function countsIn(sorted, edges) {
    const below = Array.from(edges, (edge, i) => countBelow(sorted, edge, i === edges.length - 1));
    return below.slice(1).map((count, i) => count - below[i]);
  }
  /** `count` equal bins from `first` to `last`: the last edge is the largest value itself, or rounding would leave that out. */
  const evenEdges = (first, last, count) => Array.from({ length: count + 1 }, (_, i) => (i === count ? last : i * ((last - first) / count) + first));

  /** The width of the bins by a rule of NumPy's names (plotting.internal.histogramCounts); 0 where it gives none. */
  function binWidth(sorted, rule, { mean, second, third }) {
    const n = sorted.length;
    const range = sorted[n - 1] - sorted[0];
    const quantile = (share) => {
      const at = (n - 1) * share;
      const [left, right] = [sorted[Math.floor(at)], sorted[Math.ceil(at)]];
      const part = at - Math.floor(at);
      return part < 0.5 ? left + (right - left) * part : right - (right - left) * (1 - part);
    };
    const widths = {
      sqrt: () => range / Math.sqrt(n),
      sturges: () => range / (Math.log2(n) + 1),
      rice: () => range / (2 * n ** (1 / 3)),
      scott: () => ((24 * Math.sqrt(Math.PI)) / n) ** (1 / 3) * Math.sqrt(second),
      doane: () => (n > 2 && second > 0 ? range / (1 + Math.log2(n) + Math.log2(1 + Math.abs(third / second ** 1.5) / Math.sqrt((6 * (n - 2)) / ((n + 1) * (n + 3))))) : 0),
      fd: () => 2 * (quantile(0.75) - quantile(0.25)) * n ** (-1 / 3),
      auto: () => Math.min(Math.max(widths.fd(), widths.sqrt() / 2), widths.sturges()),
      // The number of bins with the least error by cross-validation (Rudemo 1982, Stone 1984).
      stone: () => {
        if (!range) return 0;
        let best = [Infinity, 1];
        for (let m = 1; m <= Math.max(100, Math.floor(Math.sqrt(n))); m++) {
          const squares = countsIn(sorted, evenEdges(sorted[0], sorted[n - 1], m)).reduce((sum, count) => sum + (count / n) ** 2, 0);
          const risk = (2 - (n + 1) * squares) / ((n - 1) * (range / m));
          if (risk < best[0]) best = [risk, m];
        }
        return range / best[1];
      },
    };
    return widths[rule]();
  }

  /** The edges of the bins that `bins` asks for: a rule, their number, or the edges themselves. */
  function edgesOf(name, sorted, bins, moments, whole) {
    const invalid = (text) => refuse("INVALID_OPTION", text, "patworks:plotting:InvalidBins");
    if (isList(bins)) {
      const edges = Array.from(bins);
      if (edges.length < 2 || edges.length > MOST_BINS + 1 || !edges.every(Number.isFinite) || edges.some((edge, i) => i && edge < edges[i - 1])) throw invalid(`bins of ${name}, as a list, are 2 to ${MOST_BINS + 1} edges, each at least as large as the one before; got ${shown(edges.length > 20 ? `${edges.length} numbers` : edges)}.`);
      return edges;
    }
    let [first, last] = [sorted[0], sorted.at(-1)];
    const known = typeof bins === "string" && BIN_RULES.includes(bins);
    if (!known && !(Number.isInteger(bins) && bins >= 1)) throw invalid(`bins of ${name} is a rule (${BIN_RULES.join(", ")}), a whole number of bins from 1, or a list of edges; got ${shown(bins)}.`);
    let count = bins;
    if (known) {
      let width = binWidth(sorted, bins, moments);
      if (whole && width && width < 1) width = 1; // (no bin of whole numbers is narrower than they lie apart)
      count = width ? Math.ceil((last - first || 1) / width) : 1;
    }
    if (first === last) [first, last] = [first - 0.5, last + 0.5];
    if (!(count <= MOST_BINS)) throw invalid(`${known ? `The rule ${shown(bins)} asks for ${count}` : `Got ${bins}`} bins, and ${name} draws at most ${MOST_BINS}: ${known ? "a few values lie very far from the others; give" : "give"} fewer as a number, or "auto".`);
    const edges = evenEdges(first, last, count);
    if (edges.some((edge, i) => i && edge <= edges[i - 1])) throw invalid(`${count} bins are too many for residuals from ${sorted[0]} to ${sorted.at(-1)}: their edges fall together.`);
    return edges;
  }

  /**
   * residualDistribution(residuals, { bins, density, title, subtitle }), or
   * residualDistribution(model, dataset, { ... }) with `model` as in
   * predicted(), one set: how the residuals are spread, as a histogram with
   * the normal curve of their mean and standard deviation (n - 1), and their
   * skewness and excess kurtosis, both without correction for n
   * (plotting.ResidualDistributionPlot). `bins`: a rule ("auto", "fd",
   * "doane", "scott", "rice", "sturges", "sqrt", "stone"), a number of bins or
   * their edges. `density: false`: the bars are counts, and there is no curve.
   */
  async function residualDistribution(model, data, options) {
    const name = "plots.residualDistribution()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["bins", "density", "title", "subtitle"]);
    const { bins = "auto", density = true } = options;
    if (typeof density !== "boolean") throw refuse("INVALID_OPTION", `density of ${name} is true or false; got ${shown(density)}.`);
    const { values, ids, label, notes, subtitle: about, whole } = await residualsGiven(name, model, data);
    const { title, subtitle } = headings(name, options, { title: "Residual distribution", subtitle: about });
    const n = values.length;
    const sorted = values.slice().sort();
    const same = sorted[0] === sorted[n - 1];
    const mean = same ? sorted[0] : values.reduce((sum, value) => sum + value, 0) / n;
    const moment = (power) => values.reduce((sum, value) => sum + (value - mean) ** power, 0) / n;
    const [second, third, fourth] = [2, 3, 4].map(moment);
    const sd = Math.sqrt((second * n) / (n - 1));
    const flat = second <= (Number.EPSILON * mean) ** 2;
    const [skewness, kurtosis] = flat ? [NaN, NaN] : [third / second ** 1.5, fourth / second ** 2 - 3];
    const edges = edgesOf(name, sorted, bins, { mean, second, third }, whole);
    const counts = countsIn(sorted, edges);
    const inside = counts.reduce((sum, count) => sum + count, 0);
    const heights = Float64Array.from(counts, (count, i) => (density ? count / (edges[i + 1] - edges[i]) / inside : count));
    if (inside < n) notes.push(`${samplesOf(n - inside)} ${n - inside === 1 ? "lies" : "lie"} outside the edges that were given, and in no bar.`);
    const names = counts.map((_, i) => `${numberText(edges[i])} to ${numberText(edges[i + 1])}`);

    const marks = [{ mark: "bars", at: counts.map((_, i) => (edges[i] + edges[i + 1]) / 2), to: heights, thick: counts.map((_, i) => edges[i + 1] - edges[i]), touching: true, colour: 1, names }, { mark: "rule", axis: "x", at: 0 }];
    const legend = [];
    let curve = null;
    if (density && sd > 0) {
      const x = Float64Array.from({ length: 200 }, (_, i) => (i === 199 ? sorted[n - 1] : i * ((sorted[n - 1] - sorted[0]) / 199) + sorted[0]));
      curve = { x, y: x.map((at) => Math.exp(-0.5 * ((at - mean) / sd) ** 2) / (Math.sqrt(2 * Math.PI) * sd)) };
      marks.push({ mark: "lines", ...curve, count: 1, colour: 2, names: ["Normal curve"] });
      legend.push({ label: "Residuals", colour: 1, shape: "square" }, { label: `Normal (mean ${numberText(mean)}, SD ${numberText(sd)})`, colour: 2, shape: "line" });
    }
    const top = rangeOf(heights, curve?.y ?? [])?.[1] || 1;
    return {
      figure: FORM,
      kind: "residualDistribution",
      title,
      subtitle,
      panels: [{ x: { label, domain: roomy(rangeOf(edges, curve?.x ?? [])) }, y: { label: density ? "Probability density" : "Count", domain: [0, 1.05 * top] }, marks }],
      legend,
      card: [`n = ${n}  ·  Mean ${numberText(mean)}  ·  SD ${numberText(sd)}`, `Skewness ${numberText(skewness)}  ·  Kurtosis ${numberText(kurtosis)}`],
      ...withNote(notes),
      says: `How the residuals of ${samplesOf(n)} are spread, from ${fromTo(values)}, in ${counts.length} ${counts.length === 1 ? "bar" : "bars"}${curve ? " with the normal curve" : ""}: mean ${numberText(mean)}, standard deviation ${numberText(sd)}, skewness ${numberText(skewness)}, kurtosis ${numberText(kurtosis)}.`,
      tables: [
        { name: "Bins", columns: [{ name: "From", values: edges.slice(0, -1) }, { name: "To", values: edges.slice(1) }, { name: "Count", values: counts }, ...(density ? [{ name: "Density", values: heights }] : [])] },
        ...(curve ? [{ name: "Normal curve", columns: [{ name: "Residual", values: curve.x }, { name: "Density", values: curve.y }] }] : []),
        { name: "Residuals", columns: [{ name: "Sample", values: ids }, { name: "Residual", values }] },
      ],
      info: { n, mean, sd, skewness, kurtosis, numBins: counts.length, edges, numOutside: n - inside },
    };
  }

  /**
   * intervals(model, dataset, { lower, upper, coverage, title, subtitle }):
   * each prediction with its interval against the reference value, the samples
   * whose interval misses that value, the share that is covered and the mean
   * width (patworks.plot.intervals). `model`: a fitted one with
   * predictInterval() (splitConformal(), gaussianProcess()), or what that
   * gave; or any of predicted(), one set, with `lower` and `upper`, one number
   * per sample. `coverage`: passed to predictInterval(), else only written
   * beside what was reached. A sample without a reference value, a prediction
   * or an interval is left out; an interval without an end covers everything
   * on that side, and has no part in the mean width.
   */
  async function intervals(model, data, options) {
    const name = "plots.intervals()";
    options ??= {};
    onlyOptions(name, options, ["lower", "upper", "coverage", "title", "subtitle"]);
    const invalid = (text) => refuse("INVALID_OPTION", text, "patworks:plot:Intervals");
    const { lower, upper, coverage } = options;
    const given = [lower, upper].map((limit) => limit !== undefined && limit !== null);
    if (given[0] !== given[1]) throw invalid(`${name} needs both lower and upper, or neither; got only ${given[0] ? "lower" : "upper"}.`);
    if (coverage !== undefined && !(typeof coverage === "number" && coverage > 0 && coverage < 1)) throw invalid(`coverage of ${name} is a number between 0 and 1; got ${shown(coverage)}.`);
    const dataset = datasetOf(name, data);
    let source = model;
    let limits;
    let nominal = coverage ?? NaN;
    let from = "explicit";
    if (given[0]) {
      limits = [lower, upper].map((limit, k) => {
        const what = ["lower", "upper"][k];
        if (!isList(limit) || limit.length !== dataset.rows) throw invalid(`${what} of ${name} needs one number per sample: ${dataset.rows}${isList(limit) ? `, not ${limit.length}` : `; got ${shown(limit)}`}.`);
        if (!Array.prototype.every.call(limit, (value) => value === null || typeof value === "number")) throw invalid(`${what} of ${name} is a list of numbers, one per sample.`);
        return Float64Array.from(limit, (value) => value ?? NaN);
      });
    } else {
      let found = model;
      if (typeof model?.predictInterval === "function") {
        found = await model.predictInterval(dataset, coverage === undefined ? {} : { coverage });
        from = "model";
      } else if (!isPredictions(model) || !isList(model.lower) || !isList(model.upper)) {
        if (typeof model?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:Intervals");
        throw refuse("UNSUPPORTED_MODEL", `${name} got no intervals: ${model?.modelType ? `${model.modelType} has no predictInterval()` : "this has none"}. Give lower and upper, or a model that has them: await pw.splitConformal(template).fit(cal).`, "patworks:plot:Intervals");
      } else {
        from = "predictions";
        if (coverage !== undefined && coverage !== model.coverage) throw invalid(`These intervals were made before${Number.isFinite(model.coverage) ? `, for a coverage of ${model.coverage}` : ""}: coverage is an option of the predictInterval() that makes them.`);
      }
      // (By their ids, as the predictions.)
      const { ids, responseName, responseNames } = found;
      limits = await Promise.all([found.lower, found.upper].map(async (values) => Float64Array.from((await predictionsOf(name, { ids, values, responseName, responseNames }, dataset)).values)));
      nominal = found.coverage ?? NaN;
      source = { ids, values: found.values, responseName, responseNames, warnings: found.warnings };
    }
    const pairs = await pairsOf(name, source, dataset);
    const notes = pairs.notes;
    if (pairs.rows.some((i) => limits[0][i] > limits[1][i])) {
      const i = pairs.rows.find((row) => limits[0][row] > limits[1][row]);
      throw invalid(`lower must not lie above upper: it does for ${dataset.ids[i]}, ${limits[0][i]} and ${limits[1][i]}.`);
    }
    const all = pairs.rows.map((_, k) => k);
    const at = all.filter((k) => !limits.some((limit) => Number.isNaN(limit[pairs.rows[k]]))).sort((a, b) => pairs.reference[a] - pairs.reference[b] || a - b);
    if (!at.length) throw invalid(`No sample with a reference value and a prediction has an interval.`);
    if (at.length < all.length) notes.push(`${samplesOf(all.length - at.length)} without an interval ${all.length - at.length === 1 ? "is" : "are"} left out.`);
    const n = at.length;
    const ids = at.map((k) => pairs.ids[k]);
    const [reference, predictions] = [pairs.reference, pairs.predictions].map((list) => Float64Array.from(at, (k) => list[k]));
    const [low, high] = limits.map((limit) => Float64Array.from(at, (k) => limit[pairs.rows[k]]));
    const width = high.map((value, i) => value - low[i]);
    const covered = Array.from(reference, (value, i) => value >= low[i] && value <= high[i]);
    const missed = covered.filter((yes) => !yes).length;
    const reached = (n - missed) / n;
    const finite = width.filter(Number.isFinite);
    const meanWidth = finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : NaN;
    if (finite.length < n) notes.push(`${n - finite.length === n ? "No interval has" : n - finite.length === 1 ? "1 interval does not have" : `${n - finite.length} intervals do not have`} two ends${given[0] ? "" : ": there are too few calibration samples for this coverage"}. ${finite.length ? "The mean width is of the others." : ""}`.trim());
    // (The subtitle of a model's own predictions: what the model is.)
    const described = given[0] ? "" : describePredictor(model);
    const { title, subtitle } = headings(name, options, { title: "Prediction intervals", subtitle: [...(described ? [described] : []), pairs.subtitle].join("  ·  ") });

    const domain = roomy(rangeOf(reference, predictions, low, high));
    const { rows } = pointsAt({ x: reference, y: predictions, ids, colour: { kind: "none", groups: [] } }).points;
    const outside = covered.map((yes) => !yes);
    const colour = missed ? { kind: "categorical", values: outside.map((yes) => (yes ? "Outside interval" : "Covered")), groups: ["Covered", "Outside interval"].filter((group) => (group === "Covered" ? missed < n : true)) } : { kind: "none", groups: [] };
    const styles = new Map([["Covered", { colour: 1, shape: "circle" }], ["Outside interval", { colour: 2, shape: "square" }]]);
    const beyond = farthest(outside, reference.map((value, i) => Math.max(low[i] - value, value - high[i])));
    const drawn = pointsAt({ x: reference, y: predictions, ids, colour, beyond, styles });
    notes.push(...drawn.notes);
    const shownRows = missed ? drawn.points.rows : rows;
    const pick = (list) => Float64Array.from(shownRows, (i) => list[i]);
    const unit = dataset.responseUnit;
    const response = responseLabel(dataset);
    const names = beyond.map((i) => ids[i]);
    return {
      figure: FORM,
      kind: "intervals",
      title,
      subtitle,
      panels: [{
        height: 420,
        aspect: "equal",
        x: { label: `Reference ${response}`, domain },
        y: { label: `Predicted ${response}`, domain: domain.slice() },
        marks: [
          { mark: "rule", slope: 1, intercept: 0, colour: "reference" },
          // (One without an end goes to that of the axis.)
          { mark: "errors", x: pick(reference), y: pick(predictions), low: pick(low).map((value) => Math.max(value, domain[0])), high: pick(high).map((value) => Math.min(value, domain[1])), colour: shownRows.map((i) => (covered[i] ? 1 : 2)), names: shownRows.map((i) => ids[i]), rows: shownRows.slice() },
          drawn.points,
        ],
      }],
      legend: [...(missed ? [...styles].map(([label, look]) => ({ label: `${label} (${label === "Covered" ? n - missed : missed})`, ...look })) : [{ label: `Covered (${n})`, colour: 1, shape: "circle" }]), { label: "Predicted = reference", colour: "reference", shape: "line" }],
      card: [`Coverage ${numberText(100 * reached)} %${Number.isFinite(nominal) ? ` (nominal ${numberText(100 * nominal)} %)` : ""}`, `Mean width ${numberText(meanWidth, unit)}  ·  n = ${n}`],
      ...withNote(notes),
      says: `The predictions of ${samplesOf(n)} with their intervals against the reference values of ${response}: ${numberText(100 * reached)} % of the intervals hold the reference value${Number.isFinite(nominal) ? `, where ${numberText(100 * nominal)} % should` : ""}; ${names.length ? `not that of ${someOf(names)}` : "none misses it"}.`,
      tables: [{ name: "Intervals", columns: [{ name: "Sample", values: ids }, { name: "Reference", values: reference }, { name: "Predicted", values: predictions }, { name: "Lower", values: low }, { name: "Upper", values: high }, { name: "Width", values: width }, { name: "Covered", values: covered }] }],
      info: { n, coverage: reached, nominalCoverage: nominal, meanWidth, numMissed: missed, source: from, limits: domain.slice() },
    };
  }

  /**
   * innerRelation(model, dataset, { components, colorBy, title, subtitle }):
   * the X score t of each sample against its Y score u on one component of a
   * fitted pls(), or on several, a panel each (patworks.plot.innerRelation,
   * plotting.InnerRelationsPlot). `components`: a number from 1, or a list.
   * The scores are those of fitted.plsInnerRelations(). The line is the
   * least-squares one through the samples that the model was fitted on, where
   * the dataset has at least two of them, so that others cannot move it; else
   * through all that are drawn. Where the dataset has several parts of a
   * study, each has its colour unless `colorBy` asks for another.
   */
  async function innerRelation(model, data, options) {
    const name = "plots.innerRelation()";
    options ??= {};
    onlyOptions(name, options, ["components", "colorBy", "title", "subtitle"]);
    const { components = 1 } = options;
    const wanted = isList(components) ? Array.from(components) : [components];
    if (!wanted.length || !wanted.every((c) => Number.isInteger(c) && c >= 1) || new Set(wanted).size < wanted.length) throw refuse("INVALID_OPTION", `components of ${name} is a whole number from 1, or a list of different ones; got ${shown(isList(components) ? wanted : components)}.`, "patworks:plotting:InvalidComponents");
    if (wanted.length > LIMITS.panels) throw refuse("INVALID_OPTION", `${name} draws at most ${LIMITS.panels} components; got ${wanted.length}.`, "patworks:plotting:InvalidComponents");
    if (typeof model?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:diagnostics:InvalidModel");
    if (typeof model?.plsInnerRelations !== "function") throw refuse("UNSUPPORTED_MODEL", `${name} shows the X and Y scores of a fitted pls(); ${model?.modelType ? `${model.modelType} has none` : `got ${model !== null && typeof model === "object" ? "an object that is no fitted model" : shown(model)}`}.`, "patworks:diagnostics:InvalidModel");
    const whole = datasetOf(name, data);
    const known = whole.ids.map((_, i) => i).filter((i) => Number.isFinite(whole.y[i]));
    if (known.length < 2) throw refuse("TOO_FEW_ROWS", `${name} needs at least two samples with reference values, for their Y scores; ${whole.name || "the dataset"} has ${known.length}.`, known.length ? "patworks:plot:TooFewSamples" : "patworks:plot:NoReference");
    if (model.modelType === "pls1" && wanted.some((c) => c > model.components)) throw refuse("INVALID_OPTION", `The model has ${model.components} ${model.components === 1 ? "component" : "components"}; ${name} was asked for ${someOf(wanted)}.`, "patworks:plot:Components");
    const several = new Set(known.map((i) => whole.roles[i])).size > 1;
    const colour = coloursAt(colouring(name, whole, options.colorBy ?? (several ? "role" : undefined)), known);
    const dataset = known.length < whole.rows ? whole.take(known) : whole;
    const { ids, roles } = dataset;
    const n = ids.length;
    const relation = await model.plsInnerRelations(dataset, { components: wanted });
    const { title, subtitle } = headings(name, options, { title: wanted.length > 1 ? "Inner relations" : "Inner relation", subtitle: [describePredictor(model), describeData(whole), ...(n < whole.rows ? [`${n} with reference`] : [])].join("  ·  ") });

    const notes = [];
    const undefinedOnes = wanted.filter((_, k) => !relation.validComponents[k]);
    if (undefinedOnes.length === wanted.length) throw refuse("INVALID_OPTION", `${wanted.length > 1 ? `Components ${someOf(wanted)} have` : `Component ${wanted[0]} has`} no Y score: the component is not stable, or the response has no part in it.`, "patworks:plot:InvalidComponent");
    if (undefinedOnes.length) notes.push(`LV ${someOf(undefinedOnes)} ${undefinedOnes.length > 1 ? "have" : "has"} no Y score, and no panel.`);
    const trained = new Set(model.trainIds);
    const fittedOn = ids.map((_, i) => i).filter((i) => trained.has(ids[i]));
    const own = fittedOn.length >= 2;
    const through = own ? fittedOn : ids.map((_, i) => i);
    const parts = [...new Set(roles)].sort((a, b) => rankOf(a) - rankOf(b)).map((role) => ({ role, rows: ids.map((_, i) => i).filter((i) => roles[i] === role) }));
    const mean = (list, rows) => rows.reduce((sum, i) => sum + list[i], 0) / rows.length;
    /** Sums of squares and products of some samples around their means. */
    const about = (t, u, rows) => {
      const [mt, mu] = [mean(t, rows), mean(u, rows)];
      return rows.reduce((sums, i) => ({ ...sums, tt: sums.tt + (t[i] - mt) ** 2, tu: sums.tu + (t[i] - mt) * (u[i] - mu), uu: sums.uu + (u[i] - mu) ** 2 }), { mt, mu, tt: 0, tu: 0, uu: 0 });
    };
    const lines = [];
    const sets = [];
    const panels = [];
    const scores = [];
    let drawn;
    for (const [k, component] of wanted.entries()) {
      if (!relation.validComponents[k]) continue;
      const [t, u] = [relation.xScores, relation.yScores].map((list) => Float64Array.from(list, (row) => row[k]));
      scores.push({ name: `t${component}`, values: t }, { name: `u${component}`, values: u });
      const { mt, mu, tt, tu } = about(t, u, through);
      const slope = tt > 0 ? tu / tt : NaN;
      const intercept = mu - slope * mt;
      /** How well the line fits some samples. */
      const fit = (rows) => {
        const { tt: ownT, tu: both, uu } = about(t, u, rows);
        const squares = rows.reduce((sum, i) => sum + (u[i] - slope * t[i] - intercept) ** 2, 0);
        return { n: rows.length, correlation: ownT > 0 && uu > 0 ? Math.max(-1, Math.min(1, both / Math.sqrt(ownT * uu))) : NaN, r2: uu > 0 ? 1 - squares / uu : NaN, rmse: Math.sqrt(squares / rows.length) };
      };
      lines.push({ component, slope, intercept, ...fit(through) });
      for (const { role, rows } of parts) sets.push({ component, set: role, ...fit(rows) });
      drawn = pointsAt({ x: t, y: u, ids, colour });
      const [low, high] = roomy(rangeOf(t));
      const line = Number.isNaN(slope) ? null : { mark: "lines", x: [low, high], y: [low, high].map((at) => intercept + slope * at), count: 1, colour: "reference", quiet: true };
      panels.push({
        ...(wanted.length > 1 && { title: `LV${component}` }),
        height: wanted.length > 1 ? 290 : 380,
        x: { label: `t${component} (X score, LV${component})`, domain: [low, high] },
        y: { label: `u${component} (Y score, LV${component})`, domain: roomy(rangeOf(u, line?.y ?? [])) },
        ...(drawn.scale && { scale: drawn.scale }),
        marks: [{ mark: "rule", axis: "x", at: 0 }, { mark: "rule", axis: "y", at: 0 }, ...(line ? [line] : []), drawn.points],
      });
    }
    notes.push(...drawn.notes);
    if (!own && trained.size) notes.push("The line is that of the samples drawn, of which the model was fitted on none or one.");
    const others = own && through.length < n;
    const card = lines.map(({ component, slope, r2 }) => `${wanted.length > 1 ? `LV${component}: ` : ""}Slope ${numberText(slope)}  ·  R² ${numberText(r2)}`);
    if (wanted.length === 1 && parts.length > 1) card.push(...sets.slice(0, LIMITS.card - 1).map(({ set, correlation, rmse, n: count }) => `${set}: r ${numberText(correlation)}  ·  RMSE of u ${numberText(rmse)}  ·  n = ${count}`));
    if (wanted.length === 1 && parts.length > LIMITS.card - 1) notes.push(`Above are the first ${LIMITS.card - 1} of ${parts.length} parts of the study; the table Sets has all.`);
    if (lines.length > LIMITS.card) notes.push(`Above are the lines of the first ${LIMITS.card} of ${lines.length} components; the table Lines has all.`);
    const columns = [["N", "n"], ["r", "correlation"], ["R2", "r2"], ["RMSE", "rmse"]];
    return {
      figure: FORM,
      kind: "innerRelation",
      title,
      subtitle,
      panels,
      legend: [...drawn.legend, { label: others ? "Line of the samples that the model was fitted on" : "Inner regression", colour: "reference", shape: "line" }],
      card: card.slice(0, LIMITS.card),
      ...withNote(notes),
      says: `The Y score of ${samplesOf(n)} over the X score${lines.length > 1 ? `, a panel for each of ${lines.length} components` : `, component ${lines[0].component}`}${colouredBy(colour)}: ${lines.slice(0, 4).map(({ component, slope, r2 }) => `LV${component}, slope ${numberText(slope)}, R² ${numberText(r2)}`).join("; ")}${lines.length > 4 ? "; and others" : ""}.`,
      tables: [
        { name: "Scores", columns: [{ name: "Sample", values: ids }, { name: "Row", values: known.map((i) => i + 1), quiet: true }, ...scores, ...colourColumns(colour)] },
        { name: "Lines", columns: [["Component", "component"], ["Slope", "slope"], ["Intercept", "intercept"], ...columns].map(([column, field]) => ({ name: column, values: lines.map((row) => row[field]) })) },
        { name: "Sets", columns: [["Component", "component"], ["Set", "set"], ...columns].map(([column, field]) => ({ name: column, values: sets.map((row) => row[field]) })) },
      ],
      info: { lines, sets, lineOf: own ? "fitted" : "drawn", scoreDefinition: relation.scoreDefinition, numSamples: n, numLeftOut: whole.rows - n, colorKind: colour.kind },
    };
  }

  // -------------------------------------------------------------- outliers

  /** Those of each name in `options` that are not what they must be, refused. */
  function checkedLimits(name, { confidence = 0.95, numLabels = 5 }) {
    if (!(typeof confidence === "number" && confidence > 0 && confidence < 1)) throw refuse("INVALID_OPTION", `confidence of ${name} is a number between 0 and 1; got ${shown(confidence)}.`);
    if (!Number.isInteger(numLabels) || numLabels < 0) throw refuse("INVALID_OPTION", `numLabels of ${name} is a whole number from 0; got ${shown(numLabels)}.`);
    return { confidence, numLabels };
  }

  /** What `model` is, where a function cannot draw it. */
  const whatIs = (model) => (typeof model?.modelType === "string" ? `${model.modelType} has none` : `got ${model !== null && typeof model === "object" ? "an object that is no such model" : shown(model)}`);
  const isPca = (model) => typeof model?.transformLatent === "function";
  const mustBeFitted = (name, model, id) => {
    if (typeof model?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, id);
  };
  /** The subtitle of a figure about samples and a model, a PCA too. */
  const aboutModel = (model, dataset) => [isPca(model) ? describeModel({ modelType: "PCA" }, model.numComponentsFitted, "PC") : describePredictor(model) || model.steps?.at(-1)?.op, describeData(dataset)].filter(Boolean).join("  ·  ");

  /** The places in `dataset` of the samples that a model was fitted on, in its order; null when one is not there. */
  function placesOfFit(model, dataset) {
    const place = new Map(dataset.ids.map((id, i) => [id, i]));
    const rows = (model.trainIds ?? []).map((id) => place.get(id));
    return rows.length && !rows.includes(undefined) ? rows : null;
  }

  /** What `call` says of the samples that a model was fitted on. Where these are not in the data, or not as they were, the engine speaks of all of them in their order, which is not what a figure asks for. */
  async function ofFitted(name, model, call) {
    try {
      return await call();
    } catch (error) {
      if (error?.code !== "NOT_CALIBRATION" || /Every training row needs/.test(error.message)) throw error; // (that one names a sample without a class)
      throw withoutFitted(name, model);
    }
  }
  const withoutFitted = (name, model) => refuse("NOT_CALIBRATION", `${name} needs the samples that the model was fitted on among the data${model.trainIds?.length ? ` (${someOf(model.trainIds, 3)})` : ""}, with the spectra and the ${model.modelType === "plsda" ? "classes" : "reference values"} that they had then. Give the whole study.`, "patworks:diagnostics:InfluenceCalibrationOnly");

  /** sampleDiagnostics() of a dataset in which the samples that the model was fitted on stand at `places`, in any order: it takes them in that of the fit. Its rows are in the order of the dataset. */
  async function diagnosed(name, model, dataset, places, confidence) {
    const ask = (data) => ofFitted(name, model, () => model.sampleDiagnostics(data, { confidence, ...(places && { trainingRows: model.trainIds.slice() }) }));
    if (!places || places.every((row, k) => k === 0 || row > places[k - 1])) return ask(dataset);
    const own = new Set(places);
    const order = [...places, ...dataset.ids.map((_, i) => i).filter((i) => !own.has(i))];
    const found = await ask(dataset.take(order));
    const rows = new Array(order.length);
    order.forEach((i, k) => (rows[i] = { ...found.rows[k], position: i }));
    return { ...found, rows };
  }

  /**
   * The pcr() whose first part is a fitted pw.pca(): it has the limits, which
   * a PCA alone cannot give, as it does not keep the spectra it was fitted on.
   * They are looked for by their ids in each of `given`, and must be the same.
   */
  async function pcrOf(name, model, given) {
    if (model.numMissing) throw refuse("UNSUPPORTED_MODEL", `${name} has no limits for a PCA that was fitted on spectra with gaps.`, "patworks:plot:UnsupportedModel");
    const strongest = Math.sqrt(rangeOf(model.explainedVariance)[1]);
    const components = model.explainedVariance.filter((v) => Math.sqrt(v) > 1e-12 * strongest).length;
    if (!components) throw refuse("UNSUPPORTED_MODEL", `${name}: the spectra that this PCA was fitted on are all the same, and have no limits.`, "patworks:plot:UnsupportedModel");
    for (const data of given) {
      const rows = data && placesOfFit(model, data);
      if (!rows) continue;
      const { axis, axisUnit, X, ids } = data.take(rows);
      const twin = await pipeline(pcr({ components })).fit(new Dataset({ name: "", axis, axisUnit, X, ids, y: Float64Array.from(rows.keys()), roles: ids.map(() => "calibration") }));
      const { explainedVarianceRatio: ratio } = await twin.latentVariables();
      const alike = (a, b) => a.length <= b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(...rangeOf(a).map(Math.abs)));
      if (alike(twin.xMean, model.mean) && alike(Float64Array.from(ratio), model.explainedVarianceRatio)) return twin;
    }
    throw refuse("NOT_CALIBRATION", `The limits of ${name} come from the samples that the PCA was fitted on, and pw.pca() does not keep them: give data that has them (${someOf(model.trainIds, 3)}), unchanged, or give them as calibration where that is an option.`, "patworks:plot:LimitReference");
  }

  const Q_LIMITS = { "jackson-mudholkar": "q", "chi-square": "qChiSquare", percentile: "qPercentile" };
  /**
   * Hotelling T2 and Q of every sample, and one limit of each for all of them:
   * that of T2 for a new sample. { t2, q, limits: { t2, t2Calibration, q },
   * components, unit, reference (whose limits they are), notes }.
   */
  async function distancesOf(name, model, dataset, { calibration, confidence, qLimitMethod = "jackson-mudholkar" }) {
    if (!Object.hasOwn(Q_LIMITS, qLimitMethod)) throw refuse("INVALID_OPTION", `qLimitMethod of ${name} must be ${Object.keys(Q_LIMITS).map((one) => `"${one}"`).join(", ")}; got ${shown(qLimitMethod)}.`);
    const other = calibration === undefined || calibration === null ? null : calibration;
    if (other && !(other instanceof Dataset)) throw refuse("INVALID_OPTION", `calibration of ${name} is a dataset; got ${shown(calibration)}.`, "patworks:plot:Data");
    mustBeFitted(name, model, "patworks:plot:UnsupportedModel");
    if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one sample; this dataset has none.`, "patworks:plot:Data");
    const own = `the ${model?.trainIds?.length} samples that the model was fitted on`;
    if (model?.modelType === "plsda") {
      if (other || qLimitMethod !== "jackson-mudholkar") throw refuse("UNSUPPORTED_MODEL", `${name} of a plsda() has the limits of the samples it was fitted on, that of Q by Jackson and Mudholkar: ${other ? "calibration" : "qLimitMethod"} is an option for pls(), pcr() and pw.pca().`, "patworks:plot:UnsupportedModel");
      const places = placesOfFit(model, dataset);
      if (!places) throw refuse("NOT_CALIBRATION", `The limits of ${name} come from the samples that the plsda() was fitted on: give data that has them (${someOf(model.trainIds, 3)}), as in ${name.replace("()", "(fitted, data)")} with the whole study.`, "patworks:plot:LimitReference");
      const { rows, limits } = await diagnosed(name, model, dataset, places, confidence);
      return { t2: Float64Array.from(rows, (row) => row.t2), q: Float64Array.from(rows, (row) => row.q), limits: { t2: limits.t2Prediction, t2Calibration: limits.t2Calibration, q: limits.q }, components: limits.stableComponents, unit: "LV", reference: own, notes: [] };
    }
    if (!isPca(model) && !(["pls1", "pcr"].includes(model?.modelType) && typeof model.diagnostics === "function")) throw refuse("UNSUPPORTED_MODEL", `${name} needs Hotelling T² and Q with their limits, which pls(), pcr(), plsda() and pw.pca() have: ${whatIs(model)}.`, "patworks:plot:UnsupportedModel");
    const fitted = isPca(model) ? await pcrOf(name, model, [other, dataset]) : model;
    const { rows, limits, components, warnings = [] } = await fitted.diagnostics(dataset, { confidence });
    let q = limits[Q_LIMITS[qLimitMethod]];
    // (What a limit that does not exist means is said below; no figure shows DModX.)
    const notes = warnings.filter((text) => !/UndefinedDecision/.test(text));
    if (other) {
      const X = modelInput(fitted, other, `calibration of ${name}`);
      ({ limits: { [Q_LIMITS[qLimitMethod]]: q } } = engineCall("DIAGNOSTICS_FAILED", () => outlierStatistics(fitted.model, X, other.rows, new Float64Array(0), 0, confidence)));
    }
    if (!Number.isFinite(q)) notes.push(`Q has no limit: the model describes the ${other ? "samples given as calibration" : "samples it was fitted on"} completely, and leaves nothing to compare with.`);
    if (!Number.isFinite(limits.t2)) notes.push("T² has no limit: the model has as many components as it was fitted on samples.");
    return {
      t2: Float64Array.from(rows, (row) => row.t2),
      q: Float64Array.from(rows, (row) => row.q),
      limits: { t2: limits.t2, t2Calibration: limits.t2Calibration, q },
      components,
      unit: isPca(model) || model.modelType === "pcr" ? "PC" : "LV",
      reference: other ? `Q: the ${other.rows} samples given as calibration; T²: ${own}` : own,
      notes,
    };
  }
  /** A domain from zero up to the largest value or the limit, with room below for the points that lie at zero. */
  const aboveZero = (values, limit) => {
    const top = 1.08 * (rangeOf(values, [limit])?.[1] || 1);
    return [-0.03 * top, top];
  };
  /** The larger of how far over their limits two values are, a limit that does not exist aside. */
  const beyondLimits = (...shares) => shares.reduce((most, share) => (share > most ? share : most), -Infinity);

  /** The calibration samples among the data, for what is defined of them alone, each with its reference value: those the model was fitted on by their ids, else those with that role, else all. { data, rows (their places) }. */
  function calibrationAmong(name, model, dataset) {
    let rows = placesOfFit(model, dataset);
    const known = Boolean(rows);
    if (!known) {
      const all = dataset.ids.map((_, i) => i);
      const own = all.filter((i) => dataset.roles[i].toLowerCase() === "calibration");
      rows = own.length ? own : all;
    }
    const without = rows.filter((i) => !Number.isFinite(dataset.y[i])).map((i) => dataset.ids[i]);
    if (without.length && !known) throw withoutFitted(name, model);
    if (without.length) throw refuse("MISSING_RESPONSES", `${name} needs the reference values of the samples that the model was fitted on; ${someOf(without)} ${without.length > 1 ? "have" : "has"} none.`, "patworks:plot:NoReference");
    return { data: dataset.take(rows), rows };
  }

  const QUADRANTS = ["regular", "good leverage", "orthogonal outlier", "bad leverage"];
  /**
   * outlierMap(model, dataset, { calibration, confidence, qLimitMethod,
   * colorBy, numLabels, title, subtitle }): Hotelling T2 (how far a sample is
   * from the middle, within the model) against Q (how much of its spectrum the
   * model does not describe), with a limit for each (patworks.plot.outlierMap).
   * `model`: a fitted pls(), pcr(), plsda() or pw.pca(). There is one limit of
   * T2 for every sample, that for new ones, also for those the model was
   * fitted on. The limits are of the samples that the model was fitted on;
   * `calibration`, another dataset, sets that of Q. `qLimitMethod`:
   * "jackson-mudholkar", "chi-square" or "percentile".
   */
  async function outlierMap(model, data, options) {
    const name = "plots.outlierMap()";
    options ??= {};
    onlyOptions(name, options, ["calibration", "confidence", "qLimitMethod", "colorBy", "numLabels", "title", "subtitle"]);
    const { confidence, numLabels } = checkedLimits(name, options);
    const dataset = datasetOf(name, data);
    const colour = colouring(name, dataset, options.colorBy);
    const { t2, q, limits, components, unit, reference, notes } = await distancesOf(name, model, dataset, { ...options, confidence });
    const { title, subtitle } = headings(name, options, { title: "Outlier map", subtitle: aboutModel(model, dataset) });
    const [high, wide] = [q.map((v) => v > limits.q), t2.map((v) => v > limits.t2)];
    const quadrant = Array.from(q, (_, i) => QUADRANTS[2 * high[i] + wide[i]]);
    const counts = QUADRANTS.map((one) => quadrant.filter((other) => other === one).length);
    const { ids } = dataset;
    const outside = quadrant.map((one) => one !== "regular");
    const drawn = pointsAt({ x: t2, y: q, ids, colour, beyond: farthest(outside, Float64Array.from(q, (v, i) => beyondLimits(t2[i] / limits.t2, v / limits.q))), most: numLabels });
    notes.push(...drawn.notes);
    const level = percent(confidence);
    const rules = [["x", limits.t2, `T² limit for new samples, ${level}`], ["y", limits.q, `Q limit, ${level}`]].filter(([, at]) => Number.isFinite(at));
    const names = ids.filter((_, i) => outside[i]);
    return {
      figure: FORM,
      kind: "outlierMap",
      title,
      subtitle,
      panels: [{
        height: 380,
        x: { label: `Hotelling T² (${components} ${unit})`, domain: aboveZero(t2, limits.t2) },
        y: { label: "Q residual", domain: aboveZero(q, limits.q) },
        ...(drawn.scale && { scale: drawn.scale }),
        marks: [...rules.map(([axis, at]) => ({ mark: "rule", axis, at, colour: "limit", dash: true })), drawn.points],
      }],
      legend: [...drawn.legend, ...rules.map(([, at, label]) => ({ label: `${label}: ${numberText(at)}`, colour: "limit", shape: "dash" }))],
      card: [`Orthogonal outliers ${counts[2]}  ·  Bad leverage ${counts[3]}`, `Good leverage ${counts[1]}  ·  Regular ${counts[0]}`],
      ...withNote(notes),
      says: `Q residual over Hotelling T² of ${samplesOf(ids.length)}${colouredBy(colour)}, with their ${level} limits: ${names.length ? `${names.length} ${names.length === 1 ? "is" : "are"} outside, ${counts[2]} by Q, ${counts[1]} by T² and ${counts[3]} by both: ${someOf(names)}` : "none is outside"}.`,
      tables: [{ name: "Distances", columns: [{ name: "Sample", values: ids }, { name: "T2", values: t2 }, { name: "Q", values: q }, { name: "Quadrant", values: quadrant }, ...colourColumns(colour)] }],
      info: { t2Limit: limits.t2, t2CalibrationLimit: limits.t2Calibration, qLimit: limits.q, qLimitMethod: options.qLimitMethod ?? "jackson-mudholkar", confidence, numComponents: components, limitReference: reference, quadrants: QUADRANTS.map((one, k) => ({ quadrant: one, n: counts[k] })), numOutside: names.length, colorKind: colour.kind },
    };
  }

  /**
   * distances(model, dataset, { statistic, calibration, confidence,
   * qLimitMethod, colorBy, numLabels, title, subtitle }): one bar for each
   * sample, with the limit (patworks.plot.distances, plotting.DistancesPlot).
   * `statistic`: "t2" (Hotelling T2), "q" (the residual), both with the limits
   * and the models of outlierMap(), or "cooks": how far a fitted pls(), pcr()
   * or mlr() would move without each of the samples it was fitted on, with the
   * line at 4/n; only those samples have it, and only they are drawn
   * (`confidence` and `qLimitMethod` are of the other two).
   */
  async function distances(model, data, options) {
    const name = "plots.distances()";
    options ??= {};
    onlyOptions(name, options, ["statistic", "calibration", "confidence", "qLimitMethod", "colorBy", "numLabels", "title", "subtitle"]);
    const { statistic = "t2", calibration } = options;
    if (!["t2", "q", "cooks"].includes(statistic)) throw refuse("INVALID_OPTION", `statistic of ${name} must be "t2", "q" or "cooks"; got ${shown(statistic)}.`);
    const { confidence, numLabels } = checkedLimits(name, options);
    const whole = datasetOf(name, data);
    const level = percent(confidence);
    const notes = [];
    let dataset = whole;
    let rows = whole.ids.map((_, i) => i);
    let colour;
    let found;
    if (statistic === "cooks") {
      mustBeFitted(name, model, "patworks:plot:UnsupportedModel");
      if (typeof model?.cooksDistance !== "function") throw refuse("UNSUPPORTED_MODEL", `${name} draws Cook's distance of pls(), pcr() and mlr(): ${whatIs(model)}.`, "patworks:plot:UnsupportedModel");
      const source = calibration === undefined || calibration === null ? whole : datasetOf(`calibration of ${name}`, calibration);
      const own = calibrationAmong(name, model, source);
      const { rows: each, criticalValue } = await ofFitted(name, model, () => model.cooksDistance(own.data));
      // In the order of the data, whatever that of the fit was.
      const order = own.rows.map((_, k) => k).sort((a, b) => own.rows[a] - own.rows[b]);
      rows = order.map((k) => own.rows[k]);
      dataset = source.take(rows);
      colour = coloursAt(colouring(name, source, options.colorBy), rows);
      found = { values: Float64Array.from(order, (k) => each[k].cooksDistance), limit: criticalValue, limitText: "4/n, a line to look from", label: "Cook's distance", title: "Cook's distance", method: "4/n", reference: `the ${rows.length} samples drawn` };
      const undefinedOnes = found.values.filter(Number.isNaN).length;
      if (undefinedOnes) notes.push(`${undefinedOnes === rows.length ? "No sample has" : `${samplesOf(undefinedOnes)} ${undefinedOnes === 1 ? "has" : "have"} no`} Cook's distance: the model fits exactly, or nothing is left to compare with.`);
      if (rows.length < source.rows) notes.push(`Only the ${rows.length} samples that the model was fitted on have a Cook's distance.`);
    } else {
      colour = colouring(name, whole, options.colorBy);
      const { limits, components, unit, reference, notes: said, ...both } = await distancesOf(name, model, whole, { ...options, confidence });
      notes.push(...said);
      const ofQ = statistic === "t2" && calibration !== undefined && calibration !== null;
      if (ofQ) notes.push("The samples given as calibration set the limit of Q alone: that of T² is of the samples that the model was fitted on.");
      const method = options.qLimitMethod ?? "jackson-mudholkar";
      found = statistic === "t2"
        ? { limitText: `T² limit for new samples, ${level}`, label: `Hotelling T² (${components} ${unit})`, title: "Hotelling T²", method: `F distribution, ${level}` }
        : { limitText: `Q limit, ${level}`, label: "Q residual", title: "Q residuals", method: `${method}, ${level}` };
      Object.assign(found, { values: both[statistic], limit: limits[statistic], reference: ofQ ? `the ${model.trainIds.length} samples that the model was fitted on` : reference });
    }
    const { values, limit, label } = found;
    const { title, subtitle } = headings(name, options, { title: found.title, subtitle: aboutModel(model, dataset) });
    const { ids } = dataset;
    const n = ids.length;
    const all = ids.map((_, i) => i);
    const above = Array.from(values, (v) => v > limit);
    const beyond = farthest(above, values);
    const named = new Set(beyond.slice(0, numLabels));
    if (named.size && beyond.length > named.size) notes.push(namesWritten(named.size, beyond.length));
    const colours = coloursOf(colour.groups);
    // (Of very many those with a name, and an even spread of the others.)
    let drawn = all;
    if (n > POINTS.most) {
      const picked = new Set([...named, ...spread([all.filter((i) => !named.has(i))], Math.max(1, POINTS.most - named.size))]);
      drawn = all.filter((i) => picked.has(i));
      notes.push(`${drawn.length} of ${n} samples are drawn, evenly spread; the table has all.`);
    }
    const bars = { mark: "bars", at: drawn.map((i) => i + 1), to: Float64Array.from(drawn, (i) => values[i]), colour: colour.kind === "categorical" ? drawn.map((i) => colours.get(colour.values[i])) : 1, names: drawn.map((i) => ids[i]), rows: drawn, ...(named.size && { labels: drawn.map((i) => (named.has(i) ? ids[i] : "")) }) };
    const legend = colour.kind === "categorical" ? legendOf(colour.groups, (group) => ({ colour: colours.get(group), shape: "square" })) : [];
    let scale;
    if (colour.kind === "continuous") {
      bars.values = Float64Array.from(drawn, (i) => colour.values[i]);
      scale = { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label };
      if (colour.missing.includes(true)) legend.push({ label: MISSING, colour: "missing", shape: "square" });
    }
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    const limited = Number.isFinite(limit);
    if (limited) legend.push({ label: `${found.limitText}: ${numberText(limit)}`, colour: "limit", shape: "dash" });
    const names = beyond.map((i) => ids[i]);
    return {
      figure: FORM,
      kind: "distances",
      title,
      subtitle,
      panels: [{
        x: { label: "Sample (row order)", domain: [0, n + 1], whole: true },
        y: { label, domain: [0, 1.1 * (rangeOf(values, [limit])?.[1] || 1)] },
        ...(scale && { scale }),
        marks: [bars, ...(limited ? [{ mark: "rule", axis: "y", at: limit, colour: "limit", dash: true }] : [])],
      }],
      legend,
      card: [`Above the ${statistic === "cooks" ? "line" : "limit"} ${names.length} of ${n}`],
      ...withNote(notes),
      says: `${found.title} of ${samplesOf(n)}, a bar for each${colouredBy(colour)}${limited ? `; ${names.length ? `${names.length} ${names.length === 1 ? "is" : "are"} above ${numberText(limit)}: ${someOf(names)}` : `none is above ${numberText(limit)}`}` : ""}.`,
      tables: [{ name: "Distances", columns: [{ name: "Sample", values: ids }, { name: "Row", values: rows.map((i) => i + 1), quiet: true }, { name: label, values }, { name: "Outside limit", values: above }, ...colourColumns(colour)] }],
      info: { statistic, limit, limitMethod: found.method, limitReference: found.reference, numOutside: names.length, colorKind: colour.kind },
    };
  }

  /**
   * latentDiagnostics(model, dataset, { components, confidence, title,
   * subtitle }): Q against T2 with the first so many components of a model
   * together, and each over the samples (plotting.LatentDiagnosticsPlot).
   * `components`: a number of them, the model's unless said; nothing is fitted
   * again. The limits are the `confidence` percentiles of the samples that the
   * model was fitted on: a description of these, not a limit for new ones.
   * `model`: a fitted pls(), pcr(), robustPls(), pw.pca() or pw.robustPca(); a
   * PCA needs the samples it was fitted on among the data.
   */
  async function latentDiagnostics(model, data, options) {
    const name = "plots.latentDiagnostics()";
    options ??= {};
    onlyOptions(name, options, ["components", "confidence", "title", "subtitle"]);
    const { components } = options;
    const { confidence } = checkedLimits(name, options);
    if (components !== undefined && !(Number.isInteger(components) && components >= 1)) throw refuse("INVALID_OPTION", `components of ${name} is one whole number from 1: the first so many are taken together; got ${shown(isList(components) ? Array.from(components) : components)}.`, "patworks:plotting:DiagnosticComponent");
    const dataset = datasetOf(name, data);
    mustBeFitted(name, model, "patworks:diagnostics:InvalidModel");
    if (!isPca(model) && (typeof model?.latentDiagnostics !== "function" || model.modelType === "mlr")) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pls(), pcr(), robustPls(), pw.pca() or pw.robustPca(): ${whatIs(model)}.`, "patworks:diagnostics:InvalidModel");
    if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one sample; this dataset has none.`, "patworks:plot:Data");
    const source = isPca(model) ? await pcrOf(name, model, [dataset]) : model;
    const asked = async (which) => source.latentDiagnostics(undefined, { test: dataset, confidence, ...(which && { components: which }) });
    const path = await asked();
    const most = isPca(model) ? source.components : model.components ?? model.numComponents ?? model.details?.numComponentsFitted;
    if (components > most) throw refuse("INVALID_OPTION", `The model has ${most} components; ${name} was asked for ${components}.`, "patworks:plotting:DiagnosticComponent");
    let k = components === undefined ? path.components.length - 1 : path.components.indexOf(components);
    if (k < 0) {
      const { invalidReasons } = await asked([components ?? most]);
      throw refuse("INVALID_OPTION", `T² and Q are not defined with ${components ?? most} components: ${invalidReasons[0]}`, "patworks:plotting:DiagnosticComponent");
    }
    const count = path.components[k];
    const own = model.steps?.at(-1);
    // (Without an intercept the scores are not around their mean: their distance is from zero.)
    const statistic = model.modelType === "pcr" && own?.fitIntercept === false ? "Score distance from zero" : "Hotelling T²";
    const [t2, q] = [path.test.t2, path.test.q].map((rows) => Float64Array.from(rows, (row) => row[k]));
    const [t2Limit, qLimit] = [path.t2Limit[k], path.qLimit[k]];
    const { ids, roles } = dataset;
    const n = ids.length;
    const several = new Set(roles).size > 1;
    const colour = colouring(name, dataset, several ? "role" : undefined);
    const unit = /PC/.test(path.componentLabel) || isPca(model) ? "PC" : "LV";
    const described = describeModel({ modelType: isPca(model) ? "PCA" : model.modelType ?? own?.op, steps: model.modelType ? model.steps : [] }, count, count < most ? `${unit} of ${most}` : unit);
    const { title, subtitle } = headings(name, options, { title: "Q and T² with a number of components", subtitle: `${described}  ·  ${describeData(dataset)}` });
    const place = Float64Array.from(ids, (_, i) => i + 1);
    const [farT2, farQ] = [t2.map((v) => v / t2Limit), q.map((v) => v / qLimit)];
    const outside = Array.from(q, (_, i) => farT2[i] > 1 || farQ[i] > 1);
    const beyond = farthest(outside, farQ.map((v, i) => beyondLimits(v, farT2[i])));
    const map = pointsAt({ x: t2, y: q, ids, colour, beyond });
    const over = (values, far) => pointsAt({ x: place, y: values, ids, colour, beyond: farthest(Array.from(far, (v) => v > 1), far) }).points;
    const x = { label: "Sample (row order)", domain: inOrderFrom(1, n), whole: true };
    const ofT2 = { label: statistic, domain: aboveZero(t2, t2Limit) };
    const ofQ = { label: "Q residual", domain: aboveZero(q, qLimit) };
    const limitAt = (axis, at) => (Number.isFinite(at) ? [{ mark: "rule", axis, at, colour: "limit", dash: true }] : []);
    const names = ids.filter((_, i) => outside[i]);
    const share = percent(confidence);
    return {
      figure: FORM,
      kind: "latentDiagnostics",
      title,
      subtitle,
      panels: [
        { title: `Q against ${statistic === "Hotelling T²" ? "T²" : "the score distance"}, ${count} ${unit}`, x: ofT2, y: ofQ, marks: [...limitAt("x", t2Limit), ...limitAt("y", qLimit), map.points] },
        { title: `Q, ${count} ${unit}`, x, y: { ...ofQ, domain: ofQ.domain.slice() }, marks: [...limitAt("y", qLimit), over(q, farQ)] },
        { title: `${statistic}, ${count} ${unit}`, x: { ...x, domain: x.domain.slice() }, y: { ...ofT2, domain: ofT2.domain.slice() }, marks: [...limitAt("y", t2Limit), over(t2, farT2)] },
      ],
      legend: [...map.legend, { label: `${share} of the samples that the model was fitted on lie below`, colour: "limit", shape: "dash" }],
      card: [`Outside a limit ${names.length} of ${n}  ·  Limits: ${statistic === "Hotelling T²" ? "T²" : "score distance"} ${numberText(t2Limit)}  ·  Q ${numberText(qLimit)}`],
      ...withNote(map.notes),
      says: `Q residual over ${statistic} of ${samplesOf(n)} with ${count} ${count === 1 ? "component" : "components"}${colouredBy(colour)}, and each over the order of the samples: ${names.length ? `${names.length} ${names.length === 1 ? "is" : "are"} outside a limit: ${someOf(names)}` : "none is outside a limit"}.`,
      tables: [
        { name: "Distances", columns: [{ name: "Sample", values: ids }, { name: "Row", values: Array.from(place), quiet: true }, { name: "Role", values: roles }, { name: "T2", values: t2 }, { name: "Q", values: q }, { name: "Outside limit", values: outside }] },
        { name: "Components", columns: [{ name: "Components", values: path.components.slice() }, { name: "T2 limit", values: path.t2Limit }, { name: "Q limit", values: path.qLimit }, { name: "Outside a limit", values: path.components.map((_, c) => path.test.q.filter((row, i) => row[c] > path.qLimit[c] || path.test.t2[i][c] > path.t2Limit[c]).length) }] },
      ],
      info: { component: count, components: path.components.slice(), confidence, t2Limit, qLimit, limitMethod: "percentile", numReference: path.calibration.ids.length, numOutside: names.length },
    };
  }

  /**
   * regressionInfluence(model, dataset, { components, method, title, subtitle }):
   * Cook's distance of each sample that a fitted pls(), pcr() or mlr() learned
   * from, with the line at 4/n, and its residual (measured minus fitted)
   * against its leverage (plotting.RegressionInfluencePlot). `components`: with
   * the first so many, all unless said. `method`: "conditional" keeps the
   * scores and the preprocessing as they are; "refit" fits everything again
   * without each sample. Other samples have no influence, and are left out.
   */
  async function regressionInfluence(model, data, options) {
    const name = "plots.regressionInfluence()";
    options ??= {};
    onlyOptions(name, options, ["components", "method", "title", "subtitle"]);
    const { components, method = "conditional" } = options;
    if (components !== undefined && !(Number.isInteger(components) && components >= 1)) throw refuse("INVALID_OPTION", `components of ${name} is one whole number from 1: the first so many are taken together; got ${shown(isList(components) ? Array.from(components) : components)}.`, "patworks:plotting:DiagnosticComponent");
    if (!["conditional", "refit"].includes(method)) throw refuse("INVALID_OPTION", `method of ${name} must be "conditional" or "refit"; got ${shown(method)}.`);
    const whole = datasetOf(name, data);
    mustBeFitted(name, model, "patworks:diagnostics:InvalidModel");
    if (typeof model?.regressionInfluence !== "function") throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pls(), pcr() or mlr(): ${whatIs(model)}.`, "patworks:diagnostics:InvalidModel");
    const latent = model.modelType !== "mlr";
    if (!latent && components !== undefined) throw refuse("INVALID_OPTION", `components of ${name} is for pls() and pcr(): mlr() has none.`, "patworks:plotting:DiagnosticComponent");
    if (components > model.components) throw refuse("INVALID_OPTION", `The model has ${model.components} components; ${name} was asked for ${components}.`, "patworks:plotting:DiagnosticComponent");
    const own = calibrationAmong(name, model, whole);
    const { paths, threshold, refitFailures } = await ofFitted(name, model, () => model.regressionInfluence(own.data, { method, ...(components !== undefined && { components: [components] }) }));
    // The count asked for, or the last that has values.
    const path = paths.findLast(({ rows }) => rows.some((row) => row.defined)) ?? paths.at(-1);
    const order = own.rows.map((_, k) => k).sort((a, b) => own.rows[a] - own.rows[b]);
    const rows = order.map((k) => own.rows[k]);
    const each = order.map((k) => path.rows[k]);
    const ids = rows.map((i) => whole.ids[i]);
    const n = ids.length;
    const of = (field) => Float64Array.from(each, (row) => row[field]);
    const [cook, leverage, residual, fittedValues] = ["cooksDistance", "leverage", "residual", "fitted"].map(of);
    const notes = [];
    const undefinedOnes = each.filter((row) => !row.defined).length;
    if (undefinedOnes === n) notes.push(`Cook's distance is not defined: ${path.residualDf <= 0 ? "the model has as many terms as there are samples" : path.perfectFit ? "the model fits every sample exactly" : each.every((row) => row.highLeverage) ? "every sample has the leverage 1" : method === "refit" ? "no model without a sample could be compared" : "the component is not stable"}.`);
    else if (undefinedOnes) notes.push(`${samplesOf(undefinedOnes)} ${undefinedOnes === 1 ? "has" : "have"} no Cook's distance.`);
    if (refitFailures.length) notes.push(`Without ${someOf(refitFailures.map(({ id }) => id))} no model could be fitted: ${refitFailures[0].message}`);
    if (n < whole.rows) notes.push(`Only the ${n} samples that the model was fitted on have an influence; the others are left out.`);
    const above = Array.from(cook, (v) => v > threshold);
    const beyond = farthest(above, cook);
    const colour = { kind: "none", groups: [] };
    const [left, right] = [[rows.map((i) => i + 1), cook], [leverage, residual]].map(([x, y]) => pointsAt({ x, y, ids, colour, beyond }));
    notes.push(...left.notes);
    const text = latent ? describeModel(model, path.components, `${model.modelType === "pcr" ? "PC" : "LV"}${path.components < model.components ? ` of ${model.components}` : ""}`) : describePredictor(model);
    const { title, subtitle } = headings(name, options, { title: "Influence of each sample", subtitle: `${text}  ·  ${describeData(own.data)}` });
    const names = beyond.map((i) => ids[i]);
    return {
      figure: FORM,
      kind: "regressionInfluence",
      title,
      subtitle,
      panels: [
        { title: method === "refit" ? "Cook's distance (refit)" : "Cook's distance (conditional)", x: { label: "Sample (row order)", domain: inOrderFrom(1, rows.at(-1) + 1), whole: true }, y: { label: "Cook's distance", domain: aboveZero(cook, threshold) }, marks: [{ mark: "rule", axis: "y", at: threshold, colour: "limit", dash: true }, left.points] },
        { title: "Residual against leverage", x: { label: "Leverage", domain: roomy(rangeOf(leverage)) }, y: { label: withUnit("Measured − fitted", own.data.responseUnit), domain: roomy(rangeOf(residual, [0])) }, marks: [{ mark: "rule", axis: "y", at: 0 }, right.points] },
      ],
      legend: [{ label: `4/n = ${numberText(threshold)}, a line to look from, not a limit`, colour: "limit", shape: "dash" }],
      card: [`Above 4/n ${names.length} of ${n}`],
      ...withNote(notes),
      says: `Cook's distance of ${samplesOf(n)}, and the residual of each over its leverage: ${names.length ? `${names.length} ${names.length === 1 ? "is" : "are"} above 4/n: ${someOf(names)}` : "none is above 4/n"}.`,
      tables: [{ name: "Influence", columns: [{ name: "Sample", values: ids }, { name: "Row", values: rows.map((i) => i + 1), quiet: true }, { name: "Cook's distance", values: cook }, { name: "Leverage", values: leverage }, { name: "Residual", values: residual }, { name: "Fitted", values: fittedValues }, { name: "Above 4/n", values: above }] }],
      info: { method, component: latent ? path.components : null, components: latent ? paths.map((one) => one.components) : [], threshold, numAbove: names.length, numUndefined: undefinedOnes, residualDf: path.residualDf },
    };
  }

  /** The classes of sampleDiagnostics(), as a legend says them. Any two may lie side by side: three series, and the ink. */
  const TRIAGE = {
    inlier: { label: "Inlier", colour: 1 },
    "good-leverage": { label: "Good leverage: keep", colour: 3 },
    "spectral-residual": { label: "Spectrum the model does not describe (Q)", colour: 2 },
    "influential-assay-suspect": { label: "Suspect reference value", colour: "ink" },
    "not-assessed": { label: "Not assessed", colour: "missing" },
  };
  /**
   * outlierTriage(model, dataset, { confidence, title, subtitle }): T2 and Q of
   * every sample, each over its own limit, in the colour of its class: inlier,
   * good leverage, a spectrum that the model does not describe, or a suspect
   * reference value (plotting.OutlierTriagePlot, by sampleDiagnostics()). The
   * area of a point grows with its Cook's distance. `model`: a fitted pls() or
   * pcr(); the samples it was fitted on must be among the data. Their limit of
   * T2 is that of calibration samples, that of the others the one for new
   * samples, so that each has its limit at 1.
   */
  async function outlierTriage(model, data, options) {
    const name = "plots.outlierTriage()";
    options ??= {};
    onlyOptions(name, options, ["confidence", "title", "subtitle"]);
    const { confidence } = checkedLimits(name, options);
    const dataset = datasetOf(name, data);
    mustBeFitted(name, model, "patworks:diagnostics:UnsupportedModel");
    if (!["pls1", "pcr"].includes(model?.modelType) || typeof model.sampleDiagnostics !== "function") throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pls() or pcr(): ${whatIs(model)}.`, "patworks:diagnostics:UnsupportedModel");
    const places = placesOfFit(model, dataset);
    if (!places && !dataset.roles.includes("calibration")) throw refuse("NOT_CALIBRATION", `${name} needs the samples that the model was fitted on among the data (${someOf(model.trainIds, 3)}): they set the limits. Give the whole study.`, "patworks:diagnostics:InfluenceCalibrationOnly");
    const { rows, limits } = await diagnosed(name, model, dataset, places, confidence);
    const { title, subtitle } = headings(name, options, { title: "Outlier triage", subtitle: aboutModel(model, dataset) });
    const { ids, roles } = dataset;
    const of = (field) => Float64Array.from(rows, (row) => row[field]);
    const [t2, q, cook, studentized] = ["reducedT2", "reducedQ", "normalizedCooksD", "absStudentizedY"].map(of);
    const kinds = rows.map(({ archetype }) => archetype);
    // The colour of a point is its class, its shape the part of the study.
    const parts = [...new Set(roles)].sort((a, b) => rankOf(a) - rankOf(b));
    const shapes = stylesOf(parts);
    const groups = Object.keys(TRIAGE).filter((kind) => kinds.includes(kind));
    const styles = new Map(groups.flatMap((kind) => parts.map((part) => [`${kind} ${part}`, { colour: TRIAGE[kind].colour, shape: shapes.get(part).shape }])));
    const outside = kinds.map((kind) => kind !== "inlier" && kind !== "not-assessed");
    const drawn = pointsAt({
      x: t2, y: q, ids, styles,
      colour: { kind: "categorical", values: kinds.map((kind, i) => `${kind} ${roles[i]}`), groups: [...styles.keys()] },
      beyond: farthest(outside, t2.map((v, i) => beyondLimits(v, q[i], cook[i], studentized[i] / 2))),
      // (PATworks' areas: 44 + 28 sqrt(D / (4/n)) of 44, at most 180.)
      area: Array.from(cook, (v) => Math.min(180, 44 + 28 * Math.sqrt(v > 0 ? v : 0)) / 44),
    });
    const counts = Object.fromEntries(Object.keys(TRIAGE).map((kind) => [kind, kinds.filter((one) => one === kind).length]));
    const flagged = ids.filter((_, i) => outside[i]);
    const level = percent(confidence);
    return {
      figure: FORM,
      kind: "outlierTriage",
      title,
      subtitle,
      panels: [{
        height: 400,
        x: { label: `T² / its ${level} limit`, domain: aboveZero(t2, 1.3) },
        y: { label: `Q / its ${level} limit`, domain: aboveZero(q, 1.3) },
        marks: [{ mark: "rule", axis: "x", at: 1, colour: "limit", dash: true }, { mark: "rule", axis: "y", at: 1, colour: "limit", dash: true }, drawn.points],
      }],
      legend: [
        ...groups.map((kind) => ({ label: `${TRIAGE[kind].label} (${counts[kind]})`, colour: TRIAGE[kind].colour, shape: parts.length > 1 ? "square" : shapes.get(parts[0]).shape })),
        ...(parts.length > 1 ? parts.map((part) => ({ label: part, colour: "muted", shape: shapes.get(part).shape })) : []),
        { label: `${level} limits, of T² for calibration and for new samples`, colour: "limit", shape: "dash" },
      ],
      card: [`Good leverage ${counts["good-leverage"]}  ·  Q outliers ${counts["spectral-residual"]}  ·  Suspect reference values ${counts["influential-assay-suspect"]}  ·  n = ${ids.length}`],
      ...withNote(["A larger point has a larger Cook's distance, which only samples that the model was fitted on have.", ...drawn.notes]),
      says: `Q over T² of ${samplesOf(ids.length)}, each divided by its limit: ${groups.map((kind) => `${counts[kind]} ${kind.replaceAll("-", " ")}`).join(", ")}${flagged.length ? `; not inliers: ${someOf(flagged)}` : ""}.`,
      tables: [{ name: "Triage", columns: [{ name: "Sample", values: ids }, { name: "Role", values: roles }, { name: "T2 / limit", values: t2 }, { name: "Q / limit", values: q }, { name: "Cook's distance / (4/n)", values: cook }, { name: "Studentized residual", values: studentized }, { name: "Class", values: kinds }] }],
      info: { confidence, counts, t2CalibrationLimit: limits.t2Calibration, t2PredictionLimit: limits.t2Prediction, qLimit: limits.q, cooksDistanceLimit: limits.cooksDistance, stableComponents: limits.stableComponents },
    };
  }

  /** The rows of the samples that are asked for, by their names or, counted from 1, their numbers; one that is asked for twice is there once. */
  function samplesAsked(name, dataset, samples) {
    if (samples === undefined || samples === null) return [];
    const place = new Map(dataset.ids.map((id, i) => [id, i]));
    const rows = (isList(samples) ? Array.from(samples) : [samples]).map((one) => {
      const byName = place.get(String(one));
      if (typeof one === "number") {
        const byNumber = Number.isInteger(one) && one >= 1 && one <= dataset.rows ? one - 1 : undefined;
        if (byName !== undefined && byName !== byNumber) throw refuse("INVALID_OPTION", `samples of ${name}: ${one} is the name of a sample${byNumber === undefined ? "" : `, and the number of another, ${dataset.ids[byNumber]}`}: write the name as text, "${one}".`, "patworks:plotting:AmbiguousInfluenceSample");
        if (byNumber !== undefined) return byNumber;
      } else if (typeof one === "string" && byName !== undefined) return byName;
      throw refuse("UNKNOWN_ID", `samples of ${name} are names of samples (${someOf(dataset.ids, 3)}), or their numbers from 1 to ${dataset.rows}; got ${shown(one)}.`, "patworks:plotting:UnknownInfluenceSample");
    });
    const asked = [...new Set(rows)];
    if (asked.length > 7) throw refuse("INVALID_OPTION", `${name} tells at most 7 samples apart; got ${asked.length}.`, "patworks:plotting:UnknownInfluenceSample");
    return asked;
  }

  /**
   * influence(model, dataset, { samples, contributionMode, thresholds, title,
   * subtitle }): where some samples lie on the map of T2 and Q, their spectra,
   * and which variables their Q and their T2 come from
   * (plotting.InfluenceExplorer). `samples`: their names, or their numbers from
   * 1, at most 7; without them the map alone. `contributionMode`: "squared",
   * whose sum is the Q or the T2, or "signed". `thresholds`: { q, t2 }, limits
   * to draw; none are made up (outlierMap() has them). `model`: a fitted pls(),
   * pcr() or pw.pca(). The contributions are of the spectra as the model sees
   * them, after its preprocessing.
   */
  async function influence(model, data, options) {
    const name = "plots.influence()";
    options ??= {};
    onlyOptions(name, options, ["samples", "contributionMode", "thresholds", "title", "subtitle"]);
    const { contributionMode: mode = "squared", thresholds } = options;
    if (!["signed", "squared"].includes(mode)) throw refuse("INVALID_OPTION", `contributionMode of ${name} must be "squared" or "signed"; got ${shown(mode)}.`);
    if (thresholds !== undefined && thresholds !== null && !(isPlain(thresholds) && Object.keys(thresholds).every((key) => key === "q" || key === "t2") && [thresholds.q, thresholds.t2].every((v) => Number.isFinite(v) && v >= 0))) throw refuse("INVALID_OPTION", `thresholds of ${name} are two limits from 0, { q: 0.3, t2: 9 }; got ${isPlain(thresholds) ? JSON.stringify(thresholds) : shown(thresholds)}.`, "patworks:plotting:InfluenceThresholds");
    const dataset = datasetOf(name, data);
    mustBeFitted(name, model, "patworks:estimator:NotFitted");
    if (typeof model?.modelContributions !== "function" || model.modelType === "simca") throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pls(), pcr() or pw.pca(): ${whatIs(model)}.`, "patworks:diagnostics:InvalidModel");
    const { X, axis, ids, roles, rows: n, cols } = dataset;
    if (!n) throw refuse("EMPTY", `${name} needs at least one sample; this dataset has none.`, "patworks:plot:Data");
    const asked = samplesAsked(name, dataset, options.samples);
    const { title, subtitle } = headings(name, options, { title: "What makes a sample unusual", subtitle: aboutModel(model, dataset) });

    // (Of many samples the contributions would not fit in memory at once: only the sums are kept.)
    const [q, t2] = [new Float64Array(n), new Float64Array(n)];
    const step = Math.max(1, Math.floor(1e6 / cols));
    for (let from = 0; from < n; from += step) {
      const part = from === 0 && n <= step ? dataset : dataset.take(Array.from({ length: Math.min(step, n - from) }, (_, i) => from + i));
      const { qResiduals, hotellingT2 } = await model.modelContributions(part);
      q.set(qResiduals, from);
      t2.set(hotellingT2, from);
    }
    const parts = [...new Set(roles)].sort((a, b) => rankOf(a) - rankOf(b));
    const shapes = stylesOf(parts);
    const others = Array.from({ length: n }, (_, i) => i).filter((i) => !asked.includes(i));
    const colour = asked.length ? { kind: "categorical", values: roles, groups: parts } : colouring(name, dataset, parts.length > 1 ? "role" : undefined);
    const pick = (list, rows) => rows.map((i) => list[i]);
    const grey = pointsAt({ x: Float64Array.from(pick(t2, others)), y: Float64Array.from(pick(q, others)), ids: pick(ids, others), colour: colour.kind === "none" ? colour : { ...colour, values: pick(colour.values, others), missing: undefined }, styles: new Map(parts.map((part) => [part, { ...shapes.get(part), ...(asked.length && { colour: "muted" }) }])) });
    grey.points.rows = grey.points.rows.map((k) => others[k]);
    const slots = asked.map((_, k) => k + 1);
    const names = pick(ids, asked);
    const limited = thresholds ? [{ mark: "rule", axis: "x", at: thresholds.t2, colour: "limit", dash: true }, { mark: "rule", axis: "y", at: thresholds.q, colour: "limit", dash: true }] : [];
    const panels = [{
      title: "Distances", x: { label: "Hotelling T²", domain: aboveZero(t2, thresholds?.t2 ?? NaN) }, y: { label: "Q residual", domain: aboveZero(q, thresholds?.q ?? NaN) },
      marks: [...limited, ...(others.length ? [grey.points] : []), ...(asked.length ? [{ mark: "points", x: pick(t2, asked), y: pick(q, asked), colour: slots, shape: asked.map((i) => shapes.get(roles[i]).shape), names, labels: names.slice(), rows: asked.slice(), area: asked.map(() => 1.7) }] : [])],
    }];
    const tables = [{ name: "Distances", columns: [{ name: "Sample", values: ids }, { name: "Role", values: roles, quiet: parts.length < 2 }, { name: "T2", values: t2 }, { name: "Q", values: q }] }];
    const notes = grey.notes;
    let tops = [];
    if (asked.length) {
      const found = await model.modelContributions(dataset.take(asked));
      const [ofQ, ofT2] = mode === "signed" ? [found.qAmplitude, found.t2Amplitude] : [found.qContributions, found.t2Contributions];
      const flat = (rows) => Float64Array.from({ length: rows.length * rows[0].length }, (_, k) => rows[Math.floor(k / rows[0].length)][k % rows[0].length]);
      const inputs = found.axis ?? Float64Array.from(ofQ[0], (_, j) => j + 1);
      const inputLabel = found.axis ? axisLabel(dataset) : "Variable of the model (number)";
      const spectra = new Float64Array(asked.length * cols);
      asked.forEach((row, k) => spectra.set(X.subarray(row * cols, (row + 1) * cols), k * cols));
      const panel = (text, label, x, xLabel, y, table) => {
        const [first, last] = rangeOf(x);
        const domain = first < last ? [first, last] : [first - 0.5, last + 0.5];
        return { title: text, x: { label: xLabel, domain: x.at(-1) < x[0] ? domain.reverse() : domain }, y: { label, domain: roomy(rangeOf(y, table > 1 ? [0] : [])) }, marks: [...(table > 1 ? [{ mark: "rule", axis: "y", at: 0 }] : []), { mark: "lines", x, y, count: asked.length, colour: slots.slice(), names: names.slice(), rows: slots.map((k) => k - 1), table }] };
      };
      const [yQ, yT2] = [flat(ofQ), flat(ofT2)];
      const kind = mode === "signed" ? "signed" : "squared";
      panels.push(
        panel("Spectra", signalLabel(dataset), axis, axisLabel(dataset), spectra, 1),
        panel("Where Q comes from", `Q contribution, ${kind}`, inputs, inputLabel, yQ, 2),
        panel("Where T² comes from", `T² contribution, ${kind}`, inputs.slice(), inputLabel, yT2, 3),
      );
      const rowsFor = () => [{ name: "Sample", values: names.slice() }];
      tables.push({ name: "Spectra", columns: rowsFor(), matrix: { columns: axis, values: spectra } }, { name: "Q contributions", columns: rowsFor(), matrix: { columns: inputs, values: yQ } }, { name: "T2 contributions", columns: rowsFor(), matrix: { columns: inputs, values: yT2 } });
      const largest = (row) => inputs[row.reduce((best, v, j) => (Math.abs(v) > Math.abs(row[best]) ? j : best), 0)];
      tops = asked.map((row, k) => ({ sample: ids[row], row: row + 1, t2: t2[row], q: q[row], largestQ: largest(ofQ[k]), largestT2: largest(ofT2[k]) }));
      if (tops.length > LIMITS.card) notes.push(`Above are the first ${LIMITS.card} of the ${tops.length} samples; the table Distances has all.`);
      if (!found.axis) notes.push("The model sees computed variables, not the wavelengths of the spectra.");
    } else notes.push(`Name samples to see their spectra and where their Q and T² come from: { samples: [${JSON.stringify(ids[0])}] }.`);
    return {
      figure: FORM,
      kind: "influence",
      title,
      subtitle,
      panels,
      legend: [
        ...slots.map((slot, k) => ({ label: names[k], colour: slot, shape: "line" })),
        ...(asked.length ? parts.filter((part) => others.some((i) => roles[i] === part)).map((part) => ({ label: parts.length > 1 ? `other ${part} samples` : "other samples", colour: "muted", shape: shapes.get(part).shape })) : grey.legend),
        ...(thresholds ? [{ label: "Limits that were given", colour: "limit", shape: "dash" }] : []),
      ],
      card: tops.slice(0, LIMITS.card).map((one) => `${one.sample}: T² ${numberText(one.t2)}  ·  Q ${numberText(one.q)}, most from ${rounded(one.largestQ, 6)}`),
      ...withNote(notes),
      says: `Q residual over Hotelling T² of ${samplesOf(n)}${asked.length ? `, and the spectra and the contributions to Q and T² of ${someOf(names, 7)}. ${tops.map((one) => `The largest part of the Q of ${one.sample} is at ${rounded(one.largestQ, 6)}`).join("; ")}` : ""}.`,
      tables,
      info: { contributionMode: mode, samples: tops, thresholds: thresholds ? { q: thresholds.q, t2: thresholds.t2 } : null },
    };
  }

  const MCCV = {
    inlier: { label: "Inlier", colour: 1, shape: "circle" },
    "leverage-sensitive": { label: "Error depends on the training samples", colour: 3, shape: "triangle" },
    "y-error-suspect": { label: "Always badly predicted: suspect reference value", colour: 2, shape: "square" },
    "joint-outlier": { label: "Both", colour: "ink", shape: "diamond" },
  };
  /**
   * mccvOutliers(result, { title, subtitle }), of what pw.mccvOutlierMap()
   * gives: the spread of the error of each sample over its mean size, both when
   * it was left out, with the two cut-offs and the class of each sample
   * (plotting.plotMCCVOutliers).
   */
  async function mccvOutliers(result, options) {
    const name = "plots.mccvOutliers()";
    options ??= {};
    onlyOptions(name, options, ["title", "subtitle"]);
    const { rows, meanCutoff, sdCutoff, numResamples, sampleFraction, pooledRMSE, failedSplits } = result ?? {};
    const isRow = (row) => typeof row?.id === "string" && Object.hasOwn(MCCV, row.category) && typeof row.meanAbsError === "number" && typeof row.errorSD === "number";
    if (!Array.isArray(rows) || !rows.length || !rows.every(isRow) || typeof meanCutoff !== "number" || typeof sdCutoff !== "number") throw refuse("INVALID_OPTION", `${name} takes what pw.mccvOutlierMap() gives: plot(await ${name.replace("()", "(await pw.mccvOutlierMap(4, cal))").replace("plots.", "pw.plots.")}).`, "patworks:plotting:InvalidMCCVResult");
    const places = rows.map((_, i) => i).filter((i) => Number.isFinite(rows[i].meanAbsError) && Number.isFinite(rows[i].errorSD));
    const there = places.map((i) => rows[i]);
    const notes = [];
    if (there.length < rows.length) notes.push(`${samplesOf(rows.length - there.length)} ${rows.length - there.length === 1 ? "was" : "were"} never left out, and ${rows.length - there.length === 1 ? "is" : "are"} not shown.`);
    const once = there.filter((row) => row.testCount < 2).length;
    if (once) notes.push(`${samplesOf(once)} ${once === 1 ? "was" : "were"} left out only once, and ${once === 1 ? "is" : "are"} never flagged: more resamples tell more.`);
    if (failedSplits > 0) notes.push(`${failedSplits} of ${numResamples} splits could not be fitted.`);
    if (!there.length) throw refuse("TOO_FEW_ROWS", `No sample of this result was left out of a split that could be fitted.`, "patworks:plotting:InvalidMCCVResult");
    const { title, subtitle } = headings(name, options, { title: "Outliers by Monte Carlo cross-validation", subtitle: `${numResamples} splits, ${percent(sampleFraction)} for training  ·  n = ${rows.length}` });
    const ids = there.map(({ id }) => id);
    const [x, y] = ["meanAbsError", "errorSD"].map((field) => Float64Array.from(there, (row) => row[field]));
    const kinds = there.map(({ category }) => category);
    const groups = Object.keys(MCCV).filter((kind) => kinds.includes(kind));
    const outside = kinds.map((kind) => kind !== "inlier");
    const drawn = pointsAt({ x, y, ids, colour: { kind: "categorical", values: kinds, groups }, styles: new Map(groups.map((kind) => [kind, MCCV[kind]])), beyond: farthest(outside, x.map((v, i) => beyondLimits(v / meanCutoff, y[i] / sdCutoff))) });
    drawn.points.rows = drawn.points.rows.map((k) => places[k]);
    notes.push(...drawn.notes);
    const count = (kind) => kinds.filter((one) => one === kind).length;
    const counts = Object.fromEntries(Object.keys(MCCV).map((kind) => [kind, count(kind)]));
    const flagged = ids.filter((_, i) => outside[i]);
    const column = (field) => rows.map((row) => row[field]);
    return {
      figure: FORM,
      kind: "mccvOutliers",
      title,
      subtitle,
      panels: [{
        height: 380,
        x: { label: "Mean size of the error when left out", domain: aboveZero(x, meanCutoff) },
        y: { label: "SD of that error", domain: aboveZero(y, sdCutoff) },
        marks: [{ mark: "rule", axis: "x", at: meanCutoff, colour: "limit", dash: true }, { mark: "rule", axis: "y", at: sdCutoff, colour: "limit", dash: true }, drawn.points],
      }],
      legend: [...groups.map((kind) => ({ ...MCCV[kind], label: `${MCCV[kind].label} (${counts[kind]})` })), { label: `Cut-offs: mean ${numberText(meanCutoff)}, SD ${numberText(sdCutoff)}`, colour: "limit", shape: "dash" }],
      card: [`RMSE when left out ${numberText(pooledRMSE)}`, `Flagged ${flagged.length} of ${rows.length}  ·  Mean ${counts["y-error-suspect"]}  ·  SD ${counts["leverage-sensitive"]}  ·  Both ${counts["joint-outlier"]}`],
      ...withNote(notes),
      says: `The standard deviation over the mean size of the error of ${samplesOf(there.length)}, when each was left out: ${flagged.length ? `${flagged.length} ${flagged.length === 1 ? "is" : "are"} flagged: ${someOf(flagged)}` : "none is flagged"}.`,
      tables: [{ name: "Samples", columns: [["Sample", "id"], ["Times left out", "testCount"], ["Mean absolute error", "meanAbsError"], ["Mean error", "meanSignedError"], ["SD of the error", "errorSD"], ["RMSE", "sampleRMSE"], ["Class", "category"]].map(([label, field]) => ({ name: label, values: column(field) })) }],
      info: { meanCutoff, sdCutoff, pooledRMSE, counts, numFlagged: flagged.length, numShown: there.length },
    };
  }

  // ------------------------------------------------- comparisons and classes

  /** What is wrong with an option that is one of a few words, thrown. */
  function oneOf(name, option, value, words) {
    if (!words.includes(value)) throw refuse("INVALID_OPTION", `${option} of ${name} must be ${words.slice(0, -1).map((word) => `"${word}"`).join(", ")} or "${words.at(-1)}"; got ${shown(value)}.`);
  }
  /** What came in place of a result. */
  const whatWas = (value) => `got ${value instanceof Dataset ? "a dataset" : value !== null && typeof value === "object" ? "something that is none" : shown(value)}`;
  /** A difference that is zero but for rounding, as of two models that are the same, reads 0. */
  const noRounding = (value, size) => (Math.abs(value) < 1e-12 * size ? 0 : value);
  const signed = (value) => `${value > 0 ? "+" : ""}${numberText(value)}`;

  /**
   * comparison(result, { response, view, level, title, subtitle }): whether the
   * second of two models is better on the same samples (patworks.plot.comparison;
   * its two views together are plotting.plotPairedModelComparison). `result`:
   * what pairedModelComparison() gives. `view: "errors"`: the size of the error
   * of each sample with one model against that with the other; "groups": the
   * change in RMSE of each batch, specimen or split. `level`: which of these,
   * "auto" being batches where the result has them, then specimens, then the
   * splits. `response`: the name of one, needed of several.
   */
  async function comparison(result, options) {
    const name = "plots.comparison()";
    options ??= {};
    onlyOptions(name, options, ["response", "view", "level", "title", "subtitle"]);
    const { response: asked, view = "errors", level: wanted = "auto" } = options;
    oneOf(name, "view", view, ["errors", "groups"]);
    oneOf(name, "level", wanted, ["auto", "batch", "specimen", "split"]);
    const { appearances, summary: all, modelNames, intervals = [], source, confidence } = result ?? {};
    if (!Array.isArray(appearances) || !Array.isArray(all) || !all.length || !Array.isArray(modelNames) || modelNames.length !== 2) throw refuse("INVALID_OPTION", `${name} takes what pw.pairedModelComparison(cal, first, second) gives, two models' predictions of the same samples; ${whatWas(result)}.`, "patworks:plot:ComparisonResult");
    const names = all.map((row) => row.response);
    if ((asked === undefined || asked === null) && names.length > 1) throw refuse("SEVERAL_RESPONSES", `${name} draws one response, and this result has ${names.length} (${names.map((one) => JSON.stringify(one)).join(", ")}): say which, as in { response: ${JSON.stringify(names[0])} }.`, "patworks:plot:ComparisonResponse");
    const place = asked === undefined || asked === null ? 0 : names.findIndex((one) => typeof asked === "string" && one.trim().toLowerCase() === asked.trim().toLowerCase());
    if (place < 0) throw refuse("INVALID_OPTION", `response of ${name} is the name of a response of the result (${names.map((one) => JSON.stringify(one)).join(", ")}); got ${shown(asked)}.`, "patworks:plot:ComparisonResponse");
    const [response, summary] = [names[place], all[place]];
    const rows = appearances.filter((row) => row.response === response && row.included);
    if (!rows.length) throw refuse("MISSING_RESPONSES", `No sample has a reference value and a prediction of ${JSON.stringify(response)} by both models.`, "patworks:plot:ComparisonResponse");
    const [first, second] = modelNames.map(String);
    const interval = intervals.find((row) => row.response === response && row.metric === "DeltaRMSE");
    const info = {
      response, modelNames: [first, second], pairs: summary.pairs, rmseA: summary.rmseA, rmseB: summary.rmseB,
      deltaRMSE: summary.deltaRMSE, deltaRMSELower: interval?.lower ?? NaN, deltaRMSEUpper: interval?.upper ?? NaN, view,
    };
    const { title, subtitle } = headings(name, options, {
      title: view === "errors" ? "Paired prediction errors" : "Change in prediction error",
      // ("Response 1" is the name that a result gives a response whose name it does not know.)
      subtitle: [`${second} vs ${first}`, ...(response === "Response 1" ? [] : [response]), ...(source ? [source] : [])].join("  ·  "),
    });
    const figure = {
      figure: FORM,
      kind: "comparison",
      title,
      subtitle,
      card: [
        `RMSE  ${first} ${numberText(info.rmseA)}  ·  ${second} ${numberText(info.rmseB)}`,
        `ΔRMSE ${signed(noRounding(info.deltaRMSE, info.rmseA))}${Number.isFinite(info.deltaRMSELower) ? `  [${numberText(info.deltaRMSELower)} to ${numberText(info.deltaRMSEUpper)}${confidence ? `, ${percent(confidence)} interval` : ""}]` : ""}  ·  n = ${info.pairs}`,
      ],
    };
    const change = `the RMSE of ${second} is ${numberText(info.rmseB)}, that of ${first} ${numberText(info.rmseA)}`;

    if (view === "errors") {
      const [a, b] = ["predictionA", "predictionB"].map((field) => Float64Array.from(rows, (row) => Math.abs(row[field] - row.observed)));
      const domain = aboveZero(a, Math.max(Number.EPSILON, rangeOf(b)?.[1] ?? 0));
      const drawn = pointsAt({ x: a, y: b, ids: rows.map((row) => row.id), colour: { kind: "none", groups: [] } });
      const better = rows.filter((_, i) => b[i] < a[i]).length;
      return {
        ...figure,
        panels: [{
          height: 420,
          aspect: "equal",
          x: { label: `${first}: absolute error`, domain },
          y: { label: `${second}: absolute error`, domain: domain.slice() },
          marks: [{ mark: "rule", slope: 1, intercept: 0, colour: "reference" }, drawn.points],
        }],
        legend: [{ label: `Same error; below it ${second} is better`, colour: "reference", shape: "line" }],
        ...withNote(drawn.notes),
        says: `The size of the error of ${samplesOf(rows.length)} with ${second} against that with ${first}: ${better} ${better === 1 ? "is" : "are"} below the line of equal errors, where ${second} is better; ${change}.`,
        tables: [{ name: "Pairs", columns: [{ name: "Sample", values: rows.map((row) => row.id) }, { name: "Split", values: rows.map((row) => row.split), quiet: true }, { name: "Reference", values: rows.map((row) => row.observed) }, { name: `Error of ${first}`, values: a }, { name: `Error of ${second}`, values: b }] }],
        info: { ...info, fractionBetterB: better / rows.length },
      };
    }

    const { byBatch = [], bySpecimen = [] } = result;
    const level = wanted !== "auto" ? wanted : byBatch.length ? "batch" : bySpecimen.length ? "specimen" : "split";
    let groups;
    if (level === "split") {
      const splits = new Map();
      for (const row of rows) {
        const sums = splits.get(row.split) ?? splits.set(row.split, { group: `Split ${row.split}`, pairs: 0, weight: 0, a: 0, b: 0 }).get(row.split);
        sums.pairs++;
        sums.weight += row.weight;
        sums.a += row.weight * (row.predictionA - row.observed) ** 2;
        sums.b += row.weight * (row.predictionB - row.observed) ** 2;
      }
      groups = [...splits.values()].map(({ group, pairs, weight, a, b }) => ({ group, pairs, rmseA: Math.sqrt(a / weight), rmseB: Math.sqrt(b / weight) }));
    } else {
      const table = level === "batch" ? byBatch : bySpecimen;
      if (!table.length) throw refuse("NO_GROUPS", `This result has no ${level === "batch" ? "batches" : "specimens"}: give pairedModelComparison() ${level === "batch" ? "batches" : "specimenIds"}, one for each row of the data, or draw level: "split".`, "patworks:plot:ComparisonGroups");
      groups = table.filter((row) => row.response === response && row.pairs > 0).map((row) => ({ group: String(row[level === "batch" ? "batch" : "specimenId"]), pairs: row.pairs, rmseA: row.rmseA, rmseB: row.rmseB }));
    }
    for (const row of groups) row.delta = row.rmseB - row.rmseA;
    groups.sort((x, y) => x.delta - y.delta);
    const deltas = Float64Array.from(groups, (row) => row.delta);
    const [betterA, betterB] = [groups.filter((row) => row.delta > 0).length, groups.filter((row) => row.delta < 0).length];
    const many = { batch: "batches", specimen: "specimens", split: "splits" }[level];
    return {
      ...figure,
      panels: [{
        height: Math.min(900, Math.max(290, 70 + 24 * groups.length)),
        x: { label: `RMSE of ${second} minus that of ${first}`, domain: roomy(rangeOf(deltas, [0])) },
        y: { label: capital(level), domain: [0.4, groups.length + 0.6], categories: groups.map((row) => row.group) },
        marks: [{ mark: "bars", direction: "h", at: groups.map((_, k) => k + 1), to: deltas, thick: 0.65, colour: groups.map((row) => (row.delta > 0 ? 2 : 1)), names: groups.map((row) => row.group) }, { mark: "rule", axis: "x", at: 0 }],
      }],
      legend: [...(betterB ? [{ label: `${second} better (${betterB})`, colour: 1, shape: "square" }] : []), ...(betterA ? [{ label: `${first} better (${betterA})`, colour: 2, shape: "square" }] : [])],
      says: `The RMSE of ${second} minus that of ${first} for each of ${groups.length} ${groups.length === 1 ? level : many}, from ${groups[0].group} (${signed(noRounding(groups[0].delta, groups[0].rmseA))}) to ${groups.at(-1).group} (${signed(noRounding(groups.at(-1).delta, groups.at(-1).rmseA))}); ${second} is better in ${betterB}. Of all, ${change}.`,
      tables: [{ name: capital(many), columns: [{ name: capital(level), values: groups.map((row) => row.group) }, { name: "Pairs", values: groups.map((row) => row.pairs) }, { name: `RMSE of ${first}`, values: groups.map((row) => row.rmseA) }, { name: `RMSE of ${second}`, values: groups.map((row) => row.rmseB) }, { name: "ΔRMSE", values: deltas }] }],
      info: { ...info, level, numGroupsBetterB: betterB },
    };
  }

  /** The names of scores as they are written. */
  const SCORES = { rmse: "RMSE", mse: "MSE", mae: "MAE", r2: "R²", mcc: "MCC", accuracy: "accuracy", balancedaccuracy: "balanced accuracy" };

  /**
   * permutation(result, { alpha, numBins, title, subtitle }): the score of the
   * model on the real reference values among those on shuffled ones
   * (patworks.plot.permutation). `result`: what permutationTest() gives. The
   * dashed line is the critical value at the level `alpha`: a score beyond it
   * has p at most `alpha`, by the rule of the p-value itself, (1 + as good) /
   * (1 + shuffles). With too few shuffles for that level there is no such value,
   * and the figure says so. `numBins`: of equal width from the lowest to the
   * highest score of the shuffles; the root of their number, at least 5, if not
   * said.
   */
  async function permutation(result, options) {
    const name = "plots.permutation()";
    options ??= {};
    onlyOptions(name, options, ["alpha", "numBins", "title", "subtitle"]);
    const { alpha = 0.05 } = options;
    if (!(typeof alpha === "number" && alpha > 0 && alpha < 1)) throw refuse("INVALID_OPTION", `alpha of ${name} is a number between 0 and 1; got ${shown(alpha)}.`);
    const { observedStatistic: observed, nullStatistics, direction = "maximize", scoring, numExchangeabilityBlocks: blocks, warnings = [] } = result ?? {};
    if (typeof observed !== "number" || !isList(nullStatistics)) throw refuse("INVALID_OPTION", `${name} takes what pw.permutationTest(template, cal) gives; ${whatWas(result)}.`, "patworks:plot:PermutationResult");
    const sorted = Float64Array.from(nullStatistics).sort();
    const count = sorted.length;
    if (!count || ![observed, sorted[0], sorted[count - 1]].every(Number.isFinite) || !["maximize", "minimize"].includes(direction)) throw refuse("INVALID_OPTION", `${name} needs an observed score and those of the shuffles, all of them numbers, and a direction, "maximize" or "minimize".`, "patworks:plot:PermutationResult");
    const bins = options.numBins ?? Math.max(5, Math.ceil(Math.sqrt(count)));
    if (!Number.isInteger(bins) || bins < 1 || bins > MOST_BINS) throw refuse("INVALID_OPTION", `numBins of ${name} is a whole number from 1 to ${MOST_BINS}; got ${shown(options.numBins)}.`);
    const highest = direction === "maximize";
    const asGood = sorted.filter((value) => (highest ? value >= observed : value <= observed)).length;
    const pValue = result.pValue ?? (1 + asGood) / (1 + count);
    // How many shuffles may be as good as the observed score with p still at most alpha (the small term for what rounding makes of the product).
    const allowed = Math.floor(alpha * (count + 1) + 1e-9) - 1;
    const criticalValue = allowed < 0 ? NaN : highest ? sorted[count - 1 - allowed] : sorted[allowed];
    const significant = pValue <= alpha;
    const { title, subtitle } = headings(name, options, {
      title: "Response permutation test",
      subtitle: [counted(count, "permutation"), highest ? "higher is better" : "lower is better", ...(blocks > 1 ? [`${blocks} exchangeability blocks`] : [])].join("  ·  "),
    });
    const [low, high] = sorted[0] < sorted[count - 1] ? [sorted[0], sorted[count - 1]] : [sorted[0] - 0.5, sorted[0] + 0.5];
    const edges = evenEdges(low, high, bins);
    if (edges.some((edge, i) => i && edge <= edges[i - 1])) throw refuse("INVALID_OPTION", `${bins} bins are too many for scores from ${low} to ${high}: their edges fall together.`);
    const counts = countsIn(sorted, edges);
    const top = 1.05 * rangeOf(counts)[1];
    const label = scoring && !["custom", "model"].includes(scoring) ? `Test statistic (${SCORES[scoring.toLowerCase()] ?? scoring})` : "Test statistic";
    const limited = Number.isFinite(criticalValue);
    return {
      figure: FORM,
      kind: "permutation",
      title,
      subtitle,
      panels: [{
        x: { label, domain: roomy(rangeOf(edges, [observed])) },
        y: { label: "Permutations", domain: [0, top] },
        marks: [
          { mark: "bars", at: counts.map((_, i) => (edges[i] + edges[i + 1]) / 2), to: counts, thick: edges[1] - edges[0], touching: true, colour: 1, names: counts.map((_, i) => `${numberText(edges[i])} to ${numberText(edges[i + 1])}`) },
          ...(limited ? [{ mark: "rule", axis: "x", at: criticalValue, colour: "limit", dash: true }] : []),
          { mark: "lines", x: [observed, observed], y: [0, top], count: 1, colour: "ink", quiet: true },
        ],
      }],
      legend: [{ label: "Shuffled references", colour: 1, shape: "square" }, { label: "Observed", colour: "ink", shape: "line" }, ...(limited ? [{ label: `Critical value (α = ${+alpha.toPrecision(6)})`, colour: "limit", shape: "dash" }] : [])],
      card: [
        `Observed ${numberText(observed)}  ·  p = ${numberText(pValue)}`,
        limited ? `Critical value ${numberText(criticalValue)} at α = ${+alpha.toPrecision(6)}` : `p cannot reach ${+alpha.toPrecision(6)} with ${counted(count, "permutation")}`,
      ],
      ...withNote(warnings.slice(0, 3)),
      says: `How the scores of ${counted(count, "model")} fitted on shuffled reference values are spread, from ${fromTo(sorted)}, with the observed score ${numberText(observed)}: p = ${numberText(pValue)}, ${significant ? "at most" : "above"} ${+alpha.toPrecision(6)}${limited ? `; the critical value is ${numberText(criticalValue)}` : ", which so few shuffles cannot reach"}.`,
      tables: [
        { name: "Bins", columns: [{ name: "From", values: edges.slice(0, -1) }, { name: "To", values: edges.slice(1) }, { name: "Count", values: counts }] },
        { name: "Permutations", columns: [{ name: "Permutation", values: Array.from(nullStatistics, (_, i) => i + 1) }, { name: "Statistic", values: Float64Array.from(nullStatistics) }] },
      ],
      info: { observed, pValue, numPermutations: count, direction, alpha, criticalValue, significant, numBins: bins, nullStatistics: Float64Array.from(nullStatistics) },
    };
  }

  /** True classes as text, one for each sample of a dataset: those of `truth`, or the dataset's own; null where neither has them, and "" for a sample without one. */
  function truthOf(name, dataset, truth) {
    if (truth === undefined || truth === null) return dataset.classes ? dataset.classes.map(String) : null;
    if (!isList(truth) || truth.length !== dataset.rows) throw refuse("SHAPE_MISMATCH", `truth of ${name} is a list with the class of each sample: ${dataset.rows}${isList(truth) ? `, not ${truth.length}` : `; got ${shown(truth)}`}.`, "patworks:plot:NoClass");
    return Array.from(truth, (one) => (one === null || one === undefined || Number.isNaN(one) || (typeof one === "string" && !one.trim()) ? "" : String(one)));
  }

  /** What a fitted classifier is and what it is shown on, for a subtitle. */
  function aboutClassifier(model, dataset) {
    const counts = [model.numComponentsFitted ?? model.components ?? []].flat();
    const alike = counts.length && counts.every((count) => count === counts[0]);
    return [describeModel(model, alike ? counts[0] : undefined, model.modelType === "plsda" ? "LV" : "PC"), describeData(dataset)].join("  ·  ");
  }

  /**
   * classScores(model, dataset, { classes, truth, logScale, title, subtitle }):
   * how far each sample is from two classes (patworks.plot.classScores, the
   * Coomans plot). `model`: a fitted simca(), with the distances its `rule`
   * decides by, each over its limit, so that a class takes what is at most 1; or
   * a fitted plsda(), with the distances to the mean scores of the classes, of
   * which a sample gets the nearer. `classes`: the two, the first two of the
   * model if not said. `truth`: the true class of each sample, for the colours,
   * in place of the dataset's. `logScale`: "auto" (logarithmic axes when a
   * distance is above 20), "none" or "all".
   */
  async function classScores(model, data, options) {
    const name = "plots.classScores()";
    options ??= {};
    onlyOptions(name, options, ["classes", "truth", "logScale", "title", "subtitle"]);
    const { classes: asked, truth: given, logScale = "auto" } = options;
    oneOf(name, "logScale", logScale, ["auto", "none", "all"]);
    mustBeFitted(name, model, "patworks:plot:ClassScoresModel");
    const simca = model?.modelType === "simca";
    if (!simca && model?.modelType !== "plsda") throw refuse("UNSUPPORTED_MODEL", `${name} draws the distances to the classes of a fitted simca() or plsda(); ${whatIs(model)}.`, "patworks:plot:ClassScoresModel");
    const dataset = datasetOf(name, data);
    const known = model.classes.map(String);
    const said = known.map((one) => JSON.stringify(one)).join(", ");
    if (known.length < 2) throw refuse("TOO_FEW_CLASSES", `${name} compares two classes, and this model has only ${said}.`, "patworks:plot:Classes");
    let pair = [0, 1];
    if (asked !== undefined && asked !== null) {
      if (!isList(asked) || asked.length !== 2 || String(asked[0]) === String(asked[1])) throw refuse("INVALID_OPTION", `classes of ${name} names exactly two classes of the model (${said}); got ${shown(asked)}.`, "patworks:plot:Classes");
      pair = Array.from(asked, (one) => known.indexOf(String(one)));
      if (pair.includes(-1)) throw refuse("INVALID_OPTION", `classes of ${name}: ${JSON.stringify(String(asked[pair.indexOf(-1)]))} is not a class of the model (${said}).`, "patworks:plot:Classes");
    }
    const [first, second] = pair.map((k) => known[k]);
    const truth = truthOf(name, dataset, given);
    const { rows: n, ids } = dataset;
    const wide = known.length;

    // The two distances of each sample, and whether each class takes it.
    let distances;
    let inside = null;
    let [rule, confidence] = ["", NaN];
    let warnings = [];
    if (simca) {
      const found = await model.diagnostics(dataset);
      ({ rule, confidence } = found);
      const larger = (q, t2) => (Number.isNaN(q) ? t2 : Number.isNaN(t2) ? q : Math.max(q, t2)); // (as MATLAB's max)
      const by = { q: (q) => q, t2: (_, t2) => t2, combined: (q, t2) => Math.hypot(q, t2) / Math.SQRT2, both: larger }[rule];
      distances = pair.map((k) => Float64Array.from({ length: n }, (_, i) => by(found.reducedQ[i * wide + k], found.reducedT2[i * wide + k])));
      inside = pair.map((k) => found.membership.map((row) => row[k]));
    } else {
      const { scores: T, warnings: told = [] } = await model.predict(dataset);
      warnings = told;
      const cols = T.length / n;
      distances = pair.map((k) => Float64Array.from({ length: n }, (_, i) => Math.hypot(...Array.from({ length: cols }, (_, a) => T[i * cols + a] - model.centroids[k * cols + a]))));
    }

    // The same range on both axes, with every finite distance and the limits at 1.
    const finite = distances.map((list) => list.filter(Number.isFinite));
    const top = Math.max(Number.EPSILON, 1.05 * Math.max(0, ...(rangeOf(...finite) ?? [])), simca ? 1.25 : 0);
    const log = logScale === "all" || (logScale === "auto" && top > 20);
    const isFar = distances.map((list) => Array.from(list, (v) => v === Infinity));
    const far = ids.filter((_, i) => isFar[0][i] || isFar[1][i]).length;
    const least = log ? (rangeOf(...finite.map((list) => list.filter((v) => v > 0)))?.[0] ?? Infinity) : 0;
    const limits = log ? [Math.min(0.5, least / 1.5), 1.5 * top] : [0, far ? 1.1 * top : top];
    const edge = (log ? 1.25 : far ? 1.05 : 1) * top;
    // (A distance of 0 has no place on a logarithmic axis: at its lower end it is seen all the same.)
    const plotted = distances.map((list) => list.map((v) => (v === Infinity ? edge : log && v === 0 ? limits[0] : v)));
    const lost = ids.filter((_, i) => Number.isNaN(distances[0][i]) || Number.isNaN(distances[1][i])).length;

    const colour = truth ? { ...colouring(name, dataset, truth), label: "Class" } : colouring(name, dataset);
    const drawn = pointsAt({ x: plotted[0], y: plotted[1], ids, colour });
    const notes = [...warnings, ...(far ? [`${samplesOf(far)} ${far === 1 ? "is" : "are"} farther away than a number can say, and drawn at the edge.`] : []), ...(lost ? [`${samplesOf(lost)} ${lost === 1 ? "has" : "have"} no distance, and ${lost === 1 ? "is" : "are"} not drawn.`] : []), ...drawn.notes];
    const { title, subtitle } = headings(name, options, { title: "Class distances", subtitle: aboutClassifier(model, dataset) });
    const many = (test) => ids.filter((_, i) => test(i)).length;
    const regions = simca
      ? { numOnlyA: many((i) => inside[0][i] && !inside[1][i]), numOnlyB: many((i) => !inside[0][i] && inside[1][i]), numBoth: many((i) => inside[0][i] && inside[1][i]), numNeither: many((i) => !inside[0][i] && !inside[1][i]) }
      : { numNearerA: many((i) => distances[0][i] < distances[1][i]), numNearerB: many((i) => !(distances[0][i] < distances[1][i])) };
    const card = simca
      ? [`Only ${first} ${regions.numOnlyA}  ·  only ${second} ${regions.numOnlyB}`, `Both ${regions.numBoth}  ·  neither ${regions.numNeither}`]
      : [`Nearer ${first} ${regions.numNearerA}  ·  nearer ${second} ${regions.numNearerB}`];
    const label = (one) => (simca ? `Reduced distance to ${one}` : `Score distance to ${one} centroid`);
    const axis = (one) => ({ label: `${label(one)}${log ? " (log)" : ""}`, domain: limits.slice(), ...(log && { scale: "log" }) });
    return {
      figure: FORM,
      kind: "classScores",
      title,
      subtitle,
      panels: [{
        height: 420,
        aspect: "equal",
        x: axis(first),
        y: axis(second),
        marks: [...(simca ? ["x", "y"].map((way) => ({ mark: "rule", axis: way, at: 1, colour: "limit", dash: true })) : [{ mark: "rule", slope: 1, intercept: 0, colour: "reference" }]), drawn.points],
      }],
      legend: [...drawn.legend, simca ? { label: `Limit of each class (${percent(confidence)})`, colour: "limit", shape: "dash" } : { label: "As near to both", colour: "reference", shape: "line" }],
      card,
      ...withNote(notes),
      says: `The distances of ${samplesOf(n)} to the classes ${first} and ${second}${colouredBy(colour)}: ${simca ? `${regions.numOnlyA} only in ${first}, ${regions.numOnlyB} only in ${second}, ${regions.numBoth} in both and ${regions.numNeither} in neither` : `${regions.numNearerA} nearer to ${first} and ${regions.numNearerB} nearer to ${second}`}.`,
      tables: [{ name: "Distances", columns: [{ name: "Sample", values: ids }, ...(truth ? [{ name: "Class", values: truth }] : []), ...[first, second].map((one, k) => ({ name: label(one), values: distances[k] })), ...(simca ? [first, second].map((one, k) => ({ name: `Within the limits of ${one}`, values: inside[k] })) : [])] }],
      info: { kind: simca ? "SIMCA" : "PLSDA", classes: [first, second], rule, confidence, limits: simca ? [1, 1] : [NaN, NaN], scale: log ? "log" : "linear", axisLimits: limits, plotted, numOffScale: far, ...regions },
    };
  }

  /**
   * The class that `source` gives each sample of a dataset, as text: { labels
   * ("" for one it gives no class, null for one it does not have), classes (its
   * own, in order, or null), text, warnings }. `source`: a fitted classifier, a
   * cross-validation of one, or predictions with their ids ({ ids, labels }).
   */
  async function classesBy(name, source, dataset) {
    const id = "patworks:plot:Classifier";
    mustBeFitted(name, source, id);
    const fitted = typeof source?.predict === "function";
    if (fitted && !source.classes?.length) throw refuse("UNSUPPORTED_MODEL", `${name} counts the classes that a fitted classifier gives, as plsda(), simca() or knn(); ${source.modelType ? `${source.modelType} predicts none` : whatIs(source)}.`, id);
    const validated = !fitted && isList(source?.predictions?.labels);
    const found = fitted ? await source.predict(dataset) : validated ? source.predictions : source;
    if (!isList(found?.labels) || !isList(found.ids) || found.labels.length !== found.ids.length) {
      const numbers = isList(source?.predictions?.values) || isList(source?.values);
      throw refuse("INVALID_OPTION", `${name} takes a fitted classifier, a cross-validation of one, predictions { ids, labels }, or what pw.confusionMatrix() gives; ${numbers ? "these are predicted numbers, not classes" : isList(source?.splitPredictions) ? "this cross-validation has no one class for each sample: give one of its splitPredictions" : whatWas(source)}.`, id);
    }
    const at = new Map(found.ids.map((one, i) => [one, i]));
    if (at.size !== found.ids.length) throw refuse("DUPLICATE_IDS", `The predictions given to ${name} have a sample more than once: each sample has one class here.`, id);
    const labels = dataset.ids.map((one) => {
      const label = at.has(one) ? found.labels[at.get(one)] : null;
      return !at.has(one) ? null : label === null || label === undefined || Number.isNaN(label) ? "" : String(label);
    });
    if (labels.every((label) => label === null)) throw refuse("UNKNOWN_ID", `None of the samples of ${dataset.name || "the dataset"} has a prediction among those given to ${name}: they are matched by their ids.`, id);
    const about = describeData(dataset);
    return { labels, classes: isList(found.classes) ? Array.from(found.classes, String) : null, text: fitted ? aboutClassifier(source, dataset) : validated ? `cross-validation  ·  ${about}` : about, warnings: found.warnings ?? [] };
  }

  /**
   * confusion(model, dataset, { truth, classes, title, subtitle }): how many
   * samples of each class were given to each (patworks.plot.confusion), the true
   * class down and the predicted one across, coloured by the share of the true
   * class; where there is none the cell is open. `model`: any fitted classifier, a cross-validation of one, or
   * predictions { ids, labels }; or, without a dataset, what confusionMatrix()
   * gives. `truth`: the true class of each sample in place of the dataset's.
   * `classes`: their order, that of the model if not said; what is not among them
   * comes after. What a strict simca() gives to no class or to several has a
   * column of its own, "Not assigned".
   */
  async function confusion(model, data, options) {
    const name = "plots.confusion()";
    const counted = isPlain(model) && isList(model.counts) && isList(model.classes);
    if (counted) [data, options] = dataFirst(data, options);
    if (counted && data !== undefined && data !== null) throw refuse("INVALID_OPTION", `What confusionMatrix() gives has its samples counted already: ${name} takes no dataset beside it.`, "patworks:plot:Classifier");
    options ??= {};
    onlyOptions(name, options, counted ? ["title", "subtitle"] : ["truth", "classes", "title", "subtitle"]);
    let order; // the classes, first of the rows and then of the columns
    let table; // of each true class, how many were given to each, those not assigned last
    let [missed, left] = [0, 0];
    let [about, warnings] = ["", []];
    if (counted) {
      order = Array.from(model.classes, String);
      if (model.counts.length !== order.length || !model.counts.every((row) => isList(row) && row.length === order.length && Array.prototype.every.call(row, (v) => Number.isFinite(v) && v >= 0))) throw refuse("SHAPE_MISMATCH", `counts given to ${name} is a list for each of the ${order.length} classes, with one count for each.`, "patworks:plot:Classifier");
      table = model.counts.map((row) => [...row, 0]);
    } else {
      const dataset = datasetOf(name, data);
      const truth = truthOf(name, dataset, options.truth);
      if (!truth) throw refuse("NO_CLASSES", `${name} needs the true classes: the option truth, or a dataset that has them (pw.datasets.withClasses(dataset, labels)).`, "patworks:plot:NoClass");
      const found = await classesBy(name, model, dataset);
      ({ text: about, warnings } = found);
      if (options.classes !== undefined && options.classes !== null && (!isList(options.classes) || !options.classes.length || new Set(Array.from(options.classes, String)).size !== options.classes.length)) throw refuse("INVALID_OPTION", `classes of ${name} is a list of classes, each once; got ${shown(options.classes)}.`, "patworks:plot:Classes");
      const rows = dataset.ids.map((_, i) => i).filter((i) => truth[i] !== "" && found.labels[i] !== null);
      left = dataset.rows - rows.length;
      if (!rows.length) throw refuse("NO_CLASSES", `No sample has both a true class and a prediction.`, "patworks:plot:NoClass");
      order = [...new Set([...Array.from(options.classes ?? found.classes ?? [], String), ...rows.map((i) => truth[i]), ...rows.map((i) => found.labels[i]).filter(Boolean)])];
      const place = new Map(order.map((one, k) => [one, k]));
      table = order.map(() => new Array(order.length + 1).fill(0));
      for (const i of rows) table[place.get(truth[i])][place.get(found.labels[i]) ?? order.length]++;
      missed = rows.filter((i) => found.labels[i] === "").length;
      const seen = new Set([...(found.classes ?? []), ...truth, ...found.labels]);
      const strange = Array.from(options.classes ?? [], String).filter((one) => !seen.has(one));
      if (strange.length) warnings = [...warnings, `${someOf(strange.map(shown))} of the option classes ${strange.length === 1 ? "is" : "are"} no class of these samples or of the model.`];
    }
    const trueClasses = order.filter((_, k) => table[k].some((count) => count > 0));
    if (!trueClasses.length) throw refuse("INVALID_OPTION", `The table given to ${name} counts nothing.`, "patworks:plot:Classifier");
    const predictedClasses = missed ? [...order, "Not assigned"] : order;
    const counts = trueClasses.map((one) => table[order.indexOf(one)].slice(0, predictedClasses.length));
    const totals = counts.map((row) => row.reduce((sum, count) => sum + count, 0));
    const total = totals.reduce((sum, count) => sum + count, 0);
    const right = trueClasses.reduce((sum, one, k) => sum + counts[k][order.indexOf(one)], 0);
    const accuracy = right / total;
    const percents = Float64Array.from(counts.flatMap((row, k) => row.map((count) => (100 * count) / totals[k])));
    const [nRows, nCols] = [trueClasses.length, predictedClasses.length];
    const longest = predictedClasses.reduce((most, one) => Math.max(most, one.length), 0);
    const cells = counts.flatMap((row, k) => row.map((count, j) => ({ truth: trueClasses[k], given: predictedClasses[j], count, wrong: trueClasses[k] !== predictedClasses[j] })));
    const worst = cells.reduce((most, cell) => (cell.wrong && cell.count > (most?.count ?? 0) ? cell : most), null);
    const { title, subtitle } = headings(name, options, { title: "Confusion matrix", subtitle: about || `n = ${numberText(total)}` });
    return {
      figure: FORM,
      kind: "confusion",
      title,
      subtitle,
      panels: [{
        // (With more height where long names under it stand upright.)
        height: Math.min(1200, Math.max(230, 60 + (nRows > 6 ? 44 : 60) * nRows) + (longest * nCols > 100 ? Math.min(150, 6 * longest) : 0)),
        x: { label: "Predicted class", domain: [0.5, nCols + 0.5], categories: predictedClasses },
        y: { label: "True class", domain: [nRows + 0.5, 0.5], categories: trueClasses },
        scale: { map: "sequential", domain: [0, 100], label: "Share of true class (%)" },
        marks: [{ mark: "cells", x: predictedClasses.map((_, j) => j + 1), y: trueClasses.map((_, k) => k + 1), values: percents.map((share) => share || NaN), text: cells.map(({ count }, i) => `${Number.isInteger(count) ? count : numberText(count)}\n${percents[i].toFixed(0)} %`), names: cells.map(({ truth, given }) => `${truth}, predicted ${given}`) }],
      }],
      legend: [],
      card: [`Accuracy ${numberText(accuracy)}  ·  ${numberText(right)} of ${numberText(total)} right`, ...(missed ? [`Not assigned ${missed}`] : [])],
      ...withNote([...warnings, ...(left ? [`${samplesOf(left)} without a true class or a prediction ${left === 1 ? "is" : "are"} left out.`] : [])]),
      says: `How many samples of each true class were given to each class: ${numberText(right)} of ${numberText(total)} are right, an accuracy of ${numberText(accuracy)}${worst ? `; the most frequent error is ${worst.truth} predicted as ${worst.given}, ${numberText(worst.count)}` : ""}${missed ? `; ${missed} ${missed === 1 ? "was" : "were"} not assigned` : ""}.`,
      tables: [{ name: "Counts", columns: [{ name: "True class", values: cells.map(({ truth }) => truth), quiet: true }, { name: "Predicted class", values: cells.map(({ given }) => given), quiet: true }, { name: "Count", values: cells.map(({ count }) => count) }, { name: "Share of true class (%)", values: percents }] }],
      info: { counts, trueClasses, predictedClasses, accuracy, numNotAssigned: missed, numSamples: total },
    };
  }

  const OUTCOMES = ["TN", "FP", "FN", "TP", "no-call"];

  /**
   * detectionPerformance(result, { unit, title, subtitle }): what a score finds
   * and what it wrongly reports, for every threshold and at the one in use
   * (plotting.DetectionPerformancePlot). `result`: what detectionPerformance()
   * gives. A curve for each cohort, false alarms against found (ROC) and recall
   * against precision, each with a point at the threshold; and what was decided
   * of every row. `unit`: the curves of each "row" or each "specimen".
   */
  async function detectionPerformance(result, options) {
    const name = "plots.detectionPerformance()";
    options ??= {};
    onlyOptions(name, options, ["unit", "title", "subtitle"]);
    const { unit = "row" } = options;
    oneOf(name, "unit", unit, ["row", "specimen"]);
    const { threshold, rows, summary: all, curves, selectionMethod, calibrationCohort, maxFalsePositiveRate } = result ?? {};
    const id = "patworks:plotting:DetectionReport";
    if (typeof threshold !== "number" || !isList(rows) || !rows.length || !isList(all) || !isList(curves) || !rows.every((row) => typeof row?.cohort === "string" && OUTCOMES.includes(row.outcome))) throw refuse("INVALID_OPTION", `${name} takes what pw.detectionPerformance(isPositive, scores) gives; ${whatWas(result)}.`, id);
    const summary = all.filter((row) => row.unit === unit);
    if (!summary.length) throw refuse("NO_GROUPS", `This result has nothing by ${unit}: give pw.detectionPerformance() specimenIds, the specimen of each row.`, id);
    const cohorts = [...new Set(rows.map((row) => row.cohort))];
    const ofCohort = cohorts.map((cohort) => ({ cohort, ...summary.find((row) => row.cohort === cohort), points: curves.find((curve) => curve.cohort === cohort && curve.unit === unit)?.points }));
    const colours = coloursOf(cohorts);
    const how = { youden: `chosen on ${calibrationCohort} by Youden's J`, "max-sensitivity-at-fpr": `chosen on ${calibrationCohort} with at most ${percent(maxFalsePositiveRate)} false alarms`, fixed: "as given" }[selectionMethod];
    const { title, subtitle } = headings(name, options, { title: "Detection performance", subtitle: [`Threshold ${numberText(threshold)}${how ? `, ${how}` : ""}`, `n = ${rows.length}`].join("  ·  ") });

    const lines = (cohort, x, y) => ({ mark: "lines", x, y, count: 1, colour: colours.get(cohort), names: [cohort], rows: [cohorts.indexOf(cohort)], table: 1 });
    const [roc, recalled] = [[], []];
    for (const { cohort, points } of ofCohort) {
      if (!points) continue;
      const { recall, falsePositiveRate, precision } = points;
      const n = recall.length;
      if (recall.some(Number.isFinite) && falsePositiveRate.some(Number.isFinite)) roc.push(lines(cohort, falsePositiveRate, recall));
      // The precision reached at a threshold holds for all of the recall since the one before.
      if (n > 1 && recall.some(Number.isFinite)) recalled.push(lines(cohort, Float64Array.from({ length: 2 * n - 1 }, (_, k) => recall[Math.ceil(k / 2)]), Float64Array.from({ length: 2 * n - 1 }, (_, k) => precision[Math.min(n - 1, Math.floor(k / 2) + 1)])));
    }
    /** The points at the threshold, of the cohorts that have both numbers. */
    const operating = (x, y) => {
      const there = ofCohort.map((_, k) => k).filter((k) => Number.isFinite(x(ofCohort[k])) && Number.isFinite(y(ofCohort[k])));
      return { mark: "points", x: there.map((k) => x(ofCohort[k])), y: there.map((k) => y(ofCohort[k])), colour: there.map((k) => colours.get(cohorts[k])), names: there.map((k) => cohorts[k]), rows: there };
    };
    const each = { kind: "categorical", values: rows.map((row) => row.cohort), groups: cohorts };
    const drawn = pointsAt({ x: rows.map((_, i) => i + 1), y: rows.map((row) => OUTCOMES.indexOf(row.outcome) + 1), ids: rows.map((row) => `${row.cohort}, row ${row.originalRow}`), colour: each, styles: new Map(cohorts.map((cohort) => [cohort, { colour: colours.get(cohort), shape: "circle" }])) });
    drawn.points.table = 2;
    const unity = [-0.025, 1.025];
    const area = ({ cohort, rocArea }) => `${cohort} (ROC area ${numberText(rocArea)})`;
    const notes = [...drawn.notes];
    const silent = ofCohort.filter(({ positives, negatives }) => !positives || !negatives).map(({ cohort }) => cohort);
    if (silent.length) notes.push(`${someOf(silent)} ${silent.length === 1 ? "has" : "have"} only positives or only negatives: what needs both is missing there.`);
    if (cohorts.length > LIMITS.card) notes.push(`Above are the first ${LIMITS.card} of ${cohorts.length} cohorts; the table has all.`);
    const field = (label, key, quiet) => ({ name: label, values: ofCohort.map((row) => row[key] ?? NaN), ...(quiet && { quiet }) });
    const specimens = rows.every((row) => row.specimenId !== undefined);
    return {
      figure: FORM,
      kind: "detectionPerformance",
      title,
      subtitle,
      panels: [
        { title: `ROC by ${unit}`, height: 380, aspect: "equal", x: { label: "False-positive rate", domain: unity }, y: { label: "Sensitivity", domain: unity.slice() }, marks: [{ mark: "rule", slope: 1, intercept: 0, colour: "reference" }, ...roc, operating((row) => 1 - row.specificity, (row) => row.sensitivity)] },
        { title: `Precision-recall by ${unit}`, height: 380, aspect: "equal", x: { label: "Recall", domain: unity.slice() }, y: { label: "Precision", domain: unity.slice() }, marks: [...recalled, operating((row) => row.sensitivity, (row) => row.precision)] },
        { title: "Decision of each row", height: 260, x: { label: "Row (input order)", domain: inOrderFrom(1, rows.length), whole: true }, y: { label: "Outcome", domain: [0.5, 5.5], categories: OUTCOMES.slice() }, marks: [drawn.points] },
      ],
      legend: [...(cohorts.length > 1 ? legendOf(cohorts, lineOf(colours), (cohort) => area(ofCohort[cohorts.indexOf(cohort)])) : [{ label: area(ofCohort[0]), colour: colours.get(cohorts[0]), shape: "line" }]), { label: "At the threshold", colour: "ink", shape: "circle" }, { label: "By chance (ROC)", colour: "reference", shape: "line" }],
      card: ofCohort.slice(0, LIMITS.card).map(({ cohort, tp, fp, positives, negatives, sensitivity, specificity }) => `${cohort}: ${tp} of ${positives} found, ${fp} false ${fp === 1 ? "alarm" : "alarms"} in ${negatives}  ·  sensitivity ${numberText(sensitivity)}, specificity ${numberText(specificity)}`),
      ...withNote(notes),
      says: `What a score finds and wrongly reports, by ${unit}, at the threshold ${numberText(threshold)}: ${ofCohort.slice(0, 5).map(({ cohort, tp, fp, positives, negatives }) => `${cohort}, ${tp} of ${positives} found and ${fp} of ${negatives} wrongly reported`).join("; ")}${cohorts.length > 5 ? "; and others" : ""}.`,
      tables: [
        { name: "At the threshold", columns: [{ name: "Cohort", values: cohorts }, field("Positives", "positives", true), field("Negatives", "negatives", true), field("TP", "tp"), field("FP", "fp"), field("TN", "tn"), field("FN", "fn"), field("Sensitivity", "sensitivity"), field("Specificity", "specificity"), field("Precision", "precision"), field("Coverage", "coverage", true)] },
        { name: "Areas", columns: [{ name: "Cohort", values: cohorts }, field("ROC area", "rocArea"), field("Average precision", "averagePrecision")] },
        { name: "Rows", columns: [{ name: "Row", values: rows.map((row) => row.originalRow), quiet: true }, { name: "Cohort", values: rows.map((row) => row.cohort), quiet: true }, ...(specimens ? [{ name: "Specimen", values: rows.map((row) => row.specimenId) }] : []), { name: "Positive", values: rows.map((row) => row.truth) }, { name: "Score", values: rows.map((row) => row.score) }, { name: "Outcome", values: rows.map((row) => row.outcome) }] },
      ],
      info: { threshold, unit, selectionMethod, cohorts: ofCohort.map(({ points: _points, ...row }) => row) },
    };
  }

  // ------------------------------------------- process, transfer and studies

  /**
   * One response of what predicts and of its samples, where either may have
   * several: { by (what predictionsOf() takes), dataset, partly }. `asked`: the
   * name of the response; of several one must be named, unless the model is of
   * one that has its name among them.
   */
  async function oneResponseOf(name, source, dataset, asked) {
    const id = "patworks:plot:Response";
    const result = resultOf(name, source);
    let by = result?.by ?? source;
    const theirs = dataset.responseNames;
    const several = by?.responseNames?.length > 1 ? by.responseNames.map(String) : null;
    const names = several ?? (theirs.length > 1 ? theirs : null);
    const place = (list, one) => list.findIndex((other) => other.trim().toLowerCase() === String(one).trim().toLowerCase());
    const given = asked !== undefined && asked !== null;
    if (!names) {
      if (given && place(theirs, asked) < 0) throw refuse("INVALID_OPTION", `response of ${name} is the name of a response (${theirs[0] ? shown(theirs[0]) : "the one of these samples has no name: leave response out"}); got ${shown(asked)}.`, id);
      return { by, dataset, partly: Boolean(result) };
    }
    let at = given ? place(names, asked) : several || !by?.responseName ? -1 : place(names, by.responseName);
    if (at < 0) throw given ? refuse("INVALID_OPTION", `response of ${name} is the name of one of ${someOf(names.map(shown))}; got ${shown(asked)}.`, id) : refuse("SEVERAL_RESPONSES", `${name} draws one response, and there are ${names.length} (${names.map(shown).join(", ")}): say which, as in { response: ${shown(names[0])} }.`, id);
    const one = names[at];
    if (several) {
      const found = typeof by.predict === "function" ? await by.predict(dataset) : by;
      by = { ids: found.ids, values: Float64Array.from(found.ids, (_, i) => found.values[i * names.length + at]), responseName: one, warnings: found.warnings };
    }
    return { by, dataset: theirs.length > 1 ? dataset.response(one) : dataset, partly: Boolean(result) };
  }

  /** Lines that end where the next begins, one after the other with a gap between them: { x, y } of one mark. */
  function broken(lines) {
    const x = [];
    const y = [];
    for (const [k, line] of lines.entries()) {
      if (k) x.push(x.at(-1)), y.push(NaN);
      for (let i = 0; i < line.x.length; i++) x.push(line.x[i]), y.push(line.y[i]);
    }
    return { x: Float64Array.from(x), y: Float64Array.from(y) };
  }

  /**
   * trajectory(model, dataset, { timeColumn, groupBy, chart, chartReference,
   * target, lambda, limitMultiplier, allowance, decisionInterval, response,
   * title, subtitle }): the predictions in the order of time, a line for each
   * batch, with the reference values where there are any
   * (patworks.plot.trajectory). `model` as in residuals(), or a list with one
   * number per sample, which needs no dataset: trajectory(values, { ... }).
   * `timeColumn`: "Time" where the samples have it, else their order. `chart`:
   * "ewma" (a moving mean with its limits), "cusum" (the samples at which the
   * sum of small deviations is too large) or "shewhart" (fixed limits), each
   * with its alarms, by residualControlChart(), which takes the last four
   * options. Its mean and SD are those of `chartReference` (samples by name or
   * by their number, from 1, or true and false for each), else of all samples;
   * with `groupBy` every batch has a chart of its own, by the chartReference in
   * it or else its first half. A batch with no spread there has none.
   */
  async function trajectory(model, data, options) {
    const name = "plots.trajectory()";
    if (options === undefined && isPlain(data)) [data, options] = [undefined, data];
    options ??= {};
    onlyOptions(name, options, ["timeColumn", "groupBy", "chart", "chartReference", "target", "lambda", "limitMultiplier", "allowance", "decisionInterval", "response", "title", "subtitle"]);
    const { timeColumn, groupBy, chart: kind = "none", chartReference, target, lambda = 0.2, limitMultiplier = 3, allowance = 0.5, decisionInterval = 5, response } = options;
    oneOf(name, "chart", kind, ["none", "ewma", "cusum", "shewhart"]);
    if (timeColumn !== undefined && timeColumn !== null && typeof timeColumn !== "string") throw refuse("INVALID_OPTION", `timeColumn of ${name} is the name of a column of the samples; got ${shown(timeColumn)}.`, "patworks:plot:TimeColumn");
    if (groupBy !== undefined && groupBy !== null && typeof groupBy !== "string") throw refuse("INVALID_OPTION", `groupBy of ${name} is the name of a column of the samples, or "group"; got ${shown(groupBy)}.`, "patworks:plot:GroupBy");
    if (target !== undefined && target !== null && !Number.isFinite(target)) throw refuse("INVALID_OPTION", `target of ${name} is a number, the value in the middle of the chart; got ${shown(target)}.`, "patworks:monitoring:InvalidTarget");
    const setting = kind === "none" ? null : residualControlChart({ lambda, limitMultiplier, allowance, decisionInterval });

    // The values, and what is known of their samples.
    const alone = isList(model) && (data === undefined || data === null);
    let dataset = null;
    let values;
    let ids;
    const notes = [];
    if (alone) {
      if (!model.length || !Array.prototype.every.call(model, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `The values given to ${name} are a list of numbers, one per sample.`, "patworks:plot:Prediction");
      const needs = [["timeColumn", timeColumn], ["groupBy", groupBy], ["response", response]].find(([, value]) => value !== undefined && value !== null);
      if (needs) throw refuse("INVALID_OPTION", `${needs[0]} of ${name} needs the dataset that the values are of: ${name.slice(0, -1)}values, data, { ... }).`, "patworks:plot:Data");
      values = Float64Array.from(model, (value) => value ?? NaN);
      ids = Array.from(values, (_, i) => String(i + 1));
    } else {
      const one = await oneResponseOf(name, model, datasetOf(name, data), response);
      ({ dataset } = one);
      const found = await predictionsOf(name, one.by, dataset, one.partly);
      ({ values } = found);
      ({ ids } = dataset);
      notes.push(...(found.warnings ?? []));
    }
    const n = ids.length;
    const reference = dataset ? dataset.y : new Float64Array(n).fill(NaN);
    let place = { x: Array.from({ length: n }, (_, i) => i + 1), label: "Sample order", whole: true };
    if (dataset) {
      try {
        place = placesOf(name, dataset, "time", timeColumn ?? undefined);
      } catch (error) {
        if (error?.code !== "NO_COLUMN" || (timeColumn !== undefined && timeColumn !== null)) throw error;
      }
    }
    const time = place.x;
    const undated = time.filter((at) => !Number.isFinite(at)).length;
    if (undated === n) throw refuse("INVALID_OPTION", `No sample has a value in ${place.label}.`, "patworks:plot:TimeColumn");

    // The groups, each in the order of its time; samples of one time stay in the order of the data, and those without a time come last.
    const grouped = groupBy !== undefined && groupBy !== null;
    let of = null;
    let groups = ["All"];
    if (grouped) {
      const asked = colouring(name, dataset, groupBy, "groupBy", "patworks:plot:GroupBy");
      if (asked.kind === "categorical") ({ values: of, groups } = asked);
      else {
        // (Many numbers, or times: each value is a group all the same.)
        const { values: raw, text } = askedFor(name, dataset, groupBy, "groupBy", "patworks:plot:GroupBy");
        of = raw.map((value, i) => (asked.missing[i] ? MISSING : value instanceof Date && text ? text(i) : String(value)));
        groups = [...new Set(of.filter((one) => one !== MISSING)), ...(of.includes(MISSING) ? [MISSING] : [])];
      }
    }
    const late = (at) => (Number.isFinite(at) ? at : Infinity);
    const order = Array.from(time.keys()).sort((i, j) => (late(time[i]) === late(time[j]) ? 0 : late(time[i]) - late(time[j])) || i - j);
    const membersOf = new Map(groups.map((group) => [group, []]));
    for (const i of order) membersOf.get(of ? of[i] : "All").push(i);
    const rows = groups.flatMap((group) => membersOf.get(group));
    const inOrder = (list) => Float64Array.from(rows, (i) => list[i]);
    const [x, y, known] = [inOrder(time), inOrder(values), inOrder(reference)];

    // A chart for each group, or one for all.
    const charts = groups.map((group) => ({ group, target: NaN, scale: NaN, count: NaN }));
    const statistics = Object.fromEntries(["ewma", "lower", "upper", "positive", "negative"].map((key) => [key, new Float64Array(setting ? n : 0).fill(NaN)]));
    const alarm = new Array(setting ? n : 0).fill(false);
    const skipped = [];
    if (setting) {
      const chosen = chosenRows(name, ids, chartReference);
      let first = 0;
      for (const chart of charts) {
        const members = membersOf.get(chart.group);
        const own = grouped && !chosen ? members.slice(0, Math.max(2, Math.ceil(members.length / 2))) : chosen ? members.filter((i) => chosen.has(i)) : members;
        try {
          if (!own.length) throw refuse("INVALID_REFERENCE", `No sample of chartReference is among those of ${name}.`, "patworks:plot:ReferenceScale");
          const fitted = setting.fit(own.map((i) => values[i]), target === undefined || target === null ? {} : { target });
          const width = limitMultiplier * fitted.referenceScale[0];
          Object.assign(chart, { target: fitted.target[0], scale: fitted.referenceScale[0], count: fitted.calibrationCount[0] });
          const run = fitted.update(members.map((i) => values[i]));
          fitted.dispose();
          run.chart.dispose();
          members.forEach((i, k) => {
            const at = first + k;
            statistics.ewma[at] = run.ewma[k][0];
            [statistics.positive[at], statistics.negative[at]] = [run.cusumPositive[k][0], run.cusumNegative[k][0]];
            if (kind === "ewma") [statistics.lower[at], statistics.upper[at], alarm[at]] = [run.lowerLimit[k][0], run.upperLimit[k][0], run.ewmaAlarm[k][0]];
            else if (kind === "cusum") alarm[at] = run.cusumAlarm[k][0];
            else [statistics.lower[at], statistics.upper[at], alarm[at]] = [chart.target - width, chart.target + width, Math.abs(values[i] - chart.target) > width];
          });
        } catch (error) {
          // (Too few values, or all the same: that group goes without.)
          if (!/:ReferenceScale\)$/.test(error?.message ?? "")) throw error;
          if (!grouped) {
            const different = new Set(own.map((i) => values[i]).filter(Number.isFinite)).size;
            throw refuse(error.code, `The chart of ${name} takes its mean and SD from ${chosen ? "the samples of chartReference" : "all the values"}, which must have two or more different values; ${different === 1 ? "they have only one" : different ? "their SD is zero but for rounding" : "they have none"}.`, "patworks:monitoring:ReferenceScale");
          }
          skipped.push(chart.group);
        }
        first += members.length;
      }
    }

    // What is drawn: the lines of each colour as one mark, for a study may have a thousand batches.
    const colours = groups.length > 1 ? coloursOf(groups) : new Map([[groups[0], 1]]);
    const marks = [];
    const starts = new Map();
    let from = 0;
    for (const group of groups) starts.set(group, from), (from += membersOf.get(group).length);
    const byColour = new Map();
    for (const group of groups) (byColour.get(colours.get(group)) ?? byColour.set(colours.get(group), []).get(colours.get(group))).push(group);
    /** Lines over the samples of each group with a time, `list` in the order of the table, `colour` for all or by the group. */
    const linesOf = (list, more, colour) => {
      for (const [own, some] of byColour) {
        const parts = some.map((group) => {
          const at = Array.from({ length: membersOf.get(group).length }, (_, k) => starts.get(group) + k).filter((k) => Number.isFinite(x[k]));
          return { x: at.map((k) => x[k]), y: at.map((k) => list[k]) };
        }).filter((line) => line.y.some(Number.isFinite));
        if (parts.length) marks.push({ mark: "lines", ...broken(parts), count: 1, colour: colour ?? own, quiet: true, ...more });
      }
    };
    const many = n > 200; // (full-size points would hide every line among them)
    linesOf(y, { thin: many });
    const legend = legendOf(groups, lineOf(colours));
    const single = !grouped || groups.length === 1;
    if (kind === "shewhart" && single && !skipped.length) {
      const [{ target: centre }] = charts;
      marks.push({ mark: "rule", axis: "y", at: centre, colour: "reference" }, ...[statistics.lower[0], statistics.upper[0]].map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true })));
      legend.push({ label: target === undefined || target === null ? "Mean of the reference" : "Target", colour: "reference", shape: "line" });
    } else if (kind === "ewma") linesOf(statistics.ewma, { over: true }, "ink");
    if (statistics.lower.some(Number.isFinite)) {
      if (kind !== "shewhart" || !single) for (const list of [statistics.lower, statistics.upper]) linesOf(list, { dash: true, over: true }, single ? "limit" : undefined);
      if (kind === "ewma") legend.push({ label: "EWMA", colour: "ink", shape: "line" });
      legend.push({ label: `${kind === "ewma" ? "EWMA limits" : `± ${rounded(limitMultiplier, 6)} SD limits`}${single ? "" : ", in the colour of each"}`, colour: "limit", shape: "dash" });
    }
    const styles = new Map(groups.map((group) => [group, { colour: colours.get(group), shape: "circle" }]));
    const named = rows.map((i) => ids[i]);
    const colour = groups.length > 1 ? { kind: "categorical", values: rows.map((i) => of[i]), groups } : { kind: "none", groups: [] };
    // (A fixed limit judges each sample; the other two say when something has changed, not which sample is wrong.)
    const far = alarm.map((one, k) => one && kind === "shewhart" && Number.isFinite(x[k]));
    const centres = kind === "shewhart" ? rows.map((i) => charts[of ? groups.indexOf(of[i]) : 0]) : null;
    const drawn = pointsAt({ x, y, ids: named, colour, styles, beyond: farthest(far, y.map((value, k) => (centres ? Math.abs(value - centres[k].target) / centres[k].scale : 0))) });
    const hasResponse = dataset && (dataset.responseName || known.some(Number.isFinite) || model?.responseName);
    const assayed = drawn.points.rows.filter((k) => Number.isFinite(known[k]) && Number.isFinite(x[k]));
    if (assayed.length) {
      marks.push({ mark: "points", x: assayed.map((k) => x[k]), y: assayed.map((k) => known[k]), colour: assayed.map((k) => (of ? colours.get(of[rows[k]]) : 1)), hollow: true, ...(many && { thin: true }), names: assayed.map((k) => named[k]), rows: assayed });
      legend.push({ label: "Reference value", colour: single ? 1 : "ink", shape: "circle", hollow: true });
    }
    if (single && legend.length) legend.unshift({ label: hasResponse || !isList(model) ? "Predicted" : "Value", colour: 1, shape: "circle" });
    if (many) drawn.points.thin = true;
    marks.push(drawn.points);
    const alarms = alarm.reduce((sum, one) => sum + one, 0);
    const alarmed = drawn.points.rows.filter((k) => alarm[k] && Number.isFinite(x[k]));
    if (alarmed.length) {
      marks.push({ mark: "points", x: alarmed.map((k) => x[k]), y: alarmed.map((k) => y[k]), colour: "ink", shape: "square", area: alarmed.map(() => 3), hollow: true, ...(many && { thin: true }), quiet: true });
      legend.push({ label: kind === "shewhart" ? "Outside the limits" : `${kind.toUpperCase()} alarm`, colour: "ink", shape: "square", hollow: true });
    }
    notes.push(...drawn.notes);
    if (undated) notes.push(`${samplesOf(undated)} without a value in ${place.label} ${undated === 1 ? "is" : "are"} not drawn; the table has ${undated === 1 ? "it" : "them"}, last.`);
    if (skipped.length) notes.push(`No chart for ${someOf(skipped)}: it needs two or more different values to begin with.`);

    const label = hasResponse ? `Predicted ${responseLabel({ responseName: dataset.responseName || model?.responseName, responseUnit: dataset.responseUnit })}` : isList(model) ? "Value" : "Prediction";
    const { title, subtitle } = headings(name, options, { title: "Prediction trajectory", subtitle: [typeof model?.predict === "function" ? describePredictor(model) : "", dataset ? describeData(dataset) : `n = ${n}`].filter(Boolean).join("  ·  ") });
    const each = (key) => (grouped ? charts.map((chart) => chart[key]) : charts[0][key]);
    const firsts = groups.flatMap((group) => {
      const at = Array.from({ length: membersOf.get(group).length }, (_, k) => starts.get(group) + k).find((k) => alarm[k]);
      return at === undefined ? [] : [{ group, sample: named[at], time: x[at] }];
    });
    const { target: centre, scale } = charts[0];
    const card = {
      ewma: `EWMA λ = ${rounded(lambda, 6)}, limits ± ${rounded(limitMultiplier, 6)}  ·  ${counted(alarms, "alarm")}`,
      cusum: `CUSUM k = ${rounded(allowance, 6)}, h = ${rounded(decisionInterval, 6)}  ·  ${counted(alarms, "alarm")}`,
      shewhart: grouped ? counted(alarms, "alarm") : `Centre ${numberText(centre)}  ·  SD ${numberText(scale)}  ·  ${counted(alarms, "alarm")}`,
    }[kind];
    return {
      figure: FORM,
      kind: "trajectory",
      title,
      subtitle,
      panels: [{
        height: 340,
        x: { label: place.label, domain: place.whole ? inOrderFrom(1, n) : roomy(rangeOf(x), 0.04), ...(place.whole && { whole: true }) },
        y: { label, domain: roomy(rangeOf(y, known, statistics.lower, statistics.upper)) },
        marks,
      }],
      legend,
      ...(card && { card: [card] }),
      ...withNote(notes),
      says: `${label} of ${samplesOf(n)} over ${place.label}${rangeOf(y) ? `, from ${fromTo(y)}` : ""}${groups.length > 1 ? `, a line for each of ${groups.length} groups: ${someOf(groups, 7)}` : ""}${setting ? `; ${alarms ? `${counted(alarms, "alarm")}, the first ${firsts.length > 1 ? `of ${someOf(firsts.map(({ group, sample }) => `${group} at ${sample}`), 3)}` : `at ${firsts[0].sample}`}` : "no alarm"}` : ""}.`,
      tables: [{ name: "Trajectory", columns: [
        { name: "Sample", values: named },
        { name: "Row", values: rows.map((i) => i + 1), quiet: true },
        ...(grouped ? [{ name: "Group", values: rows.map((i) => of[i]) }] : []),
        ...(place.whole ? [] : [{ name: place.label, values: x }]),
        { name: "Predicted", values: y },
        ...(dataset ? [{ name: "Reference", values: known }] : []),
        ...(setting ? [{ name: "EWMA", values: statistics.ewma, quiet: kind !== "ewma" }, { name: "Lower limit", values: statistics.lower, quiet: kind === "cusum" }, { name: "Upper limit", values: statistics.upper, quiet: kind === "cusum" }, { name: "CUSUM above", values: statistics.positive, quiet: kind !== "cusum" }, { name: "CUSUM below", values: statistics.negative, quiet: kind !== "cusum" }, { name: "Alarm", values: alarm }] : []),
      ] }],
      info: {
        timeColumn: place.whole ? "" : place.label, groups, chart: kind, numAlarms: alarms,
        ...(setting && { target: each("target"), referenceScale: each("scale"), referenceCount: each("count"), skippedGroups: skipped, firstAlarms: firsts, lambda, limitMultiplier, allowance, decisionInterval }),
      },
    };
  }

  /** The samples that set a chart, as a Set of their places; null for none said. `reference`: true or false for each, or names or numbers from 1. */
  function chosenRows(name, ids, reference) {
    if (reference === undefined || reference === null || (isList(reference) && !reference.length)) return null;
    const id = "patworks:plot:ChartReference";
    const list = isList(reference) ? Array.from(reference) : [reference];
    if (list.every((one) => typeof one === "boolean")) {
      if (list.length !== ids.length) throw refuse("SHAPE_MISMATCH", `chartReference of ${name} needs true or false for each sample: ${ids.length}, not ${list.length}.`, id);
      return new Set(list.flatMap((one, i) => (one ? [i] : [])));
    }
    const place = new Map(ids.map((one, i) => [one, i]));
    return new Set(list.map((one) => {
      const byName = place.get(String(one));
      if (typeof one === "number") {
        const byNumber = Number.isInteger(one) && one >= 1 && one <= ids.length ? one - 1 : undefined;
        if (byNumber !== undefined && (byName === undefined || byName === byNumber)) return byNumber;
        if (byName !== undefined && byNumber === undefined) throw refuse("INVALID_OPTION", `chartReference of ${name}: ${one} is the name of a sample: write it as text, "${one}".`, id);
        if (byName !== undefined) throw refuse("INVALID_OPTION", `chartReference of ${name}: ${one} is the name of a sample, and the number of another, ${ids[byNumber]}: write names as text, or give true or false for each sample.`, id);
      } else if (typeof one === "string" && byName !== undefined) return byName;
      throw refuse("UNKNOWN_ID", `chartReference of ${name} has true or false for each sample, or names of samples (${someOf(ids, 3)}), or their numbers from 1 to ${ids.length}; got ${shown(one)}.`, id);
    }));
  }

  /**
   * residualControlChart(result, { response, title, subtitle }): the EWMA of
   * the residuals with its limits, and both sums of a CUSUM with the decision
   * interval, in the order of the checks, with every alarm marked
   * (plotting.plotResidualControlChart). `result`: what
   * residualControlChart().fit(reference).update(residuals) gives. `response`:
   * the number of the column that is drawn, from 1, needed of several, as the
   * chart does not know their names. A missing check is a gap.
   */
  async function residualChart(result, options) {
    const name = "plots.residualControlChart()";
    options ??= {};
    onlyOptions(name, options, ["response", "title", "subtitle"]);
    const { response: asked } = options;
    const id = "patworks:plotting:ResidualChart";
    const fields = ["residual", "ewma", "lowerLimit", "upperLimit", "cusumPositive", "cusumNegative", "ewmaAlarm", "cusumAlarm"];
    const { row, target, decisionInterval } = result ?? {};
    if (!isList(row) || !row.length || !isList(target) || typeof decisionInterval !== "number" || !fields.every((field) => isList(result[field]) && result[field].length === row.length && isList(result[field][0]))) throw refuse("INVALID_OPTION", `${name} takes what pw.residualControlChart().fit(reference).update(residuals) gives; ${whatWas(result)}.`, id);
    const count = target.length;
    if ((asked === undefined || asked === null) && count > 1) throw refuse("SEVERAL_RESPONSES", `${name} draws one response, and this chart has ${count} columns: say which, as in { response: 1 }, counted from 1.`, id);
    const j = (asked ?? 1) - 1;
    if (!Number.isInteger(j) || j < 0 || j >= count) throw refuse("INVALID_OPTION", `response of ${name} is the number of a column, from 1 to ${count}; got ${shown(asked)}.`, id);
    const [residual, ewma, lower, upper, positive, negative] = fields.slice(0, 6).map((field) => Float64Array.from(result[field], (values) => values[j]));
    const [ewmaAlarm, cusumAlarm] = fields.slice(6).map((field) => result[field].map((values) => Boolean(values[j])));
    const x = Float64Array.from(row, (at) => at + 1);
    const n = x.length;
    const names = Array.from(x, (at) => `Check ${at}`);
    const { title, subtitle } = headings(name, options, { title: "Residual control chart", subtitle: [...(count > 1 ? [`Response ${j + 1} of ${count}`] : []), `n = ${n}`].join("  ·  ") });
    const axis = () => ({ label: "Check, in the order of monitoring", domain: inOrderFrom(x[0], x[n - 1]), whole: true });
    const line = (y, more) => ({ mark: "lines", x, y, count: 1, quiet: true, ...more });
    const drawn = pointsAt({ x, y: residual, ids: names, colour: { kind: "none", groups: [] } });
    const ofRows = (where) => Array.from(where.keys()).filter((i) => where[i]);
    /** A square around the statistic at each of these places, which a tap names. */
    const alarms = (rows, values) => (rows.length ? [{ mark: "points", x: rows.map((i) => x[i]), y: rows.map((i) => values[i]), colour: "ink", shape: "square", hollow: true, names: rows.map((i) => names[i]), rows }] : []);
    const above = ofRows(positive.map((v) => v > decisionInterval));
    const below = ofRows(negative.map((v) => v < -decisionInterval));
    const [ofEwma, ofCusum] = [ofRows(ewmaAlarm), ofRows(cusumAlarm)];
    const missing = residual.filter(Number.isNaN).length;
    const firstOf = (rows) => (rows.length ? `, the first at check ${x[rows[0]]}` : "");
    return {
      figure: FORM,
      kind: "residualControlChart",
      title,
      subtitle,
      panels: [
        {
          title: "Moving mean (EWMA)",
          x: axis(),
          y: { label: "Residual", domain: roomy(rangeOf(residual, ewma, lower, upper, [target[j]])) },
          marks: [{ mark: "rule", axis: "y", at: target[j], colour: "reference" }, { ...drawn.points, colour: "muted", thin: true }, line(lower, { colour: "limit", dash: true }), line(upper, { colour: "limit", dash: true }), line(ewma, { colour: 1 }), ...alarms(ofEwma, ewma)],
        },
        {
          title: "Sums of deviations (CUSUM)",
          x: axis(),
          y: { label: "CUSUM (SD of the reference)", domain: roomy(rangeOf(positive, negative, [decisionInterval, -decisionInterval])) },
          marks: [...[decisionInterval, -decisionInterval].map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true })), { mark: "rule", axis: "y", at: 0 }, line(positive, { colour: 2 }), line(negative, { colour: 3 }), ...alarms(above, positive), ...alarms(below, negative)],
        },
      ],
      legend: [
        { label: "Residual", colour: "muted", shape: "circle" }, { label: "EWMA", colour: 1, shape: "line" }, { label: "CUSUM above", colour: 2, shape: "line" }, { label: "CUSUM below", colour: 3, shape: "line" }, { label: "Limits", colour: "limit", shape: "dash" },
        ...(ofEwma.length || ofCusum.length ? [{ label: "Alarm", colour: "ink", shape: "square", hollow: true }] : []),
      ],
      card: [`EWMA: ${counted(ofEwma.length, "alarm")}${firstOf(ofEwma)}  ·  CUSUM: ${counted(ofCusum.length, "alarm")}${firstOf(ofCusum)}`],
      ...withNote([...(missing ? [`${counted(missing, "check")} without a residual ${missing === 1 ? "is a gap" : "are gaps"}.`] : []), ...drawn.notes]),
      says: `The residuals of ${counted(n, "check")} with their EWMA and CUSUM: ${counted(ofEwma.length, "alarm")} of the EWMA${firstOf(ofEwma)}, ${ofCusum.length} of the CUSUM${firstOf(ofCusum)}.`,
      tables: [{ name: "Checks", columns: [{ name: "Check", values: Array.from(x) }, { name: "Residual", values: residual }, { name: "EWMA", values: ewma }, { name: "Lower limit", values: lower }, { name: "Upper limit", values: upper }, { name: "CUSUM above", values: positive }, { name: "CUSUM below", values: negative }, { name: "EWMA alarm", values: ewmaAlarm }, { name: "CUSUM alarm", values: cusumAlarm }] }],
      info: { response: j + 1, target: target[j], decisionInterval, numEwmaAlarms: ofEwma.length, numCusumAlarms: ofCusum.length, firstEwmaAlarm: ofEwma.length ? x[ofEwma[0]] : NaN, firstCusumAlarm: ofCusum.length ? x[ofCusum[0]] : NaN },
    };
  }

  /**
   * transfer(primary, secondary, transferred, { view, title, subtitle }): how
   * the same samples differ on two instruments, and what a transfer leaves of
   * it (patworks.plot.transfer). `primary` and `secondary`: datasets of the
   * transfer standards on each; `transferred`, which may be left out: the
   * second one as a transfer has changed it. `view: "difference"`: the mean
   * difference to the primary along the axis, with +- 1 standard deviation (n -
   * 1); "spectra": the spectra themselves. Samples are paired by their names
   * where both have the same ones, else in their order. The instruments have
   * the names of their datasets, where these have two different ones.
   */
  async function transfer(primary, secondary, transferred, options) {
    const name = "plots.transfer()";
    if (options === undefined && isPlain(transferred)) [transferred, options] = [undefined, transferred];
    options ??= {};
    onlyOptions(name, options, ["view", "title", "subtitle"]);
    const { view = "difference" } = options;
    oneOf(name, "view", view, ["difference", "spectra"]);
    const a = datasetOf(name, primary);
    const { rows: n, cols } = a;
    /** The rows of `b` in the order of the primary's samples, and how they were found. */
    const paired = (b, what) => {
      if (b.cols !== cols) throw refuse("AXIS_MISMATCH", `${what} of ${name} has ${b.cols} variables, and primary has ${cols}: bring both to one axis first.`, "patworks:plot:TransferShape");
      const place = new Map(b.ids.map((id, i) => [id, i]));
      if (b.rows === n && place.size === n && a.ids.every((id) => place.has(id))) return { rows: a.ids.map((id) => place.get(id)), pairing: "SampleID" };
      if (b.rows !== n) throw refuse("SHAPE_MISMATCH", `${what} of ${name} has ${b.rows} spectra and primary has ${n}, and their names are not the same: give the same samples of both.`, "patworks:plot:TransferPairs");
      return { rows: Array.from({ length: n }, (_, i) => i), pairing: "row order" };
    };
    const b = datasetOf(name, secondary);
    const { rows: ofB, pairing } = paired(b, "secondary");
    const c = optionalData(name, transferred);
    const sets = [{ data: a, rows: Array.from({ length: n }, (_, i) => i) }, { data: b, rows: ofB }];
    if (c) {
      const own = paired(c, "transferred");
      // (Without names that say more, it is the secondary changed row by row, and follows that one's pairing.)
      sets.push({ data: c, rows: pairing === "SampleID" && own.pairing === "row order" ? ofB : own.rows });
    }
    const theirs = [a.name, b.name].map((one) => (typeof one === "string" ? one.trim() : ""));
    const names = theirs.every(Boolean) && theirs[0] !== theirs[1] ? theirs : ["primary", "secondary"];
    /** What a set differs by from the primary, flat by row. */
    const difference = ({ data, rows }) => Float64Array.from({ length: n * cols }, (_, k) => data.X[rows[Math.floor(k / cols)] * cols + (k % cols)] - a.X[k]);
    const rms = (list) => Math.sqrt(list.reduce((sum, v) => sum + v * v, 0) / list.length);
    const every = Array.from({ length: n }, (_, i) => i);
    const differences = sets.slice(1).map((set) => {
      const list = difference(set);
      return { ...meanAndSD(list, cols, every), rms: rms(list), missing: list.reduce((sum, v) => sum + Number.isNaN(v), 0) };
    });
    const [before, after] = differences;
    const reduction = after && before.rms > 0 ? 100 * (1 - after.rms / before.rms) : NaN;
    const signal = signalLabel(a);
    const { title, subtitle } = headings(name, options, { title: view === "difference" ? "Instrument difference" : "Transfer standards", subtitle: [...(names[0] === a.name ? [`${names[1]} against ${names[0]}`] : a.name ? [a.name] : []), `${counted(n, "paired standard")} (${pairing === "SampleID" ? "by their names" : "in their order"})`].join("  ·  ") });
    const notes = [];
    if (sets.some(({ data }) => !sameAxis(data.axis, a.axis))) notes.push("The instruments have different axes: the spectra are compared channel by channel, at the places of the primary.");
    const missing = Math.max(...differences.map((one) => one.missing));
    if (missing) notes.push(`${counted(missing, "value")} ${missing === 1 ? "is" : "are"} missing: there is no mean at those places, and no RMS.`);
    const x = Float64Array.from(a.axis);
    const xAxis = { label: axisLabel(a), domain: cols > 1 ? [x[0], x[cols - 1]] : outerEnds(x) };
    const card = [`RMS difference before ${numberText(before.rms)}${after ? `  ·  after ${numberText(after.rms)}` : ""}`, ...(after ? [`Reduction ${numberText(reduction, "%")}`] : [])];
    const info = { rmsBefore: before.rms, rmsAfter: after?.rms ?? NaN, reduction, numPairs: n, pairing, view, names };
    const figure = { figure: FORM, kind: "transfer", title, subtitle };
    const changed = after ? `; the RMS difference is ${numberText(before.rms)} before and ${numberText(after.rms)} after the transfer` : `; the RMS difference is ${numberText(before.rms)}`;
    const rmsTable = { name: "RMS", columns: [{ name: "Difference", values: after ? ["before", "after"] : ["before"] }, { name: "Samples", values: differences.map(() => n) }, { name: "RMS", values: differences.map((one) => one.rms) }] };

    if (view === "difference") {
      const bands = differences.map(({ mean, sd }) => ({ low: mean.map((v, j) => v - sd[j]), high: mean.map((v, j) => v + sd[j]) }));
      const series = [`Before (${names[1]} − ${names[0]})`, `After (transferred − ${names[0]})`].slice(0, differences.length);
      return {
        ...figure,
        panels: [{
          height: 340,
          x: xAxis,
          y: { label: `${signal} difference`, domain: roomy(rangeOf(...bands.flatMap(({ low, high }) => [low, high]), [0])) },
          marks: [...bands.map((band, k) => ({ mark: "band", x, ...band, colour: [2, 1][k] })), { mark: "rule", axis: "y", at: 0 }, ...differences.map(({ mean }, k) => ({ mark: "lines", x, y: mean, count: 1, colour: [2, 1][k], names: [series[k]], rows: [k], table: 1 }))],
        }],
        legend: [...series.map((label, k) => ({ label, colour: [2, 1][k], shape: "line" })), { label: "± 1 SD", colour: "muted", shape: "area" }],
        card,
        ...withNote(notes),
        says: `The mean difference of ${counted(n, "sample")} between ${names[1]} and ${names[0]} over ${xAxis.label}, with ± 1 standard deviation${changed}.`,
        tables: [{ name: "Differences", columns: [{ name: xAxis.label, values: x }, ...differences.flatMap(({ mean, sd }, k) => [{ name: `Mean ${["before", "after"][k]}`, values: mean }, { name: `SD ${["before", "after"][k]}`, values: sd }])] }, rmsTable],
        info,
      };
    }
    // Of many the same samples of each instrument are drawn.
    const most = Math.floor(LINES.usual / sets.length);
    const chosen = spread([every], most);
    if (chosen.length < n) notes.push(`${chosen.length} of ${n} samples are drawn, evenly spread; the table has all.`);
    const labelsOf = [...names, "transferred"].slice(0, sets.length);
    const all = new Float64Array(sets.length * n * cols);
    sets.forEach(({ data, rows }, k) => rows.forEach((i, at) => all.set(data.X.subarray(i * cols, (i + 1) * cols), (k * n + at) * cols)));
    const drawn = sets.flatMap((_, k) => chosen.map((i) => k * n + i));
    return {
      ...figure,
      panels: [{
        height: 340,
        x: xAxis,
        y: { label: signal, domain: roomy(rangeOf(all)) },
        marks: [{ mark: "lines", x, y: drawn.length === sets.length * n ? all : joined(...drawn.map((i) => all.subarray(i * cols, (i + 1) * cols))), count: drawn.length, colour: drawn.map((i) => [3, 2, 1][Math.floor(i / n)]), names: drawn.map((i) => a.ids[i % n]), rows: drawn }],
      }],
      legend: labelsOf.map((label, k) => ({ label, colour: [3, 2, 1][k], shape: "line" })),
      card,
      ...withNote(notes),
      says: `The spectra of ${counted(n, "sample")} on ${someOf(labelsOf)} over ${xAxis.label}${changed}.`,
      tables: [{ name: "Spectra", columns: [{ name: "Instrument", values: sets.flatMap((_, k) => every.map(() => labelsOf[k])) }, { name: "Sample", values: sets.flatMap(() => a.ids) }], matrix: { columns: x, values: all } }, rmsTable],
      info,
    };
  }

  /**
   * spectralRegistration(registration, dataset, { row, title, subtitle }): how
   * one spectrum is aligned by its anchor peaks
   * (plotting.plotSpectralRegistration). `registration`: a fitted
   * piecewiseSpectralRegistration(). Above, the reference, the spectrum as it
   * was measured with the peaks that were considered, and as it is aligned,
   * where every anchor was found; below, how far each peak lies from its place
   * in the reference. `row`: the sample, by its name or its number from 1;
   * needed where the dataset has several.
   */
  async function spectralRegistration(registration, data, options = {}) {
    const name = "plots.spectralRegistration()";
    onlyOptions(name, options, ["row", "title", "subtitle"]);
    if (typeof registration?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted registration: const fitted = await registration.fit(cal).`, "patworks:estimator:NotFitted");
    if (typeof registration?.register !== "function" || !registration.anchorNames) throw refuse("UNSUPPORTED_MODEL", `${name} draws a fitted piecewiseSpectralRegistration()${registration?.op === "SpectralRegistration" ? "; spectralRegistration() moves a whole spectrum by one shift, which register() gives" : `; ${whatWas(registration)}`}.`, "patworks:plotting:SpectralRegistration");
    const dataset = datasetOf(name, data);
    const at = sampleOf(name, dataset, options.row ?? (dataset.rows === 1 ? 1 : undefined));
    const one = dataset.take([at]);
    const { data: aligned, anchorNames, referencePositions, displacements: [shifts], anchorStatus: [status], candidatePositions: [candidates], validRows: [valid], outputAxis, axisUnit } = await registration.register(one);
    const { axis } = registration;
    const { maxShift } = registration.options;
    const [observed, reference] = [Float64Array.from(one.X), Float64Array.from(registration.referenceSpectrum)];
    const x = Float64Array.from(axis);
    const domain = [x[0], x[x.length - 1]];
    const falls = domain[0] > domain[1];
    /** The measured spectrum between two of its points. */
    const height = (place) => {
      const after = Math.max(1, Math.min(x.length - 1, x.findIndex((v) => (falls ? v <= place : v >= place))));
      return observed[after - 1] + ((observed[after] - observed[after - 1]) * (place - x[after - 1])) / (x[after] - x[after - 1]);
    };
    const peaks = anchorNames.flatMap((anchor, k) => candidates[k].map((place) => ({ anchor, k, place })));
    const out = Float64Array.from(aligned.X);
    const signal = signalLabel(dataset);
    const sample = dataset.ids[at];
    const lost = anchorNames.map((_, k) => k).filter((k) => status[k] !== "matched");
    const { title, subtitle } = headings(name, options, { title: "Spectral registration", subtitle: [`Sample ${sample}`, counted(anchorNames.length, "anchor"), dataset.name].filter(Boolean).join("  ·  ") });
    const label = axisLabel(dataset);
    const inUnit = (value) => `${numberText(value)} ${axisUnit}`;
    const found = lost.length < anchorNames.length ? [{ mark: "lines", x: Float64Array.from(referencePositions), y: Float64Array.from(shifts), count: 1, colour: 1, quiet: true }] : [];
    return {
      figure: FORM,
      kind: "spectralRegistration",
      title,
      subtitle,
      panels: [
        {
          title: "Spectra and their peaks",
          height: 300,
          x: { label, domain },
          y: { label: signal, domain: roomy(rangeOf(reference, observed, ...(valid ? [out] : []))) },
          marks: [
            ...referencePositions.map((place) => ({ mark: "rule", axis: "x", at: place })),
            ...[[reference, x, "reference", "Reference"], [observed, x, 2, `Measured (${sample})`], ...(valid ? [[out, Float64Array.from(outputAxis), 1, "Aligned"]] : [])].map(([y, places, colour, what], k) => ({ mark: "lines", x: places, y, count: 1, colour, names: [what], rows: [k], table: 1 })),
            { mark: "points", x: peaks.map(({ place }) => place), y: peaks.map(({ place }) => height(place)), colour: 2, names: peaks.map(({ anchor }) => anchor), rows: peaks.map(({ k }) => k) },
          ],
        },
        {
          title: "Measured minus reference position",
          height: 300,
          x: { label, domain: domain.slice() },
          y: { label: `Displacement (${axisUnit})`, domain: [-1.35 * maxShift, 1.35 * maxShift] },
          marks: [
            { mark: "rule", axis: "y", at: 0 }, ...[maxShift, -maxShift].map((place) => ({ mark: "rule", axis: "y", at: place, colour: "limit", dash: true })), ...found,
            { mark: "points", x: Float64Array.from(referencePositions), y: Float64Array.from(shifts, (v, k) => (status[k] === "matched" ? v : 0)), colour: status.map((one) => (one === "matched" ? 1 : "muted")), shape: status.map((one) => (one === "matched" ? "circle" : "diamond")), names: anchorNames, labels: anchorNames.map((anchor, k) => (status[k] === "matched" ? anchor : `${anchor}: ${status[k]}`)), rows: anchorNames.map((_, k) => k) },
          ],
        },
      ],
      legend: [{ label: "Reference", colour: "reference", shape: "line" }, { label: "Measured, with its peaks", colour: 2, shape: "line" }, { label: valid ? "Aligned, and its displacements" : "Displacement", colour: 1, shape: "line" }, { label: `± maxShift (${inUnit(maxShift)})`, colour: "limit", shape: "dash" }, ...(lost.length ? [{ label: "Anchor without a match, drawn at 0", colour: "muted", shape: "diamond" }] : [])],
      ...withNote(lost.length ? [`${someOf(lost.map((k) => `${anchorNames[k]} is ${status[k]}`))}: this spectrum is not aligned.`] : []),
      says: `Spectrum ${sample} beside the reference${valid ? ", and as it is aligned" : ""}: ${anchorNames.map((anchor, k) => (status[k] === "matched" ? `${anchor} lies ${inUnit(shifts[k])} from its place` : `${anchor} is ${status[k]}`)).join(", ")}.`,
      tables: [
        { name: "Anchors", columns: [{ name: "Anchor", values: anchorNames }, { name: `Reference (${axisUnit})`, values: Float64Array.from(referencePositions) }, { name: `Measured (${axisUnit})`, values: Float64Array.from(shifts, (v, k) => v + referencePositions[k]) }, { name: `Displacement (${axisUnit})`, values: Float64Array.from(shifts) }, { name: "Status", values: status }, { name: "Peaks considered", values: candidates.map((list) => list.length) }] },
        { name: "Spectra", columns: [{ name: "Spectrum", values: ["Reference", `Measured (${sample})`, ...(valid ? ["Aligned"] : [])] }, { name: "Values", values: [x.length, x.length, ...(valid ? [out.length] : [])], quiet: true }] },
        { name: "Reference and measured", columns: [{ name: label, values: x }, { name: "Reference", values: reference }, { name: "Measured", values: observed }] },
        ...(valid ? [{ name: "Aligned", columns: [{ name: label, values: Float64Array.from(outputAxis) }, { name: "Aligned", values: out }] }] : []),
      ],
      info: { sample, row: at + 1, valid, anchorNames, anchorStatus: status, displacements: shifts, candidatePositions: candidates, maxShift, axisUnit },
    };
  }

  /**
   * Where a map has the value `level`: lines as lists of x and y, with a gap
   * between one and the next. `values`: row by row, a row for each of `ys`, a
   * column for each of `xs`; between two neighbours the value goes evenly from
   * one to the other, and a square with a value missing at a corner has no
   * line. Where two corners across from each other are above and the two others
   * below, the mean of the four says which are joined. A line ends at the edge
   * of the map or beside a gap, or it is closed.
   */
  function contourOf(xs, ys, values, level) {
    const [m, n] = [ys.length, xs.length];
    const at = (i, j) => values[i * n + j];
    // Each side of a square has a number: twice that of its first corner, and 1 more for one that goes up.
    const met = new Map();
    const join = (one, other) => {
      for (const [a, b] of [[one, other], [other, one]]) met.set(a, [...(met.get(a) ?? []), b]);
    };
    for (let i = 0; i + 1 < m; i++) {
      for (let j = 0; j + 1 < n; j++) {
        const corners = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)];
        if (!corners.every(Number.isFinite)) continue;
        const [a, b, c, d] = corners.map((v) => v >= level);
        const [low, right, high, left] = [2 * (i * n + j), 2 * (i * n + j + 1) + 1, 2 * ((i + 1) * n + j), 2 * (i * n + j) + 1];
        const crossed = [...(a !== b ? [low] : []), ...(b !== c ? [right] : []), ...(c !== d ? [high] : []), ...(d !== a ? [left] : [])];
        if (crossed.length === 2) join(...crossed);
        else if (crossed.length === 4) {
          const middle = corners.reduce((sum, v) => sum + v / 4, 0) >= level;
          if (middle === a) join(low, right), join(high, left);
          else join(low, left), join(right, high);
        }
      }
    }
    /** Where the level lies on a side. */
    const placeOf = (side) => {
      const [i, j] = [Math.floor((side >> 1) / n), (side >> 1) % n];
      const [k, l] = side & 1 ? [i + 1, j] : [i, j + 1];
      const [u, v] = [at(i, j), at(k, l)];
      const part = Math.min(1, Math.max(0, (level - u) / (v - u)));
      return [xs[j] + part * (xs[l] - xs[j]), ys[i] + part * (ys[k] - ys[i])];
    };
    const lines = [];
    const follow = (start) => {
      const line = { x: [], y: [] };
      for (let side = start; side !== undefined; ) {
        const [x, y] = placeOf(side);
        line.x.push(x), line.y.push(y);
        const next = met.get(side).pop();
        if (next !== undefined) met.get(next).splice(met.get(next).indexOf(side), 1);
        side = next;
      }
      lines.push(line);
    };
    // The open ones from an end, then those that are left, which are closed.
    for (const [side, others] of met) if (others.length === 1) follow(side);
    for (const [side, others] of met) if (others.length) follow(side);
    return { ...broken(lines), count: lines.length };
  }
  /** The ends of a range as they are written beside a scale of colours: to a thousandth of it. */
  function legible([low, high]) {
    const step = 10 ** (Math.floor(Math.log10(high - low)) - 3);
    return high > low && Number.isFinite(step) && step > 0 ? [low, high].map((v) => rounded(Math.round(v / step) * step, 12) || 0) : [low, high];
  }
  /** One mark for each level that is in the map: a thin line. */
  const contourMarks = (xs, ys, values, levels) => levels.map((level) => contourOf(xs, ys, values, level)).filter(({ count }) => count).map(({ x, y }) => ({ mark: "lines", x, y, count: 1, thin: true, colour: "ink", quiet: true }));

  /** Round values within a range, at even steps: about eight. */
  function roundLevels([low, high]) {
    const rough = (high - low) / 8;
    if (!(rough > 0)) return [];
    const ten = 10 ** Math.floor(Math.log10(rough));
    const step = ten * [1, 2, 2.5, 5, 10].find((v) => v * ten >= rough * (1 - 1e-9));
    const first = Math.floor(low / step);
    const near = 1e-9 * (high - low); // (what is at an end but for rounding is no line)
    return Array.from({ length: Math.ceil(high / step) - first + 1 }, (_, k) => rounded((first + k) * step, 12)).filter((v) => v > low + near && v < high - near);
  }

  const RUN_SHAPES = { design: "circle", center: "square", forced: "triangle" };
  const RUN_NAMES = { design: "design", center: "centre", forced: "forced" };

  /** The settings of one factor in a table of runs, a list of rows or an object of columns; null when it is not there. */
  function settingsOf(runs, factor) {
    const list = Array.isArray(runs) ? (runs.every((run) => run !== null && typeof run === "object" && factor in run) ? runs.map((run) => run[factor]) : null) : isList(runs?.[factor]) ? Array.from(runs[factor]) : null;
    return list?.every((value) => typeof value === "number") ? list : null;
  }

  /** Runs as points, one for each different setting and kind of run, larger where there are several: { mark, legend, points }. `names`: of the runs. */
  function runsAt(x, y, kinds, names, table) {
    const groups = new Map();
    x.forEach((v, i) => {
      const key = `${v} ${y[i]} ${kinds[i]}`;
      if (Number.isFinite(v) && Number.isFinite(y[i])) (groups.get(key) ?? groups.set(key, []).get(key)).push(i);
    });
    const points = [...groups.values()];
    const [first, own] = [points.map(([i]) => i), [...new Set(kinds)]];
    const replicates = x.map((v, i) => groups.get(`${v} ${y[i]} ${kinds[i]}`)?.length ?? 0);
    return {
      replicates,
      count: points.length,
      mark: { mark: "points", x: first.map((i) => x[i]), y: first.map((i) => y[i]), colour: "ink", shape: first.map((i) => RUN_SHAPES[kinds[i]] ?? "diamond"), area: points.map((some) => Math.min(9, 1 + 0.5 * (some.length - 1))), names: points.map((some) => `${names[some[0]]}${some.length > 1 ? ` and ${some.length - 1} more` : ""}`), rows: first, table },
      legend: own.map((kind) => ({ label: `${capital(RUN_NAMES[kind] ?? kind)} (${kinds.filter((one) => one === kind).length})`, colour: "ink", shape: RUN_SHAPES[kind] ?? "diamond" })),
    };
  }
  /** A little more than a range, so that a point at its end is whole. */
  const aroundRange = (...lists) => roomy(rangeOf(...lists), 0.04);

  /**
   * designSpace(plan, surface, { factors, fixed, gridSize, response, title,
   * subtitle }): where in the space of two factors the runs of a plan of
   * pw.doe.design() lie, and over it, with a fitted surface of
   * pw.doe.fitResponseSurface(), the predicted response as a map
   * (patworks.plot.designSpace). With a surface the plan may be a table of runs
   * alone. `factors`: the names of two that are numbers, the first two if not
   * said; `fixed`: the settings of the others, the middle of their range or
   * their first level if not said; `gridSize`: points of the map each way;
   * `response`: the number of the response, from 1, needed of a surface of
   * several, which have no names.
   *
   * designSpace(result, { designRuns, title, subtitle }), of what
   * pw.doe.designSpaceMC() gives: the probability that every response is within
   * its limits, with the line at the least one that is asked for, and the most
   * reliable setting (plotting.plotDesignSpace); a line over one factor.
   * `designRuns`: a table of runs to draw over the map.
   */
  async function designSpace(plan, surface, options) {
    const name = "plots.designSpace()";
    if (isPlain(plan) && plan.jointProbability && isList(plan.plotFactors) && plan.axis1) return probabilityMap(name, plan, ...dataFirst(surface, options));
    if (options === undefined && isPlain(surface)) [surface, options] = [undefined, surface];
    options ??= {};
    onlyOptions(name, options, ["factors", "fixed", "gridSize", "response", "title", "subtitle"]);
    const { factors: asked, fixed: given, gridSize = 60, response } = options;
    const modelled = surface !== undefined && surface !== null;
    if (modelled && !(typeof surface.predict === "function" && surface.schema && surface.coefficients)) throw refuse("INVALID_OPTION", `The surface given to ${name} is what await pw.doe.fitResponseSurface(factors, runs, y) gives; ${whatWas(surface)}.`, "patworks:plot:DesignSurface");
    const idle = modelled ? [] : [["fixed", given], ["gridSize", options.gridSize], ["response", response]].filter(([, value]) => value !== undefined && value !== null).map(([option]) => option);
    if (idle.length) throw refuse("INVALID_OPTION", `${someOf(idle)} of ${name} ${idle.length > 1 ? "are options" : "is an option"} of the map of a fitted surface, and none was given: ${name.replace("()", "(plan, surface, { ... })")}.`, "patworks:plot:DesignSurface");
    const planned = isPlain(plan) && plan.physicalRuns && plan.schema?.names;
    const isTable = Array.isArray(plan) ? plan.length > 0 && plan.every((run) => run !== null && typeof run === "object" && !isList(run)) : isPlain(plan) && Object.values(plan).length > 0 && Object.values(plan).every(isList);
    if (!planned && !(modelled && isTable)) throw refuse("INVALID_OPTION", `${name} takes a plan of pw.doe.design(), a table of runs with the surface that was fitted on them, or the result of pw.doe.designSpaceMC(); ${whatWas(plan)}.`, "patworks:plot:DesignInput");
    if (!Number.isInteger(gridSize) || gridSize < 5 || gridSize > 500) throw refuse("INVALID_OPTION", `gridSize of ${name} is a whole number from 5 to 500; got ${shown(gridSize)}.`);
    const [runs, schema] = planned ? [plan.physicalRuns, plan.schema] : [plan, surface.schema];
    const { names, types, bounds, units, levels } = schema;
    const numeric = names.filter((_, k) => types[k] !== "categorical");
    if ((asked === undefined || asked === null) && numeric.length < 2) throw refuse("INVALID_OPTION", `${name} needs two factors that are numbers, and this plan has ${numeric.length ? `only ${numeric[0]}` : "none"}.`, "patworks:plot:DesignFactors");
    const factors = asked === undefined || asked === null ? numeric.slice(0, 2) : isList(asked) ? Array.from(asked) : [asked];
    if (factors.length !== 2 || factors[0] === factors[1] || !factors.every((one) => numeric.includes(one))) throw refuse("INVALID_OPTION", `factors of ${name} are the names of two factors that are numbers (${someOf(numeric)}); got ${shown(asked)}.`, "patworks:plot:DesignFactors");
    if (modelled && types.includes("mixture")) throw refuse("UNSUPPORTED_MODEL", `${name} draws no surface over the parts of a mixture, which change together: draw the runs alone.`, "patworks:plot:DesignMixture");
    const [first, second] = factors.map((one) => names.indexOf(one));
    const labels = [first, second].map((k) => withUnit(names[k], units[k]));
    const [x, y] = factors.map((one) => settingsOf(runs, one));
    if (!x || !y) throw refuse("INVALID_OPTION", `The runs given to ${name} need a number for ${factors.join(" and ")} in every row.`, "patworks:plot:DesignInput");
    const n = x.length;
    const kinds = planned && plan.runTypes?.length === n ? plan.runTypes.map(String) : new Array(n).fill("design");
    const runNames = planned && plan.runIds?.length === n ? plan.runIds.map(String) : x.map((_, i) => `Run ${i + 1}`);
    const drawn = runsAt(x, y, kinds, runNames, 0);

    const marks = [];
    const fixed = {};
    let grid = null;
    let predicted = null;
    if (modelled) {
      const others = names.filter((one) => !factors.includes(one));
      const odd = Object.keys(given ?? {}).find((key) => !others.includes(key));
      if ((given !== undefined && given !== null && !isPlain(given)) || odd !== undefined) throw refuse("INVALID_OPTION", `fixed of ${name} has the settings of the factors that are not drawn (${others.length ? someOf(others) : "there is none"})${odd === undefined ? `; got ${shown(given)}` : `, and ${shown(odd)} is none of them`}.`, "patworks:plot:DesignFactors");
      for (const one of others) {
        const k = names.indexOf(one);
        fixed[one] = given?.[one] ?? (types[k] === "categorical" ? levels[k][0] : (bounds[k][0] + bounds[k][1]) / 2);
      }
      const count = surface.coefficients.cols;
      if ((response === undefined || response === null) && count > 1) throw refuse("SEVERAL_RESPONSES", `${name} draws one response, and this surface has ${count}: say which, as in { response: 1 }, counted from 1 in the order in which they were fitted.`, "patworks:plot:Response");
      const j = (response ?? 1) - 1;
      if (!Number.isInteger(j) || j < 0 || j >= count) throw refuse("INVALID_OPTION", `response of ${name} is the number of a response of the surface, from 1 to ${count}; got ${shown(response)}.`, "patworks:plot:Response");
      const [xs, ys] = [first, second].map((k) => Float64Array.from(evenEdges(bounds[k][0], bounds[k][1], gridSize - 1)));
      const size = gridSize * gridSize;
      const { prediction } = await surface.predict(Object.fromEntries(names.map((one, k) => [one, Array.from({ length: size }, (_, i) => (k === first ? xs[i % gridSize] : k === second ? ys[Math.floor(i / gridSize)] : fixed[one]))])));
      const values = Float64Array.from({ length: size }, (_, i) => prediction.X[i * count + j]);
      const atRuns = await surface.predict(runs);
      predicted = Float64Array.from({ length: n }, (_, i) => atRuns.prediction.X[i * count + j]);
      const range = rangeOf(values) ?? [0, 1];
      grid = { x: xs, y: ys, values, range, levels: roundLevels(range), response: j + 1, count };
      marks.push({ mark: "cells", x: xs, y: ys, values, table: 1 }, ...contourMarks(xs, ys, values, grid.levels));
    }
    marks.push(drawn.mark);
    const what = grid && grid.count > 1 ? `Response ${grid.response}` : "Response";
    const held = Object.entries(fixed).map(([one, value]) => `${one} = ${typeof value === "number" ? numberText(value) : value}`);
    const { title, subtitle } = headings(name, options, { title: "Design space", subtitle: [plan.provenance?.family, counted(n, "run"), ...(grid ? [`${surface.model} surface${grid.count > 1 ? ` of response ${grid.response}` : ""}`] : [])].filter(Boolean).join("  ·  ") });
    const domain = (k, list) => aroundRange(bounds[k], list);
    return {
      figure: FORM,
      kind: "designSpace",
      title,
      subtitle,
      panels: [{
        height: 420,
        x: { label: labels[0], domain: domain(first, x) },
        y: { label: labels[1], domain: domain(second, y) },
        ...(grid && { scale: { map: "sequential", domain: legible(grid.range), label: what } }),
        marks,
      }],
      legend: drawn.legend,
      ...(held.length && { card: [`Held at ${held.slice(0, 3).join(", ")}${held.length > 3 ? ` and ${held.length - 3} more` : ""}`] }),
      ...withNote([...(drawn.count < n ? ["A larger point is several runs with the same settings."] : []), ...(grid?.levels.length > 1 ? [`The lines lie ${numberText(grid.levels[1] - grid.levels[0])} apart, from ${numberText(grid.levels[0])} to ${numberText(grid.levels.at(-1))}.`] : [])]),
      says: `${counted(n, "run")} at ${counted(drawn.count, "different setting")} of ${factors.join(" and ")}${grid ? `, over the predicted ${what.toLowerCase()}, which goes from ${numberText(grid.range[0])} to ${numberText(grid.range[1])}${held.length ? ` with ${someOf(held)}` : ""}` : ""}.`,
      tables: [
        { name: "Runs", columns: [{ name: "Run", values: runNames }, { name: labels[0], values: x }, { name: labels[1], values: y }, { name: "Kind", values: kinds.map((kind) => RUN_NAMES[kind] ?? kind) }, { name: "Runs there", values: drawn.replicates }, ...(predicted ? [{ name: "Predicted", values: predicted }] : [])] },
        ...(grid ? [{ name: "Surface", columns: [{ name: labels[1], values: grid.y }], matrix: { columns: grid.x, values: grid.values } }] : []),
      ],
      info: { factors, numRuns: n, numPoints: drawn.count, model: modelled ? surface.model : "", fixed, responseRange: grid?.range ?? [NaN, NaN], gridSize, levels: grid?.levels ?? [] },
    };
  }

  /** designSpace() of what pw.doe.designSpaceMC() gives. */
  function probabilityMap(name, result, given, options) {
    if (given !== undefined && given !== null) throw refuse("INVALID_OPTION", `What pw.doe.designSpaceMC() gives has its surfaces in it: ${name} takes no other beside it.`, "patworks:plotting:InvalidDesignSpace");
    onlyOptions(`${name} of what designSpaceMC() gives`, options, ["designRuns", "title", "subtitle"]);
    const { jointProbability: { X }, minProbability: least, plotFactors: factors, plotFactorUnits: units, axis1, axis2, designSpaceFraction: share, bestOperatingPoint: best, responseNames = [], numSimulations, mode, summaryTable = [], warnings = [], gridTable = [] } = result;
    const { designRuns } = options;
    // The factors that are not drawn: with one setting everywhere on the grid, or, in a mixture, changing with the others.
    const others = Object.keys(best).filter((one) => one !== "jointProbability" && !factors.includes(one));
    const moving = others.filter((one) => gridTable.some((row) => row[one] !== best[one]));
    const fixed = Object.fromEntries(others.filter((one) => !moving.includes(one)).map((one) => [one, best[one]]));
    const held = Object.entries(fixed).map(([one, value]) => `${one} = ${typeof value === "number" ? numberText(value) : value}`);
    const labels = factors.map((one, k) => withUnit(one, units?.[k]));
    const P = Float64Array.from(X);
    const [x, y] = [Float64Array.from(axis1), Float64Array.from(axis2 ?? [])];
    const flat = y.length > 0;
    if (P.length !== x.length * (flat ? y.length : 1)) throw refuse("SHAPE_MISMATCH", `The result given to ${name} is not as pw.doe.designSpaceMC() gave it: ${P.length} probabilities for ${x.length}${flat ? ` x ${y.length}` : ""} settings.`, "patworks:plotting:InvalidDesignSpace");
    const { title, subtitle } = headings(name, options, { title: "Design space", subtitle: [mode === "mean" ? "the process mean within its limits" : "one future run within its limits", counted(responseNames.length, "response"), `${numSimulations} draws`].join("  ·  ") });
    const reached = P.some((v) => v >= least);
    const crossed = reached && P.some((v) => v < least);
    const at = `${factors.map((one) => `${one} ${numberText(best[one])}`).join(", ")}`;
    const figure = {
      figure: FORM,
      kind: "designSpace",
      title,
      subtitle,
      card: [`P of at least ${percent(least)}: ${numberText(100 * share)} % of the grid`, `Highest P ${numberText(100 * best.jointProbability)} %, at ${at}`, ...(held.length ? [`Held at ${held.slice(0, 3).join(", ")}${held.length > 3 ? ` and ${held.length - 3} more` : ""}`] : [])],
    };
    const notes = [...warnings, ...(moving.length ? [`${someOf(moving)} ${moving.length === 1 ? "changes" : "change"} along with ${factors.join(" and ")}.`] : []), ...(crossed || !flat ? [] : [reached ? `P is at least ${percent(least)} everywhere on this map: there is no line.` : `P is below ${percent(least)} everywhere on this map: there is no line.`])];
    const says = `The probability that ${responseNames.length > 1 ? `all of ${someOf(responseNames)} are` : `${responseNames[0] ?? "the response"} is`} within the limits, over ${labels.join(" and ")}: it is at least ${percent(least)} on ${numberText(100 * share)} % of the grid, and highest, ${numberText(100 * best.jointProbability)} %, at ${at}${held.length ? `, with ${someOf(held)}` : ""}.`;
    const responses = summaryTable.length ? [{ name: "Responses", columns: [["Response", "cqa"], ["Lower limit", "lsl"], ["Upper limit", "usl"], ["Mean P", "meanGridCompliance"], ["Lowest P", "minGridCompliance"], ["Highest P", "maxGridCompliance"]].map(([column, field]) => ({ name: column, values: summaryTable.map((row) => row[field]) })) }] : [];
    const info = { factors, minProbability: least, designSpaceFraction: share, best: { ...best }, fixed, mode, numSimulations, responseNames };
    if (!flat) {
      if (designRuns !== undefined && designRuns !== null) throw refuse("INVALID_OPTION", `designRuns of ${name} are drawn over a map of two factors, and this result has one.`, "patworks:plotting:InvalidDesignSpace");
      return {
        ...figure,
        panels: [{ height: 320, x: { label: labels[0], domain: [x[0], x[x.length - 1]] }, y: { label: "Probability", domain: [0, 1.04] }, marks: [{ mark: "rule", axis: "y", at: least, colour: "limit", dash: true }, { mark: "lines", x, y: P, count: 1, colour: 1 }] }],
        legend: [{ label: "All within the limits", colour: 1, shape: "line" }, { label: `At least ${percent(least)}`, colour: "limit", shape: "dash" }],
        ...withNote(notes),
        says,
        tables: [{ name: "Probability", columns: [{ name: labels[0], values: x }, { name: "Probability", values: P }] }, ...responses],
        info,
      };
    }
    let runs = null;
    if (designRuns !== undefined && designRuns !== null) {
      const [a, b] = factors.map((one) => settingsOf(designRuns, one));
      if (!a || !b) throw refuse("INVALID_OPTION", `designRuns of ${name} is a table of runs with a number for ${factors.join(" and ")} in each, as plan.physicalRuns; ${whatWas(designRuns)}.`, "patworks:plotting:InvalidDesignSpace");
      runs = { x: a, y: b, ...runsAt(a, b, a.map(() => "design"), a.map((_, i) => `Run ${i + 1}`), 2) };
      if (runs.count < runs.x.filter((v, i) => Number.isFinite(v) && Number.isFinite(runs.y[i])).length) notes.push("A larger point is several runs with the same settings.");
    }
    const boundary = crossed ? contourOf(x, y, P, least) : null;
    return {
      ...figure,
      panels: [{
        height: 420,
        x: { label: labels[0], domain: aroundRange(x, runs?.x ?? []) },
        y: { label: labels[1], domain: aroundRange(y, runs?.y ?? []) },
        scale: { map: "sequential", domain: [0, 1], label: "Probability that all are within the limits" },
        marks: [
          { mark: "cells", x, y, values: P },
          ...(boundary ? [{ mark: "lines", x: boundary.x, y: boundary.y, count: 1, colour: "ink", quiet: true }] : []),
          ...(runs ? [runs.mark] : []),
          { mark: "points", x: [best[factors[0]]], y: [best[factors[1]]], colour: 2, shape: "diamond", area: [2.5], names: ["Most reliable setting"], rows: [0], table: 1 },
        ],
      }],
      legend: [...(boundary ? [{ label: `P = ${percent(least)}`, colour: "ink", shape: "line" }] : []), { label: `Most reliable setting (${numberText(100 * best.jointProbability)} %)`, colour: 2, shape: "diamond" }, ...(runs ? [{ label: `Runs (${runs.x.length})`, colour: "ink", shape: "circle" }] : [])],
      ...withNote(notes),
      says,
      tables: [
        { name: "Probability", columns: [{ name: labels[1], values: y }], matrix: { columns: x, values: P } },
        { name: "Most reliable setting", columns: [...factors.map((one, k) => ({ name: labels[k], values: [best[one]] })), ...others.map((one) => ({ name: one, values: [best[one]] })), { name: "Probability", values: [best.jointProbability] }] },
        ...(runs ? [{ name: "Runs", columns: [{ name: "Run", values: runs.x.map((_, i) => `Run ${i + 1}`) }, ...[runs.x, runs.y].map((values, k) => ({ name: labels[k], values })), { name: "Runs there", values: runs.replicates }] }] : []),
        ...responses,
      ],
      info,
    };
  }

  /** Numbers as an array: { data (flat, the last index fastest), shape, labels }, of { X, rows, cols }, { data, shape, labels } or lists in lists; null for what is none. */
  function arrayOf(given) {
    if (given === null || typeof given !== "object") return null;
    let data;
    let shape;
    if (isList(given.shape)) [data, shape] = [given.data, Array.from(given.shape)];
    else if (Number.isInteger(given.rows) && Number.isInteger(given.cols)) [data, shape] = [given.X ?? given.values, [given.rows, given.cols]];
    else if (Array.isArray(given)) {
      shape = [];
      for (let level = given; isList(level); level = level[0]) shape.push(level.length);
      const even = (level, k) => (isList(level) ? level.length === shape[k] && (k + 1 === shape.length || Array.prototype.every.call(level, (inner) => even(inner, k + 1))) : k === shape.length);
      if (!even(given, 0)) return null;
      data = given;
      for (let k = 1; k < shape.length; k++) data = data.flatMap((inner) => Array.from(inner));
    } else return null;
    if (!isList(data) || !shape.length || !shape.every((size) => Number.isInteger(size) && size > 0) || data.length !== shape.reduce((a, b) => a * b, 1)) return null;
    if (!ArrayBuffer.isView(data) && !data.every((value) => value === null || typeof value === "number")) return null;
    return { data: ArrayBuffer.isView(data) ? data : Float64Array.from(data, (value) => value ?? NaN), shape, labels: isList(given.labels) ? given.labels : [] };
  }

  /**
   * landscape(Z, { sample, sampleMode, xAxis, yAxis, diverging, colorLimits,
   * contours, mask, kind, title, subtitle }): a matrix as a map
   * (patworks.plot.landscape): an excitation-emission landscape, the residuals
   * of a model of three-way data, or an image with a number for each pixel.
   * `Z`: { X, rows, cols } or a list of rows, the rows of it along y; or three-way
   * data, { data, shape, labels } as pw.parafac() takes them or a study with a
   * `tensor` (loadStudy("dorrit")), of which `sample` is drawn, by its name or
   * its number from 1 (the first if not said); `sampleMode`: which way the
   * samples go, from 1. With `xAxis` or `yAxis`, the places of its columns and
   * rows, y goes up; without them it is an image, square pixels with row 1 at
   * the top; `kind` says it otherwise ("spectral", "image"). `diverging`: blue
   * below zero, red above it. `colorLimits`: [low, high] of the colours.
   * `contours`: so many lines of equal value, or a list of values. `mask`: true
   * for each pixel to draw a line around, of the size of Z. A missing value is
   * left open.
   */
  async function landscape(Z, options) {
    const name = "plots.landscape()";
    options ??= {};
    onlyOptions(name, options, ["sample", "sampleMode", "xAxis", "yAxis", "diverging", "colorLimits", "contours", "mask", "kind", "title", "subtitle"]);
    const { sample, sampleMode, xAxis, yAxis, diverging = false, colorLimits, contours = 0, mask, kind: asked = "auto" } = options;
    oneOf(name, "kind", asked, ["auto", "spectral", "image"]);
    if (typeof diverging !== "boolean") throw refuse("INVALID_OPTION", `diverging of ${name} is true or false; got ${shown(diverging)}.`);
    const study = isPlain(Z) && Z.tensor ? Z : null;
    const id = "patworks:plot:Landscape";
    const array = Z instanceof Dataset ? null : arrayOf(study ? study.tensor : Z);
    if (!array || ![2, 3].includes(array.shape.length) || (study && array.shape.length !== 3)) throw refuse("INVALID_OPTION", `${name} takes a matrix of numbers, { X, rows, cols } or a list of rows of one length, or three-way data, { data, shape } or a study with a tensor; ${Z instanceof Dataset ? "got a dataset: pw.plots.spectra() draws one" : array ? `got an array of ${array.shape.length} dimensions` : whatWas(Z)}.`, id);
    let { data: M, shape: [rows, cols] } = array;
    let given = [yAxis, xAxis];
    const labels = { x: "Column", y: "Row", colour: "Value" };
    let sampleName = "";
    if (array.shape.length === 3) {
      const mode = sampleMode ?? study?.sampleMode ?? 1;
      if (![1, 2, 3].includes(mode)) throw refuse("INVALID_OPTION", `sampleMode of ${name} is 1, 2 or 3; got ${shown(sampleMode)}.`, "patworks:plot:SampleMode");
      const count = array.shape[mode - 1];
      const names = study?.sampleIds ?? array.labels[mode - 1];
      const known = isList(names) && names.length === count ? Array.from(names, String) : null;
      const at = sample === undefined || sample === null ? 0 : typeof sample === "number" ? sample - 1 : known ? known.indexOf(String(sample)) : -1;
      if (!Number.isInteger(at) || at < 0 || at >= count) throw refuse("INVALID_OPTION", `sample of ${name} is ${known ? `the name of a sample (${someOf(known, 4)}) or its number,` : "the number of a sample,"} from 1 to ${count}; got ${shown(sample)}.`, "patworks:plot:Sample");
      sampleName = known?.[at] ?? String(at + 1);
      const [first, second] = [0, 1, 2].filter((k) => k !== mode - 1);
      const step = [array.shape[1] * array.shape[2], array.shape[2], 1];
      [rows, cols] = [array.shape[first], array.shape[second]];
      M = Float64Array.from({ length: rows * cols }, (_, k) => array.data[at * step[mode - 1] + Math.floor(k / cols) * step[first] + (k % cols) * step[second]]);
      const own = (k) => study?.axes?.[k] ?? (isList(array.labels[k]) && Array.prototype.every.call(array.labels[k], Number.isFinite) ? array.labels[k] : undefined);
      given = [yAxis ?? own(first), xAxis ?? own(second)];
      if (study) {
        const label = (k) => withUnit(capital(String(study.modeNames?.[k] ?? `Mode ${k + 1}`)), study.axisUnits?.[k]);
        Object.assign(labels, { x: label(second), y: label(first), colour: "Intensity" });
      }
    } else if (sample !== undefined || sampleMode !== undefined) throw refuse("INVALID_OPTION", `sample and sampleMode of ${name} are of three-way data, and this is a matrix.`, "patworks:plot:Sample");
    if (rows * cols > LIMITS.values) throw refuse("TOO_LARGE", `${name} draws at most ${LIMITS.values} values, and this map has ${rows} x ${cols}: give a part of it, or means of neighbours.`, id);
    M = Float64Array.from(M);

    const placesAlong = (list, count, option, what) => {
      if (list === undefined || list === null) return Float64Array.from({ length: count }, (_, k) => k + 1);
      if (!isList(list) || list.length !== count || !Array.prototype.every.call(list, Number.isFinite)) throw refuse("SHAPE_MISMATCH", `${option} of ${name} needs a number for each ${what}: ${count}${isList(list) ? `, not ${list.length}` : ""}.`, "patworks:plot:Axis");
      if (!rising(list)) throw refuse("INVALID_OPTION", `${option} of ${name} has to rise or to fall from one ${what} to the next.`, "patworks:plot:Axis");
      return Float64Array.from(list);
    };
    const [y, x] = [placesAlong(given[0], rows, "yAxis", "row"), placesAlong(given[1], cols, "xAxis", "column")];
    const image = asked === "auto" ? !(study || given.some((list) => list !== undefined && list !== null)) : asked === "image";
    const counting = given.map((list) => list === undefined || list === null); // (rows or columns by their number)
    if (image) {
      if (given[1] === undefined || given[1] === null) labels.x = "Pixel column";
      if (given[0] === undefined || given[0] === null) labels.y = "Pixel row";
    }
    const range = rangeOf(M);
    const missing = M.reduce((sum, v) => sum + !Number.isFinite(v), 0);
    let limits = colorLimits;
    if (limits !== undefined && limits !== null) {
      if (!isList(limits) || limits.length !== 2 || !Array.prototype.every.call(limits, Number.isFinite) || limits[1] <= limits[0]) throw refuse("INVALID_OPTION", `colorLimits of ${name} are [low, high], the first below the second; got ${shown(colorLimits)}.`, "patworks:plot:ColorLimits");
      limits = Array.from(limits);
    } else if (diverging) {
      const top = Math.max(...(range ?? [0]).map(Math.abs)) || 1;
      limits = [-top, top];
    } else if (!range) limits = [0, 1];
    else limits = range[0] < range[1] ? range : [range[0] - 0.5 * Math.max(1, Math.abs(range[0])), range[0] + 0.5 * Math.max(1, Math.abs(range[0]))];

    const wrong = () => refuse("INVALID_OPTION", `contours of ${name} is how many lines to draw, from 0 to 50, or a list of at most 50 values; got ${shown(contours)}.`, "patworks:plot:Contours");
    let levels = [];
    if (isList(contours)) {
      if (contours.length > 50 || !Array.prototype.every.call(contours, Number.isFinite)) throw wrong();
      levels = [...new Set(contours)].sort((a, b) => a - b);
    } else {
      if (!Number.isInteger(contours) || contours < 0 || contours > 50) throw wrong();
      if (range && range[0] < range[1]) levels = evenEdges(...range, contours + 1).slice(1, -1);
    }

    let flagged = null;
    if (mask !== undefined && mask !== null) {
      const own = isList(mask) && mask.length === rows * cols && !isList(mask[0]) ? { shape: [rows, cols], data: mask } : isPlain(mask) && isList(mask.X) ? { shape: [mask.rows, mask.cols], data: mask.X } : Array.isArray(mask) && mask.every(isList) ? { shape: [mask.length, mask[0]?.length], data: mask.flatMap((row) => Array.from(row)) } : null;
      if (!own || own.shape[0] !== rows || own.shape[1] !== cols || own.data.length !== rows * cols || !Array.prototype.every.call(own.data, (one) => typeof one === "boolean" || one === 0 || one === 1)) throw refuse("SHAPE_MISMATCH", `mask of ${name} has true or false for each value of the map, ${rows} x ${cols}: a list of rows, { X, rows, cols }, or one list row by row.`, "patworks:plot:Mask");
      flagged = Uint8Array.from(own.data, Number);
    }
    const count = flagged ? flagged.reduce((sum, one) => sum + one, 0) : 0;
    const edges = [halfway(x), halfway(y)];
    const outline = count ? outlineOf(flagged, ...edges) : null;
    const lines = [];
    let room = LIMITS.values - M.length - (outline?.x.length ?? 0);
    for (const level of levels) {
      const [drawn] = contourMarks(x, y, M, [level]);
      if (!drawn) continue;
      lines.push(drawn);
      room -= drawn.x.length;
      if (room < 0) throw refuse("TOO_LARGE", `The lines of equal value on this map of ${rows} x ${cols} have more points than ${name} can draw beside its values, ${LIMITS.values} together: give fewer contours, or a part of the map.`, id);
    }
    const marks = [{ mark: "cells", x, y, values: M }, ...lines, ...(outline ? [{ mark: "lines", ...outline, count: 1, colour: "ink", quiet: true }] : [])];
    const ends = edges.map((list) => rangeOf(list));
    const { title, subtitle } = headings(name, options, {
      title: sampleName ? `Landscape of sample ${sampleName}` : image ? "Map" : "Landscape",
      subtitle: [...(study?.name ? [`${study.name} (n = ${array.shape[(sampleMode ?? study.sampleMode ?? 1) - 1]})`] : []), `${rows} × ${cols}`, ...(range ? [`range ${legible(range).map((value) => numberText(value)).join(" to ")}`] : []), ...(missing ? [`${missing} missing`] : []), ...(flagged ? [`${count} marked`] : [])].join("  ·  "),
    });
    return {
      figure: FORM,
      kind: "landscape",
      title,
      subtitle,
      panels: [{
        height: image ? 460 : 380,
        ...(image && { aspect: "equal" }),
        x: { label: labels.x, domain: ends[0], ...(counting[1] && { whole: true }) },
        y: { label: labels.y, domain: image ? ends[1].reverse() : ends[1], ...(counting[0] && { whole: true }) },
        scale: { map: diverging ? "diverging" : "sequential", domain: colorLimits ? limits : legible(limits), label: labels.colour },
        marks,
      }],
      legend: [...(marks.some(({ thin }) => thin) ? [{ label: "Lines of equal value", colour: "ink", shape: "line" }] : []), ...(outline ? [{ label: `Marked (${count})`, colour: "ink", shape: "square", hollow: true }] : [])],
      ...withNote(levels.length ? [`Lines at ${someOf(levels.map((level) => numberText(level)), 9)}.`] : []),
      says: `A map of ${rows} by ${cols} values${sampleName ? ` of sample ${sampleName}` : ""}, ${labels.y} over ${labels.x}${range ? `, from ${fromTo(M)}` : ""}${range ? `; the highest is at ${labels.x} ${numberText(x[highestPlace(M) % cols])}, ${labels.y} ${numberText(y[Math.floor(highestPlace(M) / cols)])}` : ""}${missing ? `; ${missing} are missing` : ""}${count ? `; ${count} are marked` : ""}.`,
      tables: [{ name: "Map", columns: [{ name: labels.y, values: y }], matrix: { columns: x, values: M } }],
      info: { kind: image ? "image" : "spectral", xAxis: x, yAxis: y, range: range ?? [NaN, NaN], numMissing: missing, colorLimits: limits, numMasked: count, sample: sampleName, diverging, levels },
    };
  }
  /** The place of the highest finite value. */
  const highestPlace = (list) => list.reduce((best, v, i) => (Number.isFinite(v) && !(v <= list[best]) ? i : best), 0);
  /** Where cells at these places begin and end: half-way to the next, as they are drawn. */
  const halfway = (places) => {
    const [first, last] = outerEnds(places);
    return [first, ...Array.from({ length: places.length - 1 }, (_, k) => (places[k] + places[k + 1]) / 2), last];
  };
  /** The border of the marked cells, side by side: { x, y } with a gap after each. */
  function outlineOf(flagged, xs, ys) {
    const [rows, cols] = [ys.length - 1, xs.length - 1];
    const marked = (i, j) => i >= 0 && i < rows && j >= 0 && j < cols && flagged[i * cols + j] === 1;
    const sides = [];
    for (let i = 0; i <= rows; i++) for (let j = 0; j < cols; j++) if (marked(i - 1, j) !== marked(i, j)) sides.push({ x: [xs[j], xs[j + 1]], y: [ys[i], ys[i]] });
    for (let i = 0; i < rows; i++) for (let j = 0; j <= cols; j++) if (marked(i, j - 1) !== marked(i, j)) sides.push({ x: [xs[j], xs[j]], y: [ys[i], ys[i + 1]] });
    return broken(sides);
  }

  /** A disturbance as an axis: what a size of it is. */
  const DISTURBED = { shift: ["Shift", true], broadening: ["Broadening, width at half height", true], gain: ["Gain, as a share of the signal"], offset: ["Offset (signal)"], tilt: ["Tilt (signal at the upper end)"], noise: ["Noise (SD, signal)"], combined: ["Size of the combined disturbance"] };
  const CHALLENGED = { MaxAbsChange: "Largest change of a prediction", MaxRMSEP: "RMSEP" };
  /** A list of a result whose undefined numbers are null. */
  const numbersOf = (rows, field) => Float64Array.from(rows, (row) => row[field] ?? NaN);

  /**
   * challenge(result, { title, subtitle }): how a disturbance of the spectra
   * moves the predictions, and whether T2 and Q notice
   * (validation.plotChallenge). `result`: what challengeModel() gives. On the
   * left what is judged at each size of the disturbance, with the limit, the
   * sizes around zero that pass, and for each that fails whether an alarm came
   * with it; on the right the share of the spectra that failed and of those
   * that raised an alarm.
   */
  async function challenge(result, options) {
    const name = "plots.challenge()";
    options ??= {};
    onlyOptions(name, options, ["title", "subtitle"]);
    const { summary, design, passingRange, boundaries = [], diagnosticsAvailable: diagnosed } = result ?? {};
    if (design?.study !== "challengeModel" || !Array.isArray(summary) || !summary.length || !isList(passingRange) || typeof diagnosed !== "boolean") throw refuse("INVALID_OPTION", `${name} takes what pw.challengeModel(model, data, disturbance, severity, { limit }) gives; ${whatWas(result)}.`, "patworks:validation:InvalidChallengeResult");
    const { criterion, limit, severityUnits, axisUnits, disturbance, confidence, repeatQuantile, numSamples } = design;
    const severity = Float64Array.from(summary, (row) => row.severity);
    const [judged, mean, failures, alarms, ofT2, ofQ, coverage] = ["criterionValue", "criterionMean", "failureRate", "alarmRate", "t2AlarmRate", "qAlarmRate", "coverage"].map((field) => numbersOf(summary, field));
    const repeats = summary[0].numRepeats ?? 1;
    const all = Array.from(summary.keys());
    const [low, high] = Array.from(passingRange, (v) => v ?? NaN);
    const sides = [[low, 0], [0, high]].filter(([from, to]) => Number.isFinite(from) && Number.isFinite(to) && to > from);
    const failed = all.filter((i) => summary[i].status === "fail" && Number.isFinite(judged[i]));
    const numFailed = summary.filter(({ status }) => status === "fail").length; // (where nothing was predicted too, which has no value to mark)
    const seen = (words) => failed.filter((i) => words.includes(summary[i].detection));
    const [detected, silent] = [seen(["detected"]), seen(["silent", "partly silent"])];
    const unknown = failed.filter((i) => !detected.includes(i) && !silent.includes(i));
    const silentHere = all.filter((i) => summary[i].numAbstained > 0);
    const what = CHALLENGED[criterion] ?? criterion;
    const [sizes, onAxis] = DISTURBED[disturbance] ?? [capital(disturbance)];
    const names = Array.from(severity, (v) => `${capital(disturbance)} ${numberText(v, onAxis ? axisUnits : "")}`);
    const domain = roomy(rangeOf(severity));
    const x = { label: onAxis ? withUnit(sizes, axisUnits) : sizes, domain };
    const line = (y, colour, more = {}) => [{ mark: "lines", x: severity, y, count: 1, colour, quiet: true, ...more }, ...(more.dash ? [] : [{ mark: "points", x: severity, y, colour, names, rows: all }])];
    const at = (rows, colour, shape, y = judged) => (rows.length ? [{ mark: "points", x: rows.map((i) => severity[i]), y: rows.map((i) => y[i]), colour, shape, area: rows.map(() => 2.5), names: rows.map((i) => names[i]), rows }] : []);
    // (Where nothing was predicted there is no value: that size stands at the limit.)
    const abstained = judged.map((v) => (Number.isFinite(v) ? v : limit));
    const { title, subtitle } = headings(name, options, { title: "Model challenge", subtitle: [disturbance, counted(numSamples, "spectrum").replace("spectrums", "spectra"), ...(repeats > 1 ? [`${repeats} repeats`] : [])].join("  ·  ") });
    const said = boundaries.filter(({ tested }) => tested).map(({ direction, interpretation }) => `${direction === "lower" ? "Downwards" : "Upwards"}: ${interpretation.replace(/-(?=\d)/g, "−")}`);
    return {
      figure: FORM,
      kind: "challenge",
      title,
      subtitle,
      panels: [
        {
          title: "What is judged",
          height: 320,
          x,
          y: { label: what, domain: [0, 1.08 * Math.max(limit, ...(rangeOf(judged, mean) ?? []))] },
          marks: [
            ...(sides.length ? [{ mark: "span", from: sides.map(([from]) => from), to: sides.map(([, to]) => to), colour: 3 }] : []),
            { mark: "rule", axis: "y", at: limit, colour: "limit", dash: true },
            ...(repeats > 1 ? line(mean, 1, { dash: true }) : []), ...line(judged, 1),
            ...at(detected, 2, "triangle"), ...at(silent, "ink", "diamond"), ...at(unknown, 2, "square"), ...at(silentHere, "muted", "square", abstained),
          ],
        },
        {
          title: "Failures and alarms",
          height: 320,
          x: { ...x, domain: domain.slice() },
          y: { label: "Share of the predicted spectra", domain: [-0.02, 1.02] },
          marks: [
            ...(diagnosed ? [{ mark: "rule", axis: "y", at: 1 - confidence, colour: "reference" }, ...line(ofT2, 5, { dash: true }), ...line(ofQ, 7, { dash: true }), ...line(alarms, 4)] : []),
            ...line(failures, 2),
          ],
        },
      ],
      legend: [
        ...(sides.length ? [{ label: "Passes, from zero on", colour: 3, shape: "area" }] : []),
        { label: repeats > 1 ? `${what}, ${repeatQuantile} quantile of ${repeats} repeats (judged)` : what, colour: 1, shape: "line" },
        ...(repeats > 1 ? [{ label: "Mean of the repeats", colour: 1, shape: "dash" }] : []),
        { label: `Limit ${numberText(limit)}`, colour: "limit", shape: "dash" },
        ...(detected.length ? [{ label: "Fails, T² or Q raise an alarm", colour: 2, shape: "triangle" }] : []),
        ...(silent.length ? [{ label: "Fails without an alarm, or partly", colour: "ink", shape: "diamond" }] : []),
        ...(unknown.length ? [{ label: "Fails, T² and Q not known", colour: 2, shape: "square" }] : []),
        ...(silentHere.length ? [{ label: "No prediction (drawn at the limit)", colour: "muted", shape: "square" }] : []),
        { label: "Spectra that fail", colour: 2, shape: "line" },
        ...(diagnosed ? [{ label: "Any alarm", colour: 4, shape: "line" }, { label: "T² alarms", colour: 5, shape: "dash" }, { label: "Q alarms", colour: 7, shape: "dash" }, { label: `False alarms to expect of each (${percent(rounded(1 - confidence, 6))})`, colour: "reference", shape: "line" }] : []),
      ],
      ...(said.length && { card: said }),
      ...withNote(diagnosed ? [] : ["Whether T² and Q notice is not known: give pw.challengeModel() the calibration samples of the model as calibration."]),
      says: `${what} for ${counted(summary.length, "size")} of a disturbance (${disturbance}), against the limit ${numberText(limit)}: ${said.length ? said.join("; ") : `${numFailed} ${numFailed === 1 ? "fails" : "fail"}`}${silent.length ? `; ${silent.length} fail without an alarm of T² and Q, or partly` : ""}.`,
      tables: [{ name: "Challenge", columns: [
        { name: x.label, values: severity },
        { name: what, values: judged }, ...(repeats > 1 ? [{ name: "Mean of the repeats", values: mean }] : []),
        { name: "Status", values: summary.map((row) => row.status) }, { name: "Alarm at a failure", values: summary.map((row) => row.detection || "") },
        { name: "Predicted", values: coverage, quiet: true }, { name: "Failed", values: failures },
        ...(diagnosed ? [{ name: "Any alarm", values: alarms }, { name: "T² alarms", values: ofT2 }, { name: "Q alarms", values: ofQ }] : []),
      ] }],
      info: { disturbance, severityUnits, criterion, limit, passingRange: [low, high], qualified: result.qualified, numFailed, numSilent: silent.length, diagnosticsAvailable: diagnosed },
    };
  }

  /**
   * spectralPrecision(result, { condition, response, title, subtitle }): how
   * much spectra of one material scatter from scan to scan, from preparation to
   * preparation and so on, and what averaging scans gains
   * (validation.plotSpectralPrecision). `result`: what assessSpectralPrecision()
   * gives. The standard deviation of each source along the axis; that of a
   * result over the scans of each preparation, with the floor that more scans
   * do not get under and the target; and, with several conditions, the variance
   * of each source minus that of the baseline. `condition`: the one that is
   * drawn, the first if not said; `response`: the name of the prediction that is
   * planned, needed of a model of several.
   */
  async function spectralPrecision(result, options) {
    const name = "plots.spectralPrecision()";
    options ??= {};
    onlyOptions(name, options, ["condition", "response", "title", "subtitle"]);
    const { condition: asked, response } = options;
    const { components, planning, contrasts: all, axis, units, responseUnits, axisName, axisUnits, options: { targetSD } = {} } = result ?? {};
    if (!Array.isArray(components) || !components.length || !Array.isArray(planning) || !Array.isArray(all) || !isList(axis) || typeof units !== "string") throw refuse("INVALID_OPTION", `${name} takes what pw.assessSpectralPrecision(X, study) gives; ${whatWas(result)}.`, "patworks:validation:PrecisionResult");
    const conditions = [...new Set(components.map((row) => row.condition))];
    const condition = asked ?? conditions[0];
    if (!conditions.includes(condition)) throw refuse("INVALID_OPTION", `condition of ${name} is one of the study (${someOf(conditions.map(shown))}); got ${shown(asked)}.`, "patworks:validation:Condition");
    const others = conditions.length > 1 ? conditions.filter((one) => one !== condition) : [];
    const own = planning.filter((row) => row.condition === condition);
    const quantities = [...new Set(own.map((row) => row.quantity))];
    if (response !== undefined && response !== null && !quantities.includes(response)) throw refuse("INVALID_OPTION", `response of ${name} is the name of what the study plans for (${someOf(quantities.map(shown))}); got ${shown(response)}.`, "patworks:validation:PrecisionResult");
    if ((response === undefined || response === null) && quantities.length > 1) throw refuse("SEVERAL_RESPONSES", `${name} draws the plan of one response, and this model predicts ${quantities.length} (${quantities.map(shown).join(", ")}): say which, as in { response: ${shown(quantities[0])} }.`, "patworks:validation:PrecisionResult");
    const quantity = response ?? quantities[0];
    const plan = own.filter((row) => row.quantity === quantity);
    const unit = quantity === "RMS over channels" ? units : responseUnits;
    const x = Float64Array.from(axis);
    const cols = x.length;
    const xAxis = { label: withUnit(capital(axisName || "Variable"), axisUnits), domain: cols > 1 && rising(x) ? [x[0], x[cols - 1]] : outerEnds(rangeOf(x)) };
    const list = (values) => Float64Array.from(values, (v) => v ?? NaN);

    const mine = components.filter((row) => row.condition === condition);
    const sources = mine.filter((row) => row.estimable);
    // A source has one colour in both panels that show it.
    const colours = new Map([...new Set(components.map((row) => row.source))].map((source, k) => [source, (k % 7) + 1]));
    const sds = sources.map((row) => list(row.sd));
    const spectral = (rows, values, table) => (rows.length ? [{ mark: "lines", x, y: joined(...values), count: rows.length, colour: rows.map(({ source }) => colours.get(source)), names: rows.map(({ source }) => source), rows: rows.map((_, k) => k), table }] : []);
    const panels = [{
      title: "Scatter of one scan, by source",
      height: 320,
      x: xAxis,
      y: { label: `SD (${units})`, domain: [0, 1.05 * (rangeOf(...sds)?.[1] || 1)] },
      marks: sources.length ? spectral(sources, sds, 1) : [{ mark: "rule", axis: "y", at: 0 }],
    }];

    const preparations = [...new Set(plan.map((row) => row.preparations))].sort((a, b) => a - b);
    const shapes = ["circle", "square", "triangle", "diamond"];
    const [scans, sd, lower, upper, floor] = ["scans", "sd", "lower", "upper", "floorSD"].map((field) => numbersOf(plan, field));
    const marks = [];
    const floors = [];
    for (const [k, count] of preparations.entries()) {
      const rows = Array.from(plan.keys()).filter((i) => plan[i].preparations === count);
      const pick = (values) => rows.map((i) => values[i]);
      // (Side by side, or the intervals of one number of scans would lie on each other.)
      const aside = (i) => scans[i] * 1.05 ** (k - (preparations.length - 1) / 2);
      const bounded = rows.filter((i) => Number.isFinite(lower[i]) && Number.isFinite(upper[i]));
      if (bounded.length) marks.push({ mark: "errors", x: bounded.map(aside), y: bounded.map((i) => sd[i]), low: bounded.map((i) => lower[i]), high: bounded.map((i) => upper[i]), colour: "muted", quiet: true });
      marks.push({ mark: "lines", x: rows.map(aside), y: pick(sd), count: 1, colour: "ink", quiet: true }, { mark: "points", x: rows.map(aside), y: pick(sd), colour: "ink", shape: shapes[k % 4], names: rows.map((i) => `${counted(count, "preparation")}, ${counted(scans[i], "scan")} of each`), rows });
      if (Number.isFinite(floor[rows[0]])) floors.push({ mark: "rule", axis: "y", at: floor[rows[0]], colour: "limit", dash: true });
    }
    const target = targetSD ?? NaN;
    if (Number.isFinite(target)) marks.push({ mark: "rule", axis: "y", at: target, colour: "reference" });
    const [fewest, most] = rangeOf(scans) ?? [1, 1];
    panels.push({
      title: `${quantity}, ${plan[0]?.scope ?? ""}`,
      height: 320,
      x: { label: "Scans of each preparation", domain: [fewest / 1.3, most * 1.3], scale: "log", at: [...new Set(scans)].sort((a, b) => a - b) },
      y: { label: `SD of one result (${unit})`, domain: [0, 1.05 * (rangeOf(sd, upper, floor, [target])?.[1] || 1)] },
      marks: [...floors, ...marks],
    });

    const against = all.some((row) => row.condition === condition) ? condition : all[0]?.condition;
    const contrasts = all.filter((row) => row.condition === against);
    const known = contrasts.filter((row) => row.estimable);
    const changes = known.map((row) => list(row.signedDifference));
    if (contrasts.length) {
      panels.push({
        title: `Variance: ${against} minus ${contrasts[0].baseline}`,
        height: 320,
        x: { ...xAxis, domain: xAxis.domain.slice() },
        y: { label: `Difference of the variance (${units}²)`, domain: roomy(rangeOf(...changes, [0])) },
        marks: [{ mark: "rule", axis: "y", at: 0 }, ...spectral(known, changes, 2)],
      });
    }
    const drawn = [...new Set([...sources, ...known].map(({ source }) => source))];
    const single = plan.find((row) => row.preparations === preparations[0] && row.scans === fewest);
    const notes = [
      ...(others.length ? [`This is the condition ${condition}; name another, ${someOf(others)}, with condition.`] : []),
      ...(sources.length ? [] : ["The scatter of no source can be told from this study."]),
      ...(mine.length > sources.length && sources.length ? [`Not to be told from this study: ${someOf(mine.filter((row) => !row.estimable).map(({ source }) => source))}.`] : []),
    ];
    const { title, subtitle } = headings(name, options, { title: "Spectral precision", subtitle: [...(conditions.length > 1 || condition !== "all" ? [condition] : []), counted(sources.length, "source"), unit === units ? "" : quantity].filter(Boolean).join("  ·  ") });
    return {
      figure: FORM,
      kind: "spectralPrecision",
      title,
      subtitle,
      panels,
      legend: [
        ...drawn.map((source) => ({ label: source, colour: colours.get(source), shape: "line" })),
        ...preparations.map((count, k) => ({ label: `${counted(count, "preparation")} of a result`, colour: "ink", shape: shapes[k % 4] })),
        ...(floors.length ? [{ label: floors.length > 1 ? "Floor of each: more scans do not get below it" : "Floor: more scans do not get below it", colour: "limit", shape: "dash" }] : []),
        ...(Number.isFinite(target) ? [{ label: `Target ${numberText(target, unit)}`, colour: "reference", shape: "line" }] : []),
      ],
      ...(single && { card: [`One result of ${counted(preparations[0], "preparation")} with ${counted(fewest, "scan")}: SD ${numberText(single.sd ?? NaN, unit)}${Number.isFinite(single.floorSD ?? NaN) ? `, with endless scans ${numberText(single.floorSD, unit)}` : ""}`] }),
      ...withNote(notes),
      says: `The scatter of spectra of one material by its source (${someOf(sources.map(({ source }) => source)) || "none that can be told"}), and the SD of one result over the scans of each preparation${rangeOf(sd) ? `, from ${numberText(rangeOf(sd)[1])} down to ${numberText(rangeOf(sd)[0])}` : ""}${contrasts.length ? `; and how the variances of ${against} differ from those of ${contrasts[0].baseline}` : ""}.`,
      tables: [
        { name: "Plan", columns: [{ name: "Preparations", values: plan.map((row) => row.preparations), quiet: true }, { name: "Scans of each", values: scans, quiet: true }, { name: `SD (${unit})`, values: sd }, { name: "Lower", values: lower }, { name: "Upper", values: upper }, { name: "Floor", values: floor }] },
        { name: "SD by source", columns: [{ name: "Source", values: sources.map(({ source }) => source) }, { name: "Share of the variance", values: numbersOf(sources, "share") }], matrix: { columns: x, values: joined(...sds) } },
        ...(contrasts.length ? [{ name: "Difference of the variance", columns: [{ name: "Source", values: known.map(({ source }) => source) }], matrix: { columns: x, values: joined(...changes) } }] : []),
      ],
      info: { condition, conditions, quantity, sources: sources.map(({ source }) => source), preparations, targetSD: target, contrast: contrasts.length ? { condition: against, baseline: contrasts[0].baseline } : null },
    };
  }

  // Each on copies of what it is given, taken as it is called.
  return Object.fromEntries(Object.entries({
    spectra, scores, predicted,
    loadings, loadingsHeatmap, scree, correlation, biplot, correlationLoadings,
    coefficients, importance, contributions, stability, regions, bootstrap,
    residuals, blandAltman, qq, residualDistribution, intervals, innerRelation,
    outlierMap, distances, latentDiagnostics, regressionInfluence, outlierTriage, influence, mccvOutliers,
    comparison, permutation, classScores, confusion, detectionPerformance,
    trajectory, residualControlChart: residualChart, transfer, spectralRegistration, designSpace, landscape, challenge, spectralPrecision,
  }).map(([name, make]) => [name, async (...given) => make(...given.map((value) => stable(value)))]));
}

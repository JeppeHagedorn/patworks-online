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

import { canonicalStep, declared, MODELS, stepName, STEPS } from "./contract.js";

const FORM = 1;
/** Of a figure, as figure.js has them (check_plots.mjs holds the two alike). */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Lines in a panel, unless `maxLines` says otherwise, and the most it may say. */
const LINES = { usual: 200, most: 1000 };
/** Points drawn in a panel, and those outside a limit whose names are written beside them. */
const POINTS = { most: 20000, named: 12 };

/** `needs`: what they take from patworks.js. */
export function functions({ Dataset, PatworksError, applySteps, engineCall, fitPreprocessing, fitSteps, formatG, makeSplits, onlyOptions, pipeline, predictionMetrics, preparedRows, resolveSteps, sameAxis, scoreEllipse, shown, splitDesign, stable }) {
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

  const MODEL_NAMES = { pls1: "PLS", pcr: "PCR", mlr: "MLR", plsda: "PLS-DA", knnRegression: "KNN", knn: "KNN", simca: "SIMCA", discriminantAnalysis: "Discriminant analysis" };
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
   * without a value is grey, never the lowest on the scale.
   */
  function colouring(name, dataset, colorBy) {
    if (colorBy === undefined || colorBy === null) return { kind: "none", values: null, groups: [], label: "", missing: null };
    let { values, label, text } = askedFor(name, dataset, colorBy);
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
    return `${text.replaceAll("-", "−")}${unit ? ` ${unit}` : ""}`;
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
    if (isList(predictions?.labels) || isList(given.pooledPredictions?.labels)) throw refuse("UNSUPPORTED_MODEL", `${name} compares predicted numbers with reference values; this cross-validation predicts classes.`, "patworks:plot:Prediction");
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

  /** Refuse what is of one response beside the reference values of another, where both have a name. `dataset`: one of a single response. */
  function sameResponse(other, dataset, what = "The predictions are") {
    const [a, b] = [other, dataset.responseName].map((text) => (typeof text === "string" ? text.trim().toLowerCase() : ""));
    if (a && b && a !== b) throw refuse("RESPONSE_MISMATCH", `${what} of ${other}, and the reference values of ${dataset.name || "the dataset"} of ${dataset.responseName}.`, "patworks:plot:ResponseMismatch");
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
    if (isList(source)) {
      if (source.length !== rows) throw refuse("SHAPE_MISMATCH", `Got ${source.length} predictions for ${rows} samples.`, "patworks:plot:Prediction");
      if (!Array.prototype.every.call(source, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `The predictions given to ${name} are numbers, one per sample.`, "patworks:plot:Prediction");
      return { values: Float64Array.from(source, (value) => value ?? NaN) };
    }
    if (typeof source?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:Prediction");
    if (typeof source?.predict === "function") {
      const found = await source.predict(dataset);
      if (!isList(found?.values)) throw refuse("UNSUPPORTED_MODEL", `${name} compares predicted numbers with reference values; ${source.modelType ?? "this model"} predicts none.`, "patworks:plot:Prediction");
      sameResponse(source.responseName, dataset);
      return found;
    }
    if (!isPredictions(source)) throw refuse("INVALID_OPTION", `${name} takes a fitted regression model, predictions, a cross-validation or a list with one number per sample; got ${source !== null && typeof source === "object" ? "an object that is none of them" : shown(source)}.`, "patworks:plot:Prediction");
    sameResponse(source.responseName, dataset);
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
    const [only] = models.length === 1 ? models : [];
    const one = only?.modelType ? only : only?.model;
    const corrected = one === only ? undefined : only.statistics?.usedSlope;
    const described = one?.modelType ? [describeModel(one, one.components, one.modelType === "pcr" ? "PC" : "LV"), ...(corrected === undefined ? [] : [corrected ? "slope and bias corrected" : "bias corrected"])].join("  ·  ") : "";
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

  /** The components that are asked for, a number or a list, each once; `usual`: how many of the first without it. */
  function componentsOf(name, components, cols, usual) {
    if (components === undefined || components === null) return Array.from({ length: Math.min(usual, cols) }, (_, k) => k + 1);
    const list = isList(components) ? Array.from(components) : [components];
    if (!list.length || !list.every((c) => Number.isInteger(c) && c >= 1)) throw refuse("INVALID_OPTION", `components of ${name} are whole numbers from 1, [1, 2, 3]; got ${list.length ? shown(ArrayBuffer.isView(components) ? list : components) : "an empty list"}.`);
    if (usual && new Set(list).size < list.length) throw refuse("INVALID_OPTION", `components of ${name} are different ones; got ${someOf(list, 9)}.`, "patworks:plot:Components");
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
        y: { label: `${singular(kind)}${list.length > 1 ? "" : ` of ${latent.unit}${list[0]}`}${preprocessed ? PREPROCESSED : ""}`, domain: roomy(rangeOf(values, [0])) },
        marks: [...spans, { mark: "rule", axis: "y", at: 0 }, { mark: "lines", x, y, count: list.length, colour: colours, names, rows: list.map((_, k) => k) }],
      }],
      legend: [...(list.length > 1 ? names.map((label, k) => ({ label, colour: colours[k], shape: "line" })) : []), ...excluded],
      ...(note && { note }),
      says: `The ${kind} of ${someOf(names, 7)} over ${counted(variables.count, "variable")}; largest ${someOf(list.map((c, k) => `${rounded(values[k * variables.count + top[k]], 3)} at ${variables.names[top[k]]} (${latent.unit}${c})`), 7)}.`,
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
      says: `A map of the ${kind} of ${list.length} ${list.length === 1 ? "component" : "components"} (${someOf(names, 9)}) over ${counted(count, "variable")}, from ${rounded(low, 3)} to ${rounded(high, 3)}.`,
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
      says: `The correlation of ${counted(variables.count, "variable")} with ${response}, ${used} samples${known ? `; the largest is ${written(r[best])} at ${variables.names[best]}` : ""}.`,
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
    // Of the samples of the fit the two scores do not correlate, and the squares add up to a share; of others they do, and the sum can pass 1.
    const tied = correlationsWith(scoresOf[0], 1, scoresOf[1]).r[0];
    const isShare = !(Math.abs(tied) > 1e-6);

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
    if (!isShare) notes.push(`These are not just the samples of the fit: their scores on the two components correlate (r = ${numberText(tied)}), so r1² + r2² is no exact share of a variable, and a point can lie outside the circle.`);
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
      says: `The correlation of ${counted(count, "variable")} with ${axes.join(" and ")}; ${isShare ? `the two explain more than half of ${beyond.length}` : `${beyond.length} lie beyond the inner circle`}${Number.isFinite(explained[best]) ? (isShare ? `, most of ${labels[best]} (${(100 * explained[best]).toFixed(1)} %)` : `, ${labels[best]} farthest out`) : ""}.`,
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

  /** The place of the one sample that `row`, or another `option` of that kind, names: text is its id; a number its place, counted from 1, unless it is the id of another one. */
  function sampleOf(name, { ids, rows }, row, option = "row") {
    const no = (text) => refuse("INVALID_OPTION", text, "patworks:plot:Sample");
    if (typeof row === "string") {
      const hits = ids.flatMap((id, i) => (id === row ? [i] : []));
      if (hits.length > 1) throw no(`${option} of ${name}: ${shown(row)} is the name of ${hits.length} samples, those at ${someOf(hits.map((i) => i + 1))}: give the number of one.`);
      if (!hits.length) throw no(`${option} of ${name}: no sample is called ${shown(row)} (${someOf(ids, 4)}).`);
      return hits[0];
    }
    if (typeof row !== "number") throw no(`${name} draws one sample: give ${option}, its name as in { ${option}: ${JSON.stringify(ids[0] ?? "S1")} }, or its number, counted from 1${row === undefined ? "" : `; got ${shown(row)}`}.`);
    const isPlace = Number.isInteger(row) && row >= 1 && row <= rows;
    const hits = ids.flatMap((id, i) => (id.trim() !== "" && Number(id) === row ? [i] : []));
    if (hits.length === 1 && isPlace && hits[0] !== row - 1) throw refuse("INVALID_OPTION", `${option} of ${name}: ${row} is the name of the sample at ${hits[0] + 1}, and also the number of ${JSON.stringify(ids[row - 1])}: give the name as text, { ${option}: ${JSON.stringify(ids[hits[0]])} } or { ${option}: ${JSON.stringify(ids[row - 1])} }.`, "patworks:plot:AmbiguousSample");
    if (hits.length > 1) throw no(`${option} of ${name}: ${row} is the name of ${hits.length} samples, those at ${someOf(hits.map((i) => i + 1))}.`);
    if (hits.length) return hits[0];
    if (!isPlace) throw no(`${option} of ${name}: ${row} is neither the name of a sample nor a number from 1 to ${rows}.`);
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
    if (typeof model.modelContributions !== "function" || (isList(model.classes) && model.modelType !== "plsda")) throw refuse("UNSUPPORTED_MODEL", `${name} is for pls(), pcr(), pw.pca() and what rotatedPca(), sparsePca() and rotatedPredictor() give; ${model.modelType ?? "this model"} ${model.modelType === "simca" ? "has a PCA for each class: model.modelContributions(data, { class }) has the numbers of one" : "is none of them"}.`, id);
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

  // ------------------------------------------------------ plans and searches

  const isObject = (value) => value !== null && typeof value === "object" && !isList(value);
  const sum = (list) => Array.prototype.reduce.call(list, (total, v) => total + v, 0);
  /** Refuse a promise of what `name` takes (`what`). */
  function awaited(name, given, what, id) {
    if (typeof given?.then === "function") throw refuse("INVALID_OPTION", `The ${what} given to ${name} is a promise: write await before the call that makes it.`, id);
  }
  /** What someone gave, for a refusal. */
  const gotten = (value) => (value instanceof Dataset ? "a dataset" : isList(value) ? "a list that is none" : isObject(value) ? "an object that is none of them" : shown(value));
  /** `most` of `count` places, from 0, spread evenly from the first to the last. */
  const someOfMany = (count, most) => [...new Set(Array.from({ length: Math.min(count, most) }, (_, k) => Math.round((k * (count - 1)) / Math.max(1, Math.min(count, most) - 1))))];
  /** Names with a number behind those that are there already, so that each is its own. */
  const apart = (names) => names.map((one, k) => (names.indexOf(one) < k ? `${one} (${names.slice(0, k + 1).filter((other) => other === one).length})` : one));

  /** The dataset that a plan is of, or the number of its samples: { dataset, count }. */
  function samplesOf(name, data) {
    if (data === undefined || data === null) return { dataset: null, count: null };
    if (data instanceof Dataset) return { dataset: data, count: data.rows };
    if (Number.isInteger(data) && data >= 2) return { dataset: null, count: data };
    throw refuse("INVALID_OPTION", `${name} takes the dataset that the splits are of, or the number of its samples (2 or more); got ${gotten(data)}.`, "patworks:plot:Data");
  }

  /** The splits of fold ids, one for each fold with all other rows in training: { splits, names }. The training rows are looked up when they are asked for (`numTrain`: how many), or one fold for each of many samples would take seconds and hundreds of MB. */
  function splitsOfFolds(name, foldIds, foldNames) {
    const list = Array.from(foldIds);
    const missing = list.some((v) => v === null || v === undefined || Number.isNaN(v) || (typeof v === "string" && !v.trim()));
    const numbers = list.every((v) => typeof v === "number");
    const folds = [...new Set(list)];
    if (numbers) folds.sort((a, b) => a - b);
    if (missing || folds.length < 2) throw refuse("INVALID_SPLIT", `Fold ids given to ${name} name the fold of each sample, at least two folds in all; ${missing ? "some are missing" : `got ${shown(folds[0])} alone`}.`, "patworks:plot:Splits");
    const place = new Map(folds.map((fold, k) => [fold, k]));
    const own = Int32Array.from(list, (fold) => place.get(fold));
    const tested = folds.map(() => []);
    own.forEach((k, i) => tested[k].push(i));
    const splits = tested.map((testIndices, k) => ({ testIndices, numTrain: list.length - testIndices.length, get trainIndices() { return Array.from(own.keys()).filter((i) => own[i] !== k); } }));
    return { splits, names: folds.map((fold, k) => (foldNames ? String(foldNames[k]) : numbers ? `Fold ${folds[0] === 0 ? fold + 1 : fold}` : String(fold))) };
  }

  /**
   * The splits of a plan: of a makeSplits() design or a list of splits, of a
   * cross-validation, a nested validation or a search, or of fold ids. Gives {
   * splits, testCounts, n, names (one for each split), label (what they are),
   * dataset, ids }. `innerOf`: those within one outer split of a nested
   * validation, by its number from 1, as rows of the whole.
   */
  function planOf(name, given, data, innerOf = 0) {
    const id = "patworks:plot:Splits";
    awaited(name, given, "plan", id);
    const { dataset, count } = samplesOf(name, data);
    const splitsIn = (list) => isList(list) && list.length > 0 && Array.prototype.every.call(list, (one) => isObject(one) && isList(one.trainIndices) && isList(one.testIndices));
    const bare = splitsIn(given) ? given : splitsIn(given?.splits) ? given.splits : null;
    const foldIds = bare ? null : isList(given) ? given : given?.foldIds;
    if (!bare && !(isList(foldIds) && foldIds.length)) throw refuse("INVALID_OPTION", `${name} takes what pw.makeSplits() gives, a list of { trainIndices, testIndices }, the result of a cross-validation, a nested validation or a search, or the fold of each sample; got ${gotten(given)}.`, id);
    const ids = isObject(given) ? given.predictions?.ids ?? given.bestCV?.predictions?.ids : null;
    const told = (isObject(given) ? given.testCounts?.length : null) ?? foldIds?.length ?? ids?.length;
    const last = () => bare.reduce((most, { trainIndices, testIndices }) => [trainIndices, testIndices].reduce((m, list) => (typeof list[0] === "boolean" ? list.length : Array.prototype.reduce.call(list, (a, b) => Math.max(a, b + 1), m)), most), 0);
    const n = count ?? told ?? last();
    if (told !== undefined && told !== n) throw refuse("SHAPE_MISMATCH", `The plan is of ${told} samples, and ${dataset ? "the dataset" : "the number"} given to ${name} says ${n}.`, "patworks:plotting:CVSampleCount");
    if (dataset && ids?.length === n && ids.some((one, i) => one !== dataset.ids[i])) throw refuse("SHAPE_MISMATCH", `The dataset given to ${name} is not the one this result is of: its samples are others, or in another order.`, "patworks:plotting:CVSampleCount");
    let list = bare;
    let names;
    let label = "Split";
    if (bare) {
      const repeated = bare.every(({ repeat, fold }) => Number.isInteger(repeat) && Number.isInteger(fold));
      if (repeated) label = "Repeat / fold";
      names = bare.map(({ repeat, fold }, k) => (repeated ? `R${repeat + 1} / F${fold + 1}` : `Split ${k + 1}`));
    } else {
      ({ splits: list, names } = splitsOfFolds(name, foldIds, given.foldNames));
      label = given.foldNames ? "Left out" : "Fold";
    }
    if (innerOf) {
      const wrong = (why) => refuse("INVALID_OPTION", `innerOf of ${name} is the number of an outer split of a pw.nestedValidate() result, from 1${why}.`, "patworks:plotting:CVInnerFold");
      if (!isList(given?.outerFolds)) throw wrong("; this plan is no such result");
      const outer = given.outerFolds[innerOf - 1];
      if (!outer) throw wrong(` to ${given.outerFolds.length}; got ${innerOf}`);
      // The rows of an inner split are counted among those of the outer training set.
      const rows = Array.from(list[innerOf - 1].trainIndices);
      const inner = outer.innerFoldIds ? { ...splitsOfFolds(name, outer.innerFoldIds), label: "Inner fold" } : outer.innerSplits ? { splits: outer.innerSplits, names: outer.innerSplits.map((_, k) => `Split ${k + 1}`), label: "Inner split" } : null;
      if (!inner) throw wrong("; this result does not hold its inner splits");
      // (Here every split holds its training rows: one for each of very many samples would fill the memory.)
      if (inner.splits.length * rows.length > 5e7) throw refuse("BUDGET_EXCEEDED", `${inner.splits.length} inner splits of ${rows.length} samples are too many for ${name} to hold.`, "patworks:plot:Splits");
      const placed = (places) => Array.from(places, (k) => rows[k]);
      list = inner.splits.map(({ trainIndices, testIndices, gapIndices }) => ({ trainIndices: placed(trainIndices), testIndices: placed(testIndices), ...(gapIndices && { gapIndices: placed(gapIndices) }) }));
      ({ names, label } = inner);
    }
    const { splits, testCounts } = foldIds && !innerOf ? { splits: list, testCounts: Array(n).fill(1) } : splitDesign(list, n);
    return { splits, testCounts, n, names, label, dataset, ids: dataset?.ids ?? (ids?.length === n ? ids : Array.from({ length: n }, (_, i) => String(i + 1))) };
  }

  /** How many groups an axis has room to name. */
  const NAMED_GROUPS = 30;
  /**
   * The samples in the order in which a map of a plan has them, group by group
   * where `groupBy` names a column: { order, axis, groups, codes (the group of
   * each row), marks (lines between groups), column (for a table) }.
   */
  function inGroups(name, dataset, groupBy, ids) {
    const n = ids.length;
    const all = ids.map((_, i) => i);
    const ends = [0.5, n + 0.5];
    const whole = { order: all, groups: null, groupText: "", marks: [], column: [], axis: { label: "Sample, in the order of the data", domain: ends, whole: true, names: ids.slice() } };
    if (groupBy === undefined || groupBy === null) return whole;
    const id = "patworks:plot:GroupBy";
    if (!dataset && !isList(groupBy)) throw refuse("INVALID_OPTION", `groupBy: ${shown(groupBy)} of ${name} is a column of the samples: give the dataset, not their number.`, id);
    const { values, label, text } = askedFor(name, dataset ?? { rows: n }, groupBy, "groupBy", id);
    const called = values.map((v, i) => (v === null || v === undefined || Number.isNaN(v) || v === "" || (v instanceof Date && Number.isNaN(v.getTime())) ? MISSING : v instanceof Date ? text?.(i) ?? v.toISOString() : String(v)));
    const numbers = values.every((v) => typeof v === "number");
    const groups = [...new Set(called)].sort((a, b) => (a === MISSING) - (b === MISSING) || (numbers ? a - b : a < b ? -1 : a > b ? 1 : 0));
    const placeOf = new Map(groups.map((group, k) => [group, k]));
    const codes = called.map((group) => placeOf.get(group));
    const order = all.slice().sort((a, b) => codes[a] - codes[b] || a - b);
    const ordered = order.map((i) => codes[i]);
    const edges = ordered.flatMap((code, k) => (k && code !== ordered[k - 1] ? [k + 0.5] : []));
    const from = [0.5, ...edges];
    const to = [...edges, n + 0.5];
    const what = label && !/^group$/i.test(label) ? label : "";
    return {
      order, groups, codes,
      /** "8 groups (Batch)" */
      groupText: `${counted(groups.length, "group")}${what && ` (${what})`}`,
      marks: groups.length <= n / 3 ? edges.map((at) => ({ mark: "rule", axis: "x", at, colour: "ink", room: n / groups.length })) : [], // (not where groups are so narrow on screen that the lines would cover the map)
      column: [{ name: capital(what || "group"), values: order.map((i) => called[i]) }],
      axis: { label: `Sample, by ${what || "group"}`, domain: ends, names: order.map((i) => ids[i]), ...(groups.length <= NAMED_GROUPS ? { ticks: groups.map((group, k) => ({ at: (from[k] + to[k]) / 2, text: group })) } : { whole: true }) },
    };
  }
  /** Which groups have samples on both sides of a split. Of a fold, which trains on all it does not test, those that it tests in part: `sizes`, the samples of each group. */
  const onBothSides = (split, codes, sizes) => {
    const tested = new Map();
    for (const i of split.testIndices) tested.set(codes[i], (tested.get(codes[i]) ?? 0) + 1);
    if (split.numTrain !== undefined && sizes) return [...tested.keys()].filter((code) => tested.get(code) < sizes[code]);
    const trained = new Set(split.trainIndices.map((i) => codes[i]));
    return [...tested.keys()].filter((code) => trained.has(code));
  };

  /** What a sample is in a split, by its number in PATworks (RoleCodes). */
  const ROLES = [{ label: "Not used", colour: "missing" }, { label: "Training", colour: 1 }, { label: "Test", colour: 3 }, { label: "Gap", colour: 7 }];
  /** Splits that one map shows; of more so many, spread evenly. */
  const MAPPED = 80;
  /** The height of a map with so many rows. */
  const mapHeight = (rows) => Math.min(560, Math.max(190, 70 + 24 * rows));

  /**
   * splits(plan, dataset, { groupBy, innerOf, title, subtitle }): which samples
   * each split of a cross-validation trains on and which it tests, a row for
   * each split and a column for each sample (patworks.plot.splits,
   * plotting.plotCVSplits). The plan is what pw.makeSplits() gives, a list of
   * splits, the result of crossValidate(), nestedValidate() or a search, or a
   * list with the fold of each sample; in place of the dataset stands the number
   * of samples, or nothing. `groupBy`: a column of the samples; they are put in
   * its order, and the groups that a split has on both sides are counted.
   * `innerOf`: the inner splits of one outer split of a nested validation, from
   * 1. Of more than 80 splits so many are drawn. A second panel says how often
   * each sample is tested, where that is not once.
   */
  function splits(plan, data, given) {
    const name = "plots.splits()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["groupBy", "innerOf", "title", "subtitle"]);
    const { groupBy, innerOf = 0 } = options;
    if (!Number.isInteger(innerOf) || innerOf < 0) throw refuse("INVALID_OPTION", `innerOf of ${name} is the number of an outer split, from 1, or 0 for the outer ones; got ${shown(innerOf)}.`, "patworks:plotting:CVInnerFold");
    const { splits: list, testCounts, n, names, label, dataset, ids } = planOf(name, plan, rows, innerOf);
    const heading = headings(name, options, { title: innerOf ? `Inner splits of outer split ${innerOf}` : isList(plan?.outerFolds) ? "Outer splits of the nested validation" : "Cross-validation splits" });
    const { order, axis, groups, codes, marks, column, groupText } = inGroups(name, dataset, groupBy, ids);
    const K = list.length;
    const drawn = someOfMany(K, MAPPED);
    const place = new Int32Array(n);
    order.forEach((row, k) => (place[row] = k));
    const roles = new Uint8Array(drawn.length * n);
    drawn.forEach((k, at) => ["trainIndices", "testIndices", "gapIndices"].forEach((field, role) => list[k][field]?.forEach((row) => (roles[at * n + place[row]] = role + 1))));
    const present = ROLES.filter((_, code) => code === 1 || code === 2 || roles.includes(code));
    const sizes = groups && codes.reduce((all, code) => (all[code]++, all), Array(groups.length).fill(0));
    const shared = groups && list.map((split) => onBothSides(split, codes, sizes).length);
    const trained = list.map((split) => split.numTrain ?? split.trainIndices.length);
    const [tested, gaps] = ["testIndices", "gapIndices"].map((field) => list.map((split) => split[field]?.length ?? 0));
    const times = order.map((row) => testCounts[row]);
    const most = times.reduce((a, b) => Math.max(a, b), 0);
    const never = times.filter((count) => !count).length;
    const once = times.every((count) => count === 1);
    if ((drawn.length + !once) * n > LIMITS.values) throw refuse("BUDGET_EXCEEDED", `${counted(drawn.length, "split")} of ${n} samples are more than a figure can hold (${LIMITS.values} cells): give ${name} a part of the splits, or of the samples.`, "patworks:plot:Splits");
    const several = shared?.filter(Boolean).length;
    const about = once ? `Each of the ${n} samples is tested once` : `${never ? `${n - never} of ${n}` : `All ${n}`} samples are tested, ${most > 1 ? (times.every((count) => count === most) ? `${most} times each` : `up to ${most} times`) : "once"}${never ? `; ${never} never` : ""}`;
    const sides = groups && (several ? `${several} of ${counted(K, "split")} ${several === 1 ? "has" : "have"} samples of one group in training and test: up to ${rangeOf(shared)[1]} of ${groupText}` : `None of the ${groupText} is in training and test of one split`);
    const notes = [...(drawn.length < K ? [`${drawn.length} of ${K} splits are drawn, evenly spread; the table of the splits has all.`] : []), ...(groups && groups.length > NAMED_GROUPS ? [`There are ${groups.length} groups, too many to name along the axis; a tap says which sample it is.`] : [])];
    const matrix = new Float64Array(n * drawn.length);
    for (let k = 0; k < drawn.length; k++) for (let i = 0; i < n; i++) matrix[i * drawn.length + k] = roles[k * n + i];
    return {
      figure: FORM,
      kind: "splits",
      title: heading.title,
      subtitle: heading.subtitle ?? [counted(K, "split"), ...(groups ? [groupText] : []), dataset ? describeData(dataset) : `n = ${n}`].join("  ·  "),
      aligned: true,
      panels: [
        {
          height: mapHeight(drawn.length),
          x: axis,
          y: { label, domain: [drawn.length + 0.5, 0.5], categories: drawn.map((k) => names[k]) },
          marks: [{ mark: "cells", x: order.map((_, k) => k + 1), y: drawn.map((_, k) => k + 1), codes: roles, kinds: ROLES.map((role) => ({ ...role })), what: "The sample is" }, ...marks],
        },
        ...(once ? [] : [{
          title: "How often each sample is tested",
          height: 190,
          x: { ...axis, names: axis.names.slice() },
          y: { label: "Times", domain: [0, most * 1.1], whole: true },
          marks: [{ mark: "bars", at: order.map((_, k) => k + 1), to: times, thick: 1, touching: n <= 200, colour: 3, names: order.map((row) => ids[row]), rows: order.map((_, k) => k) }],
        }]),
      ],
      legend: present.map(({ label: one, colour }) => ({ label: one, colour, shape: "square" })),
      card: [about, ...(sides ? [sides] : [])],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${heading.title}: ${counted(K, "split")} of ${n} samples, with ${rangeText(trained)} in training and ${rangeText(tested)} in test. ${about}${sides ? `. ${sides}` : ""}.`,
      tables: [
        { name: "Samples (1 training, 2 test, 3 gap, 0 not used)", columns: [{ name: "Sample", values: order.map((row) => ids[row]) }, ...column, { name: "Times tested", values: times.slice() }], matrix: { columns: drawn.map((k) => names[k]), values: matrix } },
        { name: "Splits", columns: [{ name: label, values: names.slice() }, { name: "Training", values: trained }, { name: "Test", values: tested }, ...(gaps.some(Boolean) ? [{ name: "Gap", values: gaps }] : []), { name: "Not used", values: list.map((_, k) => n - trained[k] - tested[k] - gaps[k]) }, ...(shared ? [{ name: "Groups on both sides", values: shared }] : [])] },
      ],
      info: { numSplits: K, numSamples: n, roleNames: ROLES.map((role) => role.label), roleCodes: { rows: drawn.length, cols: n, values: roles.slice() }, splitIndices: drawn, order, testCounts: testCounts.slice(), sharedGroups: shared && shared.slice() },
    };
  }
  /** "32", or "30 to 34": how many there are in each of several. */
  const rangeText = (counts) => (([low, high]) => (low === high ? String(low) : `${low} to ${high}`))(rangeOf(counts));

  /**
   * cvSchemes(dataset, schemes, { groupBy, numFolds, seed, groups, labels,
   * title, subtitle }): several ways to divide the same samples, a row for each
   * and in it the split that tests each sample (patworks.plot.cvSchemes); of one
   * that is tested more than once the first. `schemes`: methods of
   * pw.makeSplits() by name, ["venetian", "contiguous", "group"], drawn with
   * `numFolds` (5) and `seed` (2300); or designs of your own, one, a list, or an
   * object with a name for each. In place of the dataset stands the number of
   * samples. `groupBy`: a column; the samples are put in its order, and each
   * row says how many groups have samples in training and test of one split.
   * "group" and "group-time" take `groups` (labels, a column, or true), else the
   * column of groupBy, else the groups of the dataset; "stratified" takes
   * `labels`, else its classes.
   */
  async function cvSchemes(data, schemes, options = {}) {
    const name = "plots.cvSchemes()";
    onlyOptions(name, options, ["groupBy", "numFolds", "seed", "groups", "labels", "title", "subtitle"]);
    const { groupBy, numFolds = 5, seed = 2300 } = options;
    if (data === undefined || data === null) samplesOf(name, "nothing");
    const { dataset, count: n } = samplesOf(name, data);
    const id = "patworks:plot:Schemes";
    if (!Number.isInteger(numFolds) || numFolds < 2) throw refuse("INVALID_OPTION", `numFolds of ${name} is a whole number from 2; got ${shown(numFolds)}.`);
    if (!Number.isInteger(seed) || seed < 0) throw refuse("INVALID_OPTION", `seed of ${name} is a whole number from 0; got ${shown(seed)}.`);
    awaited(name, schemes, "designs", id);
    const heading = headings(name, options, { title: "Ways to divide the samples" });
    const isDesign = (one) => isObject(one) && isList(one.splits);
    const isSplits = (one) => isList(one) && one.length > 0 && isObject(one[0]) && "trainIndices" in one[0];
    const called = (one, k) => (typeof one === "string" ? one : one?.method ?? `Scheme ${k + 1}`);
    const wanted = typeof schemes === "string" || isDesign(schemes) || isSplits(schemes) ? [schemes] : isList(schemes) ? Array.from(schemes) : isObject(schemes) && !(schemes instanceof Dataset) ? Object.values(schemes) : null;
    if (!wanted?.length) throw refuse("INVALID_OPTION", `${name} takes methods of pw.makeSplits() by name, ["venetian", "contiguous", "random"], or designs that it gave: one, a list, or { name: design }; got ${wanted ? "none" : gotten(schemes)}.`, id);
    const names = apart(isObject(schemes) && !isDesign(schemes) ? Object.keys(schemes) : wanted.map(called));
    const { order, axis, groups, codes, marks, column, groupText } = inGroups(name, dataset, groupBy, dataset?.ids ?? Array.from({ length: n }, (_, i) => String(i + 1)));
    const groupLabels = options.groups ?? (groups ? codes.map((code) => groups[code]) : dataset?.groups ? true : undefined);
    const classLabels = options.labels ?? (dataset?.classes ? true : undefined);

    const plans = [];
    for (const [k, one] of wanted.entries()) {
      if (typeof one !== "string") {
        awaited(name, one, `design ${names[k]}`, id);
        if (!isDesign(one) && !isSplits(one)) throw refuse("INVALID_OPTION", `${names[k]} is no design: ${name} takes what pw.makeSplits() gives, or a list of { trainIndices, testIndices }; got ${gotten(one)}.`, id);
        plans.push(splitDesign(one, n));
        continue;
      }
      const byGroups = one === "group" || one === "group-time";
      if (byGroups && groupLabels === undefined) throw refuse("NO_GROUPS", `The method "${one}" keeps groups together: say which with groupBy: a column of the samples, or groups: a list.`, "patworks:plot:Groups");
      if (one === "stratified" && classLabels === undefined) throw refuse("NO_CLASSES", 'The method "stratified" spreads classes over the folds: say which with labels: a column of the samples, or a list.', "patworks:plot:Labels");
      const drawn = await makeSplits(dataset ?? n, { method: one, ...(one === "loo" ? {} : { numFolds, seed }), ...(byGroups ? { groups: groupLabels } : one === "stratified" ? { labels: classLabels } : {}) });
      plans.push(splitDesign(drawn, n));
    }

    const S = plans.length;
    const folds = new Uint16Array(S * n);
    const place = new Int32Array(n);
    order.forEach((row, k) => (place[row] = k));
    // (From the last split to the first, so that the first one stays.)
    plans.forEach(({ splits: list }, s) => list.forEach((_, k) => list[list.length - 1 - k].testIndices.forEach((row) => (folds[s * n + place[row]] = list.length - k))));
    const numSplits = plans.map(({ splits: list }) => list.length);
    const most = numSplits.reduce((a, b) => Math.max(a, b), 0);
    const shared = groups && plans.map(({ splits: list }) => new Set(list.flatMap((split) => onBothSides(split, codes))).size);
    const coverage = plans.map(({ testCounts }) => testCounts.filter(Boolean).length / n);
    const kinds = [{ label: "not tested", colour: "missing" }, ...Array.from({ length: most }, (_, k) => ({ label: `split ${k + 1}`, colour: (k % 7) + 1 }))];
    const untested = folds.includes(0);
    const rowNames = names.map((one, s) => `${one} (${counted(numSplits[s], "split")}${shared ? `, ${shared[s]} shared` : ""})`);
    const torn = shared && names.flatMap((one, s) => (shared[s] ? [`${one} ${shared[s]}`] : []));
    const matrix = new Float64Array(n * S);
    for (let s = 0; s < S; s++) for (let i = 0; i < n; i++) matrix[i * S + s] = folds[s * n + i];
    const sides = shared && (torn.length ? `Groups with samples in training and test of one split, of ${groupText}: ${torn.join(", ")}` : `None of the ${groupText} is in training and test of one split`);
    return {
      figure: FORM,
      kind: "cvSchemes",
      title: heading.title,
      subtitle: heading.subtitle ?? [counted(S, "design"), ...(groups ? [groupText] : []), dataset ? describeData(dataset) : `n = ${n}`].join("  ·  "),
      panels: [{
        height: Math.min(560, Math.max(190, 80 + 44 * S)),
        x: axis,
        y: { label: "", domain: [S + 0.5, 0.5], categories: rowNames },
        marks: [{ mark: "cells", x: order.map((_, k) => k + 1), y: names.map((_, s) => s + 1), codes: folds, kinds, what: "The sample is tested in" }, ...marks],
      }],
      legend: [...(most <= 7 ? kinds.slice(1).map(({ colour }, k) => ({ label: `Split ${k + 1}`, colour, shape: "square" })) : []), ...(untested ? [{ label: "Not tested", colour: "missing", shape: "square" }] : [])],
      card: sides ? [sides] : [],
      ...(most > 7 && { note: "With more than seven splits their colours come again; a tap says which one it is." }),
      says: `${counted(S, "way")} to divide ${n} samples: ${someOf(rowNames, 8)}${sides ? `. ${sides}` : ""}.`,
      tables: [
        { name: "The split that tests each sample (0: none)", columns: [{ name: "Sample", values: axis.names.slice() }, ...column], matrix: { columns: names.slice(), values: matrix } },
        { name: "Designs", columns: [{ name: "Design", values: names.slice() }, { name: "Splits", values: numSplits }, { name: "Share of the samples tested", values: coverage }, ...(shared ? [{ name: "Groups on both sides", values: shared }] : [])] },
      ],
      info: { names, numSplits: numSplits.slice(), coverage: coverage.slice(), sharedGroups: shared && shared.slice(), foldCodes: { rows: S, cols: n, values: folds.slice() }, order, plans: plans.map(({ splits: list }) => list) },
    };
  }

  /** What the scores of a search are called: "RMSECV", "CV balanced accuracy". */
  const METRICS = { rmse: "RMSE", mse: "MSE", mae: "MAE", r2: "R²", sep: "SEP", syx: "Syx", accuracy: "accuracy", balancedaccuracy: "balanced accuracy", mcc: "MCC", slope: "slope", bias: "bias" };
  /**
   * How a metric is written: { metric, name, label (with the unit where it has
   * one), unit, maximize, better, value(v): for a card }. `several`: the
   * responses it is the mean of.
   */
  function scoreText(scoring, direction, unit = "", several = 0) {
    const metric = typeof scoring === "string" && scoring ? scoring : "rmse";
    const key = metric.toLowerCase().replaceAll("-", "");
    const maximize = direction ? direction === "maximize" : ["r2", "accuracy", "balancedaccuracy", "mcc", "rpd", "rpdc", "rpdcv", "rpdp", "rpdsep"].includes(key);
    const known = key === "rmse" ? "RMSECV" : key === "rpdsep" ? "RPDCV (SD/SEP)" : key.startsWith("rpd") ? "RPDCV (SD/RMSE)" : key === "balancederror" ? "CV balanced error" : key === "custom" ? "CV score" : `CV ${METRICS[key] ?? metric}`;
    const has = unit && (["rmse", "mae", "sep", "syx"].includes(key) ? unit : key === "mse" ? `(${unit})²` : "");
    const name = several > 1 ? `Mean ${known} of ${several} responses` : known;
    return { metric, name, unit: has || "", label: withUnit(name, has), maximize, better: maximize ? "higher is better" : "lower is better", value: (v) => numberText(v, has || "") };
  }

  /** Whether an option or a field is the number of components of a model, by PATworks' names for it. */
  const isCount = (name) => ["numcomponents", "components", "numlv", "numlvs", "lv", "lvs", "numlatentvariables"].includes(name.toLowerCase());

  /**
   * The result of gridSearch(), randomSearch(), plsPathSearch() or
   * plsdaPathSearch(): { rows, scores (NaN for one that failed), score (as
   * scoreText() has it), best, optimal, tolerance (of the score, 0 for none),
   * folds, candidates (of a path search: the steps of each, or null),
   * isPath }. The two kinds do not name their fields alike.
   */
  function searchOf(name, search, dataset, id = "patworks:plot:Search") {
    awaited(name, search, "search", id);
    const rows = isObject(search) ? search.results : null;
    const isSearch = isList(rows) && rows.length > 0 && rows.every(isObject) && Number.isInteger(search.bestIndex) && rows[search.bestIndex] !== undefined && !isList(search.models);
    const isPath = isSearch && rows.every((row) => Number.isInteger(row.candidate) && Number.isInteger(row.components) && !row.parameters);
    if (!isSearch || !(isPath || rows.every((row) => isObject(row.parameters)))) throw refuse("INVALID_OPTION", `${name} takes the result of pw.gridSearch(), pw.randomSearch(), pw.plsPathSearch() or pw.plsdaPathSearch(); got ${isList(search?.models) ? "a screen of pipelines, which plots.screening() and plots.searchPath() draw" : gotten(search)}.`, id);
    const scores = Float64Array.from(rows, (row) => (row.status === undefined || row.status === "passed" ? row.selectionScore ?? row.score ?? NaN : NaN));
    const of = search.bestCV?.predictions;
    const names = of ? of.responseNames ?? [of.responseName] : dataset?.responseNames ?? [];
    const unit = names.length > 1 ? "" : of ? of.responseUnit ?? "" : dataset?.responseUnit ?? "";
    return {
      rows, scores, isPath,
      score: scoreText(search.scoring, search.direction, unit, names.length),
      best: search.bestIndex,
      optimal: search.optimalIndex ?? search.bestIndex,
      tolerance: search.scoreTolerance > 0 ? search.scoreTolerance : 0,
      folds: search.numFolds ?? null,
      aggregation: search.aggregation ?? null,
      candidates: isPath && isList(search.candidates) ? Array.from(search.candidates) : null,
      failed: scores.reduce((count, v) => count + Number.isNaN(v), 0),
    };
  }
  /** "5 folds", or "12 splits" of a design that has no fold ids. */
  const dividedText = ({ numFolds, numSplits, foldIds }) => (foldIds === null && (numSplits ?? numFolds) ? counted(numSplits ?? numFolds, "split") : numFolds ? counted(numFolds, "fold") : "");

  /** What a list of steps is called: "SNV + SG15 d1", "None". */
  const recipeText = (steps, of = stepText) => (steps.length ? steps.map(of).join(" + ") : "None");
  /** The names of the candidates of a path search, short where that tells them apart, else with their settings. */
  function recipeNames({ rows, candidates }) {
    const count = rows.reduce((most, row) => Math.max(most, row.candidate + 1), 0);
    if (candidates?.length !== count || !candidates.every(isList)) return Array.from({ length: count }, (_, c) => `Candidate ${c + 1}`);
    const short = candidates.map((steps) => recipeText(steps));
    const full = candidates.map((steps) => recipeText(steps, (step) => stepSettings(step).name));
    const twice = (one) => short.indexOf(one) !== short.lastIndexOf(one);
    return apart(short.map((one, c) => (twice(one) ? full[c] : one)));
  }

  const axisText = (v) => String(Math.abs(v - Math.round(v)) < 1e-9 * Math.max(1, Math.abs(v)) ? Math.round(v) : rounded(v, 5));
  /** Options of a step that say nothing a person has set. */
  const UNSAID = new Set(["op", "version", "Axis", "axis", "PositionUnits", "Seed", "seed"]);
  /** A setting in few letters; "" for one that is too long to be written, or none. */
  function settingText(value) {
    if (value === null || value === undefined || (isList(value) && !value.length)) return "";
    if (typeof value === "number") return numberText(value);
    if (typeof value === "string" || typeof value === "boolean") return String(value);
    if (isList(value)) return value.length <= 4 && Array.prototype.every.call(value, (v) => typeof v === "number") ? `[${Array.from(value, (v) => numberText(v)).join(" ")}]` : `[${value.length} values]`;
    if (typeof value === "function") return "a function";
    return value instanceof Dataset ? `${value.rows} spectra` : "";
  }
  /**
   * A step with the settings that make it what it is (PATworks' stepName with
   * Detail, stepInfo): { name: "SG 15 · d1 · poly 2", "AsLS · Lambda 1000000",
   * extra: the settings that were changed and are not in the name }. `kept`:
   * which of the `places` that reach a selector it kept, with their `unit`.
   */
  function stepSettings(step, { kept = null, places = null, unit = "" } = {}) {
    const resolved = (one) => {
      try {
        return resolveSteps([one])[0];
      } catch {
        return null; // (it cannot be made without an option, or of what is no step of the engine)
      }
    };
    const own = resolved(step) ?? step;
    const usual = resolved({ op: step.op }) ?? {};
    const op = stepName(own.op) ?? String(own.op).split(".").at(-1);
    const facts = STEPS[op];
    const changed = Object.entries(own).filter(([key, value]) => !UNSAID.has(key) && JSON.stringify(value) !== JSON.stringify(usual[key])).map(([key, value]) => [capital(key), settingText(value)]).filter(([, value]) => value);
    const without = (...said) => changed.filter(([key]) => !said.includes(key)).map((pair) => pair.join(" "));
    const named = (name, ...said) => ({ op, name, extra: without(...said) });
    if (op === "SNV" || op === "MeanCenter") return named(op === "SNV" ? "SNV" : "MC");
    if (op === "SavGol") return named([`SG ${own.Window}`, ...(own.Derivative > 0 ? [`d${own.Derivative}`] : []), `poly ${own.PolyOrder}`].join(" · "), "Window", "Derivative", "PolyOrder");
    if (op === "StandardScaler") return named(own.WithMean ? (own.WithStd ? "Autoscale" : "MC") : own.WithStd ? "Scale to unit SD" : "No scaling", "WithMean", "WithStd");
    if (op === "RangeSelector" || op === "IndexSelector") {
      const range = (a, b) => `${axisText(Math.min(a, b))}–${axisText(Math.max(a, b))}${unit && ` ${unit}`}`;
      const said = ["Start", "End", "Ranges", "Features"];
      if (kept && places) {
        const chosen = places.flatMap((_, j) => (kept[j] ? [j] : []));
        const regions = chosen.filter((j, k) => !k || j !== chosen[k - 1] + 1).length;
        return named(regions === 1 ? `Range ${range(places[chosen[0]], places[chosen.at(-1)])}` : `Select ${chosen.length} var · ${regions} regions`, ...said);
      }
      if (own.Ranges?.length) return named(`Range${own.Ranges.length > 1 ? "s" : ""} ${own.Ranges.map(([a, b]) => range(a, b)).join(", ")}`, ...said);
      if (op === "RangeSelector") return named(own.Start === null && own.End === null ? "Select all" : own.Start === null ? `Range to ${axisText(own.End)}` : own.End === null ? `Range from ${axisText(own.Start)}` : `Range ${range(own.Start, own.End)}`, ...said);
      return named(isList(own.Features) ? `Select ${own.Features.length} var` : "Select all", ...said);
    }
    if (op === "FoldPLSSelector") return named(`${own.Method.toUpperCase()} ${own.TopK ? `top ${own.TopK}` : `> ${numberText(own.Threshold)}`}`, "Method", "TopK", "Threshold");
    if (op === "VIPSelector" || op === "SRSelector") return named(`${op.replace("Selector", "")}${Number.isFinite(own.Threshold) ? ` > ${numberText(own.Threshold)}` : ""}`, "Threshold");
    const count = own.NumComponents ?? own.numComponents;
    if (Number.isInteger(count) && !["selector"].includes(facts?.item)) return named(`${op} · ${count} ${/PCA/.test(op) ? "PC" : "comp"}`, "NumComponents");
    const two = changed.slice(0, 2);
    return { op, name: [op, ...two.map((pair) => pair.join(" "))].join(" · "), extra: without(...two.map(([key]) => key)) };
  }

  /** `dataset` with the one response that a model is of, where it has several: found by its name. One of another response is refused. */
  function ofItsResponse(name, dataset, fitted) {
    const names = fitted.responseNames ?? [fitted.responseName ?? ""];
    if (names.length > 1) return dataset;
    if (dataset.responseNames.length < 2) return sameResponse(names[0], dataset, `The model given to ${name} is`), dataset;
    if (dataset.responseNames.includes(names[0])) return dataset.response(names[0]);
    throw refuse("SEVERAL_RESPONSES", `The dataset given to ${name} has ${dataset.responseNames.length} responses (${dataset.responseNames.map((one) => JSON.stringify(one)).join(", ")}), and the model is of ${names[0] ? JSON.stringify(names[0]) : "one without a name"}: give it data.response(...) of that one.`, "patworks:plot:Response");
  }

  /** The errors of the calibration samples with each of these counts of components: the chosen steps with pls() at the largest of them, fitted once. The samples are those that the search was run on. */
  async function calibrationErrors(name, fitted, dataset, counts) {
    const { steps, trainIds } = fitted;
    if (dataset.rows !== trainIds.length || dataset.ids.some((one, i) => one !== trainIds[i]) || !sameAxis(dataset.axis, fitted.axis)) throw refuse("NOT_CALIBRATION", `The dataset given to ${name} for the error of the calibration is not the one that the search was run on (${counted(trainIds.length, "sample")}: ${someOf(trainIds, 3)}).`, "patworks:plot:NoReference");
    const model = await pipeline(...steps.slice(0, -1), { ...steps.at(-1), components: rangeOf(counts)[1] }).fit(dataset);
    try {
      const { values } = await model.predictPath(dataset);
      // The same samples with other values, a preprocessed copy of them for one, give another model than the search did.
      const [mine, its] = [values[fitted.components - 1], (await fitted.predict(dataset)).values];
      const size = its.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
      if (mine.some((v, i) => Math.abs(v - its[i]) > 1e-6 * size)) throw refuse("NOT_CALIBRATION", `The dataset given to ${name} for the error of the calibration has the samples that the search was run on, with other spectra or reference values.`, "patworks:plot:NoReference");
      const q = dataset.responseNames.length;
      return Float64Array.from(counts, (count) => {
        const each = Array.from({ length: q }, (_, j) => {
          const squares = dataset.ids.map((_, i) => (values[count - 1][i * q + j] - dataset.Y[i * q + j]) ** 2).filter(Number.isFinite);
          return Math.sqrt(sum(squares) / squares.length);
        });
        return sum(each) / q;
      });
    } finally {
      model.dispose();
    }
  }

  /**
   * cvCurve(result, dataset, { candidate, response, title, subtitle }): the
   * error of a cross-validation against the number of components, with the
   * number that was chosen (patworks.plot.cvCurve), of plsPathSearch(),
   * plsdaPathSearch() or crossValidate(). Of a search one candidate, the best
   * unless `candidate` names another, counted from 0 as in the result, whose
   * own best number is then marked. Beside it stands the error of the
   * calibration, where the score is the RMSE: a cross-validation has it, a
   * search needs the dataset it was run on. `response`: of a cross-validation of
   * several responses, the name of the one that is drawn.
   */
  async function cvCurve(result, data, given) {
    const name = "plots.cvCurve()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["candidate", "response", "title", "subtitle"]);
    const id = "patworks:plot:Search";
    awaited(name, result, "result", id);
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Prediction error and number of components" });
    const { candidate: asked, response } = options;
    const ofSearch = isList(result?.results) || isList(result?.models);
    let read; // { counts, values, calibration, ofCalibration (what its error is called), score, chosen, about, candidate, unit }
    const notes = [];
    if (ofSearch) {
      const search = searchOf(name, result, dataset, id);
      if (!search.isPath) throw refuse("INVALID_OPTION", `${name} draws one line over the number of components; the settings of a grid are drawn by plots.candidates() and plots.tuning().`, id);
      if (response !== undefined) throw refuse("INVALID_OPTION", `response of ${name} is for a cross-validation; a search has one score for all responses: search on data.response(...) for one alone.`, "patworks:plot:Response");
      const best = search.rows[search.best];
      const candidate = asked ?? best.candidate;
      const all = [...new Set(search.rows.map((row) => row.candidate))];
      if (!all.includes(candidate)) throw refuse("INVALID_OPTION", `The search has ${counted(all.length, "candidate")}, from 0 to ${rangeOf(all)[1]}; candidate of ${name} is ${shown(candidate)}.`, "patworks:plot:Candidate");
      const own = search.rows.flatMap((row, k) => (row.candidate === candidate ? [k] : [])).sort((a, b) => search.rows[a].components - search.rows[b].components);
      const counts = own.map((k) => search.rows[k].components);
      const values = Float64Array.from(own, (k) => search.scores[k]);
      const signed = values.map((v) => (search.score.maximize ? -v : v));
      const isBest = candidate === best.candidate;
      const there = counts.filter((_, k) => Number.isFinite(values[k]));
      if (!there.length) throw refuse("INVALID_OPTION", `Candidate ${candidate} failed with every number of components; there is nothing to draw.`, "patworks:plot:Candidate");
      const chosen = isBest ? best.components : counts[signed.reduce((least, v, k) => (v < signed[least] || Number.isNaN(signed[least]) ? k : least), 0)];
      let calibration = null;
      const model = result.bestEstimator;
      if (dataset) {
        const why = search.score.metric !== "rmse" ? "the score is no RMSE" : !isBest ? "this is not the candidate that was chosen" : !model ? "the search kept no fitted model (refit: false)" : model.modelType !== "pls1" ? "the model is not pls()" : "";
        if (why) notes.push(`The error of the calibration is not drawn: ${why}.`);
        else {
          const found = await calibrationErrors(name, model, ofItsResponse(name, dataset, model), there);
          calibration = Float64Array.from(counts, (count) => found[there.indexOf(count)] ?? NaN);
        }
      }
      read = { counts, values, calibration, ofCalibration: dataset?.responseNames.length > 1 && model?.responseNames?.length > 1 ? `Mean RMSEC of ${model.responseNames.length} responses` : "RMSEC", score: search.score, chosen, candidate, isBest, unit: "LV", about: [...(isBest && model ? [modelText(model)] : [`${search.score.metric === "rmse" ? "PLS" : "PLS-DA"}  ·  ${recipeNames(search)[candidate]}`]), dividedText(result)] };
      if (search.failed && there.length < counts.length) notes.push(`It failed with ${someOf(counts.filter((count) => !there.includes(count)))} components.`);
    } else {
      if (!isObject(result) || !(isList(result.foldIds) || isList(result.splits)) || result.predictions === undefined) throw refuse("INVALID_OPTION", `${name} takes the result of pw.plsPathSearch(), pw.plsdaPathSearch() or pw.crossValidate(); got ${gotten(result)}.`, id);
      if (asked !== undefined) throw refuse("INVALID_OPTION", `candidate of ${name} names one of a search; a cross-validation has one model.`, "patworks:plot:Candidate");
      const metric = result.scoring ?? "rmse";
      const several = result.predictions?.responseNames?.length > 1;
      const at = several ? responseOf(name, { responseNames: result.predictions.responseNames }, response, "the errors") : response === undefined ? null : responseOf(name, { responseName: result.predictions?.responseName }, response);
      if (several && metric !== "rmse") throw refuse("INVALID_OPTION", `A cross-validation of several responses has the RMSE of each, and no other score: leave scoring out, or cross-validate data.response(${JSON.stringify(at.label)}).`, id);
      const pick = (one, each) => (several ? result[each]?.[at.at] : result[one]);
      const values = metric === "rmse" ? pick("rmsecv", "rmsecvPerResponse") : result.scores;
      if (!isList(values) || !values.length) throw refuse("INVALID_OPTION", `This cross-validation has no score for each number of components${result.curveNote ? `: ${String(result.curveNote).replace(/\.$/, "")}` : isList(result.outerFolds) ? ": a nested validation has a search in every fold" : ", as pls(), pcr() and plsda() have with folds that test each sample once"}. Compare numbers of components with pw.gridSearch().`, id);
      const counts = Array.from(values, (_, k) => k + 1);
      const { responseUnit, responseUnits } = result.predictions ?? {};
      const calibration = metric === "rmse" ? pick("rmsec", "rmsecPerResponse") : null;
      read = {
        counts, values: Float64Array.from(values), calibration: isList(calibration) && calibration.length === values.length ? Float64Array.from(calibration) : null,
        score: scoreText(metric, null, (several ? responseUnits?.[at.at] : responseUnit) ?? ""), chosen: result.components ?? counts.at(-1), candidate: null, unit: "components",
        about: ["Cross-validation", ...(several ? [at.label] : []), dividedText(result)],
      };
    }
    const { counts, values, calibration, score, chosen, candidate, unit } = read;
    const place = counts.indexOf(chosen);
    const chosenScore = values[place] ?? NaN;
    const signed = values.map((v) => (score.maximize ? -v : v));
    const lowest = signed.reduce((least, v, k) => (v < signed[least] || Number.isNaN(signed[least]) ? k : least), 0);
    const cvName = score.name;
    const isError = score.metric.toLowerCase() === "rmse";
    const mark = !ofSearch ? "This model" : read.isBest ? "Chosen" : "Its best";
    const both = calibration?.some(Number.isFinite);
    const { ofCalibration = "RMSEC" } = read;
    const said = (k) => `${counts[k]} ${unit === "LV" ? "LV" : counts[k] === 1 ? "component" : "components"}`;
    const line = (y, colour, label, shape) => [{ mark: "lines", x: counts.slice(), y, count: 1, colour, names: [label], quiet: true }, { mark: "points", x: counts.slice(), y: y.slice(), colour, shape, names: counts.map((_, k) => said(k)), rows: counts.map((_, k) => k) }];
    if (lowest !== place && !(ofSearch && result.scoreTolerance > 0)) notes.push(`${score.maximize ? "Highest" : "Lowest"} with ${said(lowest)}: ${score.value(values[lowest])}.`);
    if (lowest === counts.length - 1 && counts.length > 1) notes.push(`That is the most that was tried; ${score.maximize ? "it might rise" : "the error might fall"} further with more.`);
    const atChosen = both ? calibration[place] : NaN;
    return {
      figure: FORM,
      kind: "cvCurve",
      title: heading.title,
      subtitle: heading.subtitle ?? [...read.about.filter(Boolean), ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: [{
        x: { label: unit === "LV" ? "Number of latent variables (LV)" : "Number of components", domain: [counts[0] - 0.5, counts.at(-1) + 0.5], whole: true },
        y: { label: isError ? withUnit(both ? "RMSE" : cvName, score.unit) : `${score.label}, ${score.better}`, domain: roomy(rangeOf(values, both ? calibration : []), 0.08) },
        marks: [{ mark: "rule", axis: "x", at: chosen, colour: "zero", dash: true }, ...(both ? line(calibration, 1, ofCalibration, "circle") : []), ...line(values, 2, cvName, "square"), ...(Number.isFinite(chosenScore) ? [{ mark: "points", x: [chosen], y: [chosenScore], ring: true, quiet: true }] : [])],
      }],
      legend: [...(both ? [{ label: ofCalibration === "RMSEC" ? "RMSEC (calibration)" : ofCalibration, colour: 1, shape: "circle" }] : []), { label: cvName, colour: 2, shape: "square" }, { label: mark, colour: "ink", shape: "ring" }],
      card: [[`${said(Math.max(0, place))}`, `${cvName} ${score.value(chosenScore)}`, ...(Number.isFinite(atChosen) ? [`${ofCalibration} ${score.value(atChosen)}`] : [])].join("  ·  ")],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${cvName} with ${counts[0]} to ${counts.at(-1)} components${both ? `, and ${ofCalibration}` : ""}: ${score.value(chosenScore)} with ${said(Math.max(0, place))}, ${{ Chosen: "which was chosen", "Its best": "the best of this candidate", "This model": "the model" }[mark]}; ${score.maximize ? "highest" : "lowest"} with ${said(lowest)}.`,
      tables: [{ name: "Errors", columns: [{ name: "Components", values: counts.slice() }, ...(both ? [{ name: ofCalibration, values: calibration.slice() }] : []), { name: cvName, values: values.slice() }] }],
      info: { candidate, components: counts.slice(), values: values.slice(), calibration: both ? calibration.slice() : null, chosen, chosenScore, best: counts[lowest], scoring: score.metric },
    };
  }

  /** A value among the settings of a search, as it is written (PATworks' dValueText). */
  function valueText(value) {
    if (value === undefined) return "<none>";
    if (value === null) return "none";
    if (value === "") return '""';
    if (typeof value === "number") return String(rounded(value, 6));
    if (typeof value === "function") return value.name || "a function";
    if (isList(value)) {
      const list = Array.from(value);
      return list.length && list.every((one) => typeof one?.op === "string") ? recipeText(list) : `[${list.map(valueText).join(" ")}]`;
    }
    if (!isObject(value)) return String(value);
    if (typeof value.op === "string") return stepText(value);
    if (isList(value.steps)) return recipeText(Array.from(value.steps));
    const named = value.name ?? value.Name;
    return named !== undefined ? valueText(named) : Object.entries(value).map(([key, one]) => `${key}=${valueText(one)}`).join(", ");
  }
  /**
   * The settings of a search, one after the other (PATworks' dParameters): [{
   * name, numeric (every value is a number), values, text, varying }], a value
   * for each row of the results. Of a path search two, "preprocessing" and
   * "components".
   */
  function settingsOf({ rows, isPath, ...search }) {
    const names = isPath ? recipeNames({ rows, ...search }) : null;
    const given = rows.map((row) => (isPath ? { preprocessing: names[row.candidate], components: row.components } : row.parameters));
    return [...new Set(given.flatMap(Object.keys))].map((name) => {
      const values = given.map((one) => one[name]);
      const numeric = values.every((v) => typeof v === "number");
      const text = values.map(valueText);
      // (Two steps with one short name are told apart by their settings.)
      const objects = numeric ? [] : values.map((v) => (isObject(v) || isList(v) ? JSON.stringify(v) : null));
      const clash = new Map();
      objects.forEach((key, k) => key !== null && clash.set(text[k], (clash.get(text[k]) ?? new Set()).add(key)));
      const full = text.map((one, k) => (clash.get(one)?.size > 1 && (typeof values[k].op === "string" || values[k][0]?.op) ? recipeText([values[k]].flat(), (step) => stepSettings(step).name) : one));
      return { name, numeric, values: numeric ? values : full, text: full, varying: new Set(numeric ? values : full).size > 1 };
    });
  }
  /** The candidates of a search by the settings that differ, "snv" for one and "window=7, scale=true" for several; a number, or true and false, says nothing without the name of its setting. */
  function varyingNames(settings, first) {
    const varying = settings.filter((one) => one.varying);
    if (!varying.length) return first.length === 1 ? ["All candidates"] : first.map((_, c) => `Candidate ${c + 1}`);
    return first.map((k) => (varying.length === 1 && !varying[0].numeric && !varying[0].text.every((text) => ["true", "false"].includes(text)) ? varying[0].text[k] : varying.map(({ name, text }) => `${name}=${text[k]}`).join(", ")));
  }

  /** A search as lines over the number of components: { ...searchOf(), of (the candidate of each row), counts, names, axis, count(c): "3 LV" }. */
  function linesOf(name, given, dataset, componentParameter) {
    const search = searchOf(name, given, dataset);
    const LV = { axis: "Number of latent variables (LV)", ofLV: true, count: (c) => `${c} LV` };
    if (search.isPath && componentParameter !== undefined && !isCount(componentParameter)) throw refuse("INVALID_OPTION", `The search has no setting ${shown(componentParameter)} (preprocessing, components): a search over components needs no componentParameter.`, "patworks:plot:ComponentParameter");
    if (search.isPath) return { ...search, ...LV, of: search.rows.map((row) => row.candidate), counts: search.rows.map((row) => row.components), names: recipeNames(search) };
    const settings = settingsOf(search);
    const id = "patworks:plot:ComponentParameter";
    const all = settings.map((one) => one.name).join(", ");
    const hit = componentParameter === undefined ? settings.find((one) => isCount(one.name) && one.numeric) : settings.find((one) => one.name === componentParameter);
    if (!hit) throw refuse("INVALID_OPTION", componentParameter === undefined ? `No setting of this search is known as the number of components (${all}): say which with componentParameter.` : `The search has no setting ${shown(componentParameter)} (${all}).`, id);
    if (!hit.numeric) throw refuse("INVALID_OPTION", `The setting ${hit.name} is not a number in every candidate.`, id);
    const others = settings.filter((one) => one !== hit && one.varying);
    const keys = search.rows.map((_, k) => JSON.stringify(others.map(({ text }) => text[k])));
    const each = [...new Set(keys)];
    const first = each.map((key) => keys.indexOf(key));
    return { ...search, ...(isCount(hit.name) ? LV : { axis: hit.name, count: (c) => `${hit.name} ${rounded(c, 6)}` }), of: keys.map((key) => each.indexOf(key)), counts: hit.values, names: apart(varyingNames(others, first)) };
  }

  /**
   * candidates(search, dataset, { topK, componentParameter, compare, title,
   * subtitle }): the cross-validated score against the number of components, a
   * line for each preprocessing or other setting that a search tried
   * (patworks.plot.candidates, plotting.plotPLSComponentSelection); the chosen
   * one is thick and its number has a ring. Of plsPathSearch(),
   * plsdaPathSearch(), or a gridSearch() or randomSearch() with a setting for
   * the number of components, found by its name or named by
   * `componentParameter`. `topK` (8): the lines with the best score, and always
   * the chosen one. With a scoreTolerance the best score and the limit within
   * which fewer components were taken are drawn too. `compare`: another search
   * of the same candidates, as diamonds, matched by their names.
   */
  function candidates(given, data, more) {
    const name = "plots.candidates()";
    const [rows, options] = dataFirst(data, more);
    onlyOptions(name, options, ["topK", "componentParameter", "compare", "title", "subtitle"]);
    const { topK = 8, componentParameter, compare = null } = options;
    if (!Number.isInteger(topK) || topK < 1) throw refuse("INVALID_OPTION", `topK of ${name} is a whole number from 1; got ${shown(topK)}.`);
    if (componentParameter !== undefined && typeof componentParameter !== "string") throw refuse("INVALID_OPTION", `componentParameter of ${name} is the name of a setting; got ${shown(componentParameter)}.`, "patworks:plot:ComponentParameter");
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Candidates of the search" });
    const main = linesOf(name, given, dataset, componentParameter);
    const { score, names, of, counts, scores, best, optimal } = main;
    const C = names.length;
    const sign = score.maximize ? -1 : 1;
    const bestScores = names.map((_, c) => sign * (rangeOf(scores.filter((_, k) => of[k] === c).map((v) => sign * v))?.[0] ?? NaN));
    const ranking = names.map((_, c) => c).sort((a, b) => (Number.isNaN(bestScores[a]) - Number.isNaN(bestScores[b])) || (Number.isNaN(bestScores[a]) ? 0 : sign * (bestScores[a] - bestScores[b])) || a - b);
    const chosen = of[best];
    const drawn = new Set(ranking.slice(0, topK));
    if (!drawn.has(chosen)) drawn.delete(ranking[topK - 1]), drawn.add(chosen);
    const list = ranking.filter((c) => drawn.has(c));

    let second = null;
    let difference = NaN;
    if (compare !== null) {
      try {
        second = linesOf(name, compare, dataset, componentParameter);
      } catch (error) {
        throw error instanceof PatworksError ? new PatworksError(error.code, `compare: ${error.message}`, error.details) : error;
      }
      const key = (one, k) => JSON.stringify([one.names[one.of[k]], one.counts[k]]);
      const others = new Map(second.of.map((_, k) => [key(second, k), second.scores[k]]));
      const pairs = Array.from(scores, (v, k) => [v, others.get(key(main, k))]).filter(([, other]) => other !== undefined);
      if (!pairs.length) throw refuse("INVALID_OPTION", `compare of ${name} is a search of the same candidates, and shares none with this one: ${someOf(names, 3)} here, ${someOf(second.names, 3)} there.`, "patworks:plot:Compare");
      difference = rangeOf(pairs.map(([a, b]) => Math.abs(a - b)))?.[1] ?? NaN;
    }
    const table = { series: [], candidate: [], count: [], score: [], rank: [] };
    const add = (series, c, from, k) => (table.series.push(series), table.candidate.push(names[c]), table.count.push(from.counts[k]), table.score.push(from.scores[k]), table.rank.push(ranking.indexOf(c) + 1), table.series.length - 1);
    const colourOf = (k) => (k < 7 ? k + 1 : "muted");
    const lines = [];
    const points = [];
    list.forEach((c, at) => {
      const member = (from, which) => from.of.flatMap((one, k) => (one === which ? [k] : [])).sort((a, b) => from.counts[a] - from.counts[b]);
      const own = member(main, c);
      const colour = colourOf(at);
      const isChosen = c === chosen;
      const x = own.map((k) => counts[k]);
      const y = Float64Array.from(own, (k) => scores[k]);
      lines.push({ mark: "lines", x, y, count: 1, colour, names: [names[c]], ...(isChosen ? { strong: true } : { thin: true }), quiet: true });
      points.push({ mark: "points", x: x.slice(), y: y.slice(), colour, names: own.map((k) => `${names[c]}, ${main.count(counts[k])}`), rows: own.map((k) => add("Search", c, main, k)) });
      const other = second ? second.names.indexOf(names[c]) : -1;
      if (other < 0) return;
      const theirs = member(second, other);
      points.push({ mark: "points", x: theirs.map((k) => second.counts[k]), y: theirs.map((k) => second.scores[k]), colour, shape: "diamond", names: theirs.map((k) => `${names[c]}, ${main.count(second.counts[k])}: the other search`), rows: theirs.map((k) => add("Compared", c, second, k)) });
    });
    // (The chosen line over the others, and their points over all lines.)
    lines.sort((a, b) => Boolean(a.strong) - Boolean(b.strong));
    const limit = main.tolerance ? scores[optimal] + sign * main.tolerance : null;
    const showBest = optimal !== best;
    const span = rangeOf(counts);
    const seen = points.flatMap(({ y }) => [Array.from(y)]);
    const atEnd = counts[optimal] === span[1] && span[1] > span[0] && of.filter((c, k) => c === of[optimal] && Number.isFinite(scores[k])).length > 1;
    const notes = [
      ...(list.length < C ? [`The ${list.length} candidates with the best score are drawn${ranking.indexOf(chosen) >= topK ? ", the chosen one in place of the last" : ""}; topK draws more.`] : []),
      ...(list.length > 7 ? [`Seven lines have a colour of their own${list.length > 8 ? "; the others are grey, and a tap names each" : ""}.`] : []),
      ...(main.failed ? [`${counted(main.failed, "fit")} failed, and ${main.failed === 1 ? "leaves a gap" : "leave gaps"}.`] : []),
      ...(atEnd ? [`The best score is at the largest ${main.ofLV ? "number of components" : main.axis} that was tried.`] : []),
    ];
    return {
      figure: FORM,
      kind: "candidates",
      title: heading.title,
      subtitle: heading.subtitle ?? [list.length < C ? `best ${list.length} of ${C} candidates` : counted(C, "candidate"), dividedText(given), ...(dataset ? [describeData(dataset)] : [])].filter(Boolean).join("  ·  "),
      panels: [{
        height: 340,
        x: { label: main.axis, domain: main.ofLV ? [span[0] - 0.5, span[1] + 0.5] : roomy(span), whole: counts.every(Number.isInteger) },
        y: { label: `${score.label}, ${score.better}`, domain: roomy(rangeOf(...seen, limit === null ? [] : [limit, scores[optimal]]), 0.06) },
        marks: [...(limit === null ? [] : [{ mark: "rule", axis: "y", at: limit, colour: "limit", dash: true }]), ...lines, ...points, ...(showBest ? [{ mark: "points", x: [counts[optimal]], y: [scores[optimal]], colour: "ink", shape: "diamond", names: ["The best score"], quiet: true }] : []), { mark: "points", x: [counts[best]], y: [scores[best]], ring: true, quiet: true }],
      }],
      legend: [...list.map((c, k) => ({ label: names[c], colour: colourOf(k), shape: "line" })), { label: "Chosen", colour: "ink", shape: "ring" }, ...(second ? [{ label: "The other search", colour: "muted", shape: "diamond" }] : []), ...(showBest ? [{ label: "Best score", colour: "ink", shape: "diamond" }] : []), ...(limit === null ? [] : [{ label: "Within the tolerance", colour: "limit", shape: "dash" }])],
      card: [
        `Chosen: ${names[chosen]}  ·  ${main.count(counts[best])}  ·  ${score.name} ${score.value(scores[best])}`,
        ...(showBest ? [`Best score: ${main.count(counts[optimal])}, ${score.value(scores[optimal])} (tolerance ${score.value(main.tolerance)})`] : []),
        ...(second ? [`Largest difference to the other search ${score.value(difference)}`] : []),
      ],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${score.name} of ${list.length < C ? `the best ${list.length} of ` : ""}${counted(C, "candidate")} over ${span[0]} to ${span[1]} ${main.ofLV ? "components" : main.axis}: chosen is ${names[chosen]} with ${main.count(counts[best])}, ${score.value(scores[best])}${list.length > 1 ? `; then ${someOf(list.filter((c) => c !== chosen).slice(0, 3).map((c) => `${names[c]} (${score.value(bestScores[c])})`))}` : ""}.`,
      tables: [{ name: "Scores", columns: [...(second ? [{ name: "Search", values: table.series }] : []), { name: "Candidate", values: table.candidate }, { name: main.ofLV ? "Components" : main.axis, values: table.count }, { name: score.name, values: table.score }, { name: "Rank of the candidate", values: table.rank }] }],
      info: { labels: names, bestScores, ranking, shown: list, numCandidates: C, numShown: list.length, chosen, chosenComponents: counts[best], chosenScore: scores[best], optimalComponents: counts[optimal], optimalScore: scores[optimal], scoreTolerance: main.tolerance, atUpperLimit: atEnd, scoring: score.metric, direction: score.maximize ? "maximize" : "minimize", maxAbsDifference: difference },
    };
  }

  /**
   * A search as stages with options, and which option each model took: { kind,
   * stages: [{ name, options }], choices (a list for each model), scores,
   * score, best }. Of a screen the stages it was given and the number of
   * components; of a path search the steps and the components; of a grid each
   * setting that varies, the number of components last.
   */
  function trailOf(name, search) {
    const id = "patworks:plot:SearchResult";
    awaited(name, search, "search", id);
    const placed = (values, numeric) => {
      const options = [...new Set(values)];
      if (numeric) options.sort((a, b) => a - b);
      return { options, places: values.map((v) => options.indexOf(v)) };
    };
    const stage = (label, values, numeric, text = String) => (({ options, places }) => ({ name: label, options: apart(options.map(text)), places }))(placed(values, numeric));
    const lv = (c) => `${c} LV`;
    if (isObject(search) && isList(search.models)) {
      const { models, stageNames = [], stageLabels = {} } = search;
      const own = isList(models) && models.length > 0 && models.every((row) => isObject(row) && Number.isInteger(row.numComponents));
      if (!own || !Number.isInteger(search.bestModelId)) throw refuse("INVALID_OPTION", `${name} takes the result of pw.screenPLS() or pw.screenPLSDA() whole, with its models and its choice (bestModelId).`, id);
      const ofClasses = models.some((row) => row.balancedErrorCV !== undefined);
      const field = ofClasses ? "balancedErrorCV" : "rmsecv";
      return {
        kind: ofClasses ? "Screen of PLS-DA pipelines" : "Screen of pipelines",
        // (The options of a stage in the order in which they were given.)
        stages: [...stageNames.map((one) => {
          const labels = [...new Set([...(stageLabels[one] ?? []), ...models.map((row) => row[one])])];
          return { name: one, options: labels.map(String), places: models.map((row) => labels.indexOf(row[one])) };
        }), stage("Latent variables", models.map((row) => row.numComponents), true, lv)],
        scores: Float64Array.from(models, (row) => (row.status === undefined || row.status === "passed" ? row[field] : NaN)),
        score: scoreText(ofClasses ? "balancedError" : "rmse", "minimize", ofClasses ? "" : search.bestEstimator?.responseUnit ?? ""),
        best: models.findIndex((row) => row.modelId === search.bestModelId),
        models,
      };
    }
    let read;
    try {
      read = searchOf(name, search, null, id);
    } catch (error) {
      if (!(error instanceof PatworksError)) throw error;
      throw refuse("INVALID_OPTION", `${name} takes the result of a search: pw.gridSearch(), pw.randomSearch(), pw.plsPathSearch(), pw.plsdaPathSearch(), pw.screenPLS() or pw.screenPLSDA(); got ${gotten(search)}.`, id);
    }
    const settings = settingsOf(read);
    const varying = settings.filter((one) => one.varying);
    const list = varying.length ? varying : settings;
    const isLV = (one) => one.numeric && isCount(one.name);
    const stages = read.isPath
      ? [{ name: "Preprocessing", options: recipeNames(read), places: read.rows.map((row) => row.candidate) }, stage("Latent variables", read.rows.map((row) => row.components), true, lv)]
      : [...list.filter((one) => !isLV(one)), ...list.filter(isLV)].map((one) => stage(isLV(one) ? "Latent variables" : one.name, one.values, one.numeric, isLV(one) ? lv : (v) => (one.numeric ? valueText(v) : v)));
    return {
      kind: read.isPath ? "Search over components" : isList(search.candidateIndices) ? "Random search" : "Grid search",
      stages: stages.length ? stages : [{ name: "Candidate", options: read.rows.map((_, k) => `Candidate ${k + 1}`), places: read.rows.map((_, k) => k) }],
      scores: read.scores, score: read.score, best: read.best, models: null,
    };
  }

  /**
   * searchPath(search, { topK, maxNodes, chosen, title, subtitle }): how a
   * search came to its model (patworks.plot.searchPath). Each stage is a column
   * and each option in it a box, whose colour is the best cross-validated score
   * of any model with that option; the thick line goes through the options of
   * the chosen model, thin ones through those of the next best (`topK`, 10). A
   * column in one colour hardly mattered. Of screenPLS(), screenPLSDA(),
   * plsPathSearch(), plsdaPathSearch(), gridSearch() and randomSearch().
   * `maxNodes` (12): boxes in a column; more options stand together in one.
   * `chosen`: another model, by its modelId in a screen, or its place in the
   * results, from 0.
   */
  function searchPath(search, options = {}) {
    const name = "plots.searchPath()";
    onlyOptions(name, options, ["topK", "maxNodes", "chosen", "title", "subtitle"]);
    const { topK = 10, maxNodes = 12, chosen = null } = options;
    if (!Number.isInteger(topK) || topK < 0) throw refuse("INVALID_OPTION", `topK of ${name} is a whole number from 0; got ${shown(topK)}.`);
    if (!Number.isInteger(maxNodes) || maxNodes < 2 || maxNodes > 24) throw refuse("INVALID_OPTION", `maxNodes of ${name} is a whole number from 2 to 24; got ${shown(maxNodes)}.`);
    const heading = headings(name, options, { title: "How the model was chosen" });
    const { kind, stages, scores, score, best, models } = trailOf(name, search);
    const M = scores.length;
    const row = chosen === null ? best : models ? models.findIndex((one) => one.modelId === chosen) : chosen;
    if (!(Number.isInteger(row) && row >= 0 && row < M)) throw refuse("INVALID_OPTION", `chosen of ${name} is ${models ? "the modelId of a model of the screen" : `the place of a candidate in the results, from 0 to ${M - 1}`}; got ${shown(chosen)}.`, "patworks:plot:Chosen");
    const sign = score.maximize ? -1 : 1;
    const cost = Array.from(scores, (v) => (Number.isFinite(v) ? sign * v : Infinity));
    const S = stages.length;

    // A node for each option, or one for all that a long column has no room for.
    const nodes = [];
    const nodeOf = stages.map(({ options: all, places }, s) => {
      const least = all.map(() => Infinity);
      const count = all.map(() => 0);
      places.forEach((option, k) => (least[option] = Math.min(least[option], cost[k]), count[option]++));
      let some = all.map((_, option) => option);
      if (all.length > maxNodes) {
        some = some.slice().sort((a, b) => (least[a] === least[b] ? a - b : least[a] - least[b])).slice(0, maxNodes - 1);
        if (!some.includes(places[row])) some[some.length - 1] = places[row];
        some.sort((a, b) => a - b);
      }
      const at = all.map(() => -1);
      for (const option of some) at[option] = nodes.push({ stage: s, option: all[option], index: option, cost: least[option], count: count[option], together: 0 }) - 1;
      const rest = all.flatMap((_, option) => (at[option] < 0 ? [option] : []));
      if (rest.length) {
        const together = nodes.push({ stage: s, option: `+${rest.length} more`, index: null, cost: rest.reduce((m, option) => Math.min(m, least[option]), Infinity), count: sum(rest.map((option) => count[option])), together: rest.length }) - 1;
        for (const option of rest) at[option] = together;
      }
      return at;
    });
    const pathOf = (k) => stages.map(({ places }, s) => nodeOf[s][places[k]]);
    const path = pathOf(row);
    // The next best models that went another way than those before them.
    const seen = new Set([path.join()]);
    const others = [];
    for (const k of cost.map((_, i) => i).filter((i) => Number.isFinite(cost[i]) && i !== row).sort((a, b) => cost[a] - cost[b] || a - b)) {
      if (others.length >= topK) break;
      const way = pathOf(k);
      if (seen.has(way.join())) continue;
      seen.add(way.join());
      others.push(way);
    }

    const perStage = stages.map((_, s) => nodes.filter((node) => node.stage === s).length);
    const tallest = perStage.reduce((a, b) => Math.max(a, b), 0);
    const inStage = stages.map(() => 0);
    const y = nodes.map((node) => 1 + (tallest - perStage[node.stage]) / 2 + inStage[node.stage]++ + 0.5);
    const HALF = 0.4; // (of a column, half of what its boxes take)
    // (From box to box, and in the first and the last to their middle.)
    const line = (way) => ({ x: way.flatMap((node, s) => [nodes[node].stage + 1 - (s ? HALF : 0), nodes[node].stage + 1 + (s < S - 1 ? HALF : 0)]), y: way.flatMap((node) => [y[node], y[node]]) });
    const bestOf = nodes.map((node) => (Number.isFinite(node.cost) ? sign * node.cost : NaN));
    const onPath = nodes.map((_, k) => path.includes(k));
    const box = (columns, tops, height) => ({ x0: columns.map((c) => c - HALF), x1: columns.map((c) => c + HALF), y0: tops, y1: tops.map((top) => top + height) });
    const names = stages.map((one) => one.name);
    const chosenOptions = path.map((node, s) => stages[s].options[stages[s].places[row]]);
    const failed = Array.from(scores).filter((v) => !Number.isFinite(v)).length;
    const spread = stages.map((_, s) => (([low, high]) => high - low)(rangeOf(bestOf.filter((_, k) => nodes[k].stage === s)) ?? [NaN, NaN]));
    return {
      figure: FORM,
      kind: "searchPath",
      title: heading.title,
      subtitle: heading.subtitle ?? [kind, counted(M, "model"), ...(failed ? [`${failed} failed`] : [])].join("  ·  "),
      panels: [{
        bare: true,
        height: Math.min(1200, Math.max(120, 52 * (tallest + 1))),
        x: { label: "", domain: [0.55, S + 0.45] },
        y: { label: "", domain: [tallest + 1.05, 0.1] },
        ...(bestOf.some(Number.isFinite) && { scale: { map: "sequential", domain: rangeOf(bestOf), label: `Best ${score.label} with that option, ${score.better}` } }),
        marks: [
          ...others.map((way) => ({ mark: "lines", ...line(way), count: 1, colour: "muted", thin: true, quiet: true })),
          { mark: "lines", ...line(path), count: 1, colour: "ink", strong: true, quiet: true },
          { mark: "boxes", ...box(names.map((_, s) => s + 1), names.map(() => 0.15), 0.8), text: names.map((one) => [one]), open: true, quiet: true },
          { mark: "boxes", ...box(nodes.map((node) => node.stage + 1), y.map((v) => v - 0.36), 0.72), text: nodes.map((node) => [node.option.replace(/([,;])(?=\S)/g, "$1 ")]), ...(bestOf.some(Number.isFinite) ? { values: bestOf } : { colour: "missing" }), strong: onPath, names: nodes.map((node) => `${names[node.stage]}: ${node.option}`), rows: nodes.map((_, k) => k) },
        ],
      }],
      legend: [{ label: chosen === null || row === best ? "The chosen model" : "The model that was named", colour: "ink", shape: "line" }, ...(others.length ? [{ label: others.length === 1 ? "The next best model" : `The next ${others.length} best models`, colour: "muted", shape: "line" }] : [])],
      card: [`${chosenOptions.join("  ·  ")}: ${score.name} ${score.value(scores[row])}`],
      ...(nodes.some((node) => node.together) && { note: `"+… more" stands for the other options of a column, with the best score of any of them; maxNodes has more boxes.` }),
      says: `${kind} of ${counted(M, "model")} in ${counted(S, "stage")}: ${names.join(", ")}. The way to the model goes through ${chosenOptions.join(", ")}, with ${score.name} ${score.value(scores[row])}.`,
      tables: [{ name: "Options", columns: [{ name: "Stage", values: nodes.map((node) => names[node.stage]) }, { name: "Option", values: nodes.map((node) => node.option) }, { name: `Best ${score.name}`, values: bestOf.slice() }, { name: "Models", values: nodes.map((node) => node.count) }, { name: "Of the model", values: onPath.slice() }] }],
      info: { kind, stageNames: names.slice(), chosenRow: row, chosenPath: stages.map(({ places }) => places[row]), chosenOptions, chosenScore: scores[row], scoring: score.metric, direction: score.maximize ? "maximize" : "minimize", numModels: M, numPaths: others.length, spread: spread.slice() },
    };
  }

  /** Cells of a map that have their value written in them, at most. */
  const WRITTEN = 49;
  /** The standard deviation (n - 1) of the values that are there, NaN for fewer than two. */
  function deviation(list) {
    const there = Array.from(list ?? []).filter(Number.isFinite);
    const mean = sum(there) / there.length;
    return there.length > 1 ? Math.sqrt(sum(there.map((v) => (v - mean) ** 2)) / (there.length - 1)) : NaN;
  }

  /**
   * tuning(search, dataset, { parameters, logScale, title, subtitle }): the
   * cross-validated score over the settings that were tried
   * (patworks.plot.tuning), of gridSearch(), randomSearch(), plsPathSearch() or
   * plsdaPathSearch(). One setting is a line with ± 1 standard deviation of the
   * folds; two are a map, or points where not every pair was tried; the chosen
   * one has a ring. `parameters`: the one or two that are drawn, else the first
   * two that vary; of the others each place shows the best. `logScale`: "auto"
   * (a setting above zero whose largest value is more than 100 times its
   * smallest), "none", or the names of settings.
   */
  function tuning(given, data, more) {
    const name = "plots.tuning()";
    const [rows, options] = dataFirst(data, more);
    onlyOptions(name, options, ["parameters", "logScale", "title", "subtitle"]);
    const { parameters, logScale = "auto" } = options;
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Score over the settings" });
    const search = searchOf(name, given, dataset);
    const { scores, score, best } = search;
    const settings = settingsOf(search);
    const id = "patworks:plot:Parameter";
    const all = settings.map((one) => one.name);
    if (!all.length) throw refuse("INVALID_OPTION", "The candidates of this search have no settings to draw.", "patworks:plot:NoParameters");
    const varying = settings.filter((one) => one.varying).map((one) => one.name);
    const wanted = parameters === undefined || parameters === null ? (varying.length ? varying.slice(0, 2) : all.slice(0, 1)) : [parameters].flat();
    if (!wanted.length || wanted.length > 2 || new Set(wanted).size !== wanted.length || !wanted.every((one) => typeof one === "string")) throw refuse("INVALID_OPTION", `parameters of ${name} is the name of one setting, or a list of two different ones; got ${shown(parameters)}.`, id);
    const unknown = wanted.find((one) => !all.includes(one));
    if (unknown !== undefined) throw refuse("INVALID_OPTION", `The search has no setting ${shown(unknown)} (${all.join(", ")}).`, id);
    const drawn = wanted.map((one) => settings.find((other) => other.name === one));
    const others = varying.filter((one) => !wanted.includes(one));
    const asLog = [logScale].flat();
    if (!asLog.every((one) => typeof one === "string") || (asLog.length === 1 && !["auto", "none", ...all].includes(asLog[0])) || (asLog.length > 1 && asLog.some((one) => !all.includes(one)))) throw refuse("INVALID_OPTION", `logScale of ${name} is "auto", "none", or names of settings (${all.join(", ")}); got ${shown(logScale)}.`, "patworks:plot:LogScale");

    // Of all candidates with the same values of the settings that are drawn, the best.
    const keys = scores.length ? Array.from(scores, (_, k) => JSON.stringify(drawn.map(({ text }) => text[k]))) : [];
    const each = [...new Set(keys)];
    const sign = score.maximize ? -1 : 1;
    const members = new Map(each.map((key) => [key, []]));
    keys.forEach((key, k) => members.get(key).push(k));
    const first = each.map((key) => members.get(key).reduce((least, k) => (Number.isFinite(scores[k]) && !(sign * scores[k] >= sign * scores[least]) ? k : least)));
    const value = first.map((k) => scores[k]);
    const sd = first.map((k) => deviation(search.rows[k].foldScores));

    const axes = drawn.map((one) => {
      const own = first.map((k) => one.values[k]);
      if (!one.numeric) {
        const levels = [...new Set(own)];
        if (asLog.includes(one.name) && !["auto", "none"].includes(one.name)) throw refuse("INVALID_OPTION", `${one.name} is not a number, and has no log axis.`, "patworks:plot:LogScale");
        return { at: own.map((v) => levels.indexOf(v) + 1), levels: levels.map((_, k) => k + 1), log: false, categories: levels.map(String) };
      }
      const levels = [...new Set(own)].sort((a, b) => a - b);
      const above = one.values.every((v) => v > 0);
      const [low, high] = [levels[0], levels.at(-1)];
      const log = asLog[0] === "auto" ? above && Math.max(...rangeOf(one.values)) / rangeOf(one.values)[0] > 100 : asLog[0] !== "none" && asLog.includes(one.name);
      if (log && !above) throw refuse("INVALID_OPTION", `${one.name} has values that are not above zero, and no log axis.`, "patworks:plot:LogScale");
      return { at: own, levels, log, low, high };
    });
    const even = []; // (the settings whose values stand at equal distances)
    const isMap = drawn.length === 2 && each.length === axes[0].levels.length * axes[1].levels.length;
    // Where the values are so uneven that a cell could not be seen, they stand side by side.
    if (isMap) axes.forEach((axis, k) => {
      if (axis.categories || axis.levels.length < 3) return;
      const scaled = axis.log ? axis.levels.map(Math.log) : axis.levels;
      const ends = outerEnds(scaled);
      const least = scaled.reduce((m, v, j) => (j ? Math.min(m, v - scaled[j - 1]) : m), Infinity);
      if (least / (ends[1] - ends[0]) >= 0.3 / scaled.length) return;
      even.push(drawn[k].name);
      Object.assign(axis, { at: axis.at.map((v) => axis.levels.indexOf(v) + 1), categories: axis.levels.map(valueText), levels: axis.levels.map((_, j) => j + 1), log: false });
    });
    const layout = drawn.length === 1 ? "line" : isMap ? "map" : "points";
    /** An axis of the panel: numbers with their values along it, names as they are; of a map to the ends of its cells. */
    const axisOf = (k, more = {}) => {
      const { levels, log, categories } = axes[k];
      const label = drawn[k].name;
      if (categories) return { label, domain: [0.5, levels.length + 0.5], categories };
      const scaled = log ? levels.map(Math.log) : levels;
      const ends = isMap ? outerEnds(scaled) : scaled.length > 1 ? roomy([scaled[0], scaled.at(-1)], 0.06) : [scaled[0] - 0.5, scaled[0] + 0.5];
      return { label, domain: log ? ends.map(Math.exp) : ends, ...(log && { scale: "log" }), ...(isMap || levels.length <= 12 ? { ticks: levels.map((at) => ({ at, text: valueText(at) })) } : {}), ...more };
    };
    const nameOf = (k) => drawn.map((one) => `${one.name} ${one.text[first[k]]}`).join(", ");
    const names = each.map((_, k) => nameOf(k));
    const bestAt = each.indexOf(keys[best]);
    const chosenText = (one) => `${one.name} = ${one.text[best]}`;
    const withOthers = others.map((other) => chosenText(settings.find((one) => one.name === other)));
    const order = each.map((_, k) => k);
    if (layout === "line") order.sort((a, b) => axes[0].at[a] - axes[0].at[b]);
    if (layout === "map") order.sort((a, b) => axes[1].at[a] - axes[1].at[b] || axes[0].at[a] - axes[0].at[b]);
    const of = (list) => order.map((k) => list[k]);
    const rowsOf = order.map((_, k) => k);
    const scale = { map: "sequential", domain: rangeOf(value) ?? [0, 0], label: `${score.label}, ${score.better}` };
    const ring = { mark: "points", x: [axes[0].at[bestAt]], y: [layout === "line" ? scores[best] : axes[1].at[bestAt]], ring: true, quiet: true };
    const missing = value.some((v) => !Number.isFinite(v));
    const folds = sd.some(Number.isFinite);
    let panel;
    if (layout === "line") {
      const [x, y, off] = [of(axes[0].at), of(value), of(sd)];
      const there = (k) => Number.isFinite(off[k]) && Number.isFinite(y[k]);
      const [low, high] = [y.map((v, k) => (there(k) ? v - off[k] : NaN)), y.map((v, k) => (there(k) ? v + off[k] : NaN))];
      const run = x.flatMap((_, k) => (Number.isFinite(y[k]) ? [k] : [])); // (a candidate that failed breaks no line)
      panel = {
        x: axisOf(0), y: { label: scale.label, domain: roomy(rangeOf(y, low, high, [scores[best]]), 0.06) },
        marks: [...(folds ? [{ mark: "errors", x, y, low, high, colour: 1, names: of(names), rows: rowsOf, quiet: true }] : []), { mark: "lines", x: run.map((k) => x[k]), y: run.map((k) => y[k]), count: 1, colour: 1, quiet: true }, { mark: "points", x: x.slice(), y: y.slice(), colour: 1, names: of(names), rows: rowsOf }, ring],
      };
    } else if (layout === "map") {
      const written = each.length <= WRITTEN;
      panel = {
        height: Math.min(560, Math.max(230, 80 + 42 * axes[1].levels.length)), x: axisOf(0), y: axisOf(1), scale,
        marks: [{ mark: "cells", x: axes[0].levels, y: axes[1].levels, values: Float64Array.from(of(value)), ...(written && { text: of(value).map((v) => (Number.isFinite(v) ? numberText(v) : "failed")) }), names: of(names), rows: rowsOf, framed: [order.indexOf(bestAt)] }],
      };
    } else panel = { height: 340, x: axisOf(0), y: axisOf(1), scale, marks: [{ mark: "points", x: of(axes[0].at), y: of(axes[1].at), values: of(value), names: of(names), rows: rowsOf }, ring] };
    const bestSD = deviation(search.rows[best].foldScores);
    // (There is nothing below one component, or one neighbour.)
    const fromOne = (one) => isCount(one.name) || /^(num)?neighbou?rs$/i.test(one.name);
    const called = (one) => (isCount(one.name) ? "number of components" : one.name);
    const atEdge = drawn.flatMap((one, k) => (axes[k].low === undefined || axes[k].levels.length < 3 ? [] : one.values[best] === axes[k].low ? (fromOne(one) && axes[k].low <= 1 ? [] : [`the smallest ${called(one)}`]) : one.values[best] === axes[k].high ? [`the largest ${called(one)}`] : []));
    // A search with a tolerance can choose one that is not the best over the settings that are not drawn.
    const behind = first[bestAt] !== best && value[bestAt] !== scores[best];
    const notes = [
      ...(others.length ? [`Each place shows the best over ${others.join(", ")}.`] : []),
      ...(behind ? [`At the place of the chosen one another candidate scores better, ${score.value(value[bestAt])}${search.tolerance ? "; the search took the chosen one within its tolerance" : ""}.`] : []),
      ...(even.length ? [`The values of ${even.join(" and ")} are too uneven for an axis, and stand side by side.`] : []),
      ...(atEdge.length ? [`The chosen one has ${atEdge.join(" and ")} that ${atEdge.length > 1 ? "were" : "was"} tried: a better one might lie beyond.`] : []),
      ...(search.failed ? [`${search.failed} of ${counted(scores.length, "candidate")} failed${missing ? (layout === "line" ? ", and have no point where nothing else ran" : layout === "map" ? "; such cells are open" : "; such points are grey") : ""}.`] : []),
    ];
    /** The setting of the best as the search has it, or in words where that is no plain value. */
    const own = ({ name: key, numeric, values, text }) => {
      const it = search.isPath ? undefined : search.rows[best].parameters[key];
      return it === null || ["string", "boolean"].includes(typeof it) ? it : numeric ? values[best] : text[best];
    };
    return {
      figure: FORM,
      kind: "tuning",
      title: heading.title,
      subtitle: heading.subtitle ?? [...(given.bestEstimator?.steps ? [modelText(given.bestEstimator)] : []), `${isList(given.candidateIndices) ? "random search, " : ""}${counted(scores.length, "candidate")}`, dividedText(given), ...(dataset ? [describeData(dataset)] : [])].filter(Boolean).join("  ·  "),
      panels: [panel],
      legend: [...(layout === "line" && folds ? [{ label: score.name, colour: 1, shape: "circle" }, { label: "± 1 SD of the folds", colour: 1, shape: "line" }] : []), { label: "Chosen", colour: "ink", shape: layout === "map" ? "frame" : "ring" }, ...(layout === "points" && missing ? [{ label: "Failed", colour: "missing", shape: "circle" }] : [])],
      card: [
        `Chosen: ${[...drawn.map(chosenText), ...withOthers].join(", ")}`,
        `${score.name} ${score.value(scores[best])}${Number.isFinite(bestSD) ? `, ± ${numberText(bestSD)} between the folds` : ""}`,
      ],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${score.name} over ${drawn.map((one) => one.name).join(" and ")} of ${counted(scores.length, "candidate")}, from ${score.value(scale.domain[0])} to ${score.value(scale.domain[1])}; chosen is ${drawn.map(chosenText).join(", ")} with ${score.value(scores[best])}.`,
      tables: [{ name: "Scores", columns: [...drawn.map((one) => ({ name: one.name, values: order.map((k) => one.values[first[k]]) })), { name: score.name, values: of(value) }, ...(folds ? [{ name: "SD of the folds", values: of(sd) }] : []), { name: "Candidate", values: order.map((k) => first[k]), quiet: true }, { name: "Chosen", values: order.map((k) => k === bestAt), quiet: true }] }],
      info: { layout, parameters: wanted.slice(), summarised: others, logScale: axes.map((one) => one.log), scoring: score.metric, direction: score.maximize ? "maximize" : "minimize", bestIndex: best, bestParameters: Object.fromEntries(settings.map((one) => [one.name, own(one)])), bestScore: scores[best], bestFoldSD: bestSD, numCandidates: scores.length, numFailed: search.failed },
    };
  }

  /** What the columns of a screen are called in a figure, and short names for them. */
  const SCREEN_LABELS = { numComponents: "Latent variables", numVariables: "Variables", r2CV: "R² (CV)", family: "Preprocessing", varSelection: "Variable selection" };
  const SCREEN_ALIASES = { components: "numComponents", variables: "numVariables", r2: "r2CV", selection: "varSelection" };

  /**
   * screening(screen, dataset, { colorBy, chosen, panels, title, subtitle }):
   * the models of screenPLS() or screenPLSDA(), the cross-validated error of
   * each against its ratio to the error of the calibration, which says how far
   * it fits more than it predicts (patworks.plot.screening,
   * plotting.ScreeningRatioPlot, inspector.ScreeningInspector). A line joins
   * those that no other beats in both, the limits of the screen are dashed, and
   * the chosen one has a ring. `colorBy`: a column of screen.models,
   * "numComponents" unless it names another ("numVariables", "r2CV", "family",
   * "varSelection", a stage), a list with one value per model, or null.
   * `chosen`: another model, by its modelId. `panels: "all"` adds what the
   * chosen one predicts and how often the best use each variable; it needs the
   * dataset that was screened.
   */
  async function screening(screen, data, given) {
    const name = "plots.screening()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["colorBy", "chosen", "panels", "title", "subtitle"]);
    const { colorBy = "numComponents", chosen: asked = null, panels = "cloud" } = options;
    const id = "patworks:plot:ScreeningResult";
    awaited(name, screen, "screen", id);
    const models = isObject(screen) ? screen.models : null;
    if (!isList(models) || !models.length || !models.every((row) => isObject(row) && "rmsec" in row && "rmsecv" in row && "ratio" in row)) throw refuse("INVALID_OPTION", `${name} takes the result of pw.screenPLS() or pw.screenPLSDA(); got ${gotten(screen)}.`, id);
    if (!["cloud", "all"].includes(panels)) throw refuse("INVALID_OPTION", `panels of ${name} must be "cloud" or "all"; got ${shown(panels)}.`);
    const dataset = optionalData(name, rows);
    const heading = headings(name, options, { title: "Screen of pipelines" });
    const ofClasses = models.some((row) => row.balancedErrorCV !== undefined);
    const field = ofClasses ? "balancedErrorCV" : "rmsecv";
    const passed = models.flatMap((row, k) => ((row.status === undefined || row.status === "passed") && Number.isFinite(row[field]) && Number.isFinite(row.ratio) ? [k] : []));
    if (!passed.length) throw refuse("EMPTY", "No model of this screen has a finite error and ratio; there is nothing to draw.", id);
    const list = passed.map((k) => models[k]);
    const n = list.length;
    const error = list.map((row) => row[field]);
    const ratio = list.map((row) => row.ratio);
    const unit = ofClasses ? "" : screen.bestEstimator?.responseUnit ?? dataset?.responseUnit ?? "";
    const short = ofClasses ? "Balanced error" : "RMSECV";
    const wantedId = asked ?? screen.bestModelId;
    const at = list.findIndex((row) => row.modelId === wantedId);
    if (asked !== null && at < 0) throw refuse("INVALID_OPTION", `chosen of ${name} is the modelId of a model that ran; ${models.some((row) => row.modelId === asked) ? `model ${asked} failed` : `there is no model ${shown(asked)}`}.`, "patworks:plot:Chosen");
    const chosen = at < 0 ? null : list[at];
    const recipe = String(chosen?.recipe ?? "").replaceAll(" -> ", " → ");
    const maxRatio = screen.thresholds?.maxRatio ?? NaN;
    const limit = [screen.thresholds?.rmsecvLimit, screen.thresholds?.errorLimit].find(Number.isFinite) ?? 1.05 * rangeOf(error)[0];

    // What colours the models: a column of the screen, or a list for all of them or for those that ran.
    let colour = colouring(name, { rows: n }, null);
    if (colorBy !== null) {
      let values;
      let label = "";
      if (typeof colorBy === "string") {
        const column = [colorBy, SCREEN_ALIASES[colorBy.toLowerCase()]].find((one) => one !== undefined && one in models[0]);
        const known = Object.keys(models[0]).filter((key) => !["status", "errorId", "errorMessage"].includes(key));
        if (!column) throw refuse("NO_COLUMN", `colorBy of ${name}: ${shown(colorBy)} is no column of screen.models (${known.join(", ")}).`, "patworks:plot:ColorBy");
        values = list.map((row) => row[column]);
        label = SCREEN_LABELS[column] ?? column;
      } else {
        if (!isList(colorBy) || ![models.length, n].includes(colorBy.length)) throw refuse("INVALID_OPTION", `colorBy of ${name} is the name of a column of screen.models, a list with one value per model (${models.length}), or null; got ${isList(colorBy) ? `a list of ${colorBy.length}` : shown(colorBy)}.`, "patworks:plot:ColorBy");
        values = colorBy.length === n && n !== models.length ? Array.from(colorBy) : passed.map((k) => colorBy[k]);
      }
      colour = { ...colouring(name, { rows: n }, values), label };
    }
    const styles = stylesOf(colour.groups);
    const groupName = (group) => (group === MISSING || colour.values.every((v) => v === MISSING) ? group : colour.label === "Latent variables" ? `${group} LV` : /^-?[\d.]+$/.test(group) && colour.label ? `${colour.label} ${group}` : group);

    const front = list.flatMap((row, k) => (row.isPareto ? [k] : [])).sort((a, b) => error[a] - error[b]);
    const sweet = list.filter((row) => row.inSweetSpot).length;
    // A few that fit far too closely do not squeeze the others together: they lie above the panel.
    const sorted = ratio.slice().sort((a, b) => a - b);
    const top = Math.max(Number.isFinite(maxRatio) ? 1.25 * maxRatio : 0, Math.min(1.05 * sorted[n - 1], Math.max(2, 1.12 * sorted[Math.max(0, Math.min(n, Math.ceil(0.98 * n)) - 1)])));
    const bottom = Math.min(0.9, 0.96 * sorted[0]);
    const above = ratio.filter((v) => v > top).length;
    // Of very many models those on the front, the chosen one and the best stay.
    const kept = new Set([...front, ...(at < 0 ? [] : [at])]);
    if (n > POINTS.most) for (const k of spread([error.map((_, k) => k).filter((k) => !kept.has(k))], POINTS.most - kept.size)) kept.add(k);
    const drawn = n > POINTS.most ? error.map((_, k) => k).filter((k) => kept.has(k)) : error.map((_, k) => k);
    const { fields, scale, legend } = pointColours(colour, styles, drawn);
    const cloud = {
      height: 380,
      x: { label: withUnit(ofClasses ? "Balanced error of the cross-validation" : "RMSECV", unit), domain: roomy(rangeOf(error, [limit])) },
      y: { label: ofClasses ? "RMSECV / RMSEC of the class indicators" : "RMSECV / RMSEC", domain: [bottom, top] },
      ...(scale && { scale }),
      marks: [
        { mark: "rule", axis: "y", at: 1 },
        ...(Number.isFinite(limit) ? [{ mark: "rule", axis: "x", at: limit, colour: "limit", dash: true }] : []),
        ...(Number.isFinite(maxRatio) ? [{ mark: "rule", axis: "y", at: maxRatio, colour: "limit", dash: true }] : []),
        ...(front.length ? [{ mark: "lines", x: front.map((k) => error[k]), y: front.map((k) => ratio[k]), count: 1, colour: "ink", thin: true, quiet: true }] : []),
        { mark: "points", x: drawn.map((k) => error[k]), y: drawn.map((k) => ratio[k]), ...fields, names: drawn.map((k) => `Model ${list[k].modelId}: ${list[k].recipe ?? ""}`), rows: drawn },
        ...(chosen ? [{ mark: "points", x: [error[at]], y: [ratio[at]], ring: true, quiet: true }] : []),
      ],
    };
    const notes = [
      ...(above ? [`${counted(above, "model")} with a ratio above ${numberText(top)} ${above === 1 ? "lies" : "lie"} beyond the panel; the table has all.`] : []),
      ...(drawn.length < n ? [`${drawn.length} of ${n} models are drawn; the table has all.`] : []),
      ...(n > 1 ? [`The lowest ${ofClasses ? "balanced error" : short} of so many is too good to be true: judge the chosen model on other samples.`] : []),
    ];

    const more = [];
    const tables = [];
    const legends = [];
    if (panels === "all") {
      if (ofClasses) throw refuse("UNSUPPORTED_MODEL", `panels: "all" of ${name} shows predicted numbers, and this is a screen of classes: panels: "cloud".`, "patworks:inspector:ClassificationScreen");
      if (!dataset) throw refuse("INVALID_OPTION", `panels: "all" of ${name} needs the dataset that was screened: screening(screen, cal, { panels: "all" }).`, "patworks:plot:Data");
      const pool = screen.elitePool;
      if (!chosen || !pool) throw refuse("INVALID_OPTION", `panels: "all" of ${name} needs the pool of the best models that a screen gives (elitePool), and a chosen model.`, id);
      if (pool.axis.length !== dataset.cols || !sameAxis(dataset.axis, pool.axis) || (screen.bestEstimator && !same(screen.bestEstimator.trainIds, dataset.ids))) throw refuse("SHAPE_MISMATCH", `The dataset given to ${name} is not the one that was screened.`, "patworks:plot:Data");
      if (screen.bestEstimator && dataset.responseNames.length === 1) sameResponse(screen.bestEstimator.responseName, dataset, `The screen given to ${name} is`);
      const place = pool.modelIds.indexOf(chosen.modelId);
      const left = place < 0 ? null : pool.outOfFoldPredictions[place];
      const own = chosen.modelId === screen.bestModelId && screen.bestEstimator ? (await screen.bestEstimator.predict(dataset)).values : null;
      const y = Array.from(dataset.y);
      const sets = [["Calibration", own, 1, "circle", `RMSEC ${numberText(chosen.rmsec, unit)}`], ["Cross-validation", left, 2, "square", `RMSECV ${numberText(chosen.rmsecv, unit)}`]].filter(([, values]) => values);
      if (!left) notes.push(`Model ${chosen.modelId} is not among the best that the screen kept, so its predictions are not here: a higher topK of the screen keeps more.`);
      if (sets.length) {
        const both = roomy(rangeOf(y, ...sets.map(([, values]) => values)));
        more.push({
          title: `Model ${chosen.modelId}: predicted and measured`, height: 380,
          x: { label: `${responseLabel(dataset)}, measured`, domain: both }, y: { label: `${responseLabel(dataset)}, predicted`, domain: both.slice() },
          marks: [{ mark: "rule", slope: 1, intercept: 0 }, ...sets.map(([label, values, colour, shape]) => ({ mark: "points", x: y.slice(), y: Array.from(values), colour, shape, names: dataset.ids.map((one) => `${one}, ${label.toLowerCase()}`), rows: y.map((_, i) => i), table: 1 }))],
        });
        legends.push(...sets.map(([label, , colour, shape, told]) => ({ label: `Predictions, ${label.toLowerCase()} (${told})`, colour, shape })));
        tables.push({ name: `Predictions of model ${chosen.modelId}`, columns: [{ name: "Sample", values: dataset.ids.slice() }, { name: "Measured", values: y }, ...sets.map(([label, values]) => ({ name: label, values: Array.from(values) }))] });
      }
      const variables = variablesOf(name, null, dataset);
      const share = Float64Array.from(pool.consensusFrequency);
      const mask = place < 0 ? null : pool.supportMasks[place];
      const computed = mask && !mask.some(Boolean); // (its model stands on computed variables, at no wavelength)
      const starts = mask ? Array.from(mask).flatMap((yes, j) => (yes && !mask[j - 1] ? [j] : [])) : [];
      const { at: places } = variables;
      const edge = (j, side) => (places[j + side] === undefined ? places[j] : (places[j] + places[j + side]) / 2);
      const regions = starts.map((a) => { let b = a; while (mask[b + 1]) b++; return [edge(a, -1), edge(b, 1)].sort((u, v) => u - v); });
      const partly = regions.length && !(regions.length === 1 && mask.every(Boolean));
      more.push({
        title: `Which variables the best ${pool.modelIds.length} models use`,
        x: variables.axis, y: { label: "Share of the models", domain: [0, 1.05] },
        marks: [...(partly ? [{ mark: "span", from: regions.map(([from]) => from), to: regions.map(([, to]) => to), colour: 2 }] : []), { mark: "band", x: places, low: new Float64Array(share.length), high: share, colour: 1 }, { mark: "lines", x: places.slice(), y: share.slice(), count: 1, colour: 1 }],
      });
      if (partly) legends.push({ label: `Variables of model ${chosen.modelId}`, colour: 2, shape: "area" });
      if (computed) notes.push(`Model ${chosen.modelId} is made of computed variables, which stand at no wavelength.`);
      tables.push({ name: "Use of the variables", columns: [variables.column, { name: "Share of the models", values: share.slice() }, ...(mask ? [{ name: `Model ${chosen.modelId}`, values: Array.from(mask, Boolean) }] : [])] });
    }
    const column = (label, key) => ({ name: label, values: list.map((row) => row[key]) });
    const text = (v) => numberText(v, unit);
    return {
      figure: FORM,
      kind: "screening",
      title: heading.title,
      subtitle: heading.subtitle ?? [`${ofClasses ? "PLS-DA" : "PLS"}, ${counted(models.length, "model")}${screen.numPipelines ? ` of ${counted(screen.numPipelines, "pipeline")}` : ""}`, ...(models.length > n ? [`${models.length - n} failed`] : []), dividedText(screen), ...(dataset ? [describeData(dataset)] : [])].filter(Boolean).join("  ·  "),
      panels: [cloud, ...more],
      legend: [...legend.map((entry) => ({ ...entry, label: colour.groups.includes(entry.label) ? groupName(entry.label) : entry.label })), ...(front.length ? [{ label: `Best trade of both (${front.length})`, colour: "ink", shape: "line" }] : []), ...(chosen ? [{ label: `${asked === null ? "Chosen" : "Named"} (model ${chosen.modelId})`, colour: "ink", shape: "ring" }] : []), { label: `Limits: ${short} ${text(limit)}${Number.isFinite(maxRatio) ? `, ratio ${numberText(maxRatio)}` : ""}`, colour: "limit", shape: "dash" }, ...legends],
      card: [
        `${counted(n, "model")}, ${sweet} within both limits`,
        ...(chosen ? [`Model ${chosen.modelId}: ${recipe}, ${chosen.numComponents} LV, ${counted(chosen.numVariables, "variable")}`, `${short} ${text(error[at])}, ratio ${numberText(ratio[at])}`] : []),
      ],
      ...(notes.length && { note: notes.join(" ") }),
      says: `${counted(n, "model")} by ${short} (${text(rangeOf(error)[0])} to ${text(rangeOf(error)[1])}) and its ratio to the error of the calibration${colouredBy(colour)}; ${sweet} within both limits${chosen ? `; ${asked === null ? "chosen is" : "named is"} model ${chosen.modelId}, ${recipe} with ${chosen.numComponents} LV, ${short} ${text(error[at])}, ratio ${numberText(ratio[at])}` : ""}.`,
      tables: [{ name: "Models", columns: [column("Model", "modelId"), column("Pipeline", "recipe"), column("LV", "numComponents"), column("Variables", "numVariables"), ...(ofClasses ? [{ name: short, values: error.slice() }] : []), { ...column("RMSECV", "rmsecv"), quiet: ofClasses }, { ...column("RMSEC", "rmsec"), quiet: ofClasses }, column("Ratio", "ratio"), ...(colour.kind === "none" || ["numComponents", "numVariables", "components", "variables"].includes(colorBy) ? [] : [{ name: colour.label || "Colour", values: colour.values }]), { ...column("On the front", "isPareto"), quiet: true }, { ...column("Within both limits", "inSweetSpot"), quiet: true }] }, ...tables],
      info: { chosenModelId: chosen?.modelId ?? null, maxRatio, scoreName: field, scoreLimit: limit, paretoModelIds: front.map((k) => list[k].modelId), numModels: n, numFailed: models.length - n, numSweetSpot: sweet, numBeyond: above, colorKind: colour.kind },
    };
  }
  /** Whether two lists hold the same. */
  const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => v === b[i]);

  /**
   * The spectra of `dataset` after the first k steps of a fitted pipeline, for
   * each k up to `most`: a function of k that gives { data, kept }, a dataset
   * and which of the variables are in it (null of computed ones). What a step
   * learned is not kept step by step, so the first k are fitted again on the
   * calibration samples; those are given, or found among the dataset by their
   * ids, and refused where they do not give what reached the model.
   */
  async function stagesOf(name, model, dataset, given, most, last) {
    const steps = Array.from(model.steps.slice(0, last));
    const facts = steps.map(declared);
    const learns = facts.slice(0, most).some((one) => one.learns !== "none" || one.mixesRows);
    const id = "patworks:plot:Calibration";
    let own = dataset;
    if (learns) {
      const { trainIds } = model;
      const from = given ?? dataset;
      const place = new Map(from.ids.map((one, i) => [one, i]));
      const rows = trainIds.map((one) => place.get(one));
      if (rows.includes(undefined) || !sameAxis(from.axis, model.axis)) {
        const step = facts.find((one) => one.learns !== "none" || one.mixesRows);
        throw refuse("NOT_CALIBRATION", `${stepText(steps[facts.indexOf(step)])} learned from the calibration samples (${counted(trainIds.length, "sample")}: ${someOf(trainIds, 3)}), and ${given ? "calibration" : "the dataset"} given to ${name} does not have them all: preprocessing(fitted, data, { calibration: cal }).`, id);
      }
      own = rows.length === from.rows && rows.every((row, i) => row === i) ? from : from.take(rows);
    }
    const response = facts.some((one) => one.response === "numeric") ? "numeric" : "none";
    const through = (k, data) => {
      const some = steps.slice(0, k);
      const fitted = fitPreprocessing(some, own, response);
      try {
        const X = data === own && !facts.slice(0, k).some((one) => one.missing === "accepts") ? Float64Array.from(fitted.X) : applySteps(fitted.handle, some, data);
        return { X: Float64Array.from(X), axis: fitted.axis, features: fitted.features, kept: fitted.features ? null : fitted.kept && Array.from(fitted.kept) };
      } finally {
        fitted.handle?.free();
      }
    };
    if (learns && steps.length) {
      // The same samples with other values would show other spectra than the model saw.
      const [mine, its] = [through(steps.length, own).X, typeof model.transform === "function" && model.trainIds && !model.modelType ? (({ X, scores: coordinates }) => X ?? coordinates)(await model.transform(own)) : preparedRows(model, own)]; // (umap() and the PCAs fitted on their own give scores)
      const size = (([low, high]) => Math.max(Math.abs(low), Math.abs(high)))(rangeOf(its) ?? [0, 0]);
      if (mine.length !== its.length || mine.some((v, i) => Math.abs(v - its[i]) > 1e-9 * size)) throw refuse("NOT_CALIBRATION", `The calibration samples given to ${name} have the ids of those that the model was fitted on, and other values.`, id);
    }
    return (k) => {
      if (!k) return { data: dataset, kept: null };
      const { X, axis, features, kept } = through(k, dataset);
      const cols = X.length / dataset.rows;
      const data = new Dataset({ ...dataset, X, axis: axis && !features ? Float64Array.from(axis) : Float64Array.from({ length: cols }, (_, j) => j + 1), ...(axis && !features ? {} : { axisName: "variable", axisUnit: "" }), source: { ...dataset.source, preprocessing: [...(dataset.source?.preprocessing ?? []), ...steps.slice(0, k).map((step) => step.op)] } });
      return { data, kept };
    };
  }

  /**
   * preprocessing(model, dataset, { steps, colorBy, exclude, calibration,
   * title, subtitle }): the spectra before the first step of a fitted pipeline
   * and after each one, a panel each (patworks.plot.preprocessing,
   * inspector.PreprocessingInspector); the model itself is not drawn. `steps`:
   * which, 0 for the spectra as they are, 1 after the first step, a number or a
   * list; else all of them. `colorBy` and `exclude` as in spectra(). Where a
   * step learned from the calibration samples (a mean, a selection), these must
   * be among the dataset, or given as `calibration`: the steps are fitted on
   * them again, one after the other. The last panel shows what reached the
   * model. Of more spectra than there is room for some are drawn, evenly spread.
   */
  async function preprocessing(model, data, options = {}) {
    const name = "plots.preprocessing()";
    onlyOptions(name, options, ["steps", "colorBy", "exclude", "calibration", "title", "subtitle"]);
    const { steps: wanted, colorBy, exclude, calibration = null } = options;
    awaited(name, model, "model", "patworks:plot:NotFitted");
    if (typeof model?.fit === "function" && !model.rotation) throw refuse("NOT_FITTED", `${name} takes a fitted pipeline: const fitted = await template.fit(cal).`, "patworks:plot:NotFitted");
    if (model?.rotation) throw refuse("UNSUPPORTED_MODEL", `${name} draws the steps of a pipeline as it was fitted; of a rotated one give model.base.`, "patworks:plot:Model");
    if (!isObject(model) || model instanceof Dataset || !isList(model.steps) || !model.steps.length || !model.trainIds || !model.axis) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pipeline, or what pw.fitSteps() gives; got ${gotten(model)}.`, "patworks:plot:Model");
    const dataset = datasetOf(name, data);
    if (!dataset.rows) throw refuse("EMPTY", `${name} needs at least one spectrum; this dataset has none.`, "patworks:plot:Data");
    if (!sameAxis(dataset.axis, model.axis)) throw refuse("AXIS_MISMATCH", `The model was fitted on ${counted(model.axis.length, "variable")}, and the dataset given to ${name} has ${dataset.cols}${dataset.cols === model.axis.length ? " at other places of the axis" : ""}.`, "patworks:plot:Data");
    if (calibration !== null) datasetOf(`calibration of ${name}`, calibration);
    // (A model at the end is not drawn: what it gives are no spectra. Nor is a PCA at the end of steps alone.)
    const last = model.steps.length - (model.modelType !== undefined || declared(model.steps.at(-1)).item === "pca" ? 1 : 0);
    const stages = wanted === undefined || wanted === null ? Array.from({ length: last + 1 }, (_, k) => k) : [wanted].flat();
    if (!stages.length || !stages.every((k) => Number.isInteger(k) && k >= 0 && k <= last)) throw refuse("INVALID_OPTION", `steps of ${name} are whole numbers from 0, the spectra as they are, to ${last}, after ${last ? "the last step" : "which nothing comes: this model has no steps before it"}; got ${shown(ArrayBuffer.isView(wanted) ? Array.from(wanted) : wanted)}.`, "patworks:plot:Steps");
    if (stages.length > LIMITS.panels) throw refuse("INVALID_OPTION", `${name} draws at most ${LIMITS.panels} panels, and ${stages.length} were asked for: say which with steps.`, "patworks:plot:Steps");
    const heading = headings(name, options, { title: "What each step does to the spectra" });
    const names = model.steps.slice(0, last).map(stepText);
    const stageOf = await stagesOf(name, model, dataset, calibration, stages.reduce((most, k) => Math.max(most, k), 0), last);

    // So many of each that all panels together stay within what a figure may hold.
    const colour = colouring(name, dataset, colorBy);
    const rowsOf = colour.kind === "categorical" ? colour.groups.map((group) => dataset.ids.flatMap((_, i) => (colour.values[i] === group ? [i] : []))) : [dataset.ids.map((_, i) => i)];
    const most = Math.max(1, Math.min(LINES.usual, Math.floor(LIMITS.values / (stages.length * dataset.cols)) - 1));
    const some = dataset.rows > most ? spread(rowsOf, most) : null;
    const byList = colorBy === undefined || colorBy === null || typeof colorBy === "string" ? colorBy : some ? some.map((i) => colorBy[i]) : colorBy;
    const each = stages.map((k) => {
      const { data: whole, kept } = stageOf(k);
      const figure = spectra(some ? whole.take(some) : whole, { colorBy: byList, exclude: k && whole.axisName === "variable" && dataset.axisName !== "variable" ? undefined : exclude, maxLines: LINES.usual });
      if (kept && kept.length < dataset.cols) {
        // A line has a gap where a step left variables out.
        const { spaced } = variablesOf(name, { axis: dataset.axis, keptColumns: kept }, null);
        for (const mark of figure.panels[0].marks) if (mark.mark === "lines") (({ x, values }) => Object.assign(mark, { x, y: values }))(spaced(mark.y, mark.count));
      }
      return figure;
    });
    const titles = stages.map((k) => (k ? `${k}  ${names[k - 1]}` : "Spectra as they are"));
    const notes = [
      ...(some ? [`${some.length} of ${dataset.rows} spectra are drawn and in the tables, evenly spread; pw.fitSteps() and transform() give all.`] : []),
      ...new Set(each.map((one) => one.note).filter(Boolean)),
    ];
    const scale = colour.kind === "continuous" ? { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label } : null;
    return {
      figure: FORM,
      kind: "preprocessing",
      title: heading.title,
      subtitle: heading.subtitle ?? [names.length ? names.join(" → ") : "no steps before the model", describeData(dataset)].join("  ·  "),
      panels: each.map(({ panels: [panel] }, k) => ({ ...panel, title: titles[k], ...(scale && { scale: { ...scale, domain: scale.domain.slice() } }) })),
      legend: each[0].legend,
      ...(notes.length && { note: notes.join(" ") }),
      says: `${counted(dataset.rows, "spectrum").replace("spectrums", "spectra")} ${stages.length > 1 ? `in ${counted(stages.length, "panel")}: ` : ""}${stages.map((k) => (k ? `after ${names[k - 1]}` : "as they are")).join(", ")}${colouredBy(colour)}.`,
      tables: each.map(({ tables: [table] }, k) => ({ ...table, name: stages[k] ? `After step ${stages[k]}` : "Spectra" })),
      info: { stages: stages.map((k, at) => ({ stage: k, step: k ? names[k - 1] : null, op: k ? model.steps[k - 1].op : null, axisRange: each[at].info.axisRange })), numStages: last, numSpectra: dataset.rows, numDrawn: some?.length ?? dataset.rows, colorKind: colour.kind },
    };
  }

  /**
   * What each step before the model of a fitted pipeline does to the variables,
   * as far as the fit tells it: [{ step, before, after }], each { count (NaN
   * when it is not known), places (on the axis, null once they are computed) },
   * after it also `kept`, true for each of the variables before it that it kept.
   */
  function layoutsOf(steps, { axis, keptColumns, kept: final = keptColumns, outputAxis, features, preprocessor }) {
    const count = final?.length ?? features?.length ?? outputAxis?.length ?? NaN;
    // (What the selectors chose, in their order.)
    const chosen = typeof preprocessor?.selectors === "string" ? JSON.parse(preprocessor.selectors).filter((one) => !one.branch) : [];
    const outputs = steps.map((step) => STEPS[stepName(step.op)]?.output);
    const kinds = outputs.map((output, k) => (typeof output === "function" ? output(canonicalStep(steps[k])) : output) ?? "same");
    const isSame = (k) => kinds.slice(k).every((kind) => kind === "same");
    let now = { count: axis.length, places: Array.from(axis) };
    return steps.map((step, k) => {
      const before = now;
      const kind = kinds[k];
      let support = null;
      if (kind === "chosen") support = chosen.find((one) => one.kind === stepName(step.op) && one.support?.length === before.count && chosen.splice(chosen.indexOf(one), 1))?.support ?? null;
      else if (kind === "subset" && before.places) {
        // One that is told what to keep: it keeps the same of any row.
        try {
          const row = new Dataset({ axis: Float64Array.from(before.places), X: Float64Array.from(before.places, (_, j) => j + 1), y: Float64Array.of(NaN), ids: ["row"], roles: ["calibration"], sourceRows: [0] });
          const { handle, kept } = fitPreprocessing([step], row, "none");
          handle?.free();
          support = before.places.map((_, j) => kept.includes(j));
        } catch {
          support = null;
        }
      }
      if (support) now = { count: support.filter(Boolean).length, places: before.places && before.places.filter((_, j) => support[j]) };
      else if (kind !== "same") {
        // What is left is what reaches the model, where no later step changes it.
        const last = isSame(k + 1);
        now = { count: last ? count : NaN, places: last && kind !== "features" && outputAxis ? Array.from(outputAxis) : null };
        if (kind !== "features" && now.places && before.places) support = before.places.map((v) => now.places.includes(v));
      }
      return { step, kind, before, after: { ...now, kept: support } };
    });
  }

  /** What a step takes from the samples it was fitted on, in plain words (PATworks' stepInfo). */
  function learnedText(step, { kind, before, after }) {
    if (["subset", "chosen"].includes(kind)) return Number.isFinite(after.count) ? `kept ${after.count} of ${before.count} (${numberText((100 * after.count) / before.count)} %)` : "keeps some variables";
    const { op, learns } = declared(step);
    if (kind === "features" && Number.isFinite(after.count)) return `computes ${counted(after.count, "variable")}`;
    if (op === "MeanCenter") return "mean spectrum";
    if (op === "StandardScaler") return (([mean, spread]) => (mean ? (spread ? "mean and SD spectra" : "mean spectrum") : spread ? "SD spectrum" : ""))([step.withMean ?? step.WithMean ?? true, step.withStd ?? step.WithStd ?? true]);
    if ((op === "MSC" || op === "EMSC") && !(step.reference ?? step.Reference)) return "reference spectrum";
    return { none: "each spectrum by itself", x: "learned from the spectra", y: "learned from spectra and response" }[learns] ?? "";
  }

  /** Options of a model that are said of it, beside its number of components. */
  function modelSettings({ op: _, version: __, components, numComponents, algorithm, ...options }) {
    const shows = ([key, value]) => (typeof value === "string" && value !== "auto") || typeof value === "number" || (typeof value === "boolean" && value !== ["fitIntercept", "center"].includes(key));
    return Object.entries({ ...options, ...(algorithm && algorithm !== 1 && { algorithm }) }).filter(shows).slice(0, 3).map(([key, value]) => (value === true ? key : `${key} ${settingText(value)}`));
  }
  const listed = (values, most) => (values.length > most ? `${values.slice(0, most).join(", ")}, …` : values.join(", "));

  /**
   * pipeline(model, dataset, { orientation, predictions, title, subtitle }):
   * how a fitted pipeline was built, a box for the data, for each step with its
   * settings and what it learned, and for the model, and between them how many
   * variables go on (patworks.plot.pipeline). The dataset gives the first box
   * its name, and the errors of the model where it has reference values;
   * `predictions`, those of a cross-validation of it, add the RMSECV.
   * `orientation`: "vertical", "horizontal", or "auto", which stands up from
   * four steps on.
   */
  async function pipelineFigure(model, data, given) {
    const name = "plots.pipeline()";
    const [rows, options] = dataFirst(data, given);
    onlyOptions(name, options, ["orientation", "predictions", "title", "subtitle"]);
    const { orientation: asked = "auto", predictions = null } = options;
    if (!["auto", "horizontal", "vertical"].includes(asked)) throw refuse("INVALID_OPTION", `orientation of ${name} must be "auto", "horizontal" or "vertical"; got ${shown(asked)}.`);
    awaited(name, model, "model", "patworks:plot:Model");
    if (typeof model?.fit === "function" && !model.rotation) throw refuse("NOT_FITTED", `${name} draws a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:NotFitted");
    const isPca = typeof model?.transformLatent === "function" && !Array.isArray(model.steps);
    if (model?.rotation) throw refuse("UNSUPPORTED_MODEL", `${name} draws a pipeline as it was fitted; of a rotated one give model.base.`, "patworks:plot:Model");
    if (!isPca && !(isObject(model) && !(model instanceof Dataset) && isList(model.steps) && model.steps.length && model.axis)) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pipeline, or what pw.fitSteps() gives; got ${gotten(model)}.`, "patworks:plot:Model");
    if (model.disposed || ("model" in model && !model.model)) throw refuse("STALE_HANDLE", "This fitted pipeline was disposed.");
    let dataset = optionalData(name, rows);
    // (A classifier predicts classes, and a detector whether a sample belongs: neither has an RMSEC.)
    const isRegression = typeof model.predict === "function" && !isList(model.classes) && MODELS[model.modelType]?.kind !== "detector";
    if (predictions !== null && !isRegression) throw refuse("INVALID_OPTION", `predictions of ${name} give a regression its RMSECV, and this model predicts no numbers: leave them out.`, "patworks:plot:Predictions");
    if (dataset && isRegression) dataset = ofItsResponse(name, dataset, model);
    const heading = headings(name, options, { title: "How the model was built" });
    if (dataset && !sameAxis(dataset.axis, model.axis)) throw refuse("AXIS_MISMATCH", `The model was fitted on ${counted(model.axis.length, "variable")}, and the dataset given to ${name} has ${dataset.cols}${dataset.cols === model.axis.length ? " at other places of the axis" : ""}.`, "patworks:plot:Data");
    const hasModel = isPca || model.modelType !== undefined;
    const steps = isPca ? [] : Array.from(hasModel ? model.steps.slice(0, -1) : model.steps);
    const unit = dataset?.axisUnit ?? model.axisUnit ?? "";
    const layouts = layoutsOf(steps, model);
    const rangeIn = (places) => (places?.length ? `${axisText(rangeOf(places)[0])}–${axisText(rangeOf(places)[1])}${unit && ` ${unit}`}` : "");

    const boxes = [{
      name: dataset ? dataset.name || "The data" : "Spectra", kind: "data", settings: "",
      lines: [`${dataset ? `${counted(dataset.rows, "spectrum").replace("spectrums", "spectra")}, ` : ""}${counted(model.axis.length, "variable")}`, rangeIn(model.axis)],
      into: model.axis.length, out: model.axis.length, places: Array.from(model.axis),
    }, ...layouts.map((layout) => {
      const { name: called, extra } = stepSettings(layout.step, { kept: layout.after.kept, places: layout.before.places, unit });
      return { name: called, kind: { subset: "selection", chosen: "selection", features: "computed" }[layout.kind] ?? "preprocessing", settings: extra.join(", "), lines: [extra.join(" · "), learnedText(layout.step, layout)], into: layout.before.count, out: layout.after.count, places: layout.after.places };
    })];
    const last = layouts.at(-1)?.after.count ?? model.axis.length;
    if (hasModel) {
      let latent = null;
      if (isPca || ["pls1", "pcr", "plsda"].includes(model.modelType)) latent = await latentOf(name, model).catch(() => null); // (one of several responses says less)
      const step = isPca ? {} : model.steps.at(-1);
      const count = latent?.cols ?? [model.components, step.components, step.numComponents, model.details?.numComponentsFitted].find((v) => Number.isInteger(v)) ?? null;
      const of = latent?.unit ?? (/PCA|SIMCA|PCR/i.test(model.modelType ?? "PCA") ? "PC" : "LV");
      const text = isPca ? "PCA" : MODEL_NAMES[model.modelType] ?? capital(model.modelType);
      const percentOf = (shares) => `${(100 * sum(shares)).toFixed(1)} %`;
      const explained = latent?.explainedX ? [`explains X ${percentOf(latent.explainedX)}${latent.explainedY ? `, Y ${percentOf(latent.explainedY)}` : ""}`] : [];
      const classes = isList(model.classes) ? [`${counted(model.classes.length, "class").replace("classs", "classes")}: ${listed(Array.from(model.classes, String), 4)}`] : [];
      const names = model.responseNames ?? [model.responseName];
      const learned = classes.length || !names.some(Boolean) || isPca ? classes : [`predicts ${listed(names.filter(Boolean), 3)}`];
      const settings = modelSettings(step);
      boxes.push({ name: [text, ...(count === null ? [] : [`${count} ${of}`])].join(" · "), kind: "model", settings: settings.join(", "), lines: [settings.join(" · "), ...explained, ...learned], into: last, out: count ?? NaN, places: null });
    }

    // The errors: those of the dataset, and of what a cross-validation predicted of it.
    const card = [];
    let metrics = null;
    if (predictions !== null && !dataset) throw refuse("INVALID_OPTION", `predictions of ${name} are compared with the reference values of a dataset: pipeline(fitted, cal, { predictions: cv }).`, "patworks:plot:Predictions");
    const notes = [];
    if (dataset && hasModel && isRegression) {
      const q = dataset.responseNames.length;
      const responses = model.responseNames ?? [model.responseName ?? ""];
      const agree = responses.length === q && (q === 1 || responses.every((one, j) => one === dataset.responseNames[j]));
      const known = agree && dataset.Y.some(Number.isFinite);
      if (!agree) notes.push(`No errors are given: the model is of ${someOf(responses.map((one) => one || "a response without a name"))}, and the dataset of ${someOf(dataset.responseNames.map((one) => one || "one without a name"))}.`);
      const errorsOf = async (values, j) => {
        const pairs = dataset.ids.map((_, i) => [dataset.Y[i * q + j], values[i * q + j]]).filter((pair) => pair.every(Number.isFinite));
        const { rmse, r2 } = pairs.length > 1 ? await predictionMetrics(...[0, 1].map((k) => Float64Array.from(pairs, (pair) => pair[k]))) : { rmse: NaN, r2: NaN };
        return { n: pairs.length, rmse, r2 };
      };
      let left = null;
      if (predictions !== null) {
        const found = isPredictions(predictions) ? predictions : isPredictions(predictions?.predictions) ? predictions.predictions : isList(predictions) ? { ids: dataset.ids, values: predictions } : null;
        if (!found && isObject(predictions) && isList(predictions.testCounts)) throw refuse("INVALID_OPTION", `The cross-validation given to ${name} has no one prediction for each sample: its splits do not test each just once, as those with { folds } do.`, "patworks:plot:Predictions");
        if (found && agree) {
          if (q === 1) sameResponse(found.responseName, dataset, `The predictions given to ${name} are`);
          else if (found.responseNames?.length === q && found.responseNames.some((one, j) => one !== responses[j])) throw refuse("RESPONSE_MISMATCH", `The predictions given to ${name} are of ${someOf(found.responseNames)}, and the model is of ${someOf(responses)}.`, "patworks:plot:ResponseMismatch");
        }
        const place = found && new Map(found.ids.map((one, i) => [one, i]));
        if (!found || found.values.length !== found.ids.length * q || !dataset.ids.every((one) => place.has(one))) throw refuse("SHAPE_MISMATCH", `predictions of ${name} are the result of a cross-validation of this model on this dataset, or a list with ${q > 1 ? `${q} numbers` : "one number"} per sample (${dataset.rows * q}); got ${isList(predictions) ? `a list of ${predictions.length}` : isObject(predictions) ? "others" : shown(predictions)}.`, "patworks:plot:Predictions");
        left = Float64Array.from({ length: dataset.rows * q }, (_, i) => found.values[place.get(dataset.ids[Math.floor(i / q)]) * q + (i % q)] ?? NaN);
      }
      if (known) {
        const { values } = await model.predict(dataset);
        const roles = [...new Set(dataset.roles)];
        const error = roles.length === 1 ? errorName(roles[0]) : "RMSE";
        const own = await Promise.all(responses.map((_, j) => errorsOf(values, j)));
        const cv = left && (await Promise.all(responses.map((_, j) => errorsOf(left, j))));
        const unitOf = (j) => (q > 1 ? dataset.responseUnits[j] : dataset.responseUnit) ?? "";
        const told = responses.map((one, j) => `${q > 1 ? `${one}: ` : ""}${error} ${numberText(own[j].rmse, unitOf(j))}, R² ${numberText(own[j].r2)}${cv ? `  ·  RMSECV ${numberText(cv[j].rmse, unitOf(j))}, R² ${numberText(cv[j].r2)}` : ""}${q > 1 ? "" : `  ·  n = ${own[j].n}`}`);
        card.push(...(told.length > LIMITS.card ? [...told.slice(0, LIMITS.card - 1), `and ${told.length - LIMITS.card + 1} more responses, in the table of the errors`] : told));
        metrics = { name: error, responses: responses.slice(), rmse: own.map((one) => one.rmse), r2: own.map((one) => one.r2), n: own.map((one) => one.n), rmsecv: cv && cv.map((one) => one.rmse), r2cv: cv && cv.map((one) => one.r2) };
      }
    }

    const B = boxes.length;
    const orientation = asked === "auto" ? (B > 4 ? "vertical" : "horizontal") : asked;
    const standing = orientation === "vertical";
    if (!standing && B > 5) notes.push(`Side by side ${B} boxes have little room, and their texts are cut: a tap says all of one, and orientation: "vertical" has room for them.`);
    const passes = boxes.slice(0, -1).map((box) => (Number.isFinite(box.out) ? (Number.isFinite(box.into) && box.into !== box.out ? `${box.into} → ${counted(box.out, "variable")}` : counted(box.out, "variable")) : ""));
    const text = boxes.map((box) => [box.name, ...box.lines.filter(Boolean)]);
    // Upright: one below the other, 100 units each of which 68 are the box; lying: side by side, 1.42 apart.
    const box = standing ? (k) => ({ x0: 0, x1: 10, y0: 100 * k, y1: 100 * k + 68 }) : (k) => ({ x0: 1.42 * k, x1: 1.42 * k + 1, y0: 0, y1: 10 });
    const all = boxes.map((_, k) => box(k));
    const side = (field) => all.map((one) => one[field]);
    const colours = { data: "muted", model: 1, selection: 3, computed: 7, preprocessing: "muted" };
    const between = passes.map((_, k) => k);
    const gaps = standing
      ? { mark: "arrows", x: between.map(() => 5), y: between.map((k) => 100 * k + 98), x0: between.map(() => 5), y0: between.map((k) => 100 * k + 70), colour: "ink", quiet: true }
      : { mark: "arrows", x: between.map((k) => 1.42 * k + 1.4), y: between.map(() => 5), x0: between.map((k) => 1.42 * k + 1.02), y0: between.map(() => 5), colour: "ink", quiet: true };
    const said = standing
      ? { x0: between.map(() => 5.1), x1: between.map(() => 10), y0: between.map((k) => 100 * k + 69), y1: between.map((k) => 100 * k + 99) }
      : { x0: between.map((k) => 1.42 * k + 0.55), x1: between.map((k) => 1.42 * k + 1.87), y0: between.map(() => 10.4), y1: between.map(() => 13) };
    return {
      figure: FORM,
      kind: "pipeline",
      title: heading.title,
      subtitle: heading.subtitle ?? [isPca ? describeModel({ modelType: "PCA" }, model.numComponentsFitted, "PC") : hasModel ? modelText(model) : steps.map(stepText).join(" + "), ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: [{
        bare: true,
        height: standing ? Math.min(1200, Math.max(150, 92 * B)) : 190,
        x: { label: "", domain: standing ? [-0.05, 10.05] : [-0.02, 1.42 * (B - 1) + 1.02] },
        y: { label: "", domain: standing ? [100 * (B - 1) + 70, -2] : [13, -0.2] },
        marks: [
          ...(between.length ? [gaps, { mark: "boxes", ...said, text: passes.map((one) => [one]), open: true, light: true, beside: standing, quiet: true }] : []),
          { mark: "boxes", x0: side("x0"), x1: side("x1"), y0: side("y0"), y1: side("y1"), text, colour: boxes.map(({ kind }) => colours[kind]), names: boxes.map((one) => one.name), rows: boxes.map((_, k) => k) },
        ],
      }],
      legend: [["model", "The model"], ["selection", "Chooses variables"], ["computed", "Computes variables"]].filter(([kind]) => boxes.some((one) => one.kind === kind)).map(([kind, label]) => ({ label, colour: colours[kind], shape: "square" })),
      card,
      ...(notes.length && { note: notes.join(" ") }),
      says: `${boxes.map((one, k) => (k ? `${one.name}${passes[k] ? `, ${passes[k]} go on` : ""}` : `${one.name} with ${counted(one.out, "variable")}`)).join("; then ")}${card.length ? `. ${card.join("; ")}` : ""}.`,
      tables: [
        { name: "Steps", columns: [{ name: "Step", values: boxes.map((_, k) => k), quiet: true }, { name: "Name", values: boxes.map((one) => one.name) }, { name: "Kind", values: boxes.map((one) => one.kind) }, { name: "Variables in", values: boxes.map((one) => one.into) }, { name: "Out", values: boxes.map((one) => one.out) }, { name: "Range", values: boxes.map((one) => rangeIn(one.places) || "–") }, { name: "Settings", values: boxes.map((one) => one.settings || "–") }, { name: "Said in the box", values: boxes.map((one) => one.lines.filter(Boolean).join("; ")), quiet: true }] },
        ...(metrics ? [{ name: "Errors", columns: [{ name: "Response", values: metrics.responses.map((one) => one || "response") }, { name: metrics.name, values: metrics.rmse.slice() }, { name: "R²", values: metrics.r2.slice() }, { name: "N", values: metrics.n.slice() }, ...(metrics.rmsecv ? [{ name: "RMSECV", values: metrics.rmsecv.slice() }, { name: "R² (CV)", values: metrics.r2cv.slice() }] : [])] }] : []),
      ],
      info: { numSteps: B - 1, numBoxes: B, orientation, hasModel, metrics },
    };
  }

  // ----------------------------------------------- results of the later families

  /** The rows of a matrix among the results: a list of lists, or { X, rows, cols } flat by row. */
  const rowsOfMatrix = (given) => (Array.isArray(given) ? given.map((row) => Float64Array.from(row)) : Array.from({ length: given.rows }, (_, i) => Float64Array.from(given.X.subarray(i * given.cols, (i + 1) * given.cols))));
  /** What a model is in the results of explain.js: "PLS"; nothing for a function. */
  const explainedModel = ({ provenance }) => (typeof provenance?.modelClass === "string" && !/function/i.test(provenance.modelClass) ? [MODEL_NAMES[provenance.modelClass] ?? provenance.modelClass] : []);
  /** The response that such a result is of, { responseName, responseUnit }. A function does not say; it is then that of the dataset, where this has one alone. */
  function explainedResponse({ provenance, ...result }, dataset) {
    const [responseName, responseUnit] = [result.responseName ?? "", result.responseUnit ?? ""]; // (null of a function and of a class)
    if (provenance?.outputKind === "class-score" && !responseName) return { responseName: `score of ${provenance.classLabel}`, responseUnit };
    if (responseName || responseUnit || !dataset || dataset.responseNames.length !== 1 || (provenance?.outputKind ?? "response") !== "response") return { responseName, responseUnit };
    return { responseName: dataset.responseName ?? "", responseUnit: dataset.responseUnit ?? "" };
  }
  /** Groups of variables that have a bar each; of more an area, where each is one variable. */
  const GROUPS = { bars: 150, listed: 40 };

  /** What permutationImportance() or permutationShapley() gave, in one form (PATworks' readExplanation). */
  function explanationOf(name, result, dataset) {
    const id = "patworks:plot:ExplanationResult";
    awaited(name, result, "result", id);
    const groups = result?.groups ?? result?.variableGroups;
    const names = result?.groupNames ?? result?.variableGroupNames;
    const ofImportance = isList(result?.meanImportance);
    if (!isObject(result) || !Array.isArray(groups) || !groups.length || names?.length !== groups.length || !(ofImportance || (result.values && Number.isFinite(result.baseValue)))) throw refuse("INVALID_OPTION", `${name} takes the result of pw.permutationShapley() or pw.permutationImportance(); got ${gotten(result)}.`, id);
    const { responseName, responseUnit } = explainedResponse(result, dataset);
    const common = { groups: groups.map((columns) => Array.from(columns).sort((a, b) => a - b)), names: names.map(String), response: responseName, unit: responseUnit, about: explainedModel(result) };
    if (ofImportance) {
      const metric = String(result.metric ?? result.scoring);
      const repeats = result.permutedScores?.[0]?.length;
      return { ...common, ofImportance, values: Float64Array.from(result.meanImportance), spread: Float64Array.from(result.standardDeviation), metric: metric.length <= 5 ? metric.toUpperCase() : metric, inUnits: ["rmse", "mae", "rmsep", "sep", "bias"].includes(metric.toLowerCase()), baseline: result.baselineScore, said: repeats ? [counted(repeats, "repeat")] : [] };
    }
    const rows = rowsOfMatrix(result.values);
    return { ...common, ofImportance, rows, spreads: result.standardDeviation && rowsOfMatrix(result.standardDeviation), ids: result.ids ?? rows.map((_, i) => String(i + 1)), base: result.baseValue, prediction: result.prediction, said: [counted(result.numPermutations, "permutation"), counted(result.backgroundCount, "background sample")] };
  }

  /**
   * shapley(result, dataset, { view, sample, signed, layout, title, subtitle }):
   * which variables, or groups of them, drive the predictions of a model
   * (patworks.plot.shapley, explain.plotImportance), from the result of
   * pw.permutationShapley() or pw.permutationImportance(). `view: "summary"`:
   * of Shapley values the mean of the absolute values over the samples, with
   * `signed: true` also the mean with its sign; of the importance how much the
   * score worsens, ± 1 standard deviation of the repeats. `view: "sample"`: the
   * parts of the prediction of one `sample`, its name or its number, counted
   * from 1. `layout: "axis"` draws each group where it lies, "bars" one under
   * the other, the largest on top; "auto": "axis" for more than 30 variables.
   * The dataset, one with the same variables, gives the axis its name.
   */
  function shapley(result, data, given) {
    const name = "plots.shapley()";
    const [rowsGiven, options] = dataFirst(data, given);
    onlyOptions(name, options, ["view", "sample", "signed", "layout", "title", "subtitle"]);
    const { view = "summary", sample, signed = false, layout: asked = "auto" } = options;
    if (!["summary", "sample"].includes(view)) throw refuse("INVALID_OPTION", `view of ${name} must be "summary" or "sample"; got ${shown(view)}.`);
    if (typeof signed !== "boolean") throw refuse("INVALID_OPTION", `signed of ${name} must be true or false; got ${shown(signed)}.`);
    if (!["auto", "axis", "bars"].includes(asked)) throw refuse("INVALID_OPTION", `layout of ${name} must be "auto", "axis" or "bars"; got ${shown(asked)}.`);
    const dataset = optionalData(name, rowsGiven);
    const found = explanationOf(name, result, dataset);
    const { groups, ofImportance, unit } = found;
    const ofSample = view === "sample";
    if (ofSample && ofImportance) throw refuse("INVALID_OPTION", `The permutation importance is one number for all samples; view: "sample" of ${name} needs the result of pw.permutationShapley().`, "patworks:plot:View");
    if (sample !== undefined && !ofSample) throw refuse("INVALID_OPTION", `sample of ${name} is for one sample: say so with view: "sample".`, "patworks:plot:Sample");
    if (signed && (ofSample || ofImportance)) throw refuse("INVALID_OPTION", `signed of ${name} is for the summary of Shapley values; ${ofSample ? "those of one sample" : "the importance"} ${ofSample ? "have" : "has"} a sign already.`);

    // The variables: those of the result, by their names in the dataset.
    const p = groups.reduce((most, columns) => Math.max(most, columns.at(-1)), 0) + 1;
    const own = isList(result.axis) && result.axis.length >= p ? result.axis : null;
    if (!own && dataset && dataset.cols < p) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} has ${counted(dataset.cols, "variable")}, and the result uses ${p}.`, "patworks:plot:Data");
    const variables = variablesOfResult(name, { axis: own ?? dataset?.axis ?? Float64Array.from({ length: p }, (_, j) => j + 1), label: own ? axisLabel(result) : "Variable" }, dataset);
    const single = groups.every((columns) => columns.length === 1);
    // (A group without a name of its own is "group_12" in the result: here it is called by its variable, or by where its neighbours begin and end.)
    const unnamed = found.names.every((one, k) => one === `group_${k + 1}`) && (own || dataset || single);
    const names = found.names.map((one, k) => (!unnamed ? one : groups[k].length === 1 ? variables.names[groups[k][0]] : groups[k].at(-1) - groups[k][0] === groups[k].length - 1 ? `${variables.names[groups[k][0]]} – ${variables.names[groups[k].at(-1)]}` : one));

    const inUnit = unit ? ` (${unit})` : "";
    const g = groups.length;
    let [values, spread, signedMean, at] = [found.values, found.spread, null, -1];
    if (ofSample) {
      at = sampleOf(name, { ids: found.ids, rows: found.rows.length }, sample ?? 1, "sample");
      [values, spread] = [found.rows[at], found.spreads?.[at]];
    } else if (!ofImportance) {
      const over = (of) => Float64Array.from({ length: g }, (_, k) => found.rows.reduce((total, row) => total + of(row[k]), 0) / found.rows.length);
      [values, signedMean] = [over(Math.abs), over((v) => v)];
      spread = Float64Array.from({ length: g }, (_, k) => deviation(found.rows.map((row) => Math.abs(row[k]))));
    }
    const what = ofImportance ? `Δ ${found.metric} when permuted` : ofSample ? "Shapley value" : "Mean |Shapley value|";
    const label = what + (!ofImportance || found.inUnits ? inUnit : "");
    const heading = headings(name, options, { title: ofImportance ? "Permutation importance" : ofSample ? `Shapley values of sample ${found.ids[at]}` : "Mean absolute Shapley values" });
    const layout = asked === "auto" ? (variables.count > 30 ? "axis" : "bars") : asked;
    const signs = ofSample ? ["Raises the prediction", "Lowers the prediction"] : ofImportance ? ["Score worsens when permuted", "Score improves when permuted"] : ["Mean |value|"];
    const colourOf = (v) => (v < 0 ? 2 : 1);
    const order = Array.from(values.keys()).sort((a, b) => Math.abs(values[b]) - Math.abs(values[a]) || a - b);
    const ends = groups.map((columns) => (rangeOf(columns.map((j) => variables.at[j])) ?? [NaN, NaN]));
    const spans = ofImportance ? [values.map((v, k) => v - spread[k]), values.map((v, k) => v + spread[k])] : null; // (what is drawn: of the others the table has it)
    const [low, high] = rangeOf(values, ...(spans ?? []), ...(signed ? [signedMean] : []), [0]);
    const room = 0.05 * (high - low);
    const domain = low === high ? [0, 1] : [low < 0 ? low - room : 0, high > 0 ? high + room : 0];
    const notes = [];
    let panel;
    let inBars = true;
    if (layout === "bars") {
      const drawn = order.slice(0, GROUPS.listed);
      if (drawn.length < g) notes.push(`The ${drawn.length} largest of ${counted(g, "group")} are drawn; the table has all.`);
      const pick = (list) => Float64Array.from(drawn, (k) => list[k]);
      const places = drawn.map((_, k) => k + 1);
      const more = { names: drawn.map((k) => names[k]), rows: drawn };
      panel = {
        height: Math.max(150, 70 + 24 * drawn.length),
        x: { label, domain },
        y: { label: "", domain: [drawn.length + 0.6, 0.4], categories: more.names.slice() },
        marks: [
          { mark: "rule", axis: "x", at: 0 },
          { mark: "bars", at: places, to: pick(values), direction: "h", thick: 0.7, colour: drawn.map((k) => colourOf(values[k])), ...more },
          ...(spans ? [{ mark: "errors", x: pick(values), y: places.slice(), low: pick(spans[0]), high: pick(spans[1]), axis: "x", colour: "ink", quiet: true }] : []),
          ...(signed ? [{ mark: "points", x: pick(signedMean), y: places.slice(), colour: "ink", ...more }] : []),
        ],
      };
    } else {
      const { count, axis, at: place, numbered } = variables;
      const between = (j) => (place[j - 1] + place[j]) / 2;
      const [first, last] = numbered || count === 1 ? variables.wide : [place[0], place[count - 1]];
      const edge = (j) => (j === 0 ? first : j === count ? last : between(j));
      const centres = groups.map((columns) => sum(columns.map((j) => place[j])) / columns.length);
      const across = Array.from(centres.keys()).sort((a, b) => centres[a] - centres[b]);
      inBars = !ofImportance || !single || g <= GROUPS.bars; // (Shapley values are of 32 groups at most)
      const marks = [];
      if (inBars) {
        // A bar for each run of neighbours in a group.
        const runs = [];
        groups.forEach((columns, k) => columns.forEach((j, i) => (i && columns[i - 1] === j - 1 ? (runs.at(-1).to = j + 1) : runs.push({ k, from: j, to: j + 1 }))));
        marks.push({ mark: "bars", at: runs.map(({ from, to }) => (edge(from) + edge(to)) / 2), to: runs.map(({ k }) => values[k]), thick: runs.map(({ from, to }) => Math.abs(edge(to) - edge(from))), touching: true, colour: runs.map(({ k }) => colourOf(values[k])), names: runs.map(({ k }) => names[k]), rows: runs.map(({ k }) => k) });
        if (spans) marks.push({ mark: "errors", x: centres, y: values.slice(), low: spans[0], high: spans[1], colour: "ink", quiet: true });
      } else {
        // One value for each variable, NaN where a variable is in no group.
        const every = (list) => { const all = new Float64Array(count).fill(NaN); groups.forEach(([j], k) => { all[j] = list[k]; }); return all; };
        marks.push({ mark: "band", x: place, low: every(spans[0]), high: every(spans[1]), colour: "muted" });
        marks.push({ mark: "lines", x: place.slice(), y: every(values), count: 1, colour: 1, names: [what] });
      }
      marks.push({ mark: "rule", axis: "y", at: 0 });
      if (signed) {
        const line = { x: across.map((k) => centres[k]), y: across.map((k) => signedMean[k]), colour: "ink" };
        marks.push({ mark: "lines", ...line, count: 1, names: ["Signed mean"], quiet: true });
        marks.push({ mark: "points", ...line, x: line.x.slice(), y: line.y.slice(), names: across.map((k) => names[k]), rows: across });
      }
      panel = { x: { ...axis, domain: [first, last] }, y: { label, domain }, marks };
      if (isNumbered(variables)) notes.push(NUMBERED);
    }
    if (spread && !spans) notes.push(ofSample ? "The table also has the standard deviation over the orders in which the groups were added." : found.rows.length > 1 ? "The table also has the standard deviation between the samples." : "");
    const seen = [1, 2].filter((colour) => values.some((v) => colourOf(v) === colour));
    const total = ofSample ? sum(values) : NaN;
    const prediction = ofSample ? found.prediction[at] : NaN;
    const said = (v) => numberText(v, unit);
    const top = order.slice(0, 3).map((k) => `${names[k]} (${numberText(values[k])})`);
    return {
      figure: FORM,
      kind: "shapley",
      title: heading.title,
      subtitle: heading.subtitle ?? [...(found.response ? [found.response] : []), ...found.about, ...found.said, ...(dataset ? [describeData(dataset)] : [])].join("  ·  "),
      panels: [panel],
      legend: signs.length > 1 ? (inBars ? seen.map((colour) => ({ label: signs[colour - 1], colour, shape: "square" })) : [{ label: "Above 0: score worsens when permuted", colour: 1, shape: "line" }]).concat(spans ? [{ label: "± 1 SD of the repeats", colour: inBars ? "ink" : "muted", shape: inBars ? "line" : "band" }] : []) : signed ? [{ label: signs[0], colour: 1, shape: "square" }, { label: "Signed mean", colour: "ink", shape: layout === "bars" ? "circle" : "line" }] : [],
      card: ofImportance ? [`Baseline ${found.metric} ${numberText(found.baseline, found.inUnits ? unit : "")}`] : ofSample ? [`Base ${numberText(found.base)} + Σ ${numberText(total)} = ${said(found.base + total)}`, `Prediction ${said(prediction)}`] : [`Base value ${said(found.base)}  ·  ${counted(found.rows.length, "explained sample")}`],
      ...(notes.filter(Boolean).length && { note: notes.filter(Boolean).join(" ") }),
      says: `${what} of ${counted(g, single ? "variable" : "group")}${ofSample ? ` for sample ${found.ids[at]}` : ""}${found.response ? `, ${found.response}` : ""}; ${g > 1 ? "the largest are" : "it is"} ${someOf(top)}.`,
      tables: [{ name: ofImportance ? "Importance" : "Shapley values", columns: [
        { name: single ? "Variable" : "Group", values: names },
        { name: "From", values: ends.map(([from]) => from), quiet: single },
        { name: "To", values: ends.map(([, to]) => to), quiet: single },
        { name: "First column", values: groups.map((columns) => columns[0]), quiet: true },
        { name: "Last column", values: groups.map((columns) => columns.at(-1)), quiet: true },
        { name: what, values },
        ...(signedMean ? [{ name: "Signed mean", values: signedMean }] : []),
        ...(spread ? [{ name: "SD", values: Float64Array.from(spread) }] : []),
      ] }],
      info: { kind: ofImportance ? "importance" : "shapley", view, layout, ...(ofImportance ? { baselineScore: found.baseline, metric: String(result.metric ?? result.scoring) } : { baseValue: found.base, numExplained: found.rows.length }), ...(ofSample && { sample: found.ids[at], row: at + 1, prediction, sum: total, accountingError: found.base + total - prediction }) },
    };
  }

  /**
   * effects(results, dataset, { ice, maxICE, centered, rug, title, subtitle }):
   * how the prediction changes with one variable (patworks.plot.effects): a
   * result of pw.partialDependence() (PDP) or pw.accumulatedLocalEffects()
   * (ALE), or a list of them for at most two variables. Behind a PDP lies a
   * line for each sample (`ice`), of more than `maxICE` (200) so many, evenly
   * spread. An ALE lies around zero, so beside one the PDP is moved to a mean
   * of zero, with its lines; `centered` does that with a PDP alone, or not at
   * all. The dataset, that of the results, gives short strokes along the
   * bottom where its samples have a value (`rug`).
   */
  function effects(results, data, given) {
    const name = "plots.effects()";
    const [rowsGiven, options] = dataFirst(data, given);
    onlyOptions(name, options, ["ice", "maxICE", "centered", "rug", "title", "subtitle"]);
    const { ice = true, maxICE = LINES.usual, centered: asked = null, rug = true } = options;
    for (const [option, value] of [["ice", ice], ["rug", rug]]) if (typeof value !== "boolean") throw refuse("INVALID_OPTION", `${option} of ${name} must be true or false; got ${shown(value)}.`);
    if (![true, false, null].includes(asked)) throw refuse("INVALID_OPTION", `centered of ${name} must be true or false, or null: only beside an ALE; got ${shown(asked)}.`);
    if (!Number.isInteger(maxICE) || maxICE < 0 || maxICE > LINES.most) throw refuse("INVALID_OPTION", `maxICE of ${name} must be a whole number from 0 to ${LINES.most}; got ${shown(maxICE)}.`);
    const id = "patworks:plot:EffectsResult";
    const list = Array.isArray(results) ? results : [results];
    for (const one of list) awaited(name, one, "result", id);
    const kinds = list.map((one) => (isList(one?.grid) && isList(one.partialDependence) && one.ice ? "PDP" : isList(one?.binCenters) && isList(one.effects) ? "ALE" : ""));
    if (!list.length || kinds.includes("")) throw refuse("INVALID_OPTION", `${name} takes a result of pw.partialDependence() or pw.accumulatedLocalEffects(), or a list of them; got ${list.length ? gotten(list[kinds.indexOf("")]) : "an empty list"}.`, id);
    const features = [...new Set(list.map(({ feature }) => feature))];
    if (features.length > 2) throw refuse("INVALID_OPTION", `${name} draws the effects of at most two variables, and was given those of ${features.length}: make a figure of each.`, "patworks:plot:Features");
    const dataset = optionalData(name, rowsGiven);
    const outputs = list.map((one) => explainedResponse(one, dataset));
    const responses = [...new Set(outputs.map((one) => one.responseName))];
    if (responses.length > 1) throw refuse("SEVERAL_RESPONSES", `The results given to ${name} are of different responses (${responses.map((one) => one || "one without a name").join(", ")}), which have no common axis: make a figure of each.`, id);
    const centered = asked ?? kinds.includes("ALE");
    const { responseName, responseUnit } = outputs.find((one) => one.responseUnit) ?? outputs[0];
    const heading = headings(name, options, { title: kinds.every((kind) => kind === "PDP") ? "Partial dependence" : kinds.every((kind) => kind === "ALE") ? "Accumulated local effects" : "Partial dependence and accumulated local effects" });
    for (const { feature, axisValue } of list) {
      if (!dataset) break;
      if (dataset.cols <= feature) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} has ${counted(dataset.cols, "variable")}, and the effect is of column ${feature}, counted from 0.`, "patworks:plot:Data");
      if (Number.isFinite(axisValue) && dataset.axis[feature] !== axisValue) throw refuse("AXIS_MISMATCH", `The dataset given to ${name} is not on the axis of the results: its column ${feature} stands at ${dataset.axis[feature]}, not at ${axisValue}.`, "patworks:plot:Data");
    }
    const measures = dataset?.source?.featureNames ?? dataset?.source?.import?.featureNames;
    /** What a variable is called: by the name of its column, or by its place on the axis. */
    const called = (feature) => {
      if (Array.isArray(measures) && measures.length === dataset.cols) return String(measures[feature]);
      const { axisValue, axisName, axisUnit } = list.find((one) => one.feature === feature);
      return Number.isFinite(axisValue) ? `${(axisName || "variable").replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())} ${rounded(axisValue, 6)}${axisUnit ? ` ${axisUnit}` : ""}` : `column ${feature}`;
    };

    const several = features.length > 1 || list.length > 2;
    // Two of one kind and variable are told apart by their models, or by a number.
    const models = list.map((one) => explainedModel(one).join());
    const kindsOf = list.map((one, k) => (several ? `${kinds[k]} · ${called(one.feature)}` : kinds[k]));
    const curveNames = apart(kindsOf.map((label, k) => (models[k] && kindsOf.some((other, j) => other === label && models[j] !== models[k]) ? `${label} · ${models[k]}` : label)));
    const curves = list.map((one, k) => {
      const pdp = kinds[k] === "PDP";
      const x = Float64Array.from(pdp ? one.grid : one.binCenters);
      const own = Float64Array.from(pdp ? one.partialDependence : one.effects);
      const shift = pdp && centered ? sum(own) / own.length : 0;
      const y = own.map((v) => v - shift);
      const [low, high] = rangeOf(y) ?? [NaN, NaN];
      const rows = pdp && ice ? rowsOfMatrix(one.ice) : [];
      const drawn = someOfMany(rows.length, maxICE);
      const label = curveNames[k];
      return { one, kind: kinds[k], x, y, shift, label, range: high - low, rows, drawn: maxICE ? drawn : [], count: rows.length };
    });
    const marks = [];
    const tables = [];
    const withLines = curves.filter(({ drawn }) => drawn.length);
    curves.forEach(({ one, x, shift, rows, drawn, label }) => {
      if (!drawn.length) return;
      const m = x.length;
      const all = new Float64Array(rows.length * m);
      rows.forEach((row, i) => row.forEach((v, j) => { all[i * m + j] = v - shift; }));
      const ids = one.ids ?? rows.map((_, i) => String(i + 1));
      marks.push({ mark: "lines", x, y: drawn.length === rows.length ? all : joined(...drawn.map((i) => all.slice(i * m, (i + 1) * m))), count: drawn.length, thin: true, colour: "missing", names: drawn.map((i) => ids[i]), rows: drawn.slice(), table: 1 + tables.length });
      tables.push({ name: withLines.length > 1 ? `Samples, ${label}` : "Samples", columns: [{ name: "Sample", values: ids.slice() }], matrix: { columns: x, values: all } });
    });
    if (centered || kinds.includes("ALE")) marks.push({ mark: "rule", axis: "y", at: 0 });
    let from = 0;
    curves.forEach(({ x, y, kind, label }, k) => {
      const rows = Array.from(x, (_, j) => from + j);
      from += x.length;
      marks.push({ mark: "lines", x: x.slice(), y: y.slice(), count: 1, colour: k + 1, strong: withLines.length > 0, names: [label], quiet: true });
      marks.push({ mark: "points", x: x.slice(), y: y.slice(), colour: k + 1, shape: kind === "PDP" ? "circle" : "square", names: rows.map(() => label), rows });
    });

    const reach = rangeOf(...marks.filter(({ mark }) => mark === "lines").map(({ y }) => y), centered || kinds.includes("ALE") ? [0] : []);
    let domain = roomy(reach);
    let across = rangeOf(...curves.map(({ x }) => x));
    const values = rug && dataset ? features.map((feature) => [...new Set(Array.from({ length: dataset.rows }, (_, i) => dataset.X[i * dataset.cols + feature]).filter(Number.isFinite))].sort((a, b) => a - b)) : [];
    values.forEach((places, k) => {
      if (!places.length) return;
      const size = 0.045 * (domain[1] - domain[0]);
      if (k === 0) domain = [domain[0] - size, domain[1]];
      const colour = features.length > 1 ? list.findIndex(({ feature }) => feature === features[k]) + 1 : "ink";
      marks.push({ mark: "lines", x: Float64Array.from({ length: 3 * places.length }, (_, i) => places[Math.floor(i / 3)]), y: Float64Array.from({ length: 3 * places.length }, (_, i) => [domain[0], domain[0] + size, NaN][i % 3]), count: 1, colour, thin: true, quiet: true });
      across = rangeOf(across, places);
    });
    const gaps = curves.filter(({ kind, y }) => kind === "ALE" && y.some((v) => !Number.isFinite(v))).length > 0;
    const missed = withLines.filter(({ drawn, count }) => drawn.length < count);
    const notes = [
      ...(missed.length ? [`The lines of ${missed[0].drawn.length} of ${missed[0].count} samples are drawn, evenly spread; the table has all.`] : []),
      ...(gaps ? ["Where no sample has a value of the variable the ALE has a gap: nothing is known there."] : []),
      ...(list.some(({ constantFeature }) => constantFeature) ? ["The variable has one value in all samples, so it shows no effect."] : []),
    ];
    const label = features.length > 1 ? "Value of the variable" : `Value at ${called(features[0])}`;
    const what = responseName ? `predicted ${responseName}` : "prediction";
    const moved = centered || kinds.every((kind) => kind === "ALE"); // (around zero, so that the axis no longer says the prediction)
    const first = curves.find(({ kind }) => kind === "PDP") ?? curves[0];
    const samples = first.one.referenceCount ?? sum(first.one.binCounts ?? []);
    const flat = (of) => curves.flatMap(of);
    return {
      figure: FORM,
      kind: "effects",
      title: heading.title,
      subtitle: heading.subtitle ?? [...(moved && responseName ? [`on ${what}`] : []), ...[...new Set(models)].filter(Boolean), counted(samples, "sample"), ...(several ? [] : [called(features[0])]), "interventional, not causal"].join("  ·  "),
      panels: [{
        height: 340,
        x: { label, domain: roomy(across, 0.02) },
        y: { label: withUnit(moved ? "Centred effect" : capital(what), responseUnit), domain },
        marks,
      }],
      legend: [
        ...(list.length > 1 || withLines.length ? curves.map(({ kind, label: one }, k) => ({ label: one, colour: k + 1, shape: kind === "PDP" ? "circle" : "square" })) : []),
        ...(withLines.length ? [{ label: "Each sample (ICE)", colour: "missing", shape: "line" }] : []),
        ...(values.some((places) => places.length) ? [{ label: "Values in the data", colour: "ink", shape: "line" }] : []),
      ],
      card: curves.slice(0, 4).map((curve) => `${curve.label} range ${numberText(curve.range, responseUnit)}`),
      ...(notes.length && { note: notes.join(" ") }),
      says: `How the ${what} changes with the value at ${features.map(called).join(" and at ")}: ${curves.map((curve) => `the ${curve.label} spans ${numberText(curve.range, responseUnit)}`).join("; ")}.`,
      tables: [{ name: "Effects", columns: [
        { name: "Curve", values: flat(({ x, label: one }) => Array(x.length).fill(one)), quiet: true },
        { name: "Column", values: flat(({ x, one }) => Array(x.length).fill(one.feature)), quiet: true },
        { name: "Value", values: joined(...curves.map(({ x }) => x)) },
        { name: "Effect", values: joined(...curves.map(({ y }) => y)) },
      ] }, ...tables],
      info: { features, kinds, centered, ranges: curves.map(({ range }) => range), numICE: curves.reduce((total, { drawn }) => total + drawn.length, 0), hasGaps: gaps },
    };
  }

  /** Samples among which embedding() looks for the nearest: every pair is measured. */
  const PAIRED = 20000;

  /**
   * The share of the `count` nearest points of each point (Euclidean, not
   * itself; of equally near ones the first) that have its group, NaN for a
   * point without a group, which is no neighbour either: { shares, count }.
   */
  function neighbourPurity(x, y, groups, count) {
    const there = groups.flatMap((group, i) => (group === null ? [] : [i]));
    const k = Math.min(count, there.length - 1);
    const shares = new Float64Array(groups.length).fill(NaN);
    if (k < 1) return { shares, count: NaN };
    const [far, who] = [new Float64Array(k), new Int32Array(k)];
    for (const i of there) {
      far.fill(Infinity);
      for (const j of there) {
        if (j === i) continue;
        const d = (x[j] - x[i]) ** 2 + (y[j] - y[i]) ** 2;
        if (!(d < far[k - 1])) continue;
        let at = k - 1;
        for (; at > 0 && far[at - 1] > d; at--) (far[at] = far[at - 1]), (who[at] = who[at - 1]);
        far[at] = d;
        who[at] = j;
      }
      let alike = 0;
      for (const j of who) alike += groups[j] === groups[i];
      shares[i] = alike / k;
    }
    return { shares, count: k };
  }

  /**
   * embedding(map, dataset, { components, colorBy, neighbors, showReference,
   * title, subtitle }): the samples on a map of pw.tsne() or pw.umap()
   * (patworks.plot.embedding). `map`: the fitted map, pw.fitSteps() of steps
   * that end with umap(), or coordinates (what transform() of a map gives, or
   * { X, rows, cols }). Without a dataset, the samples it was made from. A
   * dataset is placed on it: the samples of the map where they are, others only
   * by umap(). `showReference: true` draws the samples of the map in grey
   * behind new ones. Coloured by groups, it says how many of the `neighbors`
   * (5) nearest on the map are of the same group, and how many would be by
   * chance.
   */
  async function embedding(map, data, given) {
    const name = "plots.embedding()";
    const [rowsGiven, options] = dataFirst(data, given);
    onlyOptions(name, options, ["components", "colorBy", "neighbors", "showReference", "title", "subtitle"]);
    const { components, colorBy, neighbors = 5, showReference = false } = options;
    if (!Number.isInteger(neighbors) || neighbors < 1) throw refuse("INVALID_OPTION", `neighbors of ${name} is a whole number from 1; got ${shown(neighbors)}.`);
    if (typeof showReference !== "boolean") throw refuse("INVALID_OPTION", `showReference of ${name} must be true or false; got ${shown(showReference)}.`);
    const id = "patworks:plot:EmbeddingModel";
    awaited(name, map, "map", id);
    const takes = `${name} takes a fitted map (await pw.umap().fit(data), await pw.tsne(data)), pw.fitSteps() of steps that end with umap(), or coordinates`;
    if (typeof map?.fit === "function" || typeof map?.op === "string") throw refuse("NOT_FITTED", `${takes}; this one is not fitted.`, id);
    const dataset = optionalData(name, rowsGiven);
    const last = isList(map?.steps) ? map.steps.at(-1) : null;
    const plain = isObject(map) && !last ? (isList(map.scores) && map.columns > 0 ? { X: map.scores, cols: map.columns, ids: map.ids } : isList(map.X) && map.cols > 0 && !(map instanceof Dataset) ? { X: map.X, cols: map.cols, ids: map.ids ?? map.labels } : null) : Array.isArray(map) && map.length && map.every((row) => isList(row) && row.length === map[0].length) ? { X: Float64Array.from({ length: map.length * map[0].length }, (_, i) => map[Math.floor(i / map[0].length)][i % map[0].length]), cols: map[0].length } : null;
    if (!plain && !["UMAP", "TSNE"].includes(last?.op)) throw refuse("UNSUPPORTED_MODEL", `${takes}; got ${last ? `what ends with ${last.op}` : gotten(map)}.`, id);

    let [coordinates, cols, ids, trained] = [null, 0, null, false];
    let reference = null;
    let numNew = 0; // (samples that are not those of the map)
    const notes = [];
    if (plain) {
      if (plain.cols < 2 || !plain.X.length || plain.X.length % plain.cols || !Array.prototype.every.call(plain.X, Number.isFinite)) throw refuse("INVALID_OPTION", `Coordinates of ${name} are a row for each sample with at least two finite numbers.`, "patworks:plot:Embedding");
      if (showReference) throw refuse("INVALID_OPTION", `showReference of ${name} needs the fitted map; coordinates alone do not say what it was made from.`, "patworks:plot:Reference");
      [coordinates, cols] = [plain.X, plain.cols];
      const rows = coordinates.length / cols;
      if (dataset && dataset.rows !== rows) throw refuse("SHAPE_MISMATCH", `The dataset given to ${name} has ${counted(dataset.rows, "sample")}, and the map ${rows}.`, "patworks:plot:Data");
      const other = dataset && plain.ids ? dataset.ids.findIndex((one, i) => one !== plain.ids[i]) : -1;
      if (other >= 0) throw refuse("SHAPE_MISMATCH", `The dataset given to ${name} is not that of the coordinates: sample ${other + 1} is ${dataset.ids[other]}, and ${plain.ids[other]} on the map.`, "patworks:plot:Data");
      ids = dataset?.ids ?? plain.ids ?? Array.from({ length: rows }, (_, i) => String(i + 1));
    } else {
      cols = last.numComponents;
      const own = map.embedding ?? map.stepDetails?.at(-1)?.embedding;
      if (!own) throw refuse("STALE_HANDLE", `The map given to ${name} was disposed.`, id);
      const known = Float64Array.from(own);
      if (dataset) {
        let found;
        try {
          found = await map.transform(dataset);
        } catch (error) {
          if (!/TransductiveEmbedding/.test(error?.message)) throw error;
          throw refuse("UNSUPPORTED_MODEL", "t-SNE has no place for new samples: give the data it was made from, or none. umap() places new ones.", "patworks:plot:Transductive");
        }
        coordinates = found.scores ?? found.X;
        ids = dataset.ids;
        // (The engine gives the samples of the map their own places, to the last bit.)
        trained = coordinates.length === known.length && coordinates.every((v, i) => v === known[i]);
        if (!trained && showReference) reference = known;
        const before = new Map(map.trainIds.map((one, i) => [one, i]));
        numNew = trained ? 0 : ids.reduce((count, one, i) => count + (!before.has(one) || Array.from({ length: cols }, (_, c) => coordinates[i * cols + c] === known[before.get(one) * cols + c]).includes(false)), 0);
      } else [coordinates, ids, trained] = [known, map.trainIds, true];
      notes.push(...(map.warnings ?? []));
    }
    const pair = pairOf(name, components, cols);
    const rows = ids.length;
    const all = ids.map((_, i) => i);
    const place = (from, c) => Float64Array.from({ length: from.length / cols }, (_, i) => from[i * cols + c - 1]);
    const [x, y] = pair.map((c) => place(coordinates, c));
    const method = plain ? "Embedding" : last.op === "UMAP" ? "UMAP" : "t-SNE";
    if (!dataset && typeof colorBy === "string") throw refuse("INVALID_OPTION", `colorBy: ${shown(colorBy)} of ${name} is a column of the samples: give them as the second argument, embedding(map, cal, { colorBy }).`, "patworks:plot:ColorBy");
    const colour = colouring(name, dataset ?? { rows }, colorBy);
    const styles = stylesOf(colour.groups);
    const heading = headings(name, options, { title: `${method} map` });

    // Of how many groups the neighbours are; a sample without one counts nowhere.
    let [purity, chance, near] = [NaN, NaN, null];
    if (colour.groups.filter((group) => group !== MISSING).length > 1) {
      const labelled = colour.values.map((group, i) => (colour.missing[i] ? null : group));
      const sizes = colour.groups.map((group) => labelled.reduce((total, one) => total + (one === group), 0));
      const m = sum(sizes);
      if (m > PAIRED) notes.push(`How many neighbours are of the same group is counted for up to ${PAIRED} samples.`);
      else {
        near = neighbourPurity(x, y, labelled, neighbors);
        purity = sum(near.shares.filter(Number.isFinite)) / m;
        chance = sum(sizes.map((size) => size * (size - 1))) / (m * (m - 1));
      }
    }
    const rowsOf = colour.kind === "categorical" ? colour.groups.map((group) => all.filter((i) => colour.values[i] === group)) : [all];
    const chosen = spread(rowsOf, POINTS.most - (reference ? Math.min(reference.length / cols, POINTS.most / 2) : 0));
    const pick = (list) => Float64Array.from(chosen, (i) => list[i]);
    const { fields, scale, legend } = pointColours(colour, styles, chosen);
    const marks = [];
    let behind = null;
    if (reference) {
      const some = someOfMany(reference.length / cols, POINTS.most / 2);
      behind = pair.map((c) => place(reference, c));
      marks.push({ mark: "points", x: Float64Array.from(some, (i) => behind[0][i]), y: Float64Array.from(some, (i) => behind[1][i]), colour: "muted", thin: true, names: some.map((i) => map.trainIds[i]), rows: some, table: 1 });
      legend.unshift({ label: "Samples of the map", colour: "muted", shape: "circle" });
      if (colour.kind === "none") legend.push({ label: numNew === rows ? "New samples" : "Samples given", colour: 1, shape: "circle" });
    }
    marks.push({ mark: "points", x: pick(x), y: pick(y), names: chosen.map((i) => ids[i]), rows: chosen, ...fields });
    if (chosen.length < rows) notes.push(`${chosen.length} of ${rows} samples are drawn, evenly spread; the table has all.`);
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    const labels = pair.map((c) => `${method} ${c}`);
    const settings = plain ? {} : last.op === "UMAP" ? { numNeighbors: last.numNeighbors, minDist: last.minDist } : { perplexity: last.perplexity, klDivergence: map.klDivergence };
    const about = plain ? [] : last.op === "UMAP" ? [`${last.numNeighbors} neighbours`, `min dist ${numberText(last.minDist)}`] : [`perplexity ${numberText(last.perplexity)}`, ...(Number.isFinite(map.klDivergence) ? [`KL ${numberText(map.klDivergence)}`] : [])];
    const before = plain ? [] : map.steps.slice(0, -1).map(stepText);
    const word = (colour.label || "group").toLowerCase();
    const alike = near ? `${near.count} nearest on the map: ${numberText(100 * purity)} % of the same ${word}, ${numberText(100 * chance)} % by chance` : "";
    return {
      figure: FORM,
      kind: "embedding",
      title: heading.title,
      subtitle: heading.subtitle ?? [method, ...about, ...(before.length ? [before.join(" + ")] : []), dataset ? `${plain || trained ? "" : numNew === rows ? "new samples: " : `${numNew} new and ${rows - numNew} of the map: `}${describeData(dataset)}` : `${plain ? "" : "the samples of the map, "}n = ${rows}`].join("  ·  "),
      panels: [{
        height: 420,
        x: { label: labels[0], domain: roomy(rangeOf(x, behind?.[0] ?? [])) },
        y: { label: labels[1], domain: roomy(rangeOf(y, behind?.[1] ?? [])) },
        ...(scale && { scale }),
        marks,
      }],
      legend,
      ...(near && { card: [alike] }),
      ...(notes.length && { note: notes.join(" ") }),
      says: `A map of ${counted(rows, "sample")}${reference ? ` among the ${reference.length / cols} it was made from` : ""}${colouredBy(colour)}, where neighbours have similar spectra${near ? `. Of the ${alike}` : ""}.`,
      tables: [{ name: "Map", columns: [{ name: "Sample", values: ids.slice() }, { name: labels[0], values: x }, { name: labels[1], values: y }, ...colourColumns(colour), ...(near ? [{ name: "Neighbours alike", values: near.shares }] : []), ...(chosen.length < rows ? [{ name: "Drawn", values: ((picked) => all.map((i) => picked.has(i)))(new Set(chosen)), quiet: true }] : [])] },
        ...(behind ? [{ name: "Samples of the map", columns: [{ name: "Sample", values: map.trainIds.slice() }, { name: labels[0], values: behind[0] }, { name: labels[1], values: behind[1] }] }] : [])],
      info: { method, components: pair, settings, isTraining: trained, numNew, numNeighbors: near ? near.count : NaN, purity, chancePurity: chance, colorKind: colour.kind },
    };
  }

  /**
   * multiwayLoadings(model, { mode, axis, axisLabel, components, title,
   * subtitle }): what each component of a parafac() or tucker() looks like
   * along one mode of the array, a line for each
   * (patworks.plot.multiwayLoadings): for fluorescence the emission or the
   * excitation spectrum. `mode`: counted from 1, the first that is not that of
   * the samples unless it says so; that of the samples shows their scores.
   * `axis`: where the entries of the mode stand, else their labels in the
   * array, else 1, 2, ...; `axisLabel` names it. `components`: all, at most
   * seven.
   */
  function multiwayLoadings(model, options = {}) {
    const name = "plots.multiwayLoadings()";
    onlyOptions(name, options, ["mode", "axis", "axisLabel", "components", "title", "subtitle"]);
    const { mode: asked, axis: given, axisLabel: called, components } = options;
    const id = "patworks:plot:MultiwayModel";
    awaited(name, model, "model", id);
    if (typeof model?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: await pw.parafac({ numComponents: 3 }).fit(array).`, id);
    if (!["PARAFAC", "Tucker"].includes(model?.model) || !Array.isArray(model.factors)) throw refuse("UNSUPPORTED_MODEL", `${name} takes a fitted pw.parafac() or pw.tucker(); got ${typeof model?.model === "string" ? model.model : gotten(model)}.`, id);
    if (called !== undefined && typeof called !== "string") throw refuse("INVALID_OPTION", `axisLabel of ${name} is text; got ${shown(called)}.`);
    const { factors, sampleMode, modeSizes } = model;
    const mode = asked ?? factors.findIndex((_, k) => k !== sampleMode - 1) + 1;
    if (!Number.isInteger(mode) || mode < 1 || mode > factors.length) throw refuse("INVALID_OPTION", `mode of ${name} is a whole number from 1 to ${factors.length}, as the array has ${factors.length} modes; got ${shown(mode)}.`, "patworks:plot:Mode");
    const { X, rows: m, cols: r, labels } = factors[mode - 1];
    const list = components === undefined || components === null ? Array.from({ length: r }, (_, c) => c + 1) : componentsOf(name, components, r, r);
    if (list.length > 7) throw refuse("INVALID_OPTION", `${name} draws at most seven lines, which is what can be told apart, and mode ${mode} has ${r} components: say which, as in { components: [1, 2, 3] }.`, "patworks:plot:Components");
    const ofSamples = mode === sampleMode;
    if (given !== undefined && given !== null && (!isList(given) || given.length !== m || !Array.prototype.every.call(given, Number.isFinite))) throw refuse("INVALID_OPTION", `axis of ${name} is a list with one number for each of the ${m} entries of mode ${mode}${isList(given) && given.length !== m ? `; got ${given.length}` : ""}.`, "patworks:plot:Axis");
    const heading = headings(name, options, { title: `${ofSamples ? "Scores" : "Loadings"} (mode ${mode})` });
    const texts = labels?.every((one) => typeof one === "string") ? labels : null;
    const numbers = given ?? (labels && !texts ? labels : null);
    const x = Float64Array.from(numbers ?? { length: m }, (v, k) => (numbers ? v : k + 1));
    const names = texts ?? Array.from(x, (v) => String(rounded(v, 6)));
    const inOrder = Array.from(x.keys()).sort((a, b) => x[a] - x[b]);
    const inTurn = rising(x) ? Array.from(x.keys()) : inOrder;
    const values = Float64Array.from({ length: list.length * m }, (_, i) => X[(i % m) * r + list[Math.floor(i / m)] - 1]);
    const y = Float64Array.from({ length: values.length }, (_, i) => values[Math.floor(i / m) * m + inTurn[i % m]]);
    const at = Float64Array.from(inTurn, (k) => x[k]);
    const listed = !numbers && texts && m <= 12; // (more names than that are cut to nothing under an axis)
    const label = called ?? (ofSamples ? "Sample" : `Mode ${mode}${numbers ? "" : ", number of the entry"}`);
    const domain = !numbers || ofSamples || m === 1 ? (rising(x) ? outerEnds(at) : roomy(rangeOf(at), 0.03)) : [at[0], at[m - 1]];
    const colours = list.every((c) => c <= 7) ? list.slice() : list.map((_, k) => k + 1);
    const lines = list.map((c) => `Component ${c}`);
    const tucker = model.model === "Tucker";
    const top = list.map((_, k) => highest(values.subarray(k * m, (k + 1) * m).map(Math.abs)));
    return {
      figure: FORM,
      kind: "multiwayLoadings",
      title: heading.title,
      subtitle: heading.subtitle ?? [model.model, tucker ? `ranks ${model.ranks.join(", ")}` : counted(model.numComponents, "component"), `${modeSizes.join(" × ")} array, samples in mode ${sampleMode}`].join("  ·  "),
      panels: [{
        x: { label, domain, ...(listed && { categories: names.slice() }), ...(!numbers && !listed && { whole: true, names: names.slice() }) },
        y: { label: `${ofSamples ? "Score" : "Loading"}${list.length > 1 ? "" : ` of component ${list[0]}`}`, domain: roomy(rangeOf(values, [0])) },
        marks: [
          { mark: "rule", axis: "y", at: 0 },
          { mark: "lines", x: at, y, count: list.length, colour: colours, names: lines, rows: list.map((_, k) => k), quiet: ofSamples },
          ...(ofSamples ? list.map((_, k) => ({ mark: "points", x: x.slice(), y: values.slice(k * m, (k + 1) * m), colour: colours[k], names: names.map((one) => `${one}, component ${list[k]}`) })) : []),
        ],
      }],
      legend: list.length > 1 ? lines.map((one, k) => ({ label: one, colour: colours[k], shape: "line" })) : [],
      ...(model.warnings?.length && { note: model.warnings.join(" ") }),
      says: `The ${ofSamples ? "scores of the samples" : "loadings"} of ${someOf(lines, 7)} along mode ${mode}, ${m} entries; largest ${someOf(list.map((c, k) => `at ${names[top[k]]} (${c})`), 7)}.`,
      tables: [{ name: ofSamples ? "Scores" : "Loadings", columns: [{ name: "Component", values: list.slice(), quiet: true }], matrix: { columns: names.slice(), values } }],
      info: { mode, modeSize: m, numComponents: r, components: list.slice(), sampleMode, modelType: model.model, axis: x.slice() },
    };
  }

  /** What a pixel can be called, and in which colour. */
  const CALLS = [["clutter", "zero"], ["possible", 3], ["detected", 1], ["no-call", 2], ["excluded", null]];

  /**
   * targetDetection(result, { target, title, subtitle }): what
   * pw.iterativeTargetDetection(), applyTargetDetection() or scoreTargetTiles()
   * found of one target (plotting.plotTargetDetection): its standardised
   * score, the decision, and the Q residual, of every pixel of an image (where
   * the result has an imageSize), or by the number of the spectrum. `target`:
   * its name, or its number, counted from 1. Pixels that were left out stay
   * open.
   */
  function targetDetection(result, options = {}) {
    const name = "plots.targetDetection()";
    onlyOptions(name, options, ["target", "title", "subtitle"]);
    const { target = 1 } = options;
    const id = "patworks:plotting:PlotResult";
    awaited(name, result, "result", id);
    const { scores, classifications, targetNames, qResiduals, qLimit, imageSize = null } = isObject(result) ? result : {};
    if (!isList(scores?.X) || !Array.isArray(classifications) || !Array.isArray(targetNames) || !isList(qResiduals) || typeof qLimit !== "number") throw refuse("INVALID_OPTION", `${name} takes the result of pw.iterativeTargetDetection(), pw.applyTargetDetection() or pw.scoreTargetTiles(); got ${gotten(result)}.`, id);
    const { rows, cols } = scores;
    if (!rows || scores.X.length !== rows * cols || targetNames.length !== cols || classifications.length !== rows || qResiduals.length !== rows) throw refuse("SHAPE_MISMATCH", `The parts of the result given to ${name} are not of one number of spectra and targets.`, id);
    const at = typeof target === "string" ? targetNames.indexOf(target) : Number.isInteger(target) && target >= 1 && target <= cols ? target - 1 : -1;
    if (at < 0) throw refuse("INVALID_OPTION", `target of ${name} is the name of a target (${targetNames.join(", ")}) or its number, counted from 1; got ${shown(target)}.`, "patworks:plotting:PlotTarget");
    if (imageSize !== null && !(isList(imageSize) && imageSize.length === 2 && Array.prototype.every.call(imageSize, (v) => Number.isInteger(v) && v >= 1) && imageSize[0] * imageSize[1] === rows)) throw refuse("SHAPE_MISMATCH", `The imageSize of the result given to ${name} is not that of ${rows} pixels.`, "patworks:plotting:PlotImageSize");
    const codes = classifications.map((calls) => CALLS.findIndex(([call]) => call === calls[at]));
    if (codes.includes(-1)) throw refuse("INVALID_OPTION", `${name} does not know the call ${shown(classifications[codes.indexOf(-1)][at])}.`, "patworks:plotting:PlotClass");
    if (imageSize && 3 * rows > LIMITS.values) throw refuse("TOO_LARGE", `${name} draws images of up to ${Math.floor(LIMITS.values / 3)} pixels, and this one has ${rows}: take a part of it.`);
    const out = codes.map((code) => code === 4);
    const score = Float64Array.from(codes, (_, i) => (out[i] ? NaN : scores.X[i * cols + at]));
    const residual = Float64Array.from(qResiduals, (v, i) => (out[i] ? NaN : v));
    const counts = CALLS.map((_, k) => codes.reduce((total, code) => total + (code === k), 0));
    const heading = headings(name, options, { title: targetNames[at] });
    const ids = result.ids ?? null;
    const [height, width] = imageSize ?? [];
    const what = ["Standardised score", "Decision", "Q residual"];
    const ofLimit = Number.isFinite(qLimit) ? ` (limit ${numberText(qLimit)})` : "";
    const notes = [];
    let panels;
    if (imageSize) {
      // The spectra lie down the first column of the image, then down the second; a map takes them along its rows.
      const spots = Int32Array.from({ length: rows }, (_, i) => (i % width) * height + Math.floor(i / width));
      const names = Array.from(spots, (i) => (ids ? ids[i] : `Row ${(i % height) + 1}, column ${Math.floor(i / height) + 1}`));
      const [x, y] = [width, height].map((n) => Array.from({ length: n }, (_, k) => k + 1));
      const axes = () => ({ aspect: "equal", height: 320, x: { label: "Pixel column", domain: [0.5, width + 0.5], whole: true }, y: { label: "Pixel row", domain: [height + 0.5, 0.5], whole: true } });
      const map = (title, values) => ({ title, ...axes(), scale: { map: "sequential", domain: rangeOf(values) ?? [0, 0], label: title }, marks: [{ mark: "cells", x: x.slice(), y: y.slice(), values: Float64Array.from(spots, (i) => values[i]), names, rows: spots }] });
      panels = [map(what[0], score), { title: what[1], ...axes(), marks: [{ mark: "cells", x, y, codes: Uint8Array.from(spots, (i) => codes[i]), kinds: CALLS.map(([label, colour]) => ({ label, colour })), what: what[1], names, rows: spots }] }, map(`${what[2]}${ofLimit}`, residual)];
    } else {
      // Of more than a panel holds, clutter and what was left out give way first.
      const those = (...of) => codes.flatMap((code, i) => (of.includes(code) ? [i] : []));
      const told = those(1, 2, 3);
      const chosen = (told.length < POINTS.most ? [...told, ...spread([those(0), those(4)], POINTS.most - told.length)] : spread([those(2), those(1), those(3)], POINTS.most)).sort((a, b) => a - b);
      if (chosen.length < rows) notes.push(`${chosen.length} of ${rows} spectra are drawn, ${told.length < POINTS.most ? "every one that is not clutter among them" : "evenly spread, without the clutter"}; the table has all.`);
      const x = { label: "Number of the spectrum", domain: [0.5, rows + 0.5], whole: true };
      // (The clutter small and behind, or many of it hide the few that count.)
      const points = (values) => [[true, 0, 4], [false, 1, 2, 3]].flatMap(([small, ...of]) => {
        const some = chosen.filter((i) => of.includes(codes[i]));
        return some.length ? [{ mark: "points", x: Float64Array.from(some, (i) => i + 1), y: Float64Array.from(some, (i) => values[i]), colour: some.map((i) => (codes[i] === 0 ? "muted" : CALLS[codes[i]][1] ?? "missing")), thin: small && rows > 200, names: some.map((i) => (ids ? ids[i] : `Spectrum ${i + 1}`)), rows: some }] : [];
      });
      panels = [
        { title: what[0], height: 220, x, y: { label: what[0], domain: roomy(rangeOf(score)) }, marks: points(score) },
        { title: what[1], height: 220, x: { ...x }, y: { label: what[1], domain: [0.5, 5.5], categories: CALLS.map(([call]) => call) }, marks: points(codes.map((code) => code + 1)) },
        { title: what[2], height: 220, x: { ...x }, y: { label: what[2], domain: roomy(rangeOf(residual, ofLimit ? [qLimit] : [])) }, marks: [...points(residual), ...(ofLimit ? [{ mark: "rule", axis: "y", at: qLimit, colour: "limit", dash: true }] : [])] },
      ];
    }
    const present = CALLS.flatMap(([label, colour], k) => (counts[k] ? [{ label: `${label} (${counts[k]})`, colour: imageSize ? colour : colour === "zero" ? "muted" : colour ?? "missing", shape: imageSize ? "square" : "circle" }] : []));
    return {
      figure: FORM,
      kind: "targetDetection",
      title: heading.title,
      subtitle: heading.subtitle ?? [{ "iterative-scene": "background and limits from this scene", calibrated: "background and limits of an earlier scene" }[result.decisionMode], imageSize ? `${height} × ${width} pixels` : counted(rows, "spectrum").replace("spectrums", "spectra")].filter(Boolean).join("  ·  "),
      ...(!imageSize && { aligned: true }),
      panels,
      legend: [...present.filter(({ colour }) => colour !== null), ...(!imageSize && ofLimit ? [{ label: `Q limit ${numberText(qLimit)}`, colour: "limit", shape: "dash" }] : [])],
      card: [`Detected ${counts[2]} of ${rows - counts[4]}${counts[1] ? `, possible ${counts[1]}` : ""}${counts[3] ? `, no call ${counts[3]}` : ""}`],
      ...((counts[4] || notes.length) && { note: [...(counts[4] ? [`${counts[4]} ${counts[4] === 1 ? "was" : "were"} left out, and ${imageSize ? (counts[4] === 1 ? "is open" : "are open") : counts[4] === 1 ? "has no score" : "have no score"}.`] : []), ...notes].join(" ") }),
      says: `${targetNames[at]} in ${imageSize ? `an image of ${height} by ${width} pixels` : `${rows} spectra`}: ${CALLS.flatMap(([call], k) => (counts[k] ? [`${counts[k]} ${call}`] : [])).join(", ")}.`,
      tables: [{ name: "Detection", columns: [
        ...(ids ? [{ name: "Sample", values: ids.slice() }] : []),
        ...(imageSize ? [{ name: "Row", values: codes.map((_, i) => (i % height) + 1), quiet: true }, { name: "Column", values: codes.map((_, i) => Math.floor(i / height) + 1), quiet: true }] : [{ name: "Number", values: codes.map((_, i) => i + 1), quiet: true }]),
        { name: "Score", values: score }, { name: "Decision", values: codes.map((code) => CALLS[code][0]) }, { name: "Q", values: residual },
      ] }],
      info: { target: targetNames[at], targetIndex: at, imageSize: imageSize && Array.from(imageSize), qLimit, counts: Object.fromEntries(CALLS.map(([call], k) => [call, counts[k]])) },
    };
  }

  /**
   * methodPerformance(assessment, { condition, title, subtitle }): the result of
   * pw.assessMethodPerformance() (validation.plotMethodPerformance): the error
   * at each reference value with the mean, its intervals and the limits that
   * were set, and the standard deviation of a result within a preparation, on
   * one day, between days and between laboratories. `condition`: one of those
   * in the study, the first unless it says so. "N/E" stands where the study has
   * not enough evidence.
   */
  function methodPerformance(assessment, options = {}) {
    const name = "plots.methodPerformance()";
    onlyOptions(name, options, ["condition", "title", "subtitle"]);
    const id = "patworks:validation:Assessment";
    awaited(name, assessment, "assessment", id);
    const { agreement, levels, precision, reports, options: chosen, conclusion } = isObject(assessment) ? assessment : {};
    if (![agreement, levels, precision, reports].every(Array.isArray) || !agreement.length || !isObject(chosen)) throw refuse("INVALID_OPTION", `${name} takes the result of pw.assessMethodPerformance(); got ${gotten(assessment)}.`, id);
    const conditions = agreement.map((row) => row.condition);
    const { condition = conditions[0] } = options;
    if (!conditions.includes(condition)) throw refuse("INVALID_OPTION", `condition of ${name} is one of the study (${someOf(conditions)}); got ${shown(condition)}.`, "patworks:validation:Condition");
    const heading = headings(name, options, { title: "Performance of the method" });
    const own = (list) => list.filter((row) => row.condition === condition);
    const [level, scopes] = [own(levels), own(precision)];
    const results = own(reports).filter(({ role }) => role === "validation");
    const { units = "", errorLimit, projectedErrorLimit, precisionLimit, scansPerResult } = chosen;
    const of = (list, field) => Float64Array.from(list, (row) => row[field] ?? NaN);
    const [x, bias, low, high] = ["reference", "bias", "futureLower", "futureUpper"].map((field) => of(level, field));
    const [lower, upper] = [of(level, "projectedLower"), of(level, "projectedUpper")];
    const intervals = level.some((_, k) => Number.isFinite(low[k]) && Number.isFinite(high[k]));
    const projected = upper.some(Number.isFinite);
    const allowed = [...new Set([errorLimit, projectedErrorLimit].filter(Number.isFinite))].sort((a, b) => a - b);
    const pairs = results.flatMap((row, k) => (Number.isFinite(row.reference) && Number.isFinite(row.error) ? [k] : []));
    const some = pairs.length > POINTS.most ? someOfMany(pairs.length, POINTS.most).map((k) => pairs[k]) : pairs;
    const notes = some.length < pairs.length ? [`${some.length} of ${pairs.length} results are drawn, evenly spread; the table has all.`] : [];
    if (results.length > pairs.length) notes.push(`${counted(results.length - pairs.length, "result")} without a reference value or a number ${results.length - pairs.length === 1 ? "is" : "are"} not drawn.`);
    const levelNames = level.map((row) => `Reference ${numberText(row.reference)}`);
    const errors = [
      ...some.length ? [{ mark: "points", x: Float64Array.from(some, (k) => results[k].reference), y: Float64Array.from(some, (k) => results[k].error), colour: "muted", names: some.map((k) => String(results[k].reportId)), rows: some, table: 2 }] : [],
      { mark: "rule", axis: "y", at: 0 },
      ...allowed.flatMap((limit) => [limit, -limit].map((at) => ({ mark: "rule", axis: "y", at, colour: "limit", dash: true }))),
      ...(level.length ? [
        ...(intervals ? [{ mark: "errors", x, y: bias, low, high, colour: 1, quiet: true }] : []),
        ...(projected ? [{ mark: "lines", x: x.slice(), y: joined(lower, upper), count: 2, colour: 2, dash: true, names: ["Projected error, lower", "Projected error, upper"], quiet: true }] : []),
        { mark: "lines", x: x.slice(), y: bias.slice(), count: 1, colour: 1, quiet: true },
        { mark: "points", x: x.slice(), y: bias.slice(), colour: 1, names: levelNames, rows: level.map((_, k) => k) },
      ] : []),
    ];
    const SCOPES = { scan: "Scan", repeatability: "Repeatability", intermediate: "Intermediate", reproducibility: "Reproducibility" };
    const scopeNames = scopes.map(({ scope }) => SCOPES[scope] ?? scope);
    const [sd, least, most] = ["sd", "lower", "upper"].map((field) => of(scopes, field));
    const known = scopes.flatMap((_, k) => (Number.isFinite(sd[k]) ? [k] : []));
    const unknown = scopes.flatMap((_, k) => (Number.isFinite(sd[k]) ? [] : [k]));
    const ranged = known.filter((k) => Number.isFinite(least[k]) && Number.isFinite(most[k]));
    const top = 1.08 * (rangeOf(sd, ranged.map((k) => most[k]), [precisionLimit])?.[1] || 1);
    const pick = (list, those) => Float64Array.from(those, (k) => list[k]);
    const places = (those) => those.map((k) => k + 1);
    const reasons = new Map();
    for (const k of unknown) reasons.set(scopes[k].reason, [...(reasons.get(scopes[k].reason) ?? []), scopeNames[k].toLowerCase()]);
    for (const [reason, those] of reasons) notes.push(`N/E, not enough evidence for ${someOf(those)}${reason ? `: ${reason}` : "."}`);
    const inUnits = (text) => withUnit(text, units);
    return {
      figure: FORM,
      kind: "methodPerformance",
      title: heading.title,
      subtitle: heading.subtitle ?? [condition === "all" && conditions.length === 1 ? "" : condition, conclusion].filter(Boolean).join("  ·  "),
      panels: [
        { title: "Error over the range", height: 320, x: { label: inUnits("Reference"), domain: roomy(rangeOf(x, some.map((k) => results[k].reference)), 0.06) }, y: { label: inUnits("Result − reference"), domain: roomy(rangeOf(bias, low, high, lower, upper, some.map((k) => results[k].error), allowed, allowed.map((v) => -v), [0])) }, marks: errors },
        { title: `Precision (${counted(scansPerResult, "scan")} per result)`, height: 320, x: { label: "", domain: [0.5, Math.max(4, scopes.length) + 0.5], categories: scopeNames }, y: { label: inUnits("Standard deviation"), domain: [0, top] }, marks: [
          ...(Number.isFinite(precisionLimit) ? [{ mark: "rule", axis: "y", at: precisionLimit, colour: "limit", dash: true }] : []),
          ...(ranged.length ? [{ mark: "errors", x: places(ranged), y: pick(sd, ranged), low: pick(least, ranged), high: pick(most, ranged), colour: 1, quiet: true }] : []),
          ...(known.length ? [{ mark: "points", x: places(known), y: pick(sd, known), colour: 1, names: known.map((k) => scopeNames[k]), rows: known, table: 1 }] : []),
          ...(unknown.length ? [{ mark: "boxes", x0: unknown.map((k) => k + 0.6), x1: unknown.map((k) => k + 1.4), y0: unknown.map(() => 0), y1: unknown.map(() => 0.12 * top), text: unknown.map(() => ["N/E"]), open: true, light: true, quiet: true }] : []),
        ] },
      ],
      legend: [
        ...(some.length ? [{ label: "Results", colour: "muted", shape: "circle" }] : []),
        ...(level.length ? [{ label: "Mean error; under Precision the standard deviation", colour: 1, shape: "circle" }] : []),
        ...(intervals || ranged.length ? [{ label: intervals ? `${percent(chosen.coverage)} prediction interval of one result${ranged.length ? `; ${percent(chosen.confidence)} interval of the SD` : ""}` : `${percent(chosen.confidence)} interval of the SD`, colour: 1, shape: "line" }] : []),
        ...(projected ? [{ label: "Projected error", colour: 2, shape: "dash" }] : []),
        ...(allowed.length || Number.isFinite(precisionLimit) ? [{ label: [...allowed.map((limit) => `Allowed error ± ${numberText(limit)}`), ...(Number.isFinite(precisionLimit) ? [`Allowed SD ${numberText(precisionLimit)}`] : [])].join(", "), colour: "limit", shape: "dash" }] : []),
      ],
      ...(notes.length && { note: notes.join(" ") }),
      says: `The error of the method at ${counted(level.length, "reference value")}, ${level.length ? `on average from ${numberText(rangeOf(bias)?.[0] ?? NaN, units)} to ${numberText(rangeOf(bias)?.[1] ?? NaN, units)}` : "none with enough results"}; standard deviation ${known.length ? someOf(known.map((k) => `${numberText(sd[k])} (${scopeNames[k].toLowerCase()})`)) : "not known"}. ${capital(conclusion ?? "")}.`,
      tables: [
        { name: "Levels", columns: [{ name: "Reference", values: x.slice() }, { name: "Mean error", values: bias.slice() }, { name: "Prediction interval from", values: low.slice() }, { name: "to", values: high.slice() }, { name: "Projected error from", values: lower }, { name: "to ", values: upper }] },
        { name: "Precision", columns: [{ name: "Scope", values: scopeNames, quiet: true }, { name: "SD", values: sd }, { name: "Interval from", values: least }, { name: "to", values: most }, { name: "Why not", values: scopes.map((row, k) => (Number.isFinite(sd[k]) ? "" : row.reason ?? "")), quiet: true }] },
        { name: "Results", columns: [{ name: "Result", values: results.map((row) => String(row.reportId)), quiet: true }, { name: "Reference", values: of(results, "reference") }, { name: "Error", values: of(results, "error") }] },
      ],
      info: { condition, conclusion, units, errorLimits: allowed, precisionLimit: precisionLimit ?? NaN },
    };
  }

  // Each on copies of what it is given, taken as it is called.
  return Object.fromEntries(Object.entries({
    spectra, scores, predicted,
    loadings, loadingsHeatmap, scree, correlation, biplot, correlationLoadings,
    coefficients, importance, contributions, stability, regions, bootstrap,
    splits, cvSchemes, cvCurve, candidates, searchPath, tuning, screening, preprocessing, pipeline: pipelineFigure,
    shapley, effects, embedding, multiwayLoadings, targetDetection, methodPerformance,
  }).map(([name, make]) => [name, async (...given) => make(...given.map((value) => stable(value)))]));
}

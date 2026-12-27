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
export function functions({ Dataset, PatworksError, engineCall, formatG, modelInput, onlyOptions, pcr, pipeline, predictionMetrics, scoreEllipse, shown, stable }) {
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

  const MODEL_NAMES = { pls1: "PLS", pcr: "PCR", mlr: "MLR", plsda: "PLS-DA", knnRegression: "KNN" };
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

  /** The values that `colorBy` asks for: { values, label, text(i) }. */
  function askedFor(name, dataset, colorBy) {
    const { groups, classes, groupName, className, rows, responseNames } = dataset;
    if (typeof colorBy !== "string") {
      if (!Array.isArray(colorBy) && !ArrayBuffer.isView(colorBy)) throw refuse("INVALID_OPTION", `colorBy of ${name} is the name of a column, "role", "response", or a list with one value per sample; got ${shown(colorBy)}.`, "patworks:plot:ColorBy");
      if (colorBy.length !== rows) throw refuse("SHAPE_MISMATCH", `colorBy of ${name} needs one value per sample: ${rows}, not ${colorBy.length}.`, "patworks:plot:ColorBy");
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
      throw refuse("NO_COLUMN", `colorBy of ${name}: ${shown(colorBy)} is not ${responseNames.length > 1 ? `a response (${responseNames.join(", ")})` : `the response (${responseNames[0] || "it has no name"})`} nor a column of the samples (${columns.slice(0, 20).join(", ")}${columns.length > 20 ? ", ..." : ""}).`, "patworks:plot:ColorBy");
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
    const seen = ranges.map(([low, high]) => [Math.max(low, domain[0]), Math.min(high, domain[1])]).filter(([low, high]) => low <= high);
    if (seen.length) marks.push({ mark: "span", from: seen.map(([low]) => low), to: seen.map(([, high]) => high), colour: "muted" });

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
    if (seen.length) legend.push({ label: "Excluded", colour: "muted", shape: "area" });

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

  /**
   * The scores that a fitted model has: { text, unit ("LV" or "PC"), cols,
   * calibration (those of the samples it was fitted on, flat by row; null of
   * huberPls(), which does not keep them), ids, explainedX, explainedY, of:
   * what gives those of a dataset, unscaled as the calibration's are }.
   */
  async function latentOf(name, model) {
    if (typeof model?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:NoScores");
    const ids = model?.trainIds;
    if (typeof model?.transformLatent === "function") return { text: describeModel({ modelType: "PCA" }, model.numComponentsFitted, "PC"), unit: "PC", cols: model.numComponentsFitted, calibration: model.scores, ids, explainedX: model.explainedVarianceRatio, of: (data) => model.transformLatent(data) };
    const type = model?.modelType;
    if (type === "pls1" || type === "pcr") {
      const { numComponents: cols, xScores: calibration, explainedXVarianceRatio, explainedVarianceRatio, explainedYVarianceRatio: explainedY } = await model.latentVariables();
      const unit = type === "pcr" ? "PC" : "LV";
      return { text: describeModel(model, cols, unit), unit, cols, calibration, ids, explainedX: explainedXVarianceRatio ?? explainedVarianceRatio, explainedY, of: (data) => model.transform(data) };
    }
    if (type === "plsda") return { text: describeModel(model, model.components), unit: "LV", cols: model.components, calibration: model.scores, ids, explainedX: model.explainedX, of: async (data) => { const { scores: found, components: columns, warnings } = await model.predict(data); return { scores: found, columns, warnings }; } };
    if (type === "KernelPLS" || type === "HuberPLS") {
      const { numComponentsFitted: cols, xScores } = model.details;
      return { text: describeModel(model, cols), unit: "LV", cols, calibration: xScores ? Float64Array.from(xScores.flat()) : null, ids, of: (data) => model.transform(data) };
    }
    throw refuse("UNSUPPORTED_MODEL", `${name} shows the scores of pls(), pcr(), plsda(), kernelPls(), huberPls() and pw.pca(); ${type ? `${type} has none` : `got ${model !== null && typeof model === "object" ? "an object that is none of them" : shown(model)}`}.`, "patworks:plot:NoScores");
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
    const { unit, cols, calibration, explainedX, explainedY } = latent;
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
    const share = (list, c) => (Number.isFinite(list?.[c - 1]) ? `${(100 * list[c - 1]).toFixed(1)} %` : "");
    const axisOf = (c) => {
      const [ofX, ofY] = [share(explainedX, c), share(explainedY, c)];
      return `${unit}${c}${ofX ? ` (${ofY ? `${ofX} X, ${ofY} Y` : ofX})` : ""}`;
    };
    const labels = single ? ["Sample number", axisOf(1)] : shownOnes.map(axisOf);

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

  // Each on copies of what it is given, taken as it is called.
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
    const domain = place?.whole ? [0, dataset.rows + 1] : roomy(rangeOf(x));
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
    if (finite.length < n) notes.push(`${n - finite.length === n ? "No interval has" : n - finite.length === 1 ? "1 interval does not have" : `${n - finite.length} intervals do not have`} two ends: there are too few calibration samples for this coverage. ${finite.length ? "The mean width is of the others." : ""}`.trim());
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
      if (!placesOfFit(model, dataset)) throw refuse("NOT_CALIBRATION", `The limits of ${name} come from the samples that the plsda() was fitted on: give data that has them (${someOf(model.trainIds, 3)}), as in ${name.replace("()", "(fitted, data)")} with the whole study.`, "patworks:plot:LimitReference");
      const { rows, limits } = await model.sampleDiagnostics(dataset, { confidence, trainingRows: model.trainIds.slice() });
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

  /** The calibration samples among the data, for what is defined of them alone: those the model was fitted on by their ids, else those with that role, else all. { data, rows (their places) }. */
  function calibrationAmong(model, dataset) {
    let rows = placesOfFit(model, dataset);
    if (!rows) {
      const all = dataset.ids.map((_, i) => i);
      const own = all.filter((i) => dataset.roles[i].toLowerCase() === "calibration");
      rows = own.length ? own : all;
    }
    return { data: dataset.take(rows), rows };
  }
  const needsReference = (name, { ids, y }) => {
    const without = ids.filter((_, i) => !Number.isFinite(y[i]));
    if (without.length) throw refuse("MISSING_RESPONSES", `${name} needs the reference values of the samples that the model was fitted on; ${someOf(without)} ${without.length > 1 ? "have" : "has"} none.`, "patworks:plot:NoReference");
  };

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
    const upTo = (list, limit) => [0, 1.08 * (rangeOf(list, [limit])?.[1] || 1)];
    return {
      figure: FORM,
      kind: "outlierMap",
      title,
      subtitle,
      panels: [{
        height: 380,
        x: { label: `Hotelling T² (${components} ${unit})`, domain: upTo(t2, limits.t2) },
        y: { label: "Q residual", domain: upTo(q, limits.q) },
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
      const own = calibrationAmong(model, source);
      needsReference("Cook's distance", own.data);
      const { rows: each, criticalValue } = await model.cooksDistance(own.data);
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
      const method = options.qLimitMethod ?? "jackson-mudholkar";
      found = statistic === "t2"
        ? { limitText: `T² limit for new samples, ${level}`, label: `Hotelling T² (${components} ${unit})`, title: "Hotelling T²", method: `F distribution, ${level}` }
        : { limitText: `Q limit, ${level}`, label: "Q residual", title: "Q residuals", method: `${method}, ${level}` };
      Object.assign(found, { values: both[statistic], limit: limits[statistic], reference });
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
    const x = { label: "Sample (row order)", domain: [0, n + 1], whole: true };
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
    const own = calibrationAmong(model, whole);
    needsReference(name, own.data);
    const { paths, threshold, refitFailures } = await model.regressionInfluence(own.data, { method, ...(components !== undefined && { components: [components] }) });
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
        { title: method === "refit" ? "Cook's distance (refit)" : "Cook's distance (conditional)", x: { label: "Sample (row order)", domain: [0, rows.at(-1) + 2], whole: true }, y: { label: "Cook's distance", domain: aboveZero(cook, threshold) }, marks: [{ mark: "rule", axis: "y", at: threshold, colour: "limit", dash: true }, left.points] },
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
    const { rows, limits } = await model.sampleDiagnostics(dataset, { confidence, ...(places && { trainingRows: model.trainIds.slice() }) });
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
    const upTo = (list) => [0, Math.max(1.4, 1.08 * (rangeOf(list)?.[1] ?? 0))];
    const flagged = ids.filter((_, i) => outside[i]);
    const level = percent(confidence);
    return {
      figure: FORM,
      kind: "outlierTriage",
      title,
      subtitle,
      panels: [{
        height: 400,
        x: { label: `T² / its ${level} limit`, domain: upTo(t2) },
        y: { label: `Q / its ${level} limit`, domain: upTo(q) },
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
    const upTo = (list, limit) => [0, 1.08 * (rangeOf(list, [limit ?? NaN])?.[1] || 1)];
    const panels = [{
      title: "Distances", x: { label: "Hotelling T²", domain: upTo(t2, thresholds?.t2) }, y: { label: "Q residual", domain: upTo(q, thresholds?.q) },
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

  return Object.fromEntries(Object.entries({ spectra, scores, predicted, residuals, blandAltman, qq, residualDistribution, intervals, innerRelation, outlierMap, distances, latentDiagnostics, regressionInfluence, outlierTriage, influence, mccvOutliers }).map(([name, make]) => [name, async (...given) => make(...given.map((value) => stable(value)))]));
}

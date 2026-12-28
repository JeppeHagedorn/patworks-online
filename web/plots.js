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

const FORM = 1;
/** Of a figure, as figure.js has them (check_plots.mjs holds the two alike). */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Lines in a panel, unless `maxLines` says otherwise, and the most it may say. */
const LINES = { usual: 200, most: 1000 };
/** Points drawn in a panel, and those outside a limit whose names are written beside them. */
const POINTS = { most: 20000, named: 12 };

/** `needs`: what they take from patworks.js. */
export function functions({ Dataset, PatworksError, formatG, onlyOptions, predictionMetrics, scoreEllipse, shown, stable }) {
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

  /**
   * The place among `names` of the response called `name`: the one written so,
   * else the only one that differs in capitals and in space around it alone.
   * -1 for none, and where the one that is left is another response: `beside`
   * are the names that stand beside `name` in its dataset ("CO" and "Co").
   */
  function placeOf(names, name, beside = []) {
    const key = (text) => (typeof text === "string" ? text.normalize("NFC") : ""); // (an accent is one character or two, by the file)
    const loose = (text) => key(text).trim().toLowerCase();
    if (!loose(name)) return -1;
    const exact = names.findIndex((one) => key(one) === key(name));
    if (exact >= 0) return exact;
    const near = names.flatMap((one, j) => (loose(one) === loose(name) ? [j] : []));
    return near.length === 1 && !beside.some((other) => key(other) === key(names[near[0]])) ? near[0] : -1;
  }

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
    const called = responseNames[placeOf(responseNames, colorBy)];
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

  /** The place of the response of `dataset`, which has one, among those that `source` predicts; undefined where it predicts one. `beside`: the names of all in the data it was taken from. */
  const placeAmong = ({ responseNames: names }, { responseName }, beside) => (names?.length > 1 ? placeOf(names, responseName, beside) : undefined);

  /** The refusal of predictions of the responses `predicted` for references of another: `beside` are the names of all in the data, of which the option can say which. */
  function otherResponse(predicted, { name, responseName }, beside) {
    const quoted = predicted.map((one) => JSON.stringify(one)).join(", ");
    const there = beside[predicted.map((one) => placeOf(beside, one)).find((at) => at >= 0 && beside[at] !== responseName)];
    const advice = there !== undefined
      ? `Of a dataset with several the option response says which: { response: ${JSON.stringify(there)} }.`
      : `The data have no reference values of ${predicted.length > 1 ? "any of them" : "it"}. If they have ${predicted.length > 1 ? "one" : "it"} under another name, give it the name that the model has, as in new pw.Dataset({ ...${beside.length > 1 ? "data.response(name)" : "data"}, responseName: ${JSON.stringify(predicted[0])} }).`;
    return refuse("RESPONSE_MISMATCH", `The predictions are of ${predicted.length > 1 ? `${predicted.length} responses (${quoted})` : predicted[0]}, and the reference values of ${name || "the dataset"} of ${responseName ? (predicted.length > 1 ? JSON.stringify(responseName) : responseName) : "a response without a name"}${predicted.length > 1 ? ", which is none of them" : ""}. ${advice}`, "patworks:plot:ResponseMismatch");
  }

  /**
   * The predictions of every row of `dataset` by `source`: a fitted regression
   * model, predictions with their ids ({ ids, values }: of predict() or of a
   * cross-validation), which are found by the ids, or a list, one per row. Of
   * several responses those of the dataset's, found by its name; `beside`: the
   * names of all responses in the data it was taken from.
   * `partly`: NaN for a row that has none, in place of a refusal.
   */
  async function predictionsOf(name, source, dataset, beside, partly = false) {
    const { rows, ids } = dataset;
    const at = placeAmong(source ?? {}, dataset, beside);
    if (at < 0) throw otherResponse(source.responseNames, dataset, beside);
    const width = at === undefined ? 1 : source.responseNames.length;
    const ofOne = (values) => (at === undefined ? values : Float64Array.from({ length: values.length / width }, (_, i) => values[i * width + at]));
    const sameResponse = (other) => {
      const named = [other, dataset.responseName].every((text) => typeof text === "string" && text.trim());
      if (named && placeOf([other], dataset.responseName, beside) < 0) throw otherResponse([other], dataset, beside);
    };
    if (isList(source)) {
      if (source.length !== rows) throw refuse("SHAPE_MISMATCH", `Got ${source.length} predictions for ${rows} samples.`, "patworks:plot:Prediction");
      if (!Array.prototype.every.call(source, (value) => value === null || typeof value === "number")) throw refuse("INVALID_OPTION", `The predictions given to ${name} are numbers, one per sample.`, "patworks:plot:Prediction");
      return { values: Float64Array.from(source, (value) => value ?? NaN) };
    }
    if (typeof source?.fit === "function") throw refuse("NOT_FITTED", `${name} takes a fitted model: const fitted = await template.fit(cal).`, "patworks:plot:Prediction");
    if (source?.blockNames) throw refuse("UNSUPPORTED_MODEL", `A multiBlockRegressor() model predicts named blocks, and ${name} has one dataset. Give what its predict({ ${source.blockNames.join(", ")} }) gives.`, "patworks:plot:Prediction");
    if (typeof source?.predict === "function") {
      const found = await source.predict(dataset);
      if (!isList(found?.values)) throw refuse("UNSUPPORTED_MODEL", `${name} compares predicted numbers with reference values; ${source.modelType ?? "this model"} predicts none.`, "patworks:plot:Prediction");
      sameResponse(source.responseName);
      return at === undefined ? found : { values: ofOne(found.values), warnings: found.warnings };
    }
    if (!isPredictions(source)) throw refuse("INVALID_OPTION", `${name} takes a fitted regression model, predictions, a cross-validation or a list with one number per sample; got ${source !== null && typeof source === "object" ? "an object that is none of them" : shown(source)}.`, "patworks:plot:Prediction");
    sameResponse(source.responseName);
    if (source.ids.length * width !== source.values.length) throw refuse("SHAPE_MISMATCH", `Got ${source.values.length} predictions for ${source.ids.length} ids${width > 1 ? ` of ${width} responses` : ""}.`, "patworks:plot:Prediction");
    if (source.ids.length === rows && source.ids.every((id, i) => id === ids[i])) return at === undefined ? source : { values: ofOne(source.values), warnings: source.warnings };
    const place = new Map(source.ids.map((id, i) => [id, i]));
    if (place.size < source.ids.length) throw refuse("INVALID_OPTION", `An id occurs twice among the predictions given to ${name}, and cannot say which sample each belongs to: give them as a list, in the order of the samples.`, "patworks:plot:Prediction");
    const without = ids.filter((id) => !place.has(id));
    if (without.length === rows || (without.length && !partly)) throw refuse("SHAPE_MISMATCH", `There ${without.length === 1 ? "is no prediction" : "are no predictions"} for ${someOf(without)}: got ${source.ids.length} predictions for ${rows} samples. Give the samples that have one, as in cal.take(rows), or a list with null for the others; predictions of samples that were left out by that name, as in { "cross-validation": predictions }.`, "patworks:plot:Prediction");
    const values = ofOne(source.values);
    return { values: Float64Array.from(ids, (id) => values[place.get(id)] ?? NaN), warnings: source.warnings };
  }

  /**
   * predicted(model, dataset, more, { response, metrics, colorBy, title, subtitle }):
   * predicted against reference values with the 1:1 line, and the errors of
   * each set (patworks.plot.predicted, plotting.PredictedVsActualPlot). The
   * model is a fitted one, its predictions, a cross-validation, a list with
   * one number per sample, or several of these by name, { calibration: fitted,
   * "cross-validation": cv }, each a set of its own over the same samples. A
   * dataset with calibration and test samples is two sets; `more` is another
   * dataset. The name of a set says the name of its error: RMSEC, RMSEP,
   * RMSECV. Samples without a reference value are left out. Of several
   * responses it shows one, `response`: its name or its place in the dataset
   * from 0, the first when not given. It is found by its name among those that
   * the model predicts and in `more`.
   */
  async function predicted(model, data, more, options) {
    const name = "plots.predicted()";
    if (options === undefined && isPlain(more)) [more, options] = [undefined, more];
    options ??= {};
    onlyOptions(name, options, ["response", "metrics", "colorBy", "title", "subtitle"]);
    const { metrics: written = "full", colorBy, response: which } = options;
    if (!["full", "compact", "none"].includes(written)) throw refuse("INVALID_OPTION", `metrics of ${name} must be "full", "compact" or "none"; got ${shown(written)}.`);
    const whole = datasetOf(name, data); // (with all its responses; the figure is of one)
    if ((which ?? null) !== null && typeof which !== "string" && typeof which !== "number") throw refuse("INVALID_OPTION", `response of ${name} is the name of one response, or its place in the dataset counted from 0: the figure shows one; got ${shown(which)}.`);
    // (A name in capitals or not, as PATworks takes it.)
    const named = typeof which === "string" ? whole.responseNames[placeOf(whole.responseNames, which)] : undefined;
    const dataset = whole.responseNames.length > 1 || (which ?? null) !== null ? whole.response(named ?? which ?? 0) : whole;
    const beside = more === undefined || more === null ? [] : [datasetOf(name, more)];
    const datasets = [dataset, ...beside.map((d) => (d.responseNames.length > 1 ? d.response(d.responseNames[placeOf(d.responseNames, dataset.responseName, whole.responseNames)] ?? dataset.responseName) : d))];
    const namesBeside = [whole, ...beside].map((d) => d.responseNames);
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
    for (const [k, d] of datasets.entries()) {
      const { y, ids, roles, rows } = d;
      const known = Array.from(y, Number.isFinite);
      if (!known.includes(true)) throw refuse("MISSING_RESPONSES", `${d.name || "The dataset"} has no reference values to compare predictions with.`, "patworks:plot:NoReference");
      const there = [...new Set(roles)].sort((a, b) => rankOf(a) - rankOf(b));
      const drawn = new Set();
      const absent = [];
      for (const { by, set, validated } of sources) {
        const find = () => predictionsOf(name, by, d, namesBeside[k], Boolean(validated));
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
          const at = placeAmong(by, d, namesBeside[k]);
          const own = at === undefined ? validated.rmse : validated.rmsePerResponse?.[at]; // (NaN is not above it either)
          if (Math.abs(own - rmse) > 1e-9 * rmse) weighted.push({ set, text: numberText(own, d.responseUnit) });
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
      const other = typeof colorBy === "string" && placeOf(whole.responseNames, colorBy) >= 0;
      const asked = colouring(name, other ? whole : dataset, colorBy);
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
      info: { metrics, limits, numLeftOut: leftOut, ...(whole.responseNames.length > 1 && { response: dataset.responseName }) },
    };
  }

  return Object.fromEntries(Object.entries({ spectra, scores, predicted }).map(([name, make]) => [name, async (...given) => make(...given.map((value) => stable(value)))]));
}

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

const FORM = 1;
/** Of a figure, as figure.js has them (check_plots.mjs holds the two alike). */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Lines in a panel, unless `maxLines` says otherwise, and the most it may say. */
const LINES = { usual: 200, most: 1000 };

/** `needs`: what they take from patworks.js. */
export function functions({ Dataset, PatworksError, onlyOptions, shown, stable }) {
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

  /** What the spectra hold, as far as their files say: the units that all of them name (JCAMP-DX), "Intensity" over a Raman shift, else "Signal". Nothing is called absorbance that does not say so. */
  function signalLabel(dataset) {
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
  /** The colour that a part of a study has everywhere on the page. */
  const COLOUR_OF_ROLE = { calibration: 1, cal: 1, train: 1, training: 1, validation: 2, val: 2, test: 3, prediction: 3, external: 3 };
  const HOUR = 3600000;

  /** The values that `colorBy` asks for: { values, label, text(i) }. */
  function askedFor(name, dataset, colorBy) {
    const { y, groups, classes, groupName, className, responseName, rows } = dataset;
    if (typeof colorBy !== "string") {
      if (!Array.isArray(colorBy) && !ArrayBuffer.isView(colorBy)) throw refuse("INVALID_OPTION", `colorBy of ${name} is the name of a column, "role", "response", or a list with one value per sample; got ${shown(colorBy)}.`, "patworks:plot:ColorBy");
      if (colorBy.length !== rows) throw refuse("SHAPE_MISMATCH", `colorBy of ${name} needs one value per sample: ${rows}, not ${colorBy.length}.`, "patworks:plot:ColorBy");
      return { values: Array.from(colorBy), label: "" };
    }
    const lower = colorBy.toLowerCase();
    const response = { values: Array.from(y), label: responseLabel(dataset) };
    if (lower === "role") return { values: dataset.roles, label: "Role" };
    if (responseName && lower === responseName.toLowerCase()) return response;
    try {
      const { name: found, unit, values, type, text } = dataset.column(colorBy);
      return { values: type === "time" ? values.map((at) => new Date(at)) : Array.from(values), label: withUnit(found, type === "time" ? "" : unit), text };
    } catch (error) {
      if (lower === "response" || lower === "y") return response;
      if (lower === "group" && groups) return { values: groups, label: groupName ?? "Group" };
      if (lower === "class" && classes) return { values: classes, label: className ?? "Class" };
      if (error?.code !== "NO_COLUMN") throw error;
      const columns = error.details?.columns ?? [];
      throw refuse("NO_COLUMN", `colorBy of ${name}: ${shown(colorBy)} is not the response (${responseName || "it has no name"}) nor a column of the samples (${columns.slice(0, 20).join(", ")}${columns.length > 20 ? ", ..." : ""}).`, "patworks:plot:ColorBy");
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
    const rank = (group) => STANDARD.indexOf(group.toLowerCase());
    const groups = [...found.filter((group) => rank(group) >= 0).sort((a, b) => rank(a) - rank(b)), ...found.filter((group) => rank(group) < 0)];
    return { kind: "categorical", values: names, groups: missing.includes(true) ? [...groups, MISSING] : groups, label, missing };
  }

  /**
   * The colour of each group, as a Map: calibration, validation and test have
   * theirs, the others those that are left, in order. What is beyond the
   * seventh series stands together in grey ("muted").
   */
  function coloursOf(groups) {
    const standard = (group) => COLOUR_OF_ROLE[group.toLowerCase()];
    const free = groups.some(standard) ? [4, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7];
    const taken = new Set();
    return new Map(groups.map((group) => {
      if (group === MISSING) return [group, "missing"];
      const own = standard(group);
      if (own && !taken.has(own)) return taken.add(own), [group, own];
      return [group, free.shift() ?? "muted"];
    }));
  }

  /** The entries of the legend for groups drawn as lines: none for a single group; those without a colour of their own are one. */
  function legendOf(groups, colours, label = (group) => group) {
    if (groups.length < 2) return [];
    const others = groups.filter((group) => colours.get(group) === "muted");
    const entry = (group) => ({ label: label(group), colour: colours.get(group), shape: "line" });
    return [...groups.filter((group) => colours.get(group) !== "muted" && group !== MISSING).map(entry), ...(others.length ? [{ label: others.length > 1 ? `Other (${others.length} groups)` : label(others[0]), colour: "muted", shape: "line" }] : []), ...(groups.includes(MISSING) ? [entry(MISSING)] : [])];
  }

  /** What a table says of the colours: the value and whether it is missing, with `colorBy`. */
  const colourColumns = ({ kind, values, label, missing }) => (kind === "none" ? [] : [{ name: label && label !== "Sample" ? label : "Colour", values }, { name: "Missing", values: missing }]);

  // ----------------------------------------------------------------- spectra

  /** Ranges of the axis to shade, as a list of [low, high]. */
  function rangesOf(name, exclude) {
    if (exclude === undefined || exclude === null) return [];
    const list = Array.isArray(exclude) || ArrayBuffer.isView(exclude) ? Array.from(exclude) : null;
    const pairs = list?.length === 2 && list.every((value) => typeof value === "number") ? [list] : list;
    if (!pairs?.every((pair) => pair?.length === 2 && Array.from(pair).every(Number.isFinite))) throw refuse("INVALID_OPTION", `exclude of ${name} is a range of the axis, [1720, 1898], or a list of ranges.`);
    return pairs.map(([a, b]) => [Math.min(a, b), Math.max(a, b)]);
  }

  /** The mean and the standard deviation (n - 1; 0 for a single row) of some rows, column by column. A gap in one of them is a gap in both. */
  function meanAndSD(X, cols, rows) {
    const [mean, sd] = [new Float64Array(cols), new Float64Array(cols)];
    for (const i of rows) for (let j = 0; j < cols; j++) mean[j] += X[i * cols + j];
    for (let j = 0; j < cols; j++) mean[j] /= rows.length;
    for (const i of rows) for (let j = 0; j < cols; j++) sd[j] += (X[i * cols + j] - mean[j]) ** 2;
    for (let j = 0; j < cols; j++) sd[j] = rows.length > 1 ? Math.sqrt(sd[j] / (rows.length - 1)) : 0;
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

    const broken = Array.from({ length: rows }, (_, i) => i).filter((i) => X.subarray(i * cols, (i + 1) * cols).some((value) => !Number.isFinite(value)));
    const rowsOf = new Map(colour.groups.map((group) => [group, []]));
    if (colour.kind === "categorical") colour.values.forEach((group, i) => rowsOf.get(group).push(i));
    // So many lines, whatever is asked for, that the figure stays within what one may hold; three more are for a mean and its band.
    const room = Math.max(1, Math.min(maxLines, Math.floor(LIMITS.values / cols) - 3));
    let tables;
    let scale;
    let drawn = rows;
    if (summary === "mean") {
      const groups = colour.kind === "categorical" ? colour.groups : ["All"];
      const colours = coloursOf(groups);
      const of = groups.map((group) => rowsOf.get(group) ?? ids.map((_, i) => i));
      const [means, sds] = [new Float64Array(groups.length * cols), new Float64Array(groups.length * cols)];
      of.forEach((list, k) => {
        const { mean, sd } = meanAndSD(X, cols, list);
        means.set(mean, k * cols);
        sds.set(sd, k * cols);
      });
      const counts = of.map((list) => list.length);
      const label = (group) => `${group} (n = ${counts[groups.indexOf(group)]})`;
      // A band for each group with a colour of its own; those that share the grey have their mean alone.
      const banded = groups.map((group, k) => k).filter((k) => colours.get(groups[k]) !== "muted" && counts[k] > 1);
      const shownGroups = groups.map((group, k) => k).slice(0, Math.max(1, Math.min(maxLines, Math.floor(LIMITS.values / cols) - 2 * banded.length)));
      for (const k of banded) marks.push({ mark: "band", x: axis, low: Float64Array.from({ length: cols }, (_, j) => means[k * cols + j] - sds[k * cols + j]), high: Float64Array.from({ length: cols }, (_, j) => means[k * cols + j] + sds[k * cols + j]), colour: colours.get(groups[k]) });
      marks.push(lines(shownGroups.length === groups.length ? means : means.slice(0, shownGroups.length * cols), shownGroups.length, { colour: shownGroups.map((k) => colours.get(groups[k])), names: shownGroups.map((k) => label(groups[k])) }));
      legend.push(...legendOf(groups, colours, label));
      const columns = [{ name: "Group", values: groups }, { name: "N", values: counts }];
      tables = [{ name: "Mean", columns, matrix: { columns: axis, values: means } }, { name: "SD", columns, matrix: { columns: axis, values: sds } }];
      own.push("mean ± 1 SD");
      drawn = shownGroups.length;
      if (drawn < groups.length) notes.push(`The means of ${drawn} of ${groups.length} groups are drawn; the tables have all.`);
      else if ([...colours.values()].filter((value) => value === "muted").length) notes.push("The groups in grey are drawn without their standard deviation; the tables have it.");
      if (broken.length) notes.push(`${broken.length === 1 ? "1 spectrum has" : `${broken.length} spectra have`} gaps; where one has, the mean of its group has one too.`);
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
        legend.push(...legendOf(colour.groups, colours));
      } else if (colour.kind === "continuous") {
        more.values = Float64Array.from(chosen, (i) => colour.values[i]);
        scale = { map: "sequential", domain: rangeOf(colour.values) ?? [0, 0], label: colour.label };
        if (colour.missing.includes(true)) legend.push({ label: MISSING, colour: "missing", shape: "line" });
      } else more.colour = 1;
      marks.push(lines(y, drawn, more));
      if (drawn < rows) {
        const { mean, sd } = meanAndSD(X, cols, ids.map((_, i) => i));
        marks.push({ mark: "band", x: axis, low: mean.map((value, j) => value - sd[j]), high: mean.map((value, j) => value + sd[j]), colour: "ink" });
        marks.push(lines(mean, 1, { colour: "ink", names: [`Mean of all ${rows}`], quiet: true }));
        legend.push({ label: `Mean of all ${rows}`, colour: "ink", shape: "line" }, { label: "± 1 SD of all", colour: "ink", shape: "area" });
        own.push(`${drawn} of ${rows} drawn`);
        notes.push(`${drawn} of ${rows} spectra are drawn, evenly spread${colour.kind === "categorical" && colour.groups.length > 1 ? " over each group" : ""}; the table has all.${drawn === maxLines && maxLines < LINES.most ? ` maxLines draws up to ${LINES.most}.` : ""}`);
      }
      if (broken.length) notes.push(`${broken.length === 1 ? "1 spectrum has" : `${broken.length} spectra have`} gaps, where ${broken.length === 1 ? "its line breaks" : "their lines break"}.`);
      tables = [{ name: "Spectra", columns: [{ name: "Sample", values: ids }, ...colourColumns(colour), ...(drawn < rows ? [{ name: "Drawn", values: ids.map((_, i) => picked.has(i)) }] : [])], matrix: { columns: axis, values: X } }];
    }
    if (colour.kind === "continuous" && summary === "mean") notes.push("These values are no groups, so all spectra are in one mean.");
    if (colour.missing?.every(Boolean)) notes.push("No sample has a value to colour it by.");
    if (seen.length) legend.push({ label: "Excluded", colour: "muted", shape: "area" });

    const extent = rangeOf(...marks.flatMap(({ mark, y, low, high }) => (mark === "lines" ? [y] : mark === "band" ? [low, high] : [])));
    const what = summary === "mean" ? `The mean of ${drawn === 1 ? "all" : `${drawn} groups of`} ${rows} spectra, with ± 1 standard deviation,` : `${drawn < rows ? `${drawn} of ${rows}` : rows} ${rows === 1 ? "spectrum" : "spectra"}`;
    const by = colour.kind === "none" || (summary === "mean" && drawn === 1) ? "" : `, coloured by ${colour.label || "values that were given"}${colour.kind === "categorical" ? `: ${colour.groups.slice(0, 7).join(", ")}${colour.groups.length > 7 ? " and others" : ""}` : ""}`;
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
      says: `${what}${dataset.name ? ` of ${dataset.name}` : ""} over ${axisLabel(dataset)} from ${rounded(axis[0], 6)} to ${rounded(axis[cols - 1], 6)}, with values ${extent ? `from ${rounded(extent[0], 4)} to ${rounded(extent[1], 4)}` : "that are all missing"}${by}.`,
      tables,
      info: { numSpectra: rows, numDrawn: drawn, axisRange: [first, last], exclude: ranges, colorKind: colour.kind },
    };
  }

  // Each on copies of what it is given, taken as it is called.
  return Object.fromEntries(Object.entries({ spectra }).map(([name, make]) => [name, async (...given) => make(...given.map((value) => stable(value)))]));
}

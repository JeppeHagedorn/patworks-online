#!/usr/bin/env node
// The functions of pw.plots (web/plots.js), which make figures, and the form of
// a figure (faultOf() and csvOf() of web/figure.js), without drawing one: that
// is tools/check_figures_page.mjs.
//
//   node tools/check_plots.mjs
//
// For every function: what PATworks' tests state of its plot, and what
// Matplotlib drew for the source PATworks was ported from
// (plots_patworks.json, tools/extract_plots_fixtures.py); its own numbers
// against NumPy (plots_reference.json, tools/make_plots_reference.py); that the
// figure can be drawn, that its domains hold all that is drawn, and that its
// table has the numbers it was given; what it refuses, and how; that a caller
// who changes the data after a call, the first or a later one, changes no
// figure. The options are tried with their defaults in tools/check_library.mjs.

import { readFileSync } from "node:fs";
import { LIMITS, csvCell, csvOf, faultOf, words } from "../web/figure.js";
import { LIMITS as KEPT } from "../web/plots.js";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { atStart, laterParts, saidBy, without } from "./later_parts.mjs";

const root = new URL("..", import.meta.url);
const text = (path) => readFileSync(new URL(path, root), "utf8");
const json = (path) => JSON.parse(text(path));
const pw = await loadEngine();
const { check, within, refusal, finish, called } = familyChecks(pw);

const fixtures = "crates/patworks-core/tests/fixtures/";
const upstream = json(`${fixtures}plots_patworks.json`);
const reference = json(`${fixtures}plots_reference.json`);
const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");

const same = (a, b) => a.length === b.length && Array.prototype.every.call(a, (v, i) => Object.is(v, b[i]));
const is = (what, observed, wanted) => check(what, JSON.stringify(observed) === JSON.stringify(wanted), `${JSON.stringify(observed)?.slice(0, 400)}, not ${JSON.stringify(wanted)?.slice(0, 400)}`);
const apart = (a, b) => (a.length === b.length ? Array.prototype.reduce.call(a, (worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0) : Infinity);
const rowOf = ({ matrix }, i) => Array.from(matrix.values.slice(i * matrix.columns.length, (i + 1) * matrix.columns.length));
const column = (table, name) => table.columns.find((c) => c.name === name)?.values;
const marksOf = (figure, kind) => figure.panels.flatMap(({ marks }) => marks.filter(({ mark }) => mark === kind));
const labels = ({ legend }) => legend.map(({ label }) => label);
/** A made-up study: `cols` channels on a rising axis, each value its row and its channel. */
const small = (rows, cols, more = {}) =>
  new pw.Dataset({ name: "small", axis: Float64Array.from({ length: cols }, (_, j) => 100 + 10 * j), axisName: "wavelength", axisUnit: "nm", X: Float64Array.from({ length: rows * cols }, (_, k) => Math.floor(k / cols) + (k % cols) / 10), y: Float64Array.from({ length: rows }, (_, i) => i + 0.5), ids: Array.from({ length: rows }, (_, i) => `s${i + 1}`), roles: Array(rows).fill("calibration"), sourceRows: Array.from({ length: rows }, (_, i) => i), ...more });

// ------------------------------------------------------------------- files

console.log("\nThe files\n");
check("plots.js loads with the first figure a script makes, and figure.js with the first that is shown: neither at the start", laterParts.includes("plots.js") && !atStart().has("plots.js") && !atStart().has("figure.js"));
{
  const said = await without("plots.js", (other) => saidBy(other.plots.spectra(cal)));
  check("without the file the call says which is missing and what to do", /^\w+: The functions that make figures .*plots\.js/.test(said) || (said.includes("The functions that make figures") && /offline|network/.test(said)), said);
}
is("one figure holds as much for the functions as for the drawing", KEPT, LIMITS);
{
  const own = (source, name) => new RegExp(`^(?:export )?const ${name} = \\(value\\) => \\{$[^]*?^\\};$`, "m").exec(source)?.[0].replace("export ", "");
  const theirs = new Function(`${own(text("web/app.js"), "csvCell")} return csvCell;`)();
  const odd = ["plain", "", "a,b", 'a "b"', "two\nlines", "=1+1", "+3", "-3", "-1e3", "-1+2", "@x", "'x", "'=x", "\tx", "\rx", "S-1", "+", "-", "0.5", "-.5", " -1", "Ü", "=\"a\",b"];
  is(`text goes into a CSV file by the page's own rule, for ${odd.length} awkward ones`, odd.map(csvCell), odd.map(theirs));
}

// -------------------------------------------------------------------- form

console.log("\nThe form of a figure\n");
/** A figure with everything a mark can have. */
const whole = () => ({
  figure: 1, kind: "example", title: "Example", subtitle: "two panels", says: "Three lines and a band.",
  panels: [
    { title: "One", x: { label: "x", domain: [0, 3] }, y: { label: "y", domain: [0, 9] }, marks: [
      { mark: "span", from: [1], to: [2], colour: "muted" },
      { mark: "band", x: [0, 1, 2, 3], low: [0, 1, 2, 3], high: [1, 2, 3, NaN], colour: 1 },
      { mark: "lines", x: [0, 1, 2, 3], y: [1, 2, 3, 4, 5, NaN, 7, 8], count: 2, colour: [1, "missing"], names: ["a", "b"], rows: [1, 0] },
    ] },
    { x: { label: "x", domain: [3, 0] }, y: { label: "", domain: [0, 1] }, scale: { map: "sequential", domain: [0, 1], label: "z" }, marks: [{ mark: "lines", x: [0, 3], y: [0, 1], count: 1, values: [0.5] }] },
  ],
  legend: [{ label: "a", colour: 1, shape: "line" }, { label: "band", colour: "ink", shape: "area" }],
  card: ["R² 0.98"], note: "One value is missing.",
  tables: [{ name: "Lines", columns: [{ name: "Name", values: ["b", "a"] }, { name: "Drawn", values: [true, false] }], matrix: { columns: [1, 2], values: [1, NaN, -3, 1 / 3] } }],
  info: {},
});
is("a figure with two panels, every mark and a table has no fault", faultOf(whole()), null);
{
  const [one, two] = [(figure) => figure.panels[0], (figure) => figure.panels[1]];
  const lines = (figure) => one(figure).marks[2];
  const faults = {
    "no figure": [() => "text", /no figure/],
    "another form": [(f) => ((f.figure = 2), f), /form 1, not 2/],
    "no kind": [(f) => (delete f.kind, f), /kind/],
    "a kind that is no name of a file": [(f) => ((f.kind = "../x"), f), /kind/],
    "a title that is no text": [(f) => ((f.title = 3), f), /title/],
    "nothing said for who cannot see it": [(f) => ((f.says = ""), f), /says/],
    "no panels": [(f) => ((f.panels = []), f), /1 to 12 panels/],
    "13 panels": [(f) => ((f.panels = Array(13).fill(one(f))), f), /1 to 12 panels/],
    "5 lines on the card": [(f) => ((f.card = ["1", "2", "3", "4", "5"]), f), /at most 4/],
    "no label on an axis": [(f) => (delete one(f).x.label, f), /x axis of panel 1 has no label/],
    "a domain of one number": [(f) => ((two(f).y.domain = [1, 1]), f), /y axis of panel 2/],
    "a domain without an end": [(f) => ((one(f).y.domain = [0, Infinity]), f), /y axis of panel 1/],
    "a scale without a label": [(f) => (delete two(f).scale.label, f), /scale of panel 2/],
    "another map": [(f) => ((two(f).scale.map = "rainbow"), f), /scale of panel 2/],
    "no marks": [(f) => ((one(f).marks = []), f), /no marks/],
    "a mark that is none": [(f) => ((one(f).marks[0].mark = "pie"), f), /no mark "pie"/],
    "a colour of its own": [(f) => ((one(f).marks[1].colour = "#ff0000"), f), /colour that is none/],
    "an eighth series": [(f) => ((lines(f).colour = [1, 8]), f), /colour that is none/],
    "a colour too few": [(f) => ((lines(f).colour = [1]), f), /1 values in colour, not 2/],
    "a name too many": [(f) => (lines(f).names.push("c"), f), /3 values in names, not 2/],
    "a value too few": [(f) => (lines(f).y.pop(), f), /7 values in y, not 8/],
    "a gap in the axis": [(f) => ((lines(f).x[1] = NaN), f), /x that is no number/],
    "no number of lines": [(f) => (delete lines(f).count, f), /count/],
    "values without a scale": [(f) => (delete two(f).scale, f), /no scale/],
    "a row that is not in the table": [(f) => ((lines(f).rows = [0, 2]), f), /row that its table does not have/],
    "a band of two lengths": [(f) => (one(f).marks[1].low.pop(), f), /3 values in low, not 4/],
    "a span without an end": [(f) => ((one(f).marks[0].to = []), f), /0 values in to, not 1/],
    "columns of two lengths": [(f) => (f.tables[0].columns[1].values.pop(), f), /different lengths/],
    "a wide part of another length": [(f) => (f.tables[0].matrix.values.pop(), f), /2 rows/],
    "a legend without a colour": [(f) => (delete f.legend[0].colour, f), /legend/],
    "more than one can draw": [(f) => (Object.assign(lines(f), { x: new Float64Array(2), y: new Float64Array(2 * (LIMITS.values / 2 + 1)), count: LIMITS.values / 2 + 1, colour: 1, names: undefined, rows: undefined }), f), /too many to draw/],
  };
  const missed = Object.entries(faults).flatMap(([what, [spoil, told]]) => (told.test(faultOf(spoil(whole())) ?? "") ? [] : [`${what}: ${faultOf(spoil(whole()))}`]));
  is(`${Object.keys(faults).length} faults are told, each in a sentence that names it`, missed, []);
}
is("the numbers of a table as CSV: every digit, a gap as an empty cell, yes and no, no formula", csvOf({ name: "t", columns: [{ name: "Name", values: ["=A1", "b"] }, { name: "Drawn", values: [true, false] }], matrix: { columns: [400.5, 2], values: [1 / 3, NaN, -3, 0] } }), ["Name,Drawn,400.5,2\n", "'=A1,yes,0.3333333333333333,\n", "b,no,-3,0\n"]);
is("... and to read: six figures, a true minus sign", [1 / 3, -1234567.8, 2e-7, NaN, true, null, "a"].map(words), ["0.333333", "−1234570", "2.0000e−7", "–", "yes", "", "a"]);

// ----------------------------------------------------------------- spectra

/** What holds for every figure of a function. */
function sound(what, figure) {
  const faults = [faultOf(figure)].filter(Boolean);
  const within = ([a, b], values) => Array.prototype.every.call(values, (v) => !Number.isFinite(v) || (v >= Math.min(a, b) && v <= Math.max(a, b)));
  for (const [k, { x, y, marks }] of figure.panels.entries()) for (const mark of marks) if (!within(x.domain, mark.x ?? [...mark.from, ...mark.to]) || !within(y.domain, mark.y ?? [...(mark.low ?? []), ...(mark.high ?? [])])) faults.push(`panel ${k + 1} does not hold its ${mark.mark}`);
  if (!figure.tables.length) faults.push("no table");
  if (/NaN|undefined|Infinity|\bnull\b/.test([figure.title, figure.subtitle, figure.says, figure.note, ...labels(figure), ...figure.panels.flatMap(({ x, y, scale }) => [x.label, y.label, scale?.label])].join(" "))) faults.push(`it says ${JSON.stringify([figure.subtitle, figure.says, figure.note, ...labels(figure)])}`);
  if (JSON.stringify(structuredClone(figure)) !== JSON.stringify(figure)) faults.push("it does not go through a message");
  check(`${what}: it can be drawn, and its axes hold all of it`, !faults.length, faults.join("; "));
}
const { spectra } = pw.plots;

console.log(`\nplots.spectra(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const { data, cases, refused } = upstream.spectra;
  const make = (change = {}, signal) => {
    const at = (rows, values, gone) => values.map((v, i) => (rows?.includes(i + 1) ? gone : v));
    const batch = at(change.Batch?.rows, data.Batch.map((v) => (change.Batch?.text ? `batch ${v}` : v)), null);
    const dataset = new pw.Dataset({ name: data.name, axis: Float64Array.from(data.axis), axisName: data.axisName, axisUnit: data.axisUnit, X: Float64Array.from(data.X.flat()), y: Float64Array.from(at(change.y?.rows, data.y, NaN)), ids: data.ids, roles: data.roles, sourceRows: data.ids.map((_, i) => i), responseName: data.responseName, responseUnit: data.responseUnit, ...(signal && { source: { spectra: data.ids.map(() => ({ yUnits: signal.toUpperCase() })) } }) });
    return dataset.withSamples([{ name: "Batch", values: batch }]);
  };
  for (const { name, options, change, signal, expect = {}, error } of cases) {
    const dataset = make(change, signal);
    const given = Array.isArray(options.colorBy) ? { ...options, colorBy: options.colorBy.map((v) => v ?? NaN) } : options;
    if (error) {
      const said = await refusal(() => spectra(dataset, given));
      check(`${name}: refused, ${error}`, said.endsWith(`(${error})`), said);
      continue;
    }
    const figure = await spectra(dataset, given);
    sound(name, figure);
    const [table, second] = figure.tables;
    const [{ x, y, scale }] = figure.panels;
    const [line] = marksOf(figure, "lines");
    const missing = column(table, "Missing")?.flatMap((gone, i) => (gone ? [i + 1] : []));
    const observed = {
      samples: () => column(table, "Sample"), xLabel: () => x.label, yLabel: () => y.label, lines: () => line.count, title: () => figure.title, axisRange: () => figure.info.axisRange,
      colorKind: () => figure.info.colorKind, scaleLabel: () => scale.label, legend: () => labels(figure), legendCount: () => figure.legend.length, groups: () => column(table, "Group"), n: () => column(table, "N"),
      regions: () => marksOf(figure, "span")[0].from.length, missing: () => missing,
    };
    const faults = Object.entries(expect).flatMap(([key, wanted]) => {
      if (key in observed) return JSON.stringify(observed[key]()) === JSON.stringify(wanted) ? [] : [`${key} is ${JSON.stringify(observed[key]())}`];
      if (key === "subtitleHas") return figure.subtitle.includes(wanted) ? [] : [`the subtitle is ${figure.subtitle}`];
      if (key === "legendHas") return labels(figure).includes(wanted) ? [] : [`the legend is ${labels(figure)}`];
      if (key === "missingGroup") return expect.missing.every((row) => table.columns[1].values[row - 1] === wanted && line.colour[row - 1] === "missing") ? [] : ["they are not grey, or not called so"];
      if (key === "grey") return wanted.every((row) => Number.isNaN(line.values[row - 1])) && line.values.filter(Number.isNaN).length === wanted.length ? [] : ["they have a value on the scale"];
      if (key === "lowest") return wanted.every((row) => line.values[row - 1] === scale.domain[0]) ? [] : ["they are not the lowest"];
      // (blue is the colour of the calibration set there, the first series here)
      if (key === "firstLineIs") return line.colour[0] === 1 && figure.legend[0].label === wanted && figure.legend[0].colour === 1 ? [] : ["another colour"];
      if (key === "firstMean") return apart(rowOf(table, 0), wanted) <= expect.meanTol && second.name === "SD" ? [] : [`the mean is off by ${apart(rowOf(table, 0), wanted)}`];
      return key === "meanTol" ? [] : [`${key} is not looked at`];
    });
    check(`${name}: ${Object.keys(expect).join(", ")}`, !faults.length, faults.join("; "));
  }
  const said = await refusal(() => new pw.Dataset({ name: "wrong", axis: refused.axis, X: Float64Array.from(refused.X.flat()), y: [1, 2], ids: ["a", "b"], roles: ["calibration", "calibration"], sourceRows: [0, 1] }));
  check("spectra of another length than their axis make no dataset, so no figure", said.startsWith("SHAPE_MISMATCH"), said);
}

console.log(`\nplots.spectra(): what Matplotlib drew (${upstream.drawn.sourceCommit.slice(0, 7)}, Matplotlib ${upstream.drawn.matplotlib})\n`);
for (const { name, inputs: [axis, X], options, renderOptions, legend, lines } of upstream.drawn.cases.filter(({ className }) => className === "SpectraPlot")) {
  // The names of the lines are the ids of the samples here, and a part of the axis is a dataset of its own.
  const ids = options.Labels ?? X.map((_, i) => `Spectrum ${i}`);
  const dataset = new pw.Dataset({ name, axis: Float64Array.from(axis), axisName: "X-axis", X: Float64Array.from(X.flat()), y: new Float64Array(X.length).fill(NaN), ids, roles: ids.map(() => "calibration"), sourceRows: ids.map((_, i) => i) });
  const [from, to] = renderOptions.XLim ?? [axis[0], axis.at(-1)];
  const figure = await spectra(dataset.window(from, to), options.ColorBy ? { colorBy: options.ColorBy } : {});
  sound(name, figure);
  const [line] = marksOf(figure, "lines");
  const kept = axis.flatMap((v, j) => (v >= from && v <= to ? [j] : []));
  // (Groups are drawn one after the other there; here the lines stand in the order of the samples.)
  const order = ids.map((_, i) => i).sort((a, b) => (Array.isArray(line.colour) ? line.colour[a] - line.colour[b] : 0) || a - b);
  const drawn = order.map((i) => Array.from(line.y.slice(i * kept.length, (i + 1) * kept.length)));
  // (there each line of a group carries its label once, and the others begin with an underscore)
  const named = options.ColorBy ? (typeof options.ColorBy[0] === "string" ? labels(figure) : []) : line.names;
  check(`${name}: the same ${lines.length} lines, value for value, with the same names`, JSON.stringify([Array.from(line.x), drawn, named]) === JSON.stringify([kept.map((j) => axis[j]), lines.map(({ y }) => kept.map((j) => y[j])), legend]), JSON.stringify([named, legend]));
  if (options.ColorMode === "continuous") is(`${name}: on a scale from the lowest to the highest`, [figure.panels[0].scale.domain, Array.from(line.values)], [[Math.min(...options.ColorBy), Math.max(...options.ColorBy)], options.ColorBy]);
}

console.log("\nplots.spectra(): the mean of each group, against NumPy\n");
{
  const { every, byRole, byClass, gap } = reference.spectra;
  const classes = Array.from(beer.y, (v) => (v < 10.6 ? "low" : v < 11.5 ? "medium" : "high"));
  for (const [what, colorBy, wanted] of [["by part of the study", "role", byRole], ["by class of the reference value", classes, byClass]]) {
    const figure = await spectra(beer, { colorBy, summary: "mean" });
    sound(what, figure);
    const [mean, sd] = figure.tables;
    is(`${what}: the groups and their sizes`, [mean.name, sd.name, column(mean, "Group").toSorted(), wanted.map(({ group }) => column(mean, "N")[column(mean, "Group").indexOf(group)])], ["Mean", "SD", wanted.map(({ group }) => group).toSorted(), wanted.map(({ n }) => n)]);
    let [means, sds, sums] = [0, 0, 0];
    for (const { group, mean: m, sd: s, sumOfMeans, sumOfSDs } of wanted) {
      const k = column(mean, "Group").indexOf(group);
      const [a, b] = [rowOf(mean, k), rowOf(sd, k)];
      const some = (list) => list.filter((_, j) => j % every === 0);
      const sum = (list) => list.reduce((total, v) => total + v, 0);
      [means, sds, sums] = [Math.max(means, apart(some(a), m)), Math.max(sds, apart(some(b), s)), Math.max(sums, Math.abs(sum(a) / sumOfMeans - 1), Math.abs(sum(b) / sumOfSDs - 1))];
    }
    within(`${what}: the means`, means, 1e-13);
    within(`${what}: the standard deviations (n - 1)`, sds, 1e-13);
    within(`${what}: the sums over all ${beer.cols} wavelengths, relative`, sums, 1e-12);
    // What is drawn is what the table has.
    const [line] = marksOf(figure, "lines");
    const bands = marksOf(figure, "band");
    const off = bands.map(({ low, high }, k) => Math.max(apart(low, rowOf(mean, k).map((v, j) => v - rowOf(sd, k)[j])), apart(high, rowOf(mean, k).map((v, j) => v + rowOf(sd, k)[j]))));
    check(`${what}: drawn are the lines of the table, and bands of one standard deviation around them`, same(line.y, mean.matrix.values) && bands.length === wanted.length && off.every((v) => v === 0), String(off));
  }
  const X = beer.X.slice();
  X.fill(NaN, gap.row * beer.cols + gap.from, gap.row * beer.cols + gap.to);
  const { tables: [mean, sd], note } = await spectra(new pw.Dataset({ ...beer, X }), { colorBy: "role", summary: "mean" });
  const gone = (table, k) => rowOf(table, k).flatMap((v, j) => (Number.isNaN(v) ? [j] : []));
  is("a gap in one spectrum is a gap in the mean and the deviation of its group, and nowhere else", [gone(mean, 0), gone(sd, 0), gone(mean, 1), gone(sd, 1)], [gap.missing.calibration, gap.missing.calibration, gap.missing.test, gap.missing.test]);
  check("... and the note says so", note === "1 spectrum has gaps; where one has, the mean of its group has one too.", note);
  const { tables: [, alone], panels } = await spectra(cal.take([3]), { summary: "mean" });
  check("the standard deviation of a single spectrum is 0, as in PATworks, and has no band", alone.matrix.values.every((v) => v === 0) && panels[0].marks.every(({ mark }) => mark !== "band"));
}

console.log("\nplots.spectra(): every spectrum\n");
{
  const figure = await spectra(cal);
  sound("the calibration", figure);
  const [line] = marksOf(figure, "lines");
  const [{ columns, matrix }] = figure.tables;
  check("the lines and the table are the values of the dataset, bit for bit, under the names of its samples", same(line.y, cal.X) && same(matrix.values, cal.X) && same(line.x, cal.axis) && same(matrix.columns, cal.axis) && same(columns[0].values, cal.ids) && same(line.names, cal.ids));
  check("both are one array, which a message sends once", line.y.buffer === matrix.values.buffer);
  is("without colorBy: one colour, no legend, no columns for it", [figure.legend, columns.length, line.colour, figure.info], [[], 1, 1, { numSpectra: 40, numDrawn: 40, axisRange: [400, 2250], exclude: [], colorKind: "none" }]);
  is("it says what it is", [figure.kind, figure.title, figure.subtitle, figure.panels[0].x.label, figure.panels[0].y.label], ["spectra", "Spectra", "beer (calibration, n = 40)", "Wavelength (nm)", "Signal"]);
  is("... and in one sentence for who cannot see it", figure.says, `40 spectra of beer over Wavelength (nm) from 400 to 2250, with values from ${[Math.min, Math.max].map((end) => String(+cal.X.reduce((a, b) => end(a, b)).toPrecision(4))).join(" to ")}.`);
  const other = await spectra(cal, { title: "Mine", subtitle: "" });
  is("title and subtitle take the place of its own", [other.title, other.subtitle], ["Mine", ""]);
  const falling = await spectra(new pw.Dataset({ ...cal, axis: cal.axis.slice().reverse() }));
  is("a falling axis is drawn falling", [falling.panels[0].x.domain, falling.info.axisRange], [[2250, 400], [400, 2250]]);
  sound("one spectrum of one channel", await spectra(small(1, 1), { colorBy: "response" }));
  sound("spectra that are all the same", await spectra(small(3, 4, { X: new Float64Array(12) })));
}
{
  // Ranges.
  const spans = async (exclude) => {
    const figure = await spectra(cal, { exclude });
    sound(`exclude: ${JSON.stringify(exclude)}`, figure);
    return [marksOf(figure, "span").map(({ from, to }) => from.map((v, i) => [v, to[i]])).flat(), figure.info.exclude, labels(figure)];
  };
  is("a range to shade, also written backwards", await spans([1500, 1400]), [[[1400, 1500]], [[1400, 1500]], ["Excluded"]]);
  is("several, cut to the axis; one outside of it shades nothing", await spans([[300, 500], [2300, 2400]]), [[[400, 500]], [[300, 500], [2300, 2400]], ["Excluded"]]);
  is("none", await spans([]), [[], [], []]);
  const { tables: [{ matrix }] } = await spectra(cal, { exclude: [1400, 1500] });
  check("what is shaded stays in the numbers", same(matrix.values, cal.X));
}

console.log("\nplots.spectra(): colours\n");
{
  const by = async (colorBy, dataset = cal, more = {}) => {
    const figure = await spectra(dataset, { colorBy, ...more });
    sound(`colorBy: ${typeof colorBy === "string" ? colorBy : `a list of ${typeof colorBy[0]}s`}`, figure);
    const [{ colour, values }] = marksOf(figure, "lines");
    return { figure, kind: figure.info.colorKind, legend: figure.legend.map(({ label, colour }) => [label, colour]), colour, values, scale: figure.panels[0].scale, note: figure.note };
  };
  const response = await by("response");
  is("the response: a scale with its name and unit, from the lowest to the highest value", [response.kind, response.scale, response.legend], ["continuous", { map: "sequential", domain: [Math.min(...cal.y), Math.max(...cal.y)], label: "Original extract (% Plato)" }, []]);
  check("... each line at its own value", same(response.values, cal.y));
  check('... the same by its name, in any case, and as "y"', same((await by("ORIGINAL EXTRACT")).values, cal.y) && same((await by("y")).values, cal.y));
  is("the parts of a study have the colours that the page gives them", (await by("role", beer)).legend, [["calibration", 1], ["test", 3]]);
  is("... in their order, whatever that of the file, before others", (await by(["test", "Validation", "later", "calibration"], small(4, 3))).legend, [["calibration", 1], ["Validation", 2], ["test", 3], ["later", 4]]);
  is("text is groups, in the order it comes", (await by(["b", "a", "b", "c"], small(4, 3))).legend, [["b", 1], ["a", 2], ["c", 3]]);
  is("at most 10 different whole numbers are groups, by size", (await by([10, 2, 2, 1], small(4, 3))).legend, [["1", 1], ["2", 2], ["10", 3]]);
  is("11 of them are a scale, and so is one that is not whole", [(await by(Array.from({ length: 11 }, (_, i) => i), small(11, 3))).kind, (await by([1, 2, 2.5, 3], small(4, 3))).kind], ["continuous", "continuous"]);
  const nine = await by(["a", "b", "c", "d", "e", "f", "g", "h", "i", "a"], small(10, 3));
  is("from the eighth group on they are grey, together in the legend", [nine.legend.at(-1), nine.legend.length, nine.colour.slice(6)], [["Other (2 groups)", "muted"], 8, [7, "muted", "muted", 1]]);
  const gaps = await by(["a", "", null, "b"], small(4, 3));
  is("text that is missing is a grey group of its own, last", [gaps.legend, gaps.colour], [[["a", 1], ["b", 2], ["(missing)", "missing"]], [1, "missing", "missing", 2]]);
  const holes = await by([0.5, NaN, null, 2], small(4, 3));
  is("numbers that are missing are grey, not the lowest of the scale", [holes.legend, Array.from(holes.values, String), holes.scale.domain], [[["(missing)", "missing"]], ["0.5", "NaN", "NaN", "2"], [0.5, 2]]);
  const none = await by([NaN, NaN], small(2, 3));
  check("a list without any value draws all in grey and says so", none.colour?.every((colour) => colour === "missing") && /No sample has a value/.test(none.note), JSON.stringify([none.colour, none.note]));
  const start = Date.UTC(2026, 0, 31, 14, 5);
  const times = small(3, 3).withSamples([{ name: "Measured", type: "time", values: ["2026-01-31 14:05", "2026-01-31 20:05", null] }]);
  const hours = await by("Measured", times);
  is("times are hours after the first", [Array.from(hours.values, String), hours.scale.label], [["0", "6", "NaN"], "Measured: hours after 2026-01-31 14:05"]);
  const days = await by([0, 24, 240].map((h) => new Date(start + h * 3600000)), small(3, 3));
  is("... days, where they lie further apart than three", [Array.from(days.values), days.scale.label], [[0, 1, 10], "Time: days after 2026-01-31T14:05:00.000Z"]);
  const labelled = small(4, 3, { groups: ["1", "1", "2", "2"], groupName: "Lot", classes: ["x", "y", "x", "y"], className: "Kind" });
  is('"group" and "class" are the batches and the classes, by the names of their columns in the table', [(await by("group", labelled)).figure.tables[0].columns[1].name, (await by("class", labelled)).figure.tables[0].columns[1].name, (await by("Kind", labelled)).legend], ["Lot", "Kind", [["x", 1], ["y", 2]]]);
  const mean = await by("response", cal, { summary: "mean" });
  is("of values that are no groups there is one mean, and the note says why", [column(mean.figure.tables[0], "Group"), column(mean.figure.tables[0], "N"), /no groups/.test(mean.note)], [["All"], [40], true]);
  const raman = await spectra(small(2, 3, { axisName: "Raman shift", axisUnit: "cm-1" }));
  is("over a Raman shift the signal is called intensity", raman.panels[0].y.label, "Intensity");
}

console.log("\nplots.spectra(): more spectra than can be told apart\n");
{
  // 300 spectra: 240 of a, 57 of b, 3 of c.
  const rows = 300;
  const kinds = Array.from({ length: rows }, (_, i) => (i < 240 ? "a" : i < 297 ? "b" : "c"));
  const many = small(rows, 5);
  const figure = await spectra(many, { colorBy: kinds });
  sound("300 spectra", figure);
  const [line, middle] = marksOf(figure, "lines");
  const [table] = figure.tables;
  const drawn = column(table, "Drawn").flatMap((yes, i) => (yes ? [i] : []));
  is("200 are drawn, by the share of each group, and none is left out", ["a", "b", "c"].map((kind) => drawn.filter((i) => kinds[i] === kind).length), [160, 38, 2]);
  check("... the first and the last of each among them", [0, 239, 240, 296, 297, 299].every((i) => drawn.includes(i)), drawn.join());
  check("... each with its own values, name and row of the table", line.count === 200 && same(line.rows, drawn) && line.rows.every((row, k) => line.names[k] === many.ids[row] && same(line.y.slice(k * 5, k * 5 + 5), many.X.slice(row * 5, row * 5 + 5))));
  const mean = Array.from({ length: 5 }, (_, j) => (rows - 1) / 2 + j / 10);
  const sd = Math.sqrt((rows * (rows + 1)) / 12); // of 0, 1, ..., n - 1, with n - 1
  const [band] = marksOf(figure, "band");
  within("the mean of all and its band of one standard deviation, by their formulas", Math.max(apart(middle.y, mean), apart(band.low, mean.map((v) => v - sd)), apart(band.high, mean.map((v) => v + sd))), 1e-11);
  check("the table has every one", same(table.matrix.values, many.X) && column(table, "Sample").length === rows);
  is("it says so, under the title and below", [figure.subtitle, figure.note, figure.info.numDrawn], ["small (calibration, n = 300)  ·  200 of 300 drawn", "200 of 300 spectra are drawn, evenly spread over each group; the table has all. maxLines draws up to 1000.", 200]);
  const all = await spectra(many, { maxLines: 300 });
  is("with maxLines at their number all are drawn, without a mean", [marksOf(all, "lines").map(({ count }) => count), marksOf(all, "band").length, all.note], [[300], 0, undefined]);
  const one = await spectra(many, { maxLines: 1 });
  sound("one of 300", one);
  const few = await spectra(many, { maxLines: 2, colorBy: kinds });
  sound("two of three groups", few);
  is("fewer lines than groups: the first groups have one each", marksOf(few, "lines")[0].rows.map((row) => kinds[row]), ["a", "b"]);
  // What a figure may hold: 1000 of 1100 spectra of 5000 channels would be twice too many.
  const large = new pw.Dataset({ ...small(1100, 5000) });
  const cut = await spectra(large, { maxLines: 1000 });
  is("so many channels that fewer fit: as many as one figure holds", [faultOf(cut), cut.info.numDrawn, (await spectra(large, { maxLines: 1000, summary: "mean", colorBy: large.ids })).info.numDrawn], [null, 497, 500]);
}

console.log("\nplots.spectra(): what it refuses\n");
{
  const refusals = {
    "no dataset": [[undefined], /^INVALID_OPTION: .*takes a dataset.*got undefined/],
    "a matrix": [[[[1, 2]]], /^INVALID_OPTION: .*takes a dataset.*got a list/],
    "an object that is none": [[{ X: [1] }], /^INVALID_OPTION: .*an object that is none/],
    "options that are none": [[cal, "role"], /^INVALID_OPTION/],
    "an option of another name": [[cal, { colourBy: "role" }], /^INVALID_OPTION: .*colourBy/],
    "an option of PATworks that only writes a label": [[cal, { yLabel: "Absorbance" }], /^INVALID_OPTION: .*yLabel/],
    "a summary that is none": [[cal, { summary: "median" }], /^INVALID_OPTION: summary .* "none" or "mean"; got "median"/],
    "no lines": [[cal, { maxLines: 0 }], /^INVALID_OPTION: maxLines .* 1 to 1000; got 0/],
    "half a line": [[cal, { maxLines: 1.5 }], /^INVALID_OPTION: maxLines/],
    "too many lines": [[cal, { maxLines: 1001 }], /^INVALID_OPTION: maxLines/],
    "a range with one end": [[cal, { exclude: [1400] }], /^INVALID_OPTION: exclude/],
    "a range that is none": [[cal, { exclude: [[1400, "b"]] }], /^INVALID_OPTION: exclude/],
    "a title that is no text": [[cal, { title: 3 }], /^INVALID_OPTION: title .*got 3/],
    "a colour by a number": [[cal, { colorBy: 3 }], /^INVALID_OPTION: colorBy .*got 3.*\(patworks:plot:ColorBy\)/],
    "a list of another length": [[cal, { colorBy: [1, 2] }], /^SHAPE_MISMATCH: colorBy .*40, not 2\. \(patworks:plot:ColorBy\)/],
    "a column that is not there": [[cal, { colorBy: "Batch" }], /^NO_COLUMN: .*"Batch" is not the response \(original extract\) nor a column of the samples \(.*\(patworks:plot:ColorBy\)/i],
  };
  const missed = [];
  for (const [what, [given, told]] of Object.entries(refusals)) if (!told.test(await refusal(() => spectra(...given)))) missed.push(`${what}: ${await refusal(() => spectra(...given))}`);
  is(`${Object.keys(refusals).length} calls are refused, each with its reason`, missed, []);
}

// ------------------------------------------------------ what a caller changes

await called("plots.spectra(): the arguments of a call", (d) => pw.plots.spectra(d, { colorBy: "response" }), { data: cal });
{
  /** The figure of a call whose data and options change right after it, and of one left alone. */
  const both = async (module) => {
    const given = () => [new module.Dataset({ ...cal, X: cal.X.slice(), y: cal.y.slice() }), { colorBy: Array.from(cal.y), exclude: [[1400, 1500]] }];
    const changed = given();
    const coming = module.plots.spectra(...changed);
    changed[0].X.fill(0);
    changed[1].colorBy.fill(0);
    changed[1].exclude[0][0] = 500;
    changed[1].summary = "mean";
    return [JSON.stringify(await coming), JSON.stringify(await module.plots.spectra(...given()))];
  };
  const [first, later] = [await without("no such file", both), await both(pw)];
  check("a change right after the first call, while plots.js is still loading, does not reach its figure", first[0] === first[1]);
  check("... nor right after a later one", later[0] === later[1]);
}

finish("plots.js and the form of its figures passed.");

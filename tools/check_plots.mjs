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
// against NumPy and SciPy (plots_reference.json, tools/make_plots_reference.py); that the
// figure can be drawn, that its domains hold all that is drawn, and that its
// table has the numbers it was given; what it refuses, and how; that a caller
// who changes the data after a call, the first or a later one, changes no
// figure. The options are tried with their defaults in tools/check_library.mjs.

import { readFileSync } from "node:fs";
import { LIMITS, THEMES, csvCell, csvOf, faultOf, words } from "../web/figure.js";
import { LIMITS as KEPT } from "../web/plots.js";
import { familyChecks, loadEngine } from "./family_checks.mjs";
import { run } from "./library_engine.mjs";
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
  figure: 1, kind: "example", title: "Example", subtitle: "three panels", says: "Three lines and a band, points, bars and intervals.",
  panels: [
    { title: "One", x: { label: "x", domain: [0, 3] }, y: { label: "y", domain: [0, 9] }, marks: [
      { mark: "span", from: [1], to: [2], colour: "muted" },
      { mark: "band", x: [0, 1, 2, 3], low: [0, 1, 2, 3], high: [1, 2, 3, NaN], colour: 1 },
      { mark: "lines", x: [0, 1, 2, 3], y: [1, 2, 3, 4, 5, NaN, 7, 8], count: 2, colour: [1, "missing"], names: ["a", "b"], labels: ["a", ""], rows: [1, 0] },
    ] },
    { x: { label: "x", domain: [3, 0] }, y: { label: "", domain: [0, 1] }, scale: { map: "sequential", domain: [0, 1], label: "z" }, marks: [{ mark: "lines", x: [0, 3], y: [0, 1], count: 1, values: [0.5], dash: true }, { mark: "points", x: [1, 2], y: [0, NaN], values: [0, NaN] }] },
    { x: { label: "x", domain: [0, 3], whole: true }, y: { label: "y", domain: [-1, 9] }, height: 300, aspect: "equal", marks: [
      { mark: "bars", at: [1, 2], to: [3, NaN], from: [0, 1], thick: 0.5, touching: true, colour: [2, 3], names: ["a", "b"], table: 0 },
      { mark: "bars", at: [1, 2], to: [3, 4], direction: "h" },
      { mark: "rule", axis: "y", at: 0 }, { mark: "rule", slope: 1, intercept: 0, colour: "reference" }, { mark: "rule", axis: "x", at: 2, colour: "limit", dash: true }, { mark: "rule", axis: "x", at: 1, colour: "zero" },
      { mark: "errors", x: [1, 2], y: [2, 3], low: [1, NaN], high: [3, 4], names: ["a", "b"], rows: [1, 0] },
      { mark: "points", x: [1, 2], y: [2, 3], colour: [1, "muted"], shape: ["circle", "diamond"], labels: ["a", ""], names: ["a", "b"], rows: [1, 0], area: [1, 4] },
    ] },
  ],
  legend: [{ label: "a", colour: 1, shape: "line" }, { label: "band", colour: "ink", shape: "band" }, { label: "limit", colour: "limit", shape: "dash" }, { label: "b", colour: 3, shape: "triangle" }],
  card: ["R² 0.98"], note: "One value is missing.",
  tables: [{ name: "Lines", columns: [{ name: "Name", values: ["b", "a"] }, { name: "Drawn", values: [true, false], quiet: true }], matrix: { columns: [1, 2], values: [1, NaN, -3, 1 / 3] } }],
  info: {},
});
is("a figure with three panels, every mark and a table has no fault", faultOf(whole()), null);
{
  const [one, two, three] = [0, 1, 2].map((k) => (figure) => figure.panels[k]);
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
    "a label too many": [(f) => (lines(f).labels.push("c"), f), /3 values in labels, not 2/],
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
    "a legend of another shape": [(f) => ((f.legend[3].shape = "star"), f), /legend .*line, dash, area, band, circle, square, triangle, diamond/],
    "a panel that is a slit": [(f) => ((three(f).height = 20), f), /height of panel 3/],
    "another aspect": [(f) => ((three(f).aspect = 2), f), /aspect of panel 3/],
    "a bar without an end": [(f) => (three(f).marks[0].to.pop(), f), /"bars" of panel 3 has 1 values in to, not 2/],
    "a bar at no place": [(f) => ((three(f).marks[0].at[1] = NaN), f), /at that is no number/],
    "a beginning too many": [(f) => (three(f).marks[0].from.push(1), f), /3 values in from, not 2/],
    "bars askew": [(f) => ((three(f).marks[1].direction = "x"), f), /direction/],
    "a rule that goes nowhere": [(f) => (delete three(f).marks[2].at, f), /"rule" of panel 3 needs an axis/],
    "a slope without an intercept": [(f) => (delete three(f).marks[3].intercept, f), /"rule" of panel 3 needs an axis/],
    "an interval without an end": [(f) => (three(f).marks[6].high.pop(), f), /1 values in high, not 2/],
    "an interval along no axis": [(f) => ((three(f).marks[6].axis = "z"), f), /neither x nor y/],
    "a point without a height": [(f) => (three(f).marks[7].y.pop(), f), /1 values in y, not 2/],
    "an area that is too large": [(f) => ((three(f).marks[7].area = [1, 12]), f), /area that is not from 1 to 9/],
    "a shape that is none": [(f) => ((three(f).marks[7].shape[0] = "star"), f), /shape that is none \(circle, square, triangle, diamond\)/],
    "a shape too few": [(f) => (three(f).marks[7].shape.pop(), f), /1 values in shape, not 2/],
    "a label too few": [(f) => (three(f).marks[7].labels.pop(), f), /1 values in labels, not 2/],
    "a point of a row that is not there": [(f) => ((three(f).marks[7].rows[0] = -1), f), /row that its table does not have/],
    "more than one can draw": [(f) => (Object.assign(lines(f), { x: new Float64Array(2), y: new Float64Array(2 * (LIMITS.values / 2 + 1)), count: LIMITS.values / 2 + 1, colour: 1, names: undefined, labels: undefined, rows: undefined }), f), /too many to draw/],
  };
  const missed = Object.entries(faults).flatMap(([what, [spoil, told]]) => (told.test(faultOf(spoil(whole())) ?? "") ? [] : [`${what}: ${faultOf(spoil(whole()))}`]));
  is(`${Object.keys(faults).length} faults are told, each in a sentence that names it`, missed, []);
}
is("the numbers of a table as CSV: every digit, a gap as an empty cell, yes and no, no formula", csvOf({ name: "t", columns: [{ name: "Name", values: ["=A1", "b"] }, { name: "Drawn", values: [true, false] }], matrix: { columns: [400.5, 2], values: [1 / 3, NaN, -3, 0] } }), ["Name,Drawn,400.5,2\n", "'=A1,yes,0.3333333333333333,\n", "b,no,-3,0\n"]);
is("... and to read: six figures, a true minus sign", [1 / 3, -1234567.8, 2e-7, NaN, true, null, "a"].map(words), ["0.333333", "−1234570", "2.0000e−7", "–", "yes", "", "a"]);

{
  // The colours of a picture that is made without the page are the page's.
  const css = text("web/style.css");
  const of = (block, name) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(block)[1];
  const blocks = { light: css, dark: css.slice(css.indexOf('[data-theme="dark"]')) };
  is("the colours of a picture are those of the page, in both themes", THEMES, Object.fromEntries(Object.entries(THEMES).map(([name, colours]) => [name, Object.fromEntries(Object.keys(colours).map((key) => [key, of(blocks[name], key)]))])));
}

// ----------------------------------------------------------------- spectra

/** All places of a mark along each axis: of a bar both its sides, its foot and its top. */
const sides = ({ at, thick = 0.8 }) => at.flatMap((v, i) => [-0.5, 0.5].map((half) => v + half * (Array.isArray(thick) ? thick[i] : thick) * (1 - 1e-12)));
const ends = ({ from = 0, to }) => [...[from].flat(), ...to];
const xOf = (mark) => (mark.mark === "bars" ? (mark.direction === "h" ? ends : sides)(mark) : mark.x ?? [...mark.from, ...mark.to]);
const yOf = (mark) => (mark.mark === "bars" ? (mark.direction === "h" ? sides : ends)(mark) : [...(mark.y ?? []), ...(mark.low ?? []), ...(mark.high ?? [])]);
/** What holds for every figure of a function. */
function sound(what, figure) {
  const faults = [faultOf(figure)].filter(Boolean);
  const within = ([a, b], values) => Array.prototype.every.call(values, (v) => !Number.isFinite(v) || (v >= Math.min(a, b) && v <= Math.max(a, b)));
  for (const [k, { x, y, marks }] of figure.panels.entries()) for (const mark of marks) if (mark.mark === "rule" ? mark.dash && !within({ x, y }[mark.axis].domain, [mark.at]) : !within(x.domain, xOf(mark)) || !within(y.domain, yOf(mark))) faults.push(`panel ${k + 1} does not hold its ${mark.mark}`);
  if (!figure.tables.length) faults.push("no table");
  if (/NaN|undefined|Infinity|\bnull\b/.test([figure.title, figure.subtitle, figure.says, figure.note, ...labels(figure), ...figure.panels.flatMap(({ x, y, scale }) => [x.label, y.label, scale?.label])].join(" "))) faults.push(`it says ${JSON.stringify([figure.subtitle, figure.says, figure.note, ...labels(figure)])}`);
  if (JSON.stringify(structuredClone(figure)) !== JSON.stringify(figure)) faults.push("it does not go through a message");
  check(`${what}: it can be drawn, and its axes hold all of it`, !faults.length, faults.join("; "));
}
const { predicted, scores, spectra } = pw.plots;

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
{
  // Spectra whose files say that they are absorbances, and what is done to them.
  const said = small(6, 9, { groups: ["a", "a", "a", "b", "b", "b"], groupName: "Lot", source: { format: "jcamp-dx", spectra: Array.from({ length: 6 }, () => ({ yUnits: "ABSORBANCE" })) } });
  const label = async (d) => (await spectra(d)).panels[0].y.label;
  const fitted = async (step, d = said) => (await pw.fitSteps([step], d)).transform(d);
  const gappy = new pw.Dataset({ ...said, X: said.X.map((v, k) => (k === 4 ? NaN : v)) });
  const centre = await pw.groupCenter().fit(said);
  const scaler = await pw.fitSteps([pw.poissonScale()], said);
  const kept = { "as read": said, "some channels": pw.preprocess(said, [pw.selectFeatures({ features: [1, 2, 5] })]), "a window": said.window(110, 150), "gaps filled": await fitted(pw.fittedImputerStep(), gappy), "no steps": pw.preprocess(said, []), "taken back": await centre.inverseTransform(await centre.transform(said)), "a scaler taken back": await scaler.inverseTransform(await scaler.transform(said)), "two joined": pw.datasets.stack([said.take([0, 1]), said.take([2, 3])]) };
  const changed = { "after SNV": pw.preprocess(said, [pw.snv()]), "after SNV of some channels": pw.preprocess(pw.preprocess(said, [pw.snv()]), [pw.selectFeatures({ features: [1, 2, 5] })]), "some of the samples of it": pw.preprocess(said, [pw.snv()]).take([0, 1]), "by fitted steps": await fitted(pw.minMaxScale()), "what they were fitted on": (await pw.fitSteps([pw.minMaxScale()], said)).transformed, "centred by group": await centre.transform(said), "a report on it": (await pw.normalizationReport([pw.snv()], said)).transformed, "joined with the others": pw.datasets.stack([pw.preprocess(said, [pw.snv()]).take([0, 1]), said.take([2, 3])]) };
  // The same after the functions that are no steps, and after those that only move or fill what was measured.
  const pair = small(6, 9, { X: said.X.map((v, k) => 1.1 * v + 0.05 * Math.sin(k)) });
  const wavy = new pw.Dataset({ ...said, X: said.X.map((v, k) => v + Math.sin(k)) });
  const design = await pw.loadingSpaceStandardization({ numComponents: 1, polynomialOrder: 1 }).fit(wavy, { sampleIds: ["a", "b", "c", "a", "b", "c"], temperature: [20, 20, 20, 30, 30, 30] });
  Object.assign(kept, { "on another axis": pw.interpolateAxis(said, { commonXAxis: [110, 125, 140] }), "gaps filled by an imputer": await (await pw.fittedImputer().fit(gappy)).transform(gappy) });
  Object.assign(changed, {
    "less a reference": pw.subtractReference(said, 0.5), "over a reference": pw.divideByReference(said, 2), "times a factor": pw.scaleByFactor(said, 1000), "plus an offset": pw.addOffset(said, -3),
    "by a transfer": await (await pw.directStandardization().fit({ primary: pair, secondary: said })).transform(said), "at another temperature": (await design.standardize(wavy, { temperature: 25 })).data,
    "registered": await (await pw.spectralRegistration({ maxShift: 1 }).fit(wavy)).transform(wavy),
    "by a function of one's own": pw.metadataFunction({ func: (d) => ({ X: d.X.map((v) => 2 * v), rows: d.rows, cols: d.cols }) }).fit(said).transform(said), "by one that is checked": pw.checkMetadataFunction("scaleByFactor", said, { metadata: { factor: 2 } }),
  });
  // A step that was fitted alone; and an inverse, which takes back its own step and no other.
  const alone = async (step) => (await pw.fitStep(step, said)).transform(said);
  const scaled = await scaler.transform(said);
  Object.assign(changed, {
    "by a step fitted alone": await alone(pw.snipBaseline({ maxHalfWidth: 2 })), "its bands": await alone(pw.spectralBandFeatures({ bands: [[110, 150]], measures: ["area"] })),
    "an inverse of another change": await scaler.inverseTransform(pw.scaleByFactor(said, 1000)), "an inverse of another step": await scaler.inverseTransform(pw.preprocess(said, [pw.snv()])), "an inverse of nothing": await scaler.inverseTransform(said),
    "an inverse twice": await scaler.inverseTransform(await scaler.inverseTransform(said)), "an inverse by group of nothing": await centre.inverseTransform(said), "one of two taken back": await scaler.inverseTransform(await scaler.transform(pw.preprocess(said, [pw.snv()]))),
  });
  is("a step fitted alone is named as one fitted in a list, and an inverse of another step is one more change", [(await alone(pw.snipBaseline({ maxHalfWidth: 2 }))).source, (await scaler.inverseTransform(pw.scaleByFactor(said, 1000))).source.preprocessing, scaled.source.preprocessing, (await scaler.inverseTransform(scaled)).source.preprocessing], [(await fitted(pw.snipBaseline({ maxHalfWidth: 2 }))).source, ["scaleByFactor", "inverse of PoissonScaler"], ["PoissonScaler"], []]);
  const labelled = async (list) => Promise.all(Object.entries(list).map(async ([what, d]) => `${what}: ${await label(d)}`));
  is("the unit of the files is that of their values, not of what preprocessing made of them", [await labelled(kept), await labelled(changed)], [Object.keys(kept).map((what) => `${what}: Absorbance`), Object.keys(changed).map((what) => `${what}: Preprocessed signal`)]);
}
{
  const one = (summary) => spectra(small(1, 3), { summary });
  is("one spectrum is one, and its mean has no deviation", [(await one("none")).says, (await one("mean")).says, (await one("mean")).subtitle], ["1 spectrum of small over Wavelength (nm) from 100 to 120, with values from 0 to 0.2.", "The mean of 1 spectrum of small over Wavelength (nm) from 100 to 120, with values from 0 to 0.2.", "small (calibration, n = 1)  ·  mean"]);
  const mean = await spectra(small(3, 3), { summary: "mean" });
  is("the values that are said are those of the mean, not of its band", mean.says, "The mean of all 3 spectra, with ± 1 standard deviation, of small over Wavelength (nm) from 100 to 120, with values from 1 to 1.2.");
  // One spectrum with a gap and one without a value.
  const gaps = (rows) => small(rows, 5, { X: Float64Array.from({ length: rows * 5 }, (_, k) => (k === 1 || k >= 5 * (rows - 1) ? NaN : k)) });
  const [few, many] = [await spectra(gaps(4)), await spectra(gaps(5), { maxLines: 3 })];
  sound("spectra without a value", many);
  is("a spectrum without a value has no line, and the note says so beside those with gaps", [few.note, many.note], ["1 spectrum has gaps, where its line breaks. 1 spectrum has no value at all, and no line.", "3 of 5 spectra are drawn, evenly spread; the table has all. maxLines draws up to 1000. 1 spectrum has gaps, where its line breaks. 1 spectrum has no value at all, and no line or part in the mean. Where one has a gap, the mean of all has one too."]);
  // Rows 0, 5, 10, 15 and k = 1 a gap: the mean of the four with values, and none where the first has its gap.
  const [middle] = marksOf(many, "lines").slice(-1);
  is("... which takes nothing from the mean of the others", [Array.from(middle.y, String), column(many.tables[1], "N"), rowOf(many.tables[1], 1).map((v) => +v.toFixed(12)).map(String), many.legend.map(({ label }) => label)], [["7.5", "NaN", "9.5", "10.5", "11.5"], [4, 4], ["6.454972243679", "NaN", ...Array(3).fill("6.454972243679")], ["Mean of 4", "± 1 SD of 4"]]);
  const grouped = await spectra(gaps(5), { summary: "mean", colorBy: ["a", "a", "b", "b", "b"] });
  sound("a group with a spectrum without a value", grouped);
  is("... nor from the mean of its group", [Array.from(grouped.tables[0].matrix.values, String).slice(5), column(grouped.tables[0], "N"), grouped.note, (await spectra(gaps(5), { summary: "mean" })).says.slice(0, 29)], [["12.5", "13.5", "14.5", "15.5", "16.5"], [2, 2], "1 spectrum has gaps; where one has, the mean of its group has one too. 1 spectrum has no value at all, and no part in the mean.", "The mean of 4 of 5 spectra, w"]);
  const nowhere = await spectra(small(5, 5, { X: Float64Array.from({ length: 25 }, (_, k) => (k % 6 ? k : NaN)) }), { maxLines: 3 });
  is("where no mean is left there is none in the legend, and the note says so", [marksOf(nowhere, "band").length, nowhere.legend, nowhere.note.endsWith("so there is no mean of all.")], [0, [], true]);
  const none = await spectra(small(5, 5, { X: new Float64Array(25).fill(NaN) }), { maxLines: 3, summary: "mean" });
  is("a mean of no spectrum has no value and no deviation", [column(none.tables[0], "N"), [0, 1].flatMap((k) => Array.from(none.tables[k].matrix.values)).every(Number.isNaN)], [[0], true]);
}

console.log("\nplots.spectra(): more spectra than can be told apart\n");
{
  // 300 spectra: 240 of a, 57 of b, 3 of c.
  const rows = 300;
  const kinds = Array.from({ length: rows }, (_, i) => (i < 240 ? "a" : i < 297 ? "b" : "c"));
  const many = small(rows, 5);
  const figure = await spectra(many, { colorBy: kinds });
  sound("300 spectra", figure);
  const [line, edges, middle] = marksOf(figure, "lines");
  const [table, summary] = figure.tables;
  const drawn = column(table, "Drawn").flatMap((yes, i) => (yes ? [i] : []));
  is("200 are drawn, by the share of each group, and none is left out", ["a", "b", "c"].map((kind) => drawn.filter((i) => kinds[i] === kind).length), [160, 38, 2]);
  check("... the first and the last of each among them", [0, 239, 240, 296, 297, 299].every((i) => drawn.includes(i)), drawn.join());
  check("... each with its own values, name and row of the table", line.count === 200 && same(line.rows, drawn) && line.rows.every((row, k) => line.names[k] === many.ids[row] && same(line.y.slice(k * 5, k * 5 + 5), many.X.slice(row * 5, row * 5 + 5))));
  const mean = Array.from({ length: 5 }, (_, j) => (rows - 1) / 2 + j / 10);
  const sd = Math.sqrt((rows * (rows + 1)) / 12); // of 0, 1, ..., n - 1, with n - 1
  const [band] = marksOf(figure, "band");
  within("the mean of all and its band of one standard deviation, by their formulas", Math.max(apart(middle.y, mean), apart(band.low, mean.map((v) => v - sd)), apart(band.high, mean.map((v) => v + sd))), 1e-11);
  // (Under 200 lines the band alone was not to be seen: check_figures_page.mjs looks at it.)
  is("... whose edges are thin lines over the others, not to be tapped", [edges.count, edges.thin, edges.quiet, same(edges.y, [...band.low, ...band.high]), figure.legend.slice(-2)], [2, true, true, true, [{ label: "Mean of all 300", colour: "ink", shape: "line" }, { label: "± 1 SD of all", colour: "ink", shape: "band" }]]);
  within("... and which are in a table of their own", Math.max(apart(rowOf(summary, 0), mean), apart(rowOf(summary, 1), mean.map(() => sd))), 1e-11);
  is("the values that are said are those of the spectra that are drawn", figure.says, "200 of 300 spectra of small over Wavelength (nm) from 100 to 140, with values from 0 to 299.4, coloured by values that were given: a, b, c.");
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
  is("so many channels that fewer fit: as many as one figure holds", [faultOf(cut), cut.info.numDrawn, (await spectra(large, { maxLines: 1000, summary: "mean", colorBy: large.ids })).info.numDrawn], [null, 495, 500]);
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

// ------------------------------------------------------------------ scores

const data = (change = {}) => {
  const { data: d } = upstream.spectra;
  return new pw.Dataset({ name: d.name, axis: Float64Array.from(d.axis), axisName: d.axisName, axisUnit: d.axisUnit, X: Float64Array.from(d.X.flat()), y: Float64Array.from(d.y), ids: d.ids, roles: d.roles, sourceRows: d.ids.map((_, i) => i), responseName: d.responseName, responseUnit: d.responseUnit, ...change });
};
/** A result of pw.pca() as far as scores() reads one, with scores of ours: rows of a matrix. */
const holding = (rows, ids = rows.map((_, i) => `r${i + 1}`), more = {}) => ({ transformLatent: async () => ({ scores: Float64Array.from(rows.flat()) }), scores: Float64Array.from(rows.flat()), numComponentsFitted: rows[0].length, trainIds: ids, ...more });
/** The mean and the covariance (n - 1) of some columns, and the T2 of points about them: the second route to the limit. */
const about = (rows, points = rows) => {
  const k = rows[0].length;
  const mean = rows[0].map((_, j) => rows.reduce((sum, row) => sum + row[j], 0) / rows.length);
  const S = rows[0].map((_, a) => rows[0].map((__, b) => rows.reduce((sum, row) => sum + (row[a] - mean[a]) * (row[b] - mean[b]), 0) / (rows.length - 1)));
  const inverse = k === 1 ? [[1 / S[0][0]]] : ((d) => [[S[1][1] / d, -S[0][1] / d], [-S[1][0] / d, S[0][0] / d]])(S[0][0] * S[1][1] - S[0][1] * S[1][0]);
  return { S, t2: points.map((row) => row.reduce((sum, v, a) => sum + row.reduce((inner, w, b) => inner + inverse[a][b] * (v - mean[a]) * (w - mean[b]), 0), 0)) };
};
const matrixOf = (flat, cols) => Array.from({ length: flat.length / cols }, (_, i) => Array.from(flat.slice(i * cols, (i + 1) * cols)));
const pick = (rows, ...columns) => rows.map((row) => columns.map((c) => row[c - 1]));

console.log(`\nplots.scores(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const cases = upstream.scores;
  const d = data();
  const own = d.role("calibration");
  const model = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(own);
  const T = matrixOf((await model.transform(d)).scores, 2);
  const T0 = matrixOf((await model.latentVariables()).xScores, 2);
  {
    const { limit, covariance, calibration } = cases;
    const figure = await scores(model, d, { colorBy: "role" });
    sound("a model on its own study", figure);
    const [table] = figure.tables;
    within("every sample at its score on LV1", apart(column(table, "LV1"), T.map(([v]) => v)), limit.scoreTol);
    check("the axis says LV1 with the share of X and of Y", figure.panels[0].x.label.startsWith(limit.xLabelStarts) && figure.panels[0].x.label.includes(limit.xLabelHas), figure.panels[0].x.label);
    within("the limit for a new sample, relative", Math.abs(figure.info.t2Limit / limit.t2Limit - 1), limit.relTol);
    const { S, t2 } = about(T0, T);
    within("the radius of the ellipse along LV1, relative", Math.abs(figure.info.ellipseRadii[0] / Math.sqrt(S[0][0] * limit.t2Limit) - 1), limit.relTol);
    is("the samples outside are counted, and the table says which", [figure.info.numOutside, column(table, "Outside limit")], [t2.filter((v) => v > limit.t2Limit).length, t2.map((v) => v > limit.t2Limit)]);
    within("the covariance is that of the calibration scores", apart(figure.info.covariance.flat(), S.flat()), covariance.tol);
    check("the subtitle says what the model is", figure.subtitle.includes(limit.subtitleHas) && figure.subtitle.endsWith("synthetic (n = 30)"), figure.subtitle);
    const plain = await scores(model, { ellipse: false });
    sound("without a dataset", plain);
    is("without a dataset the calibration is shown, and without an ellipse none is drawn", [plain.tables[0].columns[0].values, marksOf(plain, "lines").length, plain.info.t2Limit, column(plain.tables[0], "Outside limit"), plain.subtitle.endsWith("calibration, n = 20")], [own.ids, 0, undefined, undefined, true]);
    is("... the 20 of it", plain.tables[0].columns[0].values.length, calibration.rows);
  }
  {
    const { components } = cases.pca;
    const pca = await pw.pca({ numComponents: 3 }).fit(d);
    const { panels } = await scores(pca, d, { components });
    is("a principal component says its share", panels[0].y.label, `PC3 (${(100 * pca.explainedVarianceRatio[2]).toFixed(1)} %)`);
    const { x, y, labels: wanted } = cases.variance;
    const said = await scores({ ...holding([[1, 2], [2, 1], [3, 4], [4, 3]]), explainedVarianceRatio: x });
    is("... to one decimal", [said.panels[0].x.label, said.panels[0].y.label], x.map((v, k) => `PC${k + 1} (${(100 * v).toFixed(1)} %)`));
    const pls = await scores({ modelType: "pls1", trainIds: ["a", "b", "c", "d"], steps: [], latentVariables: () => ({ numComponents: 2, xScores: [1, 2, 2, 1, 3, 4, 4, 3], explainedXVarianceRatio: x, explainedYVarianceRatio: y }) });
    is("a latent variable says those of X and Y (with a space before each %, as plot.scores has it)", [pls.panels[0].x.label, pls.panels[0].y.label].map((label) => label.replaceAll(" %", "%")), wanted);
  }
  {
    const y = d.y.slice();
    for (const row of cases.missing.rows) y[row - 1] = NaN;
    const figure = await scores(model, d, { colorBy: y });
    sound("samples without a value", figure);
    const [points] = marksOf(figure, "points");
    is("samples without a value are drawn too, in grey", [points.x.length, Array.from(points.values).flatMap((v, i) => (Number.isNaN(v) ? [i + 1] : [])), figure.legend[0]], [30, cases.missing.rows, { label: "(missing)", colour: "missing", shape: "circle" }]);
  }
  {
    const one = await pw.pipeline(pw.pls({ components: 1 })).fit(own);
    const figure = await scores(one, own);
    sound("a model with one component", figure);
    const [table] = figure.tables;
    is("one component is drawn over the number of the sample", [Array.from(column(table, "Sample number")), figure.panels[0].x], [own.ids.map((_, i) => i + 1), { label: "Sample number", domain: [0, 21], whole: true }]);
    const { t2Limit, relTol } = cases.single;
    within("... at its scores", apart(column(table, "LV1"), (await one.transform(own)).scores), 1e-12);
    within("... with the limit of one component, relative", Math.abs(figure.info.t2Limit / t2Limit - 1), relTol);
    const rules = marksOf(figure, "rule").filter(({ dash }) => dash);
    const half = Math.sqrt(t2Limit * about(matrixOf(column(table, "LV1"), 1)).S[0][0]);
    within("... as a line on each side", apart(rules.map(({ at }) => at), [-half, half]), 1e-10);
  }
  {
    const { X, absScores, tol, t2Limit, relTol, outside } = cases.whitened;
    const rows = new pw.Dataset({ name: "waves", axis: [1, 2, 3, 4], X: Float64Array.from(X.flat()), y: new Float64Array(20), ids: X.map((_, i) => `w${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i) });
    const figure = await scores(await pw.pca({ numComponents: 2, whiten: true }).fit(rows), rows);
    sound("a whitened PCA", figure);
    const [table] = figure.tables;
    within("the scores of a whitened PCA are on the scale of the limit, not of unit variance", Math.max(...["PC1", "PC2"].map((name, k) => apart(column(table, name).map(Math.abs), absScores.map((row) => row[k])))), tol);
    within("... which is that of its closed form, relative", Math.abs(figure.info.t2Limit / t2Limit - 1), relTol);
    is("... and the one sample that is far away is outside", [column(table, "Outside limit").flatMap((yes, i) => (yes ? [i + 1] : [])), figure.info.numOutside, marksOf(figure, "points")[0].labels.filter(Boolean)], [outside, 1, ["w7"]]);
  }
  {
    const { x, y, numStd, center, covariance, width, tol, tooFew } = cases.ellipse;
    // PATworks' NStd is the confidence whose radius it is: 1 - exp(-NStd^2 / 2).
    const figure = await scores(holding(x.map((v, i) => [v, y[i]])), { ellipse: "group", confidence: 1 - Math.exp(-(numStd ** 2) / 2) });
    sound("the ellipse of four points", figure);
    const [found] = figure.info.ellipses;
    within("the ellipse of four points: its centre, covariance and widths", Math.max(apart(found.center, center), apart(found.covariance.flat(), covariance.flat()), Math.abs(found.width - width), Math.abs(found.height - width)), tol);
    const said = await refusal(() => scores(holding(tooFew.x.map((v, i) => [v, tooFew.y[i]])), { ellipse: "group" }));
    check(`two points have none: ${tooFew.error}`, said.endsWith(`(${tooFew.error})`), said);
    const twice = await refusal(() => scores(model, d, { components: [1, 1] }));
    check(`a component against itself is refused: ${cases.components.error}`, twice.endsWith(`(${cases.components.error})`), twice);
  }
}

console.log(`\nplots.scores(): what Matplotlib drew (${upstream.drawn.sourceCommit.slice(0, 7)}, Matplotlib ${upstream.drawn.matplotlib})\n`);
for (const { name, inputs: [rows], options, points, ellipses, legend } of upstream.drawn.cases.filter(({ className }) => className === "ScoresPlot")) {
  const { Components: components, ColorBy: colorBy, ConfidenceEllipse: confidence } = options;
  const figure = await scores(holding(rows), { ...(components && { components }), ...(colorBy && { colorBy }), ...(confidence ? { ellipse: "group", confidence } : { ellipse: false }) });
  sound(name, figure);
  const [mark] = marksOf(figure, "points");
  // (Each group is a series of its own there.)
  const order = mark.names.map((_, i) => i).sort((a, b) => (Array.isArray(mark.colour) ? mark.colour[a] - mark.colour[b] : 0) || a - b);
  is(`${name}: the same ${rows.length} points${colorBy && typeof colorBy[0] === "string" ? ", in the same groups" : ""}`, [order.map((i) => [mark.x[i], mark.y[i]]), ...(points.length > 1 ? [labels(figure)] : [])], [points.flat(), ...(points.length > 1 ? [legend.map((label) => label.split(" - ")[1])] : [])]);
  if (!ellipses.length) continue;
  const [wanted] = ellipses;
  const [found] = figure.info.ellipses;
  within(`${name}: the same ellipse: centre, width, height`, Math.max(apart(found.center, wanted.center), Math.abs(found.width - wanted.width), Math.abs(found.height - wanted.height)), 1e-12);
  within("... and angle, in degrees", Math.abs(found.angle - wanted.angle), 1e-10);
}

console.log("\nplots.scores(): limits and ellipses of a PCA of the beers, against SciPy and NumPy\n");
{
  const { largest, explained, scores: T, limits, ellipses, ellipseConfidence, numComponents } = reference.scores;
  const fits = { [numComponents]: await pw.pca({ numComponents }).fit(cal), 1: await pw.pca({ numComponents: 1 }).fit(cal) };
  const signs = largest.map((at, k) => Math.sign(fits[numComponents].components[k * cal.cols + at]));
  const worst = { limit: 0, radii: 0, scores: 0 };
  const off = [];
  for (const { components, confidence, limit, radii, outside } of limits) {
    const single = components.length === 1;
    const figure = await scores(fits[single ? 1 : numComponents], beer, { ...(!single && { components }), confidence });
    sound(`components ${components.join(" and ")} at ${confidence}`, figure);
    const { info, tables: [table] } = figure;
    worst.limit = Math.max(worst.limit, Math.abs(info.t2Limit / limit - 1));
    worst.radii = Math.max(worst.radii, ...info.ellipseRadii.map((r, k) => Math.abs(r / radii[k] - 1)));
    for (const c of components) worst.scores = Math.max(worst.scores, apart(column(table, `PC${c}`).map((v) => v * signs[c - 1]), T.map((row) => row[c - 1])));
    const found = column(table, "Outside limit").flatMap((yes, i) => (yes ? [i] : []));
    if (!same(found, outside)) off.push(`${components} at ${confidence}: ${found}, not ${outside}`);
    if (!same(marksOf(figure, "points")[0].labels.flatMap((label, i) => (label ? [i] : [])), outside)) off.push(`${components} at ${confidence}: others have their names written`);
  }
  within("the scores of all 60 samples", worst.scores, 1e-11);
  within("six limits (one and two components, 95 and 99 %), relative", worst.limit, 1e-12);
  within("... the half widths of their ellipses, relative", worst.radii, 1e-11);
  is("... and the samples outside of each, whose names stand beside them", off, []);
  const { info, panels, legend, tables, note } = await scores(fits[numComponents], beer, { colorBy: "role", ellipse: "group", confidence: ellipseConfidence });
  is("the axes say the share of each component", [panels[0].x.label, panels[0].y.label], explained.slice(0, 2).map((v, k) => `PC${k + 1} (${(100 * v).toFixed(1)} %)`));
  const all = await scores(fits[numComponents], beer, { ellipse: "group", confidence: ellipseConfidence });
  const flips = signs[0] * signs[1] < 0;
  let [size, turned] = [0, 0];
  for (const wanted of ellipses) {
    const found = (wanted.group === "All" ? all : { info }).info.ellipses.find(({ group }) => group === wanted.group);
    size = Math.max(size, Math.abs(found.n - wanted.n), Math.abs(found.width / wanted.width - 1), Math.abs(found.height / wanted.height - 1), apart(found.center.map((v, k) => v * signs[k]), wanted.center));
    const turn = Math.abs((flips ? 180 - found.angle : found.angle) - wanted.angle);
    turned = Math.max(turned, Math.min(turn, 180 - turn));
  }
  within("the ellipse of each part of the study and of all: size, centre, widths", size, 1e-11);
  within("... and their angles, in degrees", turned, 1e-8);
  const drawn = marksOf({ panels }, "lines");
  is("each is drawn dashed in the colour of its group, with its name beside it and its row of the second table", [drawn.map(({ colour, dash, quiet, labels: beside, names, table, rows }) => [colour, dash, quiet, beside, names, table, rows]), legend], [[[1, true, undefined, ["calibration"], ["Ellipse of calibration"], 1, [0]], [3, true, undefined, ["test"], ["Ellipse of test"], 1, [1]]], [{ label: "calibration", colour: 1, shape: "circle" }, { label: "test", colour: 3, shape: "diamond" }, { label: "90 % ellipse of each group", colour: "limit", shape: "dash" }]]);
  is("these ellipses are no limit: no sample is called outside", [column(tables[0], "Outside limit"), info.numOutside, note], [undefined, undefined, undefined]);
  is("the second table has the numbers of each ellipse", tables[1].columns.map(({ name, values }) => [name, Array.from(values)]), [["Group", info.ellipses.map(({ group }) => group)], ["N", [40, 20]], ["Centre PC1", info.ellipses.map(({ center }) => center[0])], ["Centre PC2", info.ellipses.map(({ center }) => center[1])], ...["width", "height", "angle"].map((field) => [field[0].toUpperCase() + field.slice(1), info.ellipses.map((found) => found[field])])]);
  const [around] = marksOf(all, "lines");
  is("the ellipse of all samples needs no name beside it, and the limit is not to be tapped", [around.labels, around.names, around.colour, marksOf(await scores(fits[numComponents], beer), "lines").map(({ quiet, names }) => [quiet, names])], [undefined, ["Ellipse of the samples"], "limit", [[true, undefined]]]);
  // Every vertex of the drawn curve is as far from the centre as the confidence says.
  const k = ellipses.findIndex(({ group }) => group === "calibration");
  const { t2 } = about(pick(matrixOf(fits[numComponents].scores, numComponents), 1, 2), Array.from(drawn[0].x, (v, i) => [v, drawn[0].y[i]]));
  within(`all ${drawn[0].x.length} vertices of the curve lie on it, relative`, Math.max(...t2.map((v) => Math.abs(v / (-2 * Math.log(1 - ellipseConfidence)) - 1))), 1e-10);
  check("... it is closed", k >= 0 && Math.hypot(drawn[0].x[0] - drawn[0].x.at(-1), drawn[0].y[0] - drawn[0].y.at(-1)) < 1e-12);
}

console.log("\nplots.scores(): every model that has scores\n");
{
  const fit = await pw.pca({ numComponents: 2 }).fit(cal);
  const one = await scores(fit, cal, { colorBy: cal.ids.map((_, i) => (i < 2 ? "tiny" : "large")), ellipse: "group" });
  is("where one group alone has an ellipse, the legend says whose it is", [labels(one), one.note], [["tiny", "large", "95 % ellipse of large"], "tiny has fewer than three samples, and no ellipse."]);
  is("... and of all samples it is theirs", labels(await scores(fit, cal, { ellipse: "group" })), ["95 % ellipse of the samples"]);
}
{
  const classes = new pw.Dataset({ ...beer, classes: Array.from(beer.y, (v) => (v < 11 ? "light" : "strong")), className: "Kind" });
  const own = classes.role("calibration");
  const fit = (...steps) => pw.pipeline(...steps).fit(own);
  const smooth = pw.savgol({ window: 15, derivative: 1 });
  const models = {
    "pls()": [await fit(pw.snv(), smooth, pw.pls({ components: 3 })), (m, d) => m.transform(d), async (m) => (await m.latentVariables()).xScores, "PLS  ·  3 LV  ·  SNV + SG15 d1", "LV"],
    "pcr()": [await fit(pw.standardScale(), pw.pcr({ components: 3 })), (m, d) => m.transform(d), async (m) => (await m.latentVariables()).xScores, "PCR  ·  3 PC  ·  Autoscale", "PC"],
    "plsda()": [await fit(pw.snv(), pw.plsda({ components: 3 })), (m, d) => m.predict(d), (m) => m.scores, "PLS-DA  ·  3 LV  ·  SNV", "LV"],
    "kernelPls()": [await fit(pw.kernelPls({ components: 3 })), (m, d) => m.transform(d), (m) => m.details.xScores.flat(), "KernelPLS  ·  3 LV", "LV"],
    "pw.pca()": [await pw.pca({ numComponents: 3 }).fit(own), (m, d) => m.transformLatent(d), (m) => m.scores, "PCA  ·  3 PC", "PC"],
  };
  for (const [what, [model, of, kept, described, unit]] of Object.entries(models)) {
    const figure = await scores(model, classes, { components: [3, 1], colorBy: "Kind" });
    sound(what, figure);
    const [{ columns }] = figure.tables;
    const wanted = pick(matrixOf((await of(model, classes)).scores, 3), 3, 1);
    const held = await scores(model, { components: [3, 1] });
    const fitted = pick(matrixOf(await kept(model), 3), 3, 1);
    is(`${what}: the model's own scores, of the study and of its calibration, bit for bit`, [columns[1].name, columns[2].name, figure.subtitle.startsWith(described), [columns, held.tables[0].columns].map((c, k) => [0, 1].every((j) => same(c[j + 1].values, [wanted, fitted][k].map((row) => row[j]))))], [`${unit}3`, `${unit}1`, true, [true, true]]);
  }
  const huber = await fit(pw.huberPls({ components: 3 }));
  const figure = await scores(huber, classes, { colorBy: "Kind", ellipse: "group" });
  sound("huberPls()", figure);
  check("huberPls(): the samples that are given", same(column(figure.tables[0], "LV1"), matrixOf((await huber.transform(classes)).scores, 3).map(([v]) => v)));
  const gone = new pw.Dataset({ ...own, X: own.X.map((v, k) => (k === 5 ? NaN : v)) });
  const said = await refusal(() => scores(models["pls()"][0], gone));
  check("a spectrum with gaps is refused by the model, with its name", /C1/.test(said) && !/^TypeError/.test(said), said);
}

console.log("\nplots.scores(): groups, names and many samples\n");
{
  // Names that every object has a property of.
  const groups = ["constructor", "toString", "__proto__", "calibration"];
  const looks = ({ legend }) => legend.map(({ label, colour, shape }) => `${label} ${colour} ${shape}`);
  is("groups may have any name, of lines and of points", [looks(await spectra(small(4, 3), { colorBy: groups })), looks(await scores(holding([[0, 0], [1, 2], [2, 0], [3, 1]]), { colorBy: groups, ellipse: false }))], [["calibration 1 line", "constructor 4 line", "toString 5 line", "__proto__ 6 line"], ["calibration 1 circle", "constructor 2 square", "toString 3 triangle", "__proto__ 1 square"]]);
  const wave = Array.from({ length: 40 }, (_, i) => [Math.sin(i) * 3, Math.cos(1.7 * i)]);
  const kinds = wave.map((_, i) => `kind ${(i % 12) + 1}`);
  const figure = await scores(holding(wave), { colorBy: kinds, ellipse: "group" });
  sound("twelve groups", figure);
  const entries = figure.legend.slice(0, 9).map(({ colour, shape }) => `${colour} ${shape}`);
  is("nine groups each have a colour and a shape of their own, of the first three colours", [new Set(entries).size, entries.every((entry) => /^[123] /.test(entry))], [9, true]);
  is("... and what is beyond them is grey, and has no ellipse, as the note says", [figure.legend[9], figure.info.ellipses.length, figure.note], [{ label: "Other (3 groups)", colour: "muted", shape: "circle" }, 9, "What is grey has no ellipse."]);
  is("... nine ellipses in three colours: each has the name of its group", marksOf(figure, "lines").map(({ labels: beside }) => beside?.[0]), figure.info.ellipses.map(({ group }) => group));
  const roles = await scores(holding(wave.slice(0, 5)), { colorBy: ["later", "test", "validation", "calibration", "later"], ellipse: false });
  is("the parts of a study have the shapes that the page gives them", roles.legend, [["calibration", 1, "circle"], ["validation", 2, "triangle"], ["test", 3, "diamond"], ["later", 2, "square"]].map(([label, colour, shape]) => ({ label, colour, shape })));
  const uneven = await scores(holding(wave.slice(0, 5)), { colorBy: ["a", "a", "a", "b", "b"], ellipse: "group" });
  is("a group of two has no ellipse, and the note says so", [uneven.info.ellipses.map(({ group }) => group), uneven.note], [["a"], "b has fewer than three samples, and no ellipse."]);
  const line = await scores(holding([[1, 1], [2, 2], [3, 3]]), { ellipse: "group" });
  sound("points on a line", line);
  sound("points on a line with the limit", await scores(holding([[1, 1], [2, 2], [3, 3], [4, 4]])));
  sound("samples that are all the same", await scores(holding([[1, 1], [1, 1], [1, 1], [1, 1]]), { ellipse: "group" }));
  within("points on a line have an ellipse without a height", line.info.ellipses[0].height, 1e-7);
  // 14 samples far outside: the names of the 12 that are farthest.
  const cloud = Array.from({ length: 60 }, (_, i) => [Math.sin(2 * i), Math.cos(3 * i)]);
  const far = Array.from({ length: 14 }, (_, i) => [20 + i, 5]);
  const study = { transformLatent: async () => ({ scores: Float64Array.from([...cloud, ...far].flat()), warnings: ["One sample had gaps."] }) };
  const named = await scores({ ...holding(cloud), ...study }, small(74, 2));
  sound("samples far outside", named);
  is("of 14 samples outside the names of the 12 farthest are written", [named.info.numOutside, marksOf(named, "points")[0].labels.filter(Boolean)], [14, Array.from({ length: 12 }, (_, i) => `s${i + 63}`)]);
  check("... what the model said of the samples is in the note, and those outside in the sentence", named.note === "One sample had gaps. The names of the 12 farthest of the 14 samples outside are written, as far as there is room; the table has all." && /; 14 are outside the 95 % limit: .* and 9 more\.$/.test(named.says), [named.note, named.says].join(" | "));
  const count = 25000;
  const many = await scores(holding(Array.from({ length: count }, (_, i) => [Math.sin(i), Math.cos(1.3 * i)])), { colorBy: Array.from({ length: count }, (_, i) => (i < 5 ? "few" : "many")) });
  sound("25,000 samples", many);
  const [points] = marksOf(many, "points");
  const picked = column(many.tables[0], "Drawn");
  is("of 25,000 samples 20,000 are drawn, those of a small group among them; the table has all", [points.x.length, picked.filter(Boolean).length, picked.slice(0, 5).filter(Boolean).length, picked.length, many.note], [20000, 20000, 4, count, "20000 of 25000 samples are drawn, evenly spread; the table has all."]);
  check("... each in its row", points.rows.every((row, k) => points.x[k] === column(many.tables[0], "PC1")[row]));
  // Three far away, of which an even spread of so many would leave some out.
  const outliers = await scores(holding(Array.from({ length: count }, (_, i) => ([2, 3, 8].includes(i) ? [50 + i, 0] : [Math.sin(i), Math.cos(1.3 * i)]))), { confidence: 0.9999999 });
  const [drawn] = marksOf(outliers, "points");
  is("samples whose names are written are drawn, whatever is left out", [drawn.x.length, outliers.info.numOutside, drawn.labels.filter(Boolean), drawn.labels.flatMap((label, k) => (label ? [drawn.x[k]] : []))], [20000, 3, ["r3", "r4", "r9"], [52, 53, 58]]);
}

console.log("\nplots.scores(): what it says, and what it refuses\n");
{
  const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const one = await pw.pipeline(pw.pls({ components: 1 })).fit(cal);
  const figure = await scores(model, beer, { colorBy: "role" });
  is("a figure of the beers", [figure.kind, figure.title, figure.subtitle, figure.panels[0].x.label, labels(figure), figure.info.components, figure.note], ["scores", "Scores", "PLS  ·  4 LV  ·  SNV  ·  beer (n = 60)", "LV1 (87.7 % X, 6.7 % Y)", ["calibration", "test", "95 % T² limit"], [1, 2], undefined]);
  is("... in one sentence for who cannot see it", figure.says, "The scores of 60 samples on LV1 (87.7 % X, 6.7 % Y) and LV2 (8.0 % X, 30.4 % Y), coloured by Role: calibration, test; 4 are outside the 95 % limit: C7, C32, T3 and T13.");
  is("a wide limit holds all", (await scores(model, beer, { confidence: 0.9999 })).says.split("; ")[1], "none is outside the 99.99 % limit.");
  const other = await scores(one, beer, { components: [2, 7], title: "Mine", subtitle: "" });
  is("a model with one component shows it, whatever is asked for; title and subtitle take the place of its own", [other.info.components, other.title, other.subtitle], [[1], "Mine", ""]);
  const small3 = holding([[1, 2], [2, 1], [3, 4]]);
  const refusals = {
    "no model": [[undefined], /^UNSUPPORTED_MODEL: .*got undefined\. \(patworks:plot:NoScores\)/],
    "a dataset for the model": [[beer, model], /^INVALID_OPTION: .*takes a dataset/],
    "a dataset alone": [[beer], /^UNSUPPORTED_MODEL: .*an object that is none of them/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), beer], /^NOT_FITTED: .*await template\.fit/],
    "a model without scores": [[{ modelType: "mlr" }, beer], /^UNSUPPORTED_MODEL: .*mlr has none/],
    "a component too high": [[model, beer, { components: [1, 5] }], /^INVALID_OPTION: The model has 4 components; .* 1 and 5\. \(patworks:plot:Components\)/],
    "one component of several": [[model, beer, { components: [1] }], /^INVALID_OPTION: components .*got/],
    "component 0": [[model, beer, { components: [0, 1] }], /^INVALID_OPTION: components/],
    "a number for the components": [[model, beer, { components: 2 }], /^INVALID_OPTION: components .*got 2/],
    "another ellipse": [[model, beer, { ellipse: "circle" }], /^INVALID_OPTION: ellipse .*got "circle"/],
    "a confidence of 95": [[model, beer, { confidence: 95 }], /^INVALID_OPTION: confidence .*between 0 and 1; got 95/],
    "a confidence of 1": [[model, beer, { confidence: 1 }], /^INVALID_OPTION: confidence/],
    "an option that only writes a label": [[model, beer, { colorLabel: "x" }], /^INVALID_OPTION: .*colorLabel/],
    "a column without the samples": [[model, { colorBy: "role" }], /^INVALID_OPTION: colorBy: "role" .*second argument.*\(patworks:plot:ColorBy\)/],
    "a list of another length": [[model, { colorBy: [1, 2] }], /^SHAPE_MISMATCH: colorBy .*40, not 2\. \(patworks:plot:ColorBy\)/],
    "a group ellipse of one component": [[one, beer, { ellipse: "group" }], /^INVALID_OPTION: An ellipse needs two components.*\(patworks:plotting:InvalidEllipse\)/],
    "a limit from two samples": [[holding([[1, 2], [2, 1]])], /^TOO_FEW_ROWS: .*more calibration samples \(2\) than components \(2\).*\(patworks:plot:TooFewSamples\)/],
    "groups that are all too small": [[small3, { ellipse: "group", colorBy: ["a", "b", "c"] }], /^TOO_FEW_ROWS: .*no group has so many.*\(patworks:plotting:InvalidEllipse\)/],
    "the limit of huberPls()": [[await pw.pipeline(pw.huberPls({ components: 2 })).fit(cal), beer], /^UNSUPPORTED_MODEL: huberPls\(\) does not keep.*"group" or false/],
    "spectra on another axis": [[model, beer.window(500, 900)], /^AXIS_MISMATCH/],
    "a dataset without samples": [[model, beer.take([])], /^\w+: /],
  };
  const missed = [];
  for (const [what, [given, told]] of Object.entries(refusals)) if (!told.test(await refusal(() => scores(...given)))) missed.push(`${what}: ${await refusal(() => scores(...given))}`);
  is(`${Object.keys(refusals).length} calls are refused, each with its reason`, missed, []);
}

// --------------------------------------------------------------- predicted

/** The metrics of a set by their definitions, a second route beside the engine's. */
const errorsOf = (reference, values) => {
  const n = reference.length;
  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / n;
  const residual = values.map((v, i) => v - reference[i]);
  const [bias, x, y] = [residual, reference, values].map(mean);
  const slope = reference.reduce((sum, v, i) => sum + (v - x) * (values[i] - y), 0) / reference.reduce((sum, v) => sum + (v - x) ** 2, 0);
  return { rmse: Math.sqrt(mean(residual.map((v) => v * v))), sep: Math.sqrt(residual.reduce((sum, v) => sum + (v - bias) ** 2, 0) / (n - 1)), bias, slope, syx: Math.sqrt(values.reduce((sum, v, i) => sum + (v - y - slope * (reference[i] - x)) ** 2, 0) / (n - 2)) };
};
/** A dataset that has nothing but reference values. */
const referring = (y, role = "test", more = {}) => new pw.Dataset({ name: "", axis: [1], X: new Float64Array(y.length), y: Float64Array.from(y), ids: y.map((_, i) => `s${i + 1}`), roles: y.map(() => role), sourceRows: y.map((_, i) => i), ...more });

console.log(`\nplots.predicted(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const cases = upstream.predicted;
  const d = data();
  const [own, test] = ["calibration", "test"].map((role) => d.role(role));
  const model = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(own);
  const told = (figure) => figure.card.join(" ");
  {
    const { metric, relTol, slopeTol, cardLines, rows, xLabel, cardHas } = cases.roles;
    const figure = await predicted(model, own, test);
    sound("calibration and test", figure);
    is("two sets, named by their roles, and so are their errors", [figure.info.metrics.map(({ set }) => set), figure.info.metrics.map((m) => m.metric)], [["calibration", "test"], metric]);
    const { values } = await model.predict(test);
    const wanted = errorsOf(Array.from(test.y), Array.from(values));
    const found = figure.info.metrics[1];
    within("RMSE and SEP of the test set, relative", Math.max(Math.abs(found.rmse / wanted.rmse - 1), Math.abs(found.sep / wanted.sep - 1)), relTol);
    within("... its bias", Math.abs(found.bias - wanted.bias), 1e-12);
    within("... slope and Syx of the line through it, relative", Math.max(Math.abs(found.slope / wanted.slope - 1), Math.abs(found.syx / wanted.syx - 1)), slopeTol);
    is("the card has two lines for each set", figure.card.length, cardLines);
    is("the card says the errors with the unit", cardHas.filter((text) => !told(figure).includes(text)), []);
    const [panel] = figure.panels;
    is("a row for each sample; both axes are the same, as long, and named", [column(figure.tables[0], "Reference").length, panel.x.domain, panel.aspect, panel.x.label, panel.y.label], [rows, panel.y.domain, "equal", xLabel, xLabel.replace("Reference", "Predicted")]);
    const whole = await predicted(model, d);
    is("one dataset with both parts of a study is the same two sets", [whole.tables, whole.info, whole.legend, whole.subtitle], [figure.tables, figure.info, figure.legend, "PLS  ·  2 LV  ·  MC  ·  synthetic"]);
  }
  {
    const { lines, sets } = cases.card;
    for (const [metrics, count] of Object.entries(lines)) {
      const figure = await predicted(model, test, { metrics });
      is(`metrics: "${metrics}": ${count} line${count === 1 ? "" : "s"} on the card, and the numbers of ${sets} set`, [figure.card.length, figure.info.metrics.length], [count, sets]);
    }
  }
  {
    const { shift, rmse, relTol, metric, errors } = cases.given;
    const outOfFold = Array.from(own.y, (v, i) => v + shift * (i % 2 ? 1 : -1));
    const figure = await predicted({ calibration: model, "cross-validation": outOfFold }, own);
    sound("a model and predictions of its cross-validation", figure);
    is("a set by name: its error is RMSECV", figure.info.metrics.map((m) => m.metric), metric);
    within("... of those predictions, relative", Math.abs(figure.info.metrics[1].rmse / rmse - 1), relTol);
    const only = await predicted({ cv: outOfFold }, own);
    is("predictions without a model", [only.info.metrics[0].metric, only.subtitle], ["RMSECV", "synthetic (cv, n = 20)"]);
    const said = [await refusal(() => predicted(outOfFold, own, own)), await refusal(() => predicted(outOfFold.slice(0, 3), own))];
    check(`predictions for two datasets, and too few of them, are refused: ${Object.values(errors).join(", ")}`, said.every((text, k) => text.endsWith(`(${Object.values(errors)[k]})`)), said.join(" | "));
  }
  {
    const { missing, rows } = cases.unassayed;
    const figure = await predicted(model, new pw.Dataset({ ...test, y: test.y.map((v, i) => (i < missing ? NaN : v)) }));
    sound("samples without a reference value", figure);
    is("samples without a reference value are left out, and the note says how many", [column(figure.tables[0], "Sample"), figure.info.metrics[0].n, figure.info.numLeftOut, figure.note], [test.ids.slice(missing), rows, missing, "3 samples without a reference value or a prediction are left out."]);
    const said = await refusal(() => predicted(Array(test.rows).fill(NaN), test));
    check(`no prediction at all is refused: ${cases.none.error}`, said.endsWith(`(${cases.none.error})`), said);
    const other = await refusal(() => predicted(model, new pw.Dataset({ ...test, responseName: "Moisture" })));
    check(`another response is refused: ${cases.response.error}`, other.endsWith(`(${cases.response.error})`) && /of API, .* of Moisture/.test(other), other);
  }
  {
    const { reference: y, residual, set, metric, n, rmse, absTol } = cases.numbered;
    const listed = { modelType: "listed", predict: async (dataset) => ({ values: Float64Array.from(dataset.y, (v, i) => v + residual[n.indexOf(dataset.rows)][i]) }) };
    const figure = await predicted(listed, ...y.map((values, k) => referring(values, "test", { name: `campaign ${k + 1}` })));
    sound("two test sets", figure);
    is("two sets of one name are numbered, and keep their error", [figure.info.metrics.map((m) => m.set), figure.info.metrics.map((m) => m.metric), figure.info.metrics.map((m) => m.n), figure.legend.slice(0, 2).map(({ label }) => label)], [set, metric, n, set.map((name, k) => `${name} (n = ${n[k]})`)]);
    within("... each with its RMSE", apart(figure.info.metrics.map((m) => m.rmse), rmse), absTol);
    is("... and the card says which line is whose", figure.card.map((line) => line.split(":")[0]), [set[0], set[0], set[1], set[1]]);
    is("... and the colour of what they are, the second in another shape", figure.legend.slice(0, 2).map(({ colour, shape }) => `${colour} ${shape}`), ["3 diamond", "3 triangle"]);
  }
  {
    const { constant, sets, absent, present, never } = cases.undefined;
    const others = { one: test.take([0]), two: test.take([0, 1]), constant: new pw.Dataset({ ...test, y: test.y.map(() => constant) }) };
    const off = [];
    for (const [k, name] of sets.entries()) {
      const figure = await predicted(model, own, others[name]);
      sound(`a test set of ${name}`, figure);
      const row = (field) => column(figure.tables[1], field)[1];
      off.push(...absent[k].filter((field) => !Number.isNaN(row(field))).map((field) => `${name}: ${field} is ${row(field)}`), ...present[k].filter((field) => !Number.isFinite(row(field))).map((field) => `${name}: ${field} is not there`));
      if (!told(figure).includes("Syx n/a") || never.some((text) => told(figure).includes(text))) off.push(`${name}: the card reads ${told(figure)}`);
      if (!["rmse", "sep", "r2", "slope", "syx"].every((field) => Number.isFinite(figure.info.metrics[0][field]))) off.push(`${name}: the calibration lost a number`);
    }
    is('what is not defined for one sample, for two and for one reference value reads "n/a"', off, []);
    const alone = await predicted(model, others.one);
    sound("one sample", alone);
    check("one sample alone: SEP and slope are n/a, and it has a window around it", /SEP n\/a/.test(told(alone)) && /Slope n\/a/.test(told(alone)), told(alone));
    const exact = await predicted(Array.from(others.one.y), others.one);
    const [v] = others.one.y;
    within("... also predicted without an error", apart(exact.panels[0].x.domain, [v - 0.05 * Math.max(Math.abs(v), 1), v + 0.05 * Math.max(Math.abs(v), 1)]), 1e-12);
  }
  {
    const { values, infinite, notDefined } = cases.numbers;
    const y = [1, 2, 4, 8];
    const written = [];
    for (const [value] of values) written.push(/Bias (\S+)$/.exec((await predicted(y.map((v) => v + value), referring(y))).card[0])[1]);
    is("numbers on the card have three figures, and as many more as tell them from 1", written, values.map(([, text]) => text));
    const perfect = await predicted(y, referring(y));
    is("... without an error the ratio to it is infinite", [/\(SD\/RMSE\) (\S+)$/.exec(perfect.card[1])[1], perfect.card[0]], [infinite, "RMSEP 0  ·  SEP 0  ·  Bias 0"]);
    check("... and what is not defined says so", (await predicted([1], referring([2]))).card[0].includes(`SEP ${notDefined}`));
    const { reference: x, predicted: found, extremes } = cases.range;
    const { panels } = await predicted(found, referring(x));
    const room = 0.05 * (extremes[1] - extremes[0]);
    within("the axes hold what is lowest and what is highest of both, and 5 % more", apart(panels[0].x.domain, [extremes[0] - room, extremes[1] + room]), 1e-12);
    const { shape } = cases;
    check("two predictions for three samples are refused", /^SHAPE_MISMATCH: Got 2 predictions for 3 samples/.test(await refusal(() => predicted(shape.predicted, referring(shape.reference)))));
  }
}

console.log(`\nplots.predicted(): what Matplotlib drew (${upstream.drawn.sourceCommit.slice(0, 7)}, Matplotlib ${upstream.drawn.matplotlib})\n`);
for (const { name, inputs, options, data: drawn, legend } of upstream.drawn.cases.filter(({ className }) => className === "PredictedVsActualPlot")) {
  // (Of two responses the case asks for the second: here a dataset has the one that is asked for.)
  const [y, values] = inputs.map((list) => (Array.isArray(list[0]) ? list.map((row) => row[options.Response - 1]) : list));
  const { ColorBy: colorBy } = options;
  const figure = await predicted(options.Label ? { [options.Label]: values } : values, referring(y), { ...(colorBy && { colorBy }) });
  sound(name, figure);
  const [mark] = marksOf(figure, "points");
  const [line] = marksOf(figure, "rule");
  const [low, high] = figure.info.limits;
  const groups = legend.filter((label) => label !== "Ideal" && label !== options.Label);
  is(`${name}: the same points, the line of equal values from end to end${groups.length ? ", the same groups" : ""}`, [Array.from(mark.x), Array.from(mark.y), line.slope, line.intercept, low < drawn.IdealX[0] && high > drawn.IdealX[1], ...(groups.length ? [labels(figure).slice(0, -1)] : [])], [drawn.X, drawn.Y, 1, 0, true, ...(groups.length ? [groups] : [])]);
}

console.log("\nplots.predicted(): a regression on three components of the beers, against NumPy\n");
{
  const { numComponents, values, metrics } = reference.predicted;
  const model = await pw.pipeline(pw.pcr({ components: numComponents })).fit(cal);
  const figure = await predicted(model, beer);
  sound("principal component regression", figure);
  within("what is predicted for all 60 samples", apart(column(figure.tables[0], "Predicted"), values), 1e-9);
  is("each beside its reference value, bit for bit", same(column(figure.tables[0], "Reference"), beer.y), true);
  const fields = Object.keys(metrics[0]).filter((field) => field !== "set");
  within(`${fields.length} numbers of each set (the bias absolute, the others relative)`, Math.max(...metrics.flatMap((wanted, k) => fields.map((field) => (field === "bias" ? Math.abs(figure.info.metrics[k].bias - wanted.bias) : Math.abs(figure.info.metrics[k][field] / wanted[field] - 1))))), 1e-9);
  is("the table has them too", same(column(figure.tables[1], "RMSE"), figure.info.metrics.map(({ rmse }) => rmse)), true);
  within("the residual is predicted minus reference", apart(column(figure.tables[0], "Residual"), values.map((v, i) => v - beer.y[i])), 1e-9);
}

console.log("\nplots.predicted(): what may predict\n");
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const model = await template.fit(cal);
  const test = beer.role("test");
  const cv = await pw.crossValidate(template, cal, { folds: 10 });
  const figure = await predicted({ calibration: model, "cross-validation": cv, test: await model.predict(cal) }, cal);
  sound("three sets", figure);
  within("RMSECV is that of the cross-validation", Math.abs(figure.info.metrics[1].rmse - cv.rmse), 1e-12);
  is("of three sets each has one line, with its name", figure.card.map((line) => /^([^:]+): RMSE\w* \S+ % Plato  ·  R² \S+  ·  Bias \S+ % Plato$/.exec(line)?.[1]), ["calibration", "cross-validation", "test"]);
  is("... in the colours of the page, and the one that has none there in a third", figure.legend.slice(0, 3).map(({ colour, shape }) => `${colour} ${shape}`), ["1 circle", "2 square", "3 diamond"]);
  const own = await predicted(cv, cal);
  is("a cross-validation alone is its set", [own.info.metrics[0].metric, own.subtitle, same(column(own.tables[0], "Predicted"), cv.predictions.values)], ["RMSECV", "beer (cross-validation, n = 40)", true]);
  const turned = cal.take(cal.ids.map((_, i) => cal.rows - 1 - i));
  is("its predictions are found by the ids of the samples", same(column((await predicted(cv, turned)).tables[0], "Predicted"), Array.from(cv.predictions.values).reverse()), true);
  const five = await predicted(Object.fromEntries(["a", "b", "c", "d", "e"].map((name) => [name, model])), cal);
  sound("five sets", five);
  is("the card has four lines at most, and the note says where the others are", [five.card.length, five.info.metrics.length, five.note], [4, 5, "Above are the errors of the first 4 of 5 sets; the table Metrics has all."]);
  {
    // The errors of the whole study by sets with names: those of each part, and never of both together.
    const [rmsec, rmsep] = (await predicted(model, beer)).info.metrics.map(({ rmse }) => rmse);
    const told = async (sources) => {
      const { info, legend, note, subtitle } = await predicted(sources, beer);
      return [info.metrics.map(({ set, metric, n, rmse }) => [set, metric, n, rmse]), legend.slice(0, -1).map(({ colour, shape }) => `${colour} ${shape}`), note, subtitle];
    };
    is("sets named as the parts of a study have the samples of these parts", await told({ calibration: model, prediction: model }), [[["calibration", "RMSEC", 40, rmsec], ["prediction", "RMSEP", 20, rmsep]], ["1 circle", "3 diamond"], "The sets calibration and prediction have the samples of their names alone.", "PLS  ·  4 LV  ·  SNV  ·  beer"]);
    is("... also of predictions that were made before", (await told({ test: await model.predict(beer) }))[0], [["test", "RMSEP", 20, rmsep]]);
    is("sets of other names are divided by the parts of the study, each part with its error and its colour", await told({ mine: model, theirs: Array.from((await model.predict(beer)).values) }), [["mine", "theirs"].flatMap((name) => [[`${name}, calibration`, "RMSEC", 40, rmsec], [`${name}, test`, "RMSEP", 20, rmsep]]), ["1 circle", "3 diamond", "1 square", "3 triangle"], undefined, "PLS  ·  4 LV  ·  SNV  ·  beer"]);
    const both = await pw.crossValidate(template, beer, { folds: 10 });
    const [[[set, metric, n, rmse]]] = await told({ "PLS with SNV": both });
    is("a cross-validation of the whole study is one set: it tested every sample", [set, metric, n, Math.abs(rmse - both.rmse) < 1e-12], ["PLS with SNV", "RMSE", 60, true]);
  }
  {
    // What else the library gives.
    const splits = (options) => pw.makeSplits(cal, { method: "holdout", testFraction: 0.25, ...options });
    const once = await pw.crossValidate(template, cal, { splits: await splits({ numRepeats: 1 }) });
    const tested = await predicted(once, cal);
    is("a cross-validation that tested some of the samples shows these", [once.predictions, column(tested.tables[0], "Sample").slice().sort(), Math.abs(tested.info.metrics[0].rmse - once.rmse) < 1e-12, tested.info.metrics[0].metric, tested.note], [null, once.pooledPredictions.ids.slice().sort(), true, "RMSECV", `${once.testCounts.filter((count) => !count).length} samples without a reference value or a prediction are left out.`]);
    const twice = await pw.crossValidate(template, cal, { splits: await splits({ numRepeats: 3 }) });
    const search = await pw.gridSearch((s) => pw.pipeline(pw.snv(), pw.pls({ components: s.components })), { components: [2, 3] }, cal, { folds: 5 });
    const classes = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => "ab"[i % 2]) });
    const found = await model.predict(cal);
    const refusals = {
      "samples tested more than once": [twice, new RegExp(`tested ${twice.testCounts.filter((count) => count > 1).length} samples more than once.*\\{ "cross-validation": cv\\.splitPredictions\\[0\\] \\} with cal\\.take\\(cv\\.splits\\[0\\]\\.testIndices\\)`)],
      "a search": [search, /result of a search: give its bestCV, .*bestEstimator/],
      "the errors of a model": [await pw.evaluate(cal, found), /errors that evaluate\(\) gives/],
      "values without ids": [{ values: found.values }, /have no ids/],
      "classes": [await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: 2 })), classes, { folds: 5 }), /this cross-validation predicts classes/],
      "some of the samples": [twice.splitPredictions[0], /There are no predictions for .*as in cal\.take\(rows\), or a list with null for the others; predictions of samples that were left out by that name, as in \{ "cross-validation": predictions \}/],
    };
    const missed = [];
    for (const [what, [source, said]] of Object.entries(refusals)) {
      const [alone, among] = [await refusal(() => predicted(source, cal)), await refusal(() => predicted({ calibration: model, second: source }, cal))];
      if (!said.test(alone) || /The set/.test(alone) || !said.test(among) || !/The set "second": /.test(among)) missed.push(`${what}: ${alone} | ${among}`);
    }
    is(`${Object.keys(refusals).length} results that are no predictions of these samples: each refusal says what to give, and of which set`, missed, []);
    is("... which then has a figure", (await Promise.all([predicted(search.bestCV, cal), predicted(search.bestEstimator, cal), predicted({ "cross-validation": twice.splitPredictions[0] }, cal.take(twice.splits[0].testIndices))])).map(({ info }) => info.metrics.map(({ metric, n }) => `${metric} ${n}`).join()), ["RMSECV 40", "RMSEC 40", `RMSECV ${twice.splits[0].testIndices.length}`]);
    const weighted = await pw.crossValidate(template, cal, { folds: 10, weights: cal.ids.map((_, i) => 1 + (i % 3)) });
    const [plain, noted] = [await predicted(cv, cal), await predicted(weighted, cal)];
    is("where a cross-validation has weights, the note says that its own error is another", [plain.note, noted.info.metrics[0].rmse === plain.info.metrics[0].rmse, noted.note], [undefined, true, `The cross-validation itself gives an RMSE of ${weighted.rmse.toPrecision(3)} % Plato, with its weights or for other reference values; here every sample counts once.`]);
    const other = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), cal, { folds: 10, weights: cal.ids.map((_, i) => 1 + (i % 3)) });
    is("... and of two of them, which has which", (await predicted({ "PLS 4": weighted, "PLS 2": other }, cal)).note, `The cross-validations themselves give an RMSE of ${weighted.rmse.toPrecision(3)} % Plato (PLS 4) and ${other.rmse.toPrecision(3)} % Plato (PLS 2), with their weights or for other reference values; here every sample counts once.`);
    // Who is missing, and where: a sample that another set shows is not left out of the figure.
    const inNote = async (sources, d = beer) => {
      const { note, info } = await predicted(sources, d);
      return [note, info.numLeftOut];
    };
    const twenty = "20 samples without a reference value or a prediction are left out.";
    is("a sample that one set has no prediction for and another shows is not left out: the note names the set", await inNote({ calibration: model, "cross-validation": cv, test: model }), ["The sets calibration and test have the samples of their names alone. The set cross-validation has no prediction for 20 of the samples shown.", 0]);
    is("samples that no set shows are counted once", await inNote({ "PLS 4": cv, "PLS 2": await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), cal, { folds: 10 }) }), [twenty, 20]);
    const known = Array.from((await model.predict(beer)).values);
    const partly = known.map((v, i) => (beer.roles[i] === "test" ? null : v));
    is("a part of a set without any prediction is named too, or said once where no set has it", [await inNote({ A: partly, B: model }), await inNote({ A: partly, B: partly })], [["The set A, test has no prediction for 20 of the samples shown.", 0], ["The 20 test samples have no reference values or no predictions, and are not shown.", 0]]);
    // Where one set shows some of a role that another lacks whole, those that none shows are in the count alone.
    let without = 0;
    const most = known.map((v, i) => (beer.roles[i] === "test" && without++ < 5 ? null : v));
    is("a sample that no set shows is told once, whichever set lacks its whole role", [await inNote({ A: partly, B: most }), await inNote({ B: most, A: partly }), await inNote({ A: partly, "cross-validation": cv })], [
      ...Array(2).fill(["5 samples without a reference value or a prediction are left out. The set A, test has no prediction for 15 of the samples shown.", 5]),
      ["The 20 test samples have no reference values or no predictions, and are not shown.", 0],
    ]);
    const single = beer.take([...beer.roles.keys()].filter((i) => beer.roles[i] !== "test" || i === beer.roles.indexOf("test")));
    is("... and one sample is one", await inNote({ A: Array.from((await model.predict(single)).values, (v, i) => (single.roles[i] === "test" ? null : v)) }, single), ["The one test sample has no reference value or no prediction, and is not shown.", 0]);
    is("sets by name with two datasets: the refusal says that they go with one", await refusal(() => predicted({ A: model, B: model }, cal, test)).then((text) => [/Sets that are given by name are compared on one dataset, and plots\.predicted\(\) got two/.test(text), /made before/.test(text), text.endsWith("(patworks:plot:NoModel)")]), [true, false, true]);
    const corrected = async (options) => (await predicted(await pw.biasCorrected(model, options).fit(test), test)).subtitle;
    is("a corrected model says so", [await corrected({ useSlope: false }), await corrected({})], ["PLS  ·  4 LV  ·  SNV  ·  bias corrected  ·  beer (test, n = 20)", "PLS  ·  4 LV  ·  SNV  ·  slope and bias corrected  ·  beer (test, n = 20)"]);
  }
  is("the bias of a calibration is 0 but for rounding, and reads so", [/Bias 0 % Plato$/.test((await predicted(model, cal)).card[0]), Math.abs((await predicted(model, cal)).info.metrics[0].bias) < 1e-12], [true, true]);
  const wanted = Array.from((await model.predict(test)).values);
  const conformal = await pw.splitConformal(template).fit(cal);
  const others = {
    "mlr()": [await pw.pipeline(pw.selectFeatures({ features: [10, 300, 700] }), pw.mlr()).fit(cal), "MLR  ·  Selected"],
    "kernelPls()": [await pw.pipeline(pw.snv(), pw.kernelPls({ components: 3 })).fit(cal), "KernelPLS  ·  3 LV  ·  SNV"],
    "knnRegression()": [await pw.pipeline(pw.knnRegression()).fit(cal), "KNN"],
    "predictionEnsemble()": [await pw.predictionEnsemble([pw.pipeline(pw.pls({ components: 1 })), template], {}).fit(cal), "PredictionEnsemble"],
    "splitConformal()": [conformal, "PLS  ·  4 LV  ·  SNV"],
  };
  for (const [name, [other, described]] of Object.entries(others)) {
    const shownOne = await predicted(other, test);
    sound(name, shownOne);
    is(`${name}: its predictions, and what it is`, [same(column(shownOne.tables[0], "Predicted"), (await other.predict(test)).values), shownOne.subtitle], [true, `${described}  ·  beer (test, n = 20)`]);
  }
  is("a list, and what predict() gives, are the same predictions", [...new Set(await Promise.all([model, wanted, Float64Array.from(wanted), await model.predict(test)].map(async (source) => JSON.stringify((await predicted(source, test)).tables))))].length, 1);
  const coloured = await predicted(model, test, { colorBy: "response" });
  sound("the samples of one set by their reference", coloured);
  is("one set can be coloured by its samples: the scale stands in for the legend", [labels(coloured), coloured.panels[0].scale.domain, column(coloured.tables[0], "Original extract (% Plato)")], [["Predicted = reference"], [Math.min(...test.y), Math.max(...test.y)], Array.from(test.y)]);
  const grouped = await predicted(model, test, { colorBy: test.ids.map((_, i) => (i ? `batch ${(i % 3) + 1}` : null)) });
  is("... or in groups, with those that have none", labels(grouped), ["batch 2", "batch 3", "batch 1", "(missing)", "Predicted = reference"]);
  const uneven = new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (beer.roles[i] === "test" ? NaN : v)) });
  const half = await predicted(model, uneven);
  is("a part of the study without reference values is not shown, and the note says so", [half.info.metrics.map(({ set }) => set), half.note], [["calibration"], "The 20 test samples have no reference values or no predictions, and are not shown."]);
  const count = 25000;
  const large = await predicted(Array.from({ length: count }, (_, i) => i + Math.sin(i)), referring(Array.from({ length: count }, (_, i) => i)));
  sound("25,000 samples", large);
  const [points] = marksOf(large, "points");
  check("of 25,000 samples 20,000 are drawn, each in its row, and the note says so", points.x.length === 20000 && points.rows.every((row, k) => points.x[k] === row) && /^20000 of 25000 samples are drawn/.test(large.note), large.note);
}

console.log("\nplots.predicted(): what it says, and what it refuses\n");
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const model = await template.fit(cal);
  const test = beer.role("test");
  const figure = await predicted(model, beer);
  is("a figure of the beers", [figure.kind, figure.title, figure.subtitle, figure.legend, figure.card, figure.note], ["predicted", "Predicted vs reference", "PLS  ·  4 LV  ·  SNV  ·  beer", [{ label: "calibration (n = 40)", colour: 1, shape: "circle" }, { label: "test (n = 20)", colour: 3, shape: "diamond" }, { label: "Predicted = reference", colour: "reference", shape: "line" }],
    ["RMSEC 0.138 % Plato  ·  SEP 0.14 % Plato  ·  Bias 0 % Plato", "R² 0.997  ·  Slope 0.997  ·  Syx 0.141 % Plato  ·  RPDC (SD/RMSE) 17.7", "RMSEP 0.792 % Plato  ·  SEP 0.813 % Plato  ·  Bias 0.00427 % Plato", "R² 0.895  ·  Slope 0.741  ·  Syx 0.503 % Plato  ·  RPDP (SD/RMSE) 3.16"], undefined]);
  is("... in one sentence for who cannot see it", figure.says, "Predicted against reference values of Original extract (% Plato), 60 samples: calibration, RMSEC 0.138 % Plato, n = 40; test, RMSEP 0.792 % Plato, n = 20.");
  const own = await predicted(model, test, { title: "Mine", subtitle: "for the report" });
  is("title and subtitle take the place of its own", [own.title, own.subtitle], ["Mine", "for the report"]);
  const classes = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => "ab"[i % 2]) });
  const refusals = {
    "no model": [[undefined, test], /^INVALID_OPTION: .*got undefined\. \(patworks:plot:Prediction\)/],
    "no dataset": [[model], /^INVALID_OPTION: .*takes a dataset/],
    "a dataset for the model": [[test, test], /an object that is none of them/],
    "a model that is not fitted": [[template, test], /^NOT_FITTED: .*await template\.fit/],
    "a classifier": [[await pw.pipeline(pw.plsda({ components: 2 })).fit(classes), test], /^UNSUPPORTED_MODEL: .*plsda predicts none/],
    "a PCA": [[await pw.pca({ numComponents: 2 }).fit(cal), test], /an object that is none of them/],
    "text for a prediction": [[Array(20).fill("1"), test], /are numbers, one per sample/],
    "no source by name": [[{}, test], /^INVALID_OPTION: .*got no model/],
    "nothing under a name": [[{ calibration: null }, test], /got null/],
    "predictions of other samples": [[await model.predict(cal), test], /^SHAPE_MISMATCH: There are no predictions for T1, T2, T3, T4, T5 and 15 more/],
    "ids that occur twice": [[{ ids: test.ids.map(() => "T1"), values: test.y }, test], /An id occurs twice/],
    "a dataset without reference values": [[model, new pw.Dataset({ ...test, y: new Float64Array(20).fill(NaN) })], /^MISSING_RESPONSES: beer has no reference values/],
    "colours for two sets": [[model, beer, { colorBy: "response" }], /^INVALID_OPTION: colorBy .*there are 2 \(calibration, test\).*\(patworks:plot:ColorBy\)/],
    "other metrics": [[model, test, { metrics: "all" }], /^INVALID_OPTION: metrics .*got "all"/],
    "an option of PATworks that is an argument here": [[model, test, { names: ["a"] }], /^INVALID_OPTION: .*names/],
    "a second dataset that is none": [[model, test, [1, 2]], /^INVALID_OPTION: .*takes a dataset/],
    "spectra on another axis": [[model, test.window(500, 900)], /^AXIS_MISMATCH/],
  };
  const missed = [];
  for (const [what, [given, told]] of Object.entries(refusals)) if (!told.test(await refusal(() => predicted(...given)))) missed.push(`${what}: ${await refusal(() => predicted(...given))}`);
  is(`${Object.keys(refusals).length} calls are refused, each with its reason`, missed, []);
}

// ------------------------------------------------------------- residuals

const { residuals } = pw.plots;
/** The mean and the standard deviation (n - 1) of a list, by their definitions. */
const spreadOf = (list) => {
  const mean = list.reduce((sum, v) => sum + v, 0) / list.length;
  return { mean, sd: Math.sqrt(list.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (list.length - 1)) };
};
const rulesOf = (figure, colour) => marksOf(figure, "rule").filter((rule) => rule.colour === colour).map(({ at }) => at);
/** What a list of calls is refused with: those that are not, or with other words. */
const unrefused = async (make, refusals) => {
  const missed = [];
  for (const [what, [given, told]] of Object.entries(refusals)) {
    const said = await refusal(() => make(...given));
    if (!told.test(said)) missed.push(`${what}: ${said}`);
  }
  return missed;
};
/** The regression on three components of the beers that NumPy made (plots_reference.json): its predictions as a list. */
const byNumPy = reference.predicted.values;
/** The data of PATworks' tests with the times of its group B, and a model of their calibration. */
const timed = data().withSamples([{ name: "Time", values: upstream.residuals.time.values, unit: upstream.residuals.time.unit }]);
const ofTests = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(timed.role("calibration"));

console.log(`\nplots.residuals(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)})\n`);
{
  const cases = upstream.residuals;
  const [own, test] = ["calibration", "test"].map((role) => timed.role(role));
  const { values } = await ofTests.predict(timed);
  const e = Array.from(values, (v, i) => v - timed.y[i]);
  const { mean, sd } = spreadOf(e);
  {
    const { tol, xLabel, yLabel, cardHas } = cases.predicted;
    const figure = await residuals(ofTests, timed);
    sound("residuals over what is predicted", figure);
    const [table] = figure.tables;
    within("the residual is predicted minus reference", apart(column(table, "Residual"), e), tol);
    const [points] = marksOf(figure, "points");
    is("... drawn over what is predicted, in rows of the table", [same(points.x, column(table, "Predicted")), same(points.y, column(table, "Residual")), points.rows.every((row, k) => row === k)], [true, true, true]);
    within("RMSE and bias", Math.max(Math.abs(figure.info.rmse / Math.sqrt(e.reduce((sum, v) => sum + v * v, 0) / e.length) - 1), Math.abs(figure.info.bias - mean)), tol);
    is("the axes have the names and the unit of the response", [figure.panels[0].x.label, figure.panels[0].y.label], [xLabel, yLabel]);
    is("a line at 0, no limits, no legend", [marksOf(figure, "rule").map(({ axis, at }) => [axis, at]), figure.info.limits, figure.legend], [[["y", 0]], [], []]);
    is("the card has the error with its unit", cardHas.filter((text) => !figure.card.join(" ").includes(text)), []);
    is("the subtitle says what the model and the data are", figure.subtitle, "PLS  ·  2 LV  ·  MC  ·  synthetic (n = 30)");
  }
  {
    const { multiple, tol, groups } = cases.limits;
    const figure = await residuals(ofTests, timed, { versus: "reference", limits: true, colorBy: "role" });
    sound("residuals over the reference with limits", figure);
    const wanted = [mean - multiple * sd, mean + multiple * sd];
    within("the limits lie at 2 standard deviations around the bias", apart(figure.info.limits, wanted), tol);
    const beyond = e.map((v) => Math.abs(v - mean) > multiple * sd);
    is("the samples outside are those beyond them, and have their names written", [figure.info.numOutside, column(figure.tables[0], "Outside limit"), marksOf(figure, "points")[0].labels?.filter(Boolean) ?? []], [beyond.filter(Boolean).length, beyond, timed.ids.filter((_, i) => beyond[i])]);
    is("two dashed lines and one at the bias", [rulesOf(figure, "limit"), rulesOf(figure, "reference")], [figure.info.limits, [figure.info.bias]]);
    is("over the reference values, in the groups that were asked for", [same(marksOf(figure, "points")[0].x, timed.y), labels(figure)], [true, [...groups, "Bias", "Bias ± 2 SD"]]);
  }
  {
    const figure = await residuals(ofTests, timed, { versus: "order" });
    sound("residuals in order", figure);
    is("in order: the place of each sample, from 1", [Array.from(marksOf(figure, "points")[0].x), figure.panels[0].x], [cases.order.x, { label: "Sample order", domain: [0, 31], whole: true }]);
    const byTime = await residuals(ofTests, timed, { versus: "time" });
    sound("residuals over time", byTime);
    is("over the column Time, with its unit", [Array.from(marksOf(byTime, "points")[0].x), byTime.panels[0].x.label, column(byTime.tables[0], cases.byTime.xLabel).length], [cases.time.values, cases.byTime.xLabel, 30]);
    const said = await refusal(() => residuals(ofTests, timed.withoutSamples(), { versus: "time" }));
    check(`without such a column: ${cases.byTime.error}, and which there are`, said.endsWith(`(${cases.byTime.error})`) && /timeColumn \(/.test(said), said);
  }
  {
    const { rows, left } = cases.missing;
    const figure = await residuals(ofTests, new pw.Dataset({ ...test, y: test.y.map((v, i) => (rows.includes(i + 1) ? NaN : v)) }), { versus: "order" });
    sound("residuals with references missing", figure);
    is("samples without a reference value are left out; the others keep their rows", [column(figure.tables[0], "Row"), Array.from(marksOf(figure, "points")[0].x)], [left, left]);
    const { missing, has } = cases.subtitle;
    const partial = await residuals(ofTests, new pw.Dataset({ ...test, y: test.y.map((v, i) => (i < missing ? NaN : v)) }));
    check(`... and the subtitle says how many are there: "${has}"`, partial.subtitle.endsWith(`synthetic (test, n = 10)  ·  ${has}`), partial.subtitle);
  }
  {
    const { shift, tol } = cases.biased;
    const figure = await residuals(Array.from(test.y, (v, i) => v + shift[i]), test, { limits: true });
    sound("a model that is off by 1.5", figure);
    const own = spreadOf(shift);
    within("limits of a biased model are centred on its bias", Math.max(apart(figure.info.limits, [own.mean - 2 * own.sd, own.mean + 2 * own.sd]), apart(rulesOf(figure, "reference"), [own.mean])), tol);
    is("... and so are the samples outside", column(figure.tables[0], "Outside limit"), shift.map((v) => Math.abs(v - own.mean) > 2 * own.sd));
  }
  {
    const other = await refusal(() => residuals(ofTests, new pw.Dataset({ ...test, responseName: "Moisture" })));
    check(`another response is refused: ${cases.response.error}`, other.endsWith(`(${cases.response.error})`), other);
    const { shift, tol } = cases.given;
    const outOfFold = Array.from(own.y, (v, i) => v + shift * (i % 2 ? 1 : -1));
    within("predictions that were made before", apart(column((await residuals(outOfFold, own)).tables[0], "Residual"), own.y.map((v, i) => (i % 2 ? shift : -shift))), tol);
  }
  {
    const { constant, never } = cases.few;
    const one = await residuals(ofTests, test.take([0]), { limits: true });
    sound("the residual of one sample", one);
    is("one sample: a deviation of 0, and it is not outside", [one.info.n, one.info.sd, one.info.numOutside], [1, 0, 0]);
    const off = [];
    for (const [name, set] of Object.entries({ two: test.take([0, 1]), constant: new pw.Dataset({ ...test, y: test.y.map(() => constant) }) })) for (const versus of ["predicted", "reference", "order"]) {
      const figure = await residuals(ofTests, set, { versus });
      sound(`${name}, over ${versus}`, figure);
      if (figure.info.n !== set.rows || never.some((text) => figure.card.join(" ").includes(text))) off.push(`${name}: ${figure.card}`);
    }
    is("two samples, and a reference that is the same for all, have every number", off, []);
  }
  {
    const { residuals: r, x, limit, tol } = cases.band;
    const figure = await residuals(r, referring([0, 0, 0]), { addConfidenceBand: true, versus: "order" });
    sound("a band around zero", figure);
    const [band] = marksOf(figure, "band");
    within("a band of 2 standard deviations with n lies around zero", Math.max(apart(band.high, [limit, limit]), apart(band.low, [-limit, -limit])), tol);
    is("... over the whole panel", [Array.from(marksOf(figure, "points")[0].x), band.x, labels(figure)], [x, figure.panels[0].x.domain, ["± 2 SD around 0"]]);
    const said = await refusal(() => residuals(r, referring([0, 0, 0]), { versus: [1, 2] }));
    check(`places for two of three samples are refused: ${cases.short.error}`, said.endsWith(`(${cases.short.error})`), said);
  }
  {
    const { reference: y, predicted: p, options, rows, residuals: wanted, codes, batchNames } = cases.cohorts;
    const statistics = await pw.regressionStatistics(y, p, options);
    const figure = await residuals(statistics);
    sound("a panel for each cohort", figure);
    const points = marksOf(figure, "points");
    is("each cohort has its panel, with the rows that have both values", [figure.panels.map(({ title }) => title), points.map(({ names }) => names), points.map(({ y: found }) => Array.from(found))], [["holdout  (n = 2)", "train  (n = 1)"], rows.map((list) => list.map((row) => `row ${row}`)), wanted]);
    is("a batch has one colour in all of them", [figure.info.batchNames, points.map(({ colour }) => colour), labels(figure)], [batchNames, codes, batchNames]);
    is("... on the same axes", [figure.panels[0].x.domain, figure.panels[0].y.domain], [figure.panels[1].x.domain, figure.panels[1].y.domain]);
    is("the errors are those of the statistics", figure.info.cohorts.map(({ cohort, n, rmse, bias }) => [cohort, n, rmse, bias]), statistics.summary.map(({ cohort, n, rmse, bias }) => [cohort, n, rmse, bias]));
    is("a point names its row of the table", points.map(({ rows: at }) => at), [[0, 1], [2]]);
    const chosen = await residuals(statistics, { cohorts: "train" });
    is("one cohort alone, with its own batches", [chosen.panels.length, chosen.info.batchNames, chosen.card], [1, ["A", "B"], ["RMSE 0  ·  Bias 0  ·  n = 1"]]);
    is("what is no cohort, or one twice, is refused", [await refusal(() => residuals(statistics, { cohorts: ["test"] })), await refusal(() => residuals(statistics, { cohorts: ["train", "train"] }))].map((said) => said.endsWith("(patworks:plotting:RegressionCohorts)")), [true, true]);
    is("... and means of specimens that were not made", (await refusal(() => residuals(statistics, { unit: "specimen" }))).endsWith("(patworks:plotting:RegressionSpecimens)"), true);
  }
  {
    const { reference: y, predicted: p, options, response, left } = cases.specimens;
    const statistics = await pw.regressionStatistics(y.map((row) => row.map((v) => v ?? NaN)), p.map((row) => row.map((v) => v ?? NaN)), options);
    const figure = await residuals(statistics, { unit: "specimen", response });
    sound("the means of specimens", figure);
    is("the means of each specimen; a cohort without any says so in its title", [figure.info.cohorts.map(({ n }) => n), figure.panels.map(({ title }) => title), figure.info.response, column(figure.tables[0], "Residual"), column(figure.tables[0], "Specimen")], [left, ["A: no reference value with a prediction", "B  (n = 1)"], response, [0], ["1"]]);
    const said = await refusal(() => residuals(statistics));
    check("statistics of two responses ask which", /^SEVERAL_RESPONSES: .*\(x and y\).*\{ response: "x" \}/.test(said), said);
  }
}

console.log(`\nplots.residuals(): what Matplotlib drew (${upstream.drawn.sourceCommit.slice(0, 7)}, Matplotlib ${upstream.drawn.matplotlib})\n`);
for (const { name, inputs: [list], options, data: drawn } of upstream.drawn.cases.filter(({ className }) => className === "YResidualsPlot")) {
  // (Predictions of a reference that is 0 are the residuals; of two responses the case asks for the second.)
  const values = Array.isArray(list[0]) ? list.map((row) => row[options.Response - 1]) : list;
  const { ColorBy: colorBy, XValues: versus = "order", AddConfidenceBand: addConfidenceBand } = options;
  const figure = await residuals(values, referring(values.map(() => 0)), { versus, addConfidenceBand, ...(colorBy && { colorBy }) });
  sound(name, figure);
  const [points] = marksOf(figure, "points");
  // PATworks counts the samples from 1 where its source did from 0, and draws no band for false where that did.
  const x = options.XValues ? drawn.X : drawn.X.map((v) => v + 1);
  const band = addConfidenceBand ? [drawn.BandLower, drawn.BandUpper].flat() : [];
  is(`${name}: the same points`, [Array.from(points.x), Array.from(points.y), figure.info.band.length], [x, drawn.Y, band.length]);
  if (band.length) within(`${name}: the same band`, apart(figure.info.band, band), 2e-12);
}

console.log("\nplots.residuals(): the residuals of the beers, against NumPy\n");
{
  const wanted = reference.residuals;
  const figure = await residuals(byNumPy, beer, { limits: true, addConfidenceBand: true });
  sound("the beers", figure);
  within("bias, deviation, RMSE, limits and band", Math.max(...["bias", "sd", "rmse"].map((field) => Math.abs(figure.info[field] - wanted[field])), apart(figure.info.limits, wanted.limits), Math.abs(figure.info.band[1] - wanted.band)), 1e-12);
  is("the samples outside", column(figure.tables[0], "Outside limit").flatMap((yes, i) => (yes ? [i] : [])), wanted.outside);
}

console.log("\nplots.residuals(): what it takes, says and refuses\n");
{
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const model = await template.fit(cal);
  const cv = await pw.crossValidate(template, cal, { folds: 10 });
  const crossed = await residuals(cv, cal, { limits: true, versus: "reference" });
  sound("a cross-validation", crossed);
  within("its RMSE is that of the cross-validation", Math.abs(crossed.info.rmse - cv.rmse), 1e-12);
  is("... and the subtitle says what it is, also under another name", [crossed.subtitle, (await residuals({ "left out": cv }, cal)).subtitle], ["beer (cross-validation, n = 40)", "beer (left out, n = 40)"]);
  check("it says what it shows", crossed.says.startsWith("The residuals (predicted minus reference) of 40 samples over Reference Original extract (% Plato), from −") && /bias ± 2 SD: [^;]+\.$/.test(crossed.says), crossed.says);
  is("the bias of a calibration reads 0", (await residuals(model, cal)).card[0].includes("Bias 0 % Plato"), true);
  // Times are hours after the first, whichever sample is missing; one without a time is left out.
  const hours = [0, 1, 2, 5, 100];
  const dated = new pw.Dataset({ ...cal.take([4, 3, 2, 1, 0]) }).withSamples([{ name: "Measured", values: hours.map((h) => new Date(Date.UTC(2026, 0, 1, h))) }]);
  const over = await residuals(model, dated, { versus: "time", timeColumn: "Measured" });
  sound("over times", over);
  is("times are hours after the first", [Array.from(marksOf(over, "points")[0].x), over.panels[0].x.label], [hours, "Measured (h from start)"]);
  const gap = await residuals(model, cal.take([0, 1, 2]), { versus: [3, null, 5] });
  is("a sample at no place is left out, and the note says so", [column(gap.tables[0], "Row"), gap.note, gap.info.numLeftOut], [[1, 3], "1 sample without a value in Value given is left out.", 1]);
  const many = Array.from({ length: 25000 }, (_, i) => Math.sin(i * i));
  const large = await residuals(many, referring(many.map(() => 0)), { versus: "order", limits: true, addConfidenceBand: 1.9 });
  sound("25,000 samples", large);
  is("of 25,000 samples 20,000 are drawn", [marksOf(large, "points")[0].x.length, /20000 of 25000 samples are drawn/.test(large.note)], [20000, true]);
  is(`calls are refused, each with its reason`, await unrefused(residuals, {
    "no dataset": [[model], /^INVALID_OPTION: .*takes a dataset/],
    "a model that is not fitted": [[template, cal], /^NOT_FITTED/],
    "two sets": [[{ a: model, b: cv }, cal], /shows one set, and got 2 \(a and b\)/],
    "a dataset without reference values": [[model, new pw.Dataset({ ...cal, y: cal.y.map(() => NaN) })], /^MISSING_RESPONSES.*\(patworks:plot:NoReference\)/],
    "no predictions": [[Array(40).fill(NaN), cal], /^MISSING_RESPONSES.*\(patworks:plot:NoReference\)/],
    "versus what is not there": [[model, cal, { versus: "leverage" }], /versus .*got "leverage"/],
    "times that are text": [[model, cal.withSamples([{ name: "Time", values: cal.ids }]), { versus: "time" }], /holds text.*\(patworks:plot:TimeColumn\)/],
    "limits that are a number": [[model, cal, { limits: 3 }], /limits .*true or false; got 3/],
    "a band of no width": [[model, cal, { addConfidenceBand: 0 }], /addConfidenceBand .*got 0/],
    "an option of the other form": [[model, cal, { unit: "scan" }], /unit/],
    "a dataset beside statistics": [[await pw.regressionStatistics([1, 2], [1, 2]), cal], /takes no dataset beside it/],
    "statistics that were cut": [[{ ...(await pw.regressionStatistics([1, 2], [1, 2])), cohorts: ["all"] }], /\(patworks:plotting:RegressionStatistics\)/],
    "a label": [[model, cal, { yLabel: "e" }], /yLabel/],
  }), []);
}

// ----------------------------------------------------------- agreement

const { blandAltman } = pw.plots;
console.log("\nplots.blandAltman(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { tol, multiplier, n, yLabelEnds, subtitleHas } = upstream.agreement.limits;
  const test = timed.role("test");
  const figure = await blandAltman(ofTests, test);
  sound("agreement of the test samples", figure);
  const p = Array.from((await ofTests.predict(test)).values);
  const difference = p.map((v, i) => v - test.y[i]);
  const { mean, sd } = spreadOf(difference);
  const [table] = figure.tables;
  within("mean and difference of each sample", Math.max(apart(column(table, "Mean"), p.map((v, i) => (v + test.y[i]) / 2)), apart(column(table, "Difference"), difference)), tol);
  within(`bias, deviation and the limits at ${multiplier} of them`, Math.max(Math.abs(figure.info.bias - mean), Math.abs(figure.info.sd / sd - 1), apart(figure.info.limits, [mean - multiplier * sd, mean + multiplier * sd])), tol);
  is("the lines are drawn there, two of them dashed", [rulesOf(figure, "reference"), rulesOf(figure, "limit"), figure.info.n, figure.info.multiplier], [[figure.info.bias], figure.info.limits, n, multiplier]);
  is("what stands on the axis and above", [figure.panels[0].y.label.endsWith(yLabelEnds), figure.subtitle.startsWith(subtitleHas)], [true, true]);
  is("two lines on the card", figure.card.map((line) => /^(Bias \S+ mg  ·  SD \S+ mg|95 % limits \S+ to \S+ mg  ·  n = 10)$/.test(line)), [true, true]);
  const { shift } = upstream.residuals.biased;
  const off = Array.from(test.y, (v, i) => v + shift[i]);
  const middle = ([a, b]) => (a + b) / 2;
  within("the limits have the middle of those of residuals()", Math.abs(middle((await blandAltman(off, test)).info.limits) - middle((await residuals(off, test, { limits: true })).info.limits)), tol);
  const { constant, never, error } = upstream.residuals.few;
  const said = await refusal(() => blandAltman(ofTests, test.take([0])));
  check(`one sample is refused: ${error}`, said.startsWith("TOO_FEW_ROWS") && said.endsWith(`(${error})`), said);
  for (const [name, set] of Object.entries({ "two samples": test.take([0, 1]), "one reference value for all": new pw.Dataset({ ...test, y: test.y.map(() => constant) }) })) {
    const few = await blandAltman(ofTests, set);
    sound(name, few);
    is(`${name}: every number is there`, [few.info.n, few.info.limits.every(Number.isFinite), never.filter((text) => few.card.join(" ").includes(text))], [set.rows, true, []]);
  }
}
{
  const wanted = reference.agreement;
  const figure = await blandAltman(byNumPy, beer, { colorBy: "role" });
  sound("the beers", figure);
  within("the limits are NumPy's, and so are the means", Math.max(apart(figure.info.limits, wanted.limits), Math.abs(column(figure.tables[0], "Mean").reduce((sum, v) => sum + v, 0) / wanted.sumOfMeans - 1)), 1e-12);
  is("the samples outside", [column(figure.tables[0], "Outside limit").flatMap((yes, i) => (yes ? [i] : [])), labels(figure)], [wanted.outside, ["calibration", "test", "Bias", "Bias ± 1.96 SD"]]);
  // Two lists: first - second, and what has no value in both is left out.
  const two = await blandAltman([1, 2, 3, null, 5], [1.5, 2, 2, 4, NaN], { colorBy: ["a", "b", "a", "b", "a"] });
  sound("two lists", two);
  is("two lists: first minus second, of those that both have", [column(two.tables[0], "Sample"), Array.from(column(two.tables[0], "Difference")), two.note, two.subtitle, two.panels[0].y.label, two.legend.length], [["Sample 1", "Sample 2", "Sample 3"], [-0.5, 0, 1], "2 samples without a value in both are left out.", "n = 3", "Difference (first − second)", 4]);
  is("calls are refused, each with its reason", await unrefused(blandAltman, {
    "lists of two lengths": [[[1, 2, 3], [1, 2]], /^SHAPE_MISMATCH.*one of 3 and one of 2/],
    "a model beside a list": [[ofTests, [1, 2]], /a first argument that is none/],
    "text in a list": [[[1, 2], ["1", "2"]], /hold numbers/],
    "a column for two lists": [[[1, 2], [1, 3], { colorBy: "role" }], /column of a dataset.*\(patworks:plot:ColorBy\)/],
    "nothing to compare with": [[ofTests], /takes a dataset/],
    "limits of one's own": [[[1, 2], [1, 3], { multiplier: 2 }], /multiplier/],
  }), []);
}

// ----------------------------------------------------------------- Q-Q
/** The share of a normal distribution below x: 1/2 erfc(-x / sqrt 2) by its continued fraction, a second route to the quantiles, for x below -1. */
const shareBelow = (x) => {
  let f = 0;
  for (let k = 400; k >= 1; k--) f = k / (-x + f);
  return Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI) / (-x + f);
};

const { qq } = pw.plots;
console.log("\nplots.qq(): PATworks' own tests, what Matplotlib drew, SciPy on the beers, and what it refuses\n");
{
  const { three, band, usual, few } = upstream.qq;
  const wanted = reference.qq;
  const figure = await qq(three.residuals);
  sound("three residuals", figure);
  const [table] = figure.tables;
  const q = column(table, "Normal quantile");
  within("three residuals on their quantiles, whose ends mirror each other", Math.max(Math.abs(q[0] + q[2]), Math.abs(q[1]), Math.abs(figure.info.slope - 2 / q[2]), Math.abs(figure.info.intercept), Math.abs(figure.info.rValue - 1)), three.tol);
  for (const [name, { residuals: r, level, slope, lower, upper, tol }, addConfidenceBand] of [["a band of 90 %", band, 0.9], ["the usual band", usual, true]]) {
    const banded = await qq(r, { addConfidenceBand });
    sound(name, banded);
    const [mark] = marksOf(banded, "band");
    within(`${name} is that of Fox (2016), by SciPy`, Math.max(apart(mark.low, lower), apart(mark.high, upper), slope === undefined ? 0 : Math.abs(banded.info.slope - slope)), tol);
    is("... and is called pointwise", [banded.info.confidenceLevel, labels(banded)[1]], [level, `${100 * level} % pointwise normal band`]);
  }
  const said = await refusal(() => qq(few.residuals));
  check(`two residuals are refused: ${few.error}`, said.startsWith("TOO_FEW_ROWS") && said.endsWith(`(${few.error})`), said);
  for (const { name, inputs: [list], options, data: drawn } of upstream.drawn.cases.filter(({ className }) => className === "QQPlot")) {
    const values = Array.isArray(list[0]) ? list.map((row) => row[options.Response - 1]) : list;
    const own = await qq(values, { addConfidenceBand: options.AddConfidenceBand });
    sound(name, own);
    const [points] = marksOf(own, "points");
    const { slope, intercept, rValue } = own.info;
    within(`${name}: the points, the line and r`, Math.max(apart(points.x, drawn.X), apart(points.y, drawn.Y), Math.abs(slope - drawn.Slope), Math.abs(intercept - drawn.Intercept), drawn.RValue === null ? (Number.isNaN(rValue) ? 0 : 1) : Math.abs(rValue - drawn.RValue), apart(marksOf(own, "lines")[0].y, drawn.ReferenceY)), 2e-12);
    // (PATworks draws another band than its source, and none for false.)
    is(`${name}: ${options.AddConfidenceBand ? "a" : "no"} band`, marksOf(own, "band").length, options.AddConfidenceBand ? 1 : 0);
  }
  const beers = await qq(byNumPy, beer, { addConfidenceBand: wanted.level });
  sound("the beers", beers);
  is("the samples by the size of their residuals", column(beers.tables[0], "Sample"), wanted.order.map((i) => beer.ids[i]));
  within("quantiles, line, r and band are SciPy's", Math.max(apart(column(beers.tables[0], "Normal quantile"), wanted.quantiles), ...["slope", "intercept"].map((field) => Math.abs(beers.info[field] - wanted[field])), Math.abs(beers.info.rValue - wanted.r), apart(column(beers.tables[0], "Band lower"), wanted.lower), apart(column(beers.tables[0], "Band upper"), wanted.upper)), 1e-12);
  is("the names of those outside stand beside them", [beers.info.numOutside, marksOf(beers, "points")[0].labels?.filter(Boolean).length ?? 0], Array(2).fill(wanted.order.filter((_, i) => column(beers.tables[0], "Outside band")[i]).length));
  // The first place of n residuals is 1 - 0.5^(1/n): n for a share.
  const quantiles = [];
  for (const n of [4, 40, 4000]) quantiles.push([1 - 0.5 ** (1 / n), column((await qq(Array.from({ length: n }, (_, i) => i))).tables[0], "Normal quantile")[0]]);
  const beyond = quantiles.map(([p, x]) => Math.abs(shareBelow(x) / p - 1));
  within("the quantiles give their shares back, also far out, relative", Math.max(...beyond), 1e-9);
  const same = await qq([0.1, 0.1, 0.1]);
  is("residuals that are all the same: a flat line, and no r", [same.info.slope, same.info.rValue, same.card], [0, NaN, ["n = 3  ·  R² n/a  ·  Slope 0"]]);
  is("calls are refused, each with its reason", await unrefused(qq, {
    "a model without samples": [[ofTests], /plots\.qq\(fitted, cal\)/],
    "a gap": [[[1, NaN, 2, 3]], /at place 2 is NaN.*Leave out/],
    "a band of 95": [[[1, 2, 3], { addConfidenceBand: 95 }], /between 0 and 1.*got 95/],
    "two samples with a reference": [[ofTests, timed.take([0, 1])], /^TOO_FEW_ROWS/],
    "an option that is not there": [[[1, 2, 3], { response: 2 }], /response/],
  }), []);
}

// -------------------------------------------------------- distribution

const { residualDistribution } = pw.plots;
console.log("\nplots.residualDistribution(): PATworks' own tests, what Matplotlib drew, NumPy and SciPy on the beers, and what it refuses\n");
{
  const { residuals: r, bins, counts, mean, sd, skewness, kurtosis, tol } = upstream.distribution.moments;
  const figure = await residualDistribution(r, { bins, density: false });
  sound("counts between three edges", figure);
  is("a value on an edge belongs to the bin on its right, the last edge to the last bin", [column(figure.tables[0], "Count"), marksOf(figure, "bars")[0].to.join()], [counts, counts.join()]);
  within("mean, deviation (n - 1), skewness and kurtosis", Math.max(Math.abs(figure.info.mean - mean), Math.abs(figure.info.sd - sd), Math.abs(figure.info.skewness - skewness), Math.abs(figure.info.kurtosis - kurtosis)), tol);
  is("counts have no normal curve", [marksOf(figure, "lines"), figure.legend, figure.panels[0].y.label], [[], [], "Count"]);
  for (const { name, inputs: [list], options, renderOptions, data: drawn } of upstream.drawn.cases.filter(({ className }) => className === "ResidualDistributionPlot")) {
    const values = Array.isArray(list[0]) ? list.map((row) => row.at(options.Response > 0 ? options.Response - 1 : options.Response)) : list;
    const own = await residualDistribution(values, { bins: renderOptions.Bins ?? options.Bins, density: options.Density });
    sound(name, own);
    const { info } = own;
    const [mark] = marksOf(own, "bars");
    const number = (found, wanted) => (wanted === null ? (Number.isNaN(found) ? 0 : 1) : Math.abs(found - wanted));
    within(`${name}: ${drawn.Counts.length} bins, their heights and the moments`, Math.max(apart(info.edges, drawn.Edges), apart(mark.to, drawn.Counts), number(info.mean, drawn.Mean), number(info.sd, drawn.Std), number(info.skewness, drawn.Skewness), number(info.kurtosis, drawn.Kurtosis)), 2e-12);
    // (Matplotlib's curve of residuals that are all the same has no height; here there is none.)
    const [curve] = marksOf(own, "lines");
    if (drawn.NormalY.length && drawn.NormalY[0] !== null) within(`${name}: the normal curve`, Math.max(apart(curve.x, drawn.NormalX), apart(curve.y, drawn.NormalY)), 2e-12);
  }
  const wanted = reference.distribution;
  let [edges, off] = [0, []];
  for (const [rule, by] of Object.entries(wanted.bins)) {
    const beers = await residualDistribution(byNumPy, beer, { bins: rule });
    sound(`the beers, ${rule}`, beers);
    edges = Math.max(edges, apart(beers.info.edges, by.edges), apart(column(beers.tables[0], "Density"), by.density));
    if (column(beers.tables[0], "Count").join() !== by.counts.join()) off.push(rule);
  }
  within("edges and densities by each of eight rules are NumPy's", edges, 1e-12);
  is("... and so are the counts", off, []);
  const { info } = await residualDistribution(byNumPy, beer);
  within("the moments are SciPy's", Math.max(...["mean", "sd", "skewness", "kurtosis"].map((field) => Math.abs(info[field] - wanted[field]))), 1e-12);
  // What each bar is, in the table and at its place.
  const uneven = await residualDistribution([-3, -1, 0, 0.5, 1, 9], { bins: [-2, 0, 0, 1, 5] });
  sound("bins of different widths", uneven);
  const [bars] = marksOf(uneven, "bars");
  is("bins of different widths: bars as wide as they are, one without a width has none", [bars.at, bars.thick, column(uneven.tables[0], "Count")], [[-1, 0, 0.5, 3], [2, 0, 1, 4], [1, 0, 2, 1]]);
  is("... what lies outside of the edges is in no bar, and the note says so", [uneven.note, uneven.info.numOutside], ["2 samples lie outside the edges that were given, and in no bar.", 2]);
  is("whole numbers have no bin narrower than 1", [(await residualDistribution(Int32Array.of(0, 1, 1, 2, 2, 2, 3, 3, 4), { bins: "scott" })).info.numBins <= 4, (await residualDistribution(Int32Array.from({ length: 900 }, (_, i) => i % 3))).info.edges], [true, [0, 1, 2]]);
  const same = await residualDistribution([2, 2, 2]);
  sound("residuals that are all the same", same);
  is("residuals that are all the same: one bar of width 1, no curve", [same.info.edges, same.info.skewness, marksOf(same, "lines").length], [[1.5, 2.5], NaN, 0]);
  is("calls are refused, each with its reason", await unrefused(residualDistribution, {
    "two residuals": [[[1, 2]], /^TOO_FEW_ROWS.*\(patworks:plotting:TooFewSamples\)/],
    "a rule that is none": [[[1, 2, 3], { bins: "best" }], /auto, fd, .*got "best".*\(patworks:plotting:InvalidBins\)/],
    "no bins": [[[1, 2, 3], { bins: 0 }], /\(patworks:plotting:InvalidBins\)/],
    "half a bin": [[[1, 2, 3], { bins: 2.5 }], /got 2\.5/],
    "edges that go back": [[[1, 2, 3], { bins: [0, 2, 1] }], /\(patworks:plotting:InvalidBins\)/],
    "too many bins": [[[1, 2, 3], { bins: 1e9 }], /at most 10000/],
    "a rule that asks for too many": [[[...Array.from({ length: 50 }, (_, i) => i), 1e9], { bins: "fd" }], /The rule "fd" asks for \d+ bins.*"auto"/],
    "bins between two numbers that touch": [[[1, 1 + Number.EPSILON, 1], { bins: 50 }], /their edges fall together/],
    "a density that is a word": [[[1, 2, 3], { density: "yes" }], /true or false/],
  }), []);
}

// ----------------------------------------------------------- intervals

const { intervals } = pw.plots;
console.log("\nplots.intervals(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { model: byModel, explicit } = upstream.intervals;
  const [own, test] = ["calibration", "test"].map((role) => timed.role(role));
  const conformal = await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })), { coverage: byModel.coverage }).fit(own);
  const figure = await intervals(conformal, test);
  sound("a model with intervals", figure);
  const found = await conformal.predictInterval(test);
  const order = test.ids.map((_, i) => i).sort((a, b) => test.y[a] - test.y[b]);
  const [table] = figure.tables;
  const at = (list) => order.map((i) => list[i]);
  is("the samples in the order of their reference values", [Array.from(column(table, "Reference")), column(table, "Sample")], [at(test.y), at(test.ids)]);
  within("predictions, limits and widths are those of predictInterval()", Math.max(apart(column(table, "Predicted"), at(found.values)), apart(column(table, "Lower"), at(found.lower)), apart(column(table, "Width"), at(found.upper.map((v, i) => v - found.lower[i])))), byModel.tol);
  const covered = Array.from(test.y, (v, i) => v >= found.lower[i] && v <= found.upper[i]);
  is("the share that is covered, beside what was asked for", [figure.info.coverage, figure.info.nominalCoverage, figure.info.source, column(table, "Covered")], [covered.filter(Boolean).length / 10, byModel.coverage, "model", at(covered)]);
  is("equal axes, named; the card has both", [figure.panels[0].x.domain, figure.panels[0].aspect, figure.panels[0].x.label, byModel.cardHas.filter((text) => !figure.card.join(" ").includes(text))], [figure.panels[0].y.domain, "equal", byModel.xLabel, []]);
  const less = await intervals(conformal, test, { coverage: 0.5 });
  is("another coverage is asked of the model", [less.info.nominalCoverage, less.info.meanWidth < figure.info.meanWidth], [0.5, true]);
  is("what predictInterval() gave is the same figure, but for what the model is", [(await intervals(found, test)).tables, (await intervals(found, test)).info.source], [figure.tables, "predictions"]);
  const turned = test.take(test.ids.map((_, i) => test.rows - 1 - i));
  is("... its limits found by the ids of the samples", (await intervals(found, turned)).tables, figure.tables);

  const { values: p } = await ofTests.predict(test);
  const plain = await intervals(ofTests, test, { lower: p.map((v) => v - explicit.half), upper: p.map((v) => v + explicit.half) });
  sound("limits of one's own", plain);
  within("limits of one's own: their width", apart(column(plain.tables[0], "Width"), Array(10).fill(2 * explicit.half)), explicit.tol);
  is("... no coverage to compare with, and what is covered", [plain.info.source, plain.info.nominalCoverage, plain.info.coverage], ["explicit", NaN, Array.from(p).filter((v, i) => Math.abs(v - test.y[i]) <= explicit.half).length / 10]);
  is("one limit alone, and a model without intervals, are refused", (await Promise.all([refusal(() => intervals(ofTests, test, { lower: p })), refusal(() => intervals(ofTests, test))])).map((said) => said.endsWith(`(${explicit.error})`)), [true, true]);
}
{
  const { half, order, covered, coverage } = reference.intervals;
  const [lower, upper] = [-half, half].map((d) => byNumPy.map((v) => v + d));
  const figure = await intervals(byNumPy, beer, { lower, upper, coverage: 0.5 });
  sound("the beers", figure);
  is("which intervals hold their value is NumPy's", [column(figure.tables[0], "Sample"), column(figure.tables[0], "Covered"), figure.info.coverage, figure.info.numMissed], [order.map((i) => beer.ids[i]), covered, coverage, covered.filter((yes) => !yes).length]);
  const missed = figure.info.numMissed;
  is("those that miss have another colour and shape, and the farthest their names", [labels(figure), marksOf(figure, "points")[0].shape.map((shape) => shape === "square"), marksOf(figure, "errors")[0].colour.map((c) => c === 2), marksOf(figure, "points")[0].labels.filter(Boolean).length], [[`Covered (${60 - missed})`, `Outside interval (${missed})`, "Predicted = reference"], covered.map((yes) => !yes), covered.map((yes) => !yes), Math.min(12, missed)]);
  // Intervals without an end, or none at all.
  const open = await intervals([1, 2, 3, 4], referring([1, 2.2, 9, 4]), { lower: [-Infinity, 1.9, 2, null], upper: [Infinity, 2.1, Infinity, 5] });
  sound("intervals without an end", open);
  is("an interval without an end covers that side and is not in the mean width; one that is missing is left out", [column(open.tables[0], "Covered"), open.info.meanWidth.toFixed(6), open.info.n], [[true, false, true], "0.200000", 3]);
  check("... as the note says", /^1 sample without an interval is left out\. 2 intervals do not have two ends: .*of the others\.$/.test(open.note), open.note);
  is("... and it is drawn to the end of the axis", [marksOf(open, "errors")[0].high[2], marksOf(open, "errors")[0].low[0]], [open.panels[0].y.domain[1], open.panels[0].y.domain[0]]);
  const few = await pw.splitConformal(pw.pipeline(pw.pls({ components: 1 }))).fit(cal.take([0, 1, 2, 3, 4, 5]));
  const unbounded = await intervals(few, cal);
  sound("a model with too few samples for its coverage", unbounded);
  is("a model with too few calibration samples says so", [unbounded.info.coverage, unbounded.card[1].includes("n/a"), /No interval has two ends/.test(unbounded.note)], [1, true, true]);
  const process = await pw.pipeline(pw.snv(), pw.pca({ numComponents: 3 }), pw.gaussianProcess({ optimize: false })).fit(cal).catch(() => pw.pipeline(pw.gaussianProcess({ optimize: false })).fit(cal));
  const gaussian = await intervals(process, beer.role("test"));
  sound("gaussianProcess()", gaussian);
  is("a gaussianProcess() has intervals too", [gaussian.info.source, gaussian.info.nominalCoverage], ["model", 0.95]);
  const good = { lower: [0, 1], upper: [2, 3] };
  const two = referring([1, 2]);
  is("calls are refused, each with its reason", await unrefused(intervals, {
    "a limit too few": [[[1, 2], two, { ...good, lower: [0] }], /lower .*one number per sample: 2, not 1.*\(patworks:plot:Intervals\)/],
    "limits the wrong way round": [[[1, 2], two, { lower: good.upper, upper: good.lower }], /above upper: it does for s1, 2 and 0/],
    "a coverage of 95": [[[1, 2], two, { ...good, coverage: 95 }], /between 0 and 1; got 95/],
    "a coverage of null": [[[1, 2], two, { ...good, coverage: null }], /got null/],
    "text for limits": [[[1, 2], two, { ...good, upper: ["2", "3"] }], /upper .*list of numbers/],
    "a model that is not fitted": [[pw.splitConformal(pw.pipeline(pw.pls({ components: 1 }))), cal], /^NOT_FITTED/],
    "another coverage of intervals that are there": [[await few.predictInterval(cal, { coverage: 0.5 }), cal, { coverage: 0.9 }], /made before, for a coverage of 0\.5/],
    "no interval at all": [[[1, 2], two, { lower: [null, null], upper: [null, null] }], /has an interval/],
    "no reference values": [[[1, 2], referring([NaN, NaN]), good], /^MISSING_RESPONSES/],
  }), []);
}

// ------------------------------------------------------ inner relation

const { innerRelation } = pw.plots;
console.log("\nplots.innerRelation(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { scores: first, missing, heldOut, panels, components: chosen, other } = upstream.inner;
  const own = timed.role("calibration");
  const figure = await innerRelation(ofTests, own);
  sound("the first component", figure);
  const T = matrixOf((await ofTests.transform(own)).scores, 2);
  const { yLoadings } = await ofTests.latentVariables();
  const { mean: level } = spreadOf(Array.from(own.y));
  const u = [Array.from(own.y, (v) => (v - level) / yLoadings[0])];
  u.push(Array.from(own.y, (v, i) => (v - level - T[i][0] * yLoadings[0]) / yLoadings[1]));
  const [table] = figure.tables;
  within("t is the score of the model, u the response over its loading", Math.max(apart(column(table, "t1"), T.map((row) => row[0])), apart(column(table, "u1"), u[0])), first.tol);
  const line = (x, y) => {
    const [a, b] = [spreadOf(x), spreadOf(y)];
    const slope = x.reduce((sum, v, i) => sum + (v - a.mean) * (y[i] - b.mean), 0) / (a.sd ** 2 * (x.length - 1));
    return [slope, b.mean - slope * a.mean];
  };
  const [slope, intercept] = line(T.map((row) => row[0]), u[0]);
  within("the line is the least-squares one", Math.max(Math.abs(figure.info.lines[0].slope / slope - 1), Math.abs(figure.info.lines[0].intercept - intercept)), first.lineTol);
  is("what stands on the axis and on the card", [figure.panels[0].x.label, figure.card.length, figure.card[0].includes(first.cardHas)], [first.xLabel, 1, true]);
  const second = await innerRelation(ofTests, own, { components: 2 });
  within("the second: what the first leaves of the response", apart(column(second.tables[0], "u2"), u[1]), first.tol);
  const both = await innerRelation(ofTests, own, { components: chosen.order });
  sound("two components", both);
  is("a panel for each, in the order that was asked for", [both.panels.length, both.panels.map(({ title }) => title), both.info.lines.map(({ component }) => component)], [panels.count, ["LV2", "LV1"], chosen.order]);
  const partial = new pw.Dataset({ ...own, y: own.y.map((v, i) => (i < missing.missing ? NaN : v)) }).withSamples([{ name: "Batch", values: own.ids.map((_, i) => (i % 3) + 1) }]);
  const fewer = await innerRelation(ofTests, partial, { colorBy: "Batch" });
  sound("references missing", fewer);
  is("samples without a reference value are left out, the others keep their rows", [column(fewer.tables[0], "Row"), fewer.legend.length - 1, fewer.info.numLeftOut, fewer.subtitle.endsWith("17 with reference")], [Array.from({ length: missing.rows }, (_, i) => i + 1 + missing.missing), missing.groups, missing.missing, true]);
  const values = own.ids.map((_, i) => i + 1.5);
  const without = await innerRelation(ofTests, new pw.Dataset({ ...own, y: own.y.map((v, i) => (i + 1 === other.missing ? NaN : v)) }), { colorBy: values });
  is("... with the colours that are theirs", column(without.tables[0], "Colour"), values.filter((_, i) => i + 1 !== other.missing));
  // Samples that the model was not fitted on do not move the line, however far off they are.
  const far = new pw.Dataset({ ...timed, y: timed.y.map((v, i) => (timed.roles[i] === "test" ? 1e6 : v)) });
  const held = await innerRelation(ofTests, far);
  sound("test samples far off", held);
  within("test samples cannot move the line of the calibration, relative", Math.max(Math.abs(held.info.lines[0].slope / slope - 1), Math.abs(held.info.lines[0].intercept - intercept)), heldOut.relTol);
  is("... which the legend says, with the error of each part on the card", [labels(held), held.info.lineOf, held.info.sets.map(({ set, n }) => [set, n]), held.info.sets[1].rmse > 9e5, held.card.length], [["calibration", "test", "Line of the samples that the model was fitted on"], "fitted", [["calibration", 20], ["test", 10]], true, 3]);
  const alone = await innerRelation(ofTests, timed.role("test"));
  is("test samples alone have a line of their own, and the note says so", [alone.info.lineOf, /The line is that of the samples drawn/.test(alone.note)], ["drawn", true]);
}
{
  const model = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(cal);
  const figure = await innerRelation(model, beer, { components: [1, 2] });
  sound("the beers", figure);
  const [table] = figure.tables;
  for (const [k, { component, t, u, slope, intercept, sets }] of reference.inner.entries()) {
    const scale = Math.max(...t.map(Math.abs));
    within(`component ${component}: the scores of all 60 samples are NumPy's, relative`, Math.max(apart(column(table, `t${component}`), t) / scale, apart(column(table, `u${component}`), u) / Math.max(...u.map(Math.abs))), 1e-9);
    const mine = figure.info.lines[k];
    within("... the line through the calibration", Math.max(Math.abs(mine.slope / slope - 1), Math.abs(mine.intercept - intercept)), 1e-9);
    within("... and r, R² and RMSE of each part about it", Math.max(...sets.flatMap((wanted) => ["n", "correlation", "r2", "rmse"].map((field) => Math.abs(figure.info.sets.find(({ component: c, set }) => c === component && set === wanted.set)[field] - wanted[field])))), 1e-9);
  }
  const three = await innerRelation(model, cal.take([0, 1, 2]), {});
  sound("three samples", three);
  is("calls are refused, each with its reason", await unrefused(innerRelation, {
    "a third component of two": [[model, cal, { components: 3 }], /has 2 components.*asked for 3.*\(patworks:plot:Components\)/],
    "a component twice": [[model, cal, { components: [1, 1] }], /\(patworks:plotting:InvalidComponents\)/],
    "none": [[model, cal, { components: [] }], /\(patworks:plotting:InvalidComponents\)/],
    "one sample": [[model, cal.take([0])], /^TOO_FEW_ROWS.*\(patworks:plot:TooFewSamples\)/],
    "no reference values": [[model, new pw.Dataset({ ...cal, y: cal.y.map(() => NaN) })], /has 0\..*\(patworks:plot:NoReference\)/],
    "pcr()": [[await pw.pipeline(pw.pcr({ components: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL.*pcr\(\)/],
    "kernelPls()": [[await pw.pipeline(pw.kernelPls({ components: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL.*KernelPLS has none/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
    "predictions": [[[1, 2], cal], /got an object that is no fitted model|got \[/],
    "no dataset": [[model], /takes a dataset/],
    "PATworks' other name": [[model, cal, { component: 2 }], /component/],
  }), []);
}

// ------------------------------------------------------------- outliers

const cases = upstream.outliers;
const byHand = reference.outliers;
/** The worst relative difference of two lists. */
const relative = (a, b) => (a.length === b.length ? Array.prototype.reduce.call(a, (worst, v, i) => Math.max(worst, Math.abs(v / b[i] - 1)), 0) : Infinity);
/** A dataset of a made-up case: rows of X, the first `own` of them the calibration. */
const madeUp = ({ X, y = X.map((_, i) => i % 5), own = X.length, axis = X[0].map((_, j) => j + 1), ids = X.map((_, i) => `S${i + 1}`), more = {} }) =>
  new pw.Dataset({ name: "made up", axis: Float64Array.from(axis), X: Float64Array.from(X.flat()), y: Float64Array.from(y), ids, roles: ids.map((_, i) => (i < own ? "calibration" : "test")), sourceRows: ids.map((_, i) => i), ...more });
/** The data of PATworks' group B with the band in S25 that no other sample has. */
const spikedData = (() => {
  const { row, height, at, width } = cases.spike;
  const d = data();
  const X = d.X.slice();
  d.axis.forEach((v, j) => (X[(row - 1) * d.cols + j] += height * Math.exp(-(((v - at) / width) ** 2))));
  return new pw.Dataset({ ...d, X });
})();
/** T2 and Q of rows from the parts of the model of the tests (centred spectra), not through its diagnostics. */
const byParts = async (model, d) => {
  const { xScores, xLoadings, numComponents: k } = await model.latentVariables();
  const T = matrixOf((await model.transform(d)).scores, k);
  const own = matrixOf(xScores, k);
  const sd = own[0].map((_, a) => spreadOf(own.map((row) => row[a])).sd);
const fitted = data().role("calibration");
  const middle = Array.from({ length: d.cols }, (_, j) => fitted.ids.reduce((sum, __, i) => sum + fitted.X[i * d.cols + j], 0) / fitted.rows);
  return {
    t2: T.map((row) => row.reduce((sum, v, a) => sum + (v / sd[a]) ** 2, 0)),
    q: T.map((row, i) => middle.reduce((sum, v, j) => sum + (d.X[i * d.cols + j] - v - row.reduce((part, t, a) => part + t * xLoadings[j * k + a], 0)) ** 2, 0)),
  };
};
/** The names that a mark has written. */
const written = (mark) => (mark.labels ?? []).filter(Boolean);
/** PLS on the beers with three components, without any step, as make_plots_reference.py has it. */
const plain = await pw.pipeline(pw.pls({ components: byHand.numComponents })).fit(cal);

const { outlierMap } = pw.plots;
console.log("\nplots.outlierMap(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { map, missing } = cases;
  const figure = await outlierMap(ofTests, spikedData);
  sound("the data of the tests", figure);
  const [table] = figure.tables;
  const [t2, q] = [column(table, "T2"), column(table, "Q")];
  const parts = await byParts(ofTests, spikedData);
  within("T² and Q are those of the scores and the loadings, relative", Math.max(relative(t2, parts.t2), relative(q, parts.q)), map.relTol);
  const { limits } = await ofTests.diagnostics();
  within("one limit of T² for all, that for new samples; and that of a calibration sample beside it", Math.max(Math.abs(figure.info.t2Limit / limits.t2 - 1), Math.abs(figure.info.t2CalibrationLimit / limits.t2Calibration - 1), Math.abs(figure.info.qLimit / limits.q - 1)), map.limitTol);
  is("a quadrant for each sample", column(table, "Quadrant"), Array.from(q, (v, i) => [["regular", "good leverage"], ["orthogonal outlier", "bad leverage"]][Number(v > figure.info.qLimit)][Number(t2[i] > figure.info.t2Limit)]));
  is("they are counted", [figure.info.quadrants.reduce((sum, { n }) => sum + n, 0), figure.info.quadrants.map(({ quadrant, n }) => column(table, "Quadrant").filter((one) => one === quadrant).length === n)], [map.rows, [true, true, true, true]]);
  check("S25 with its foreign band is above the limit of Q, and its name is written", q[24] > figure.info.qLimit && written(marksOf(figure, "points")[0]).includes(map.named));
  is("lines at both limits", marksOf(figure, "rule").map(({ axis, at }) => [axis, at]), [["x", figure.info.t2Limit], ["y", figure.info.qLimit]]);
  check("the axes say what they are", figure.panels[0].x.label.startsWith(map.xLabelStarts) && figure.panels[0].y.label.startsWith(map.yLabelStarts), figure.panels[0].x.label);
  check("the limits are those of the samples it was fitted on", /20 samples that the model was fitted on/.test(figure.info.limitReference), figure.info.limitReference);
  const batches = new pw.Dataset({ ...data() }).withSamples([{ name: "Batch", values: data().ids.map((_, i) => (missing.rows.includes(i + 1) ? "" : ["one", "two", "three"][i % 3])) }]);
  const grey = await outlierMap(ofTests, batches, { colorBy: "Batch" });
  sound("samples without a batch", grey);
  is("samples without a batch are drawn, in grey", [marksOf(grey, "points")[0].x.length, column(grey.tables[0], "Missing").flatMap((yes, i) => (yes ? [i + 1] : [])), labels(grey).includes("(missing)")], [30, missing.rows, true]);
}
{
  const figure = await outlierMap(plain, beer, { colorBy: "role" });
  sound("the beers", figure);
  const [t2, q] = ["T2", "Q"].map((name) => column(figure.tables[0], name));
  within("T² and Q of all 60 beers are NumPy's, relative", Math.max(relative(t2, byHand.t2), relative(q, byHand.q)), 1e-9);
  within("... and the limits, from the F and the beta distribution and by Jackson and Mudholkar", Math.max(Math.abs(figure.info.t2Limit / byHand.t2Limit - 1), Math.abs(figure.info.t2CalibrationLimit / byHand.t2CalibrationLimit - 1), Math.abs(figure.info.qLimit / byHand.qLimits["jackson-mudholkar"] - 1)), 1e-9);
  for (const qLimitMethod of ["chi-square", "percentile"]) {
    const other = await outlierMap(plain, beer, { qLimitMethod });
    within(`... and that of Q by "${qLimitMethod}"`, Math.abs(other.info.qLimit / byHand.qLimits[qLimitMethod] - 1), 1e-9);
  }
  for (const [qLimitMethod, wanted] of Object.entries(byHand.qLimitsOfTest)) {
    const other = await outlierMap(plain, cal, { calibration: beer.role("test"), qLimitMethod });
    within(`calibration: the limit of Q of other samples, "${qLimitMethod}"; that of T² stays`, Math.max(Math.abs(other.info.qLimit / wanted - 1), Math.abs(other.info.t2Limit / byHand.t2Limit - 1)), 1e-9);
  }
  // A PCA by two routes: NumPy, and a pcr() on the same samples.
  const pca = await pw.pca({ numComponents: byHand.numComponents }).fit(cal);
  const ofPca = await outlierMap(pca, beer);
  sound("a PCA", ofPca);
  within("a PCA: T² and Q are NumPy's, and those of its own diagnostics()", Math.max(relative(column(ofPca.tables[0], "T2"), byHand.pca.t2), relative(column(ofPca.tables[0], "Q"), byHand.pca.q), relative(column(ofPca.tables[0], "T2"), (await pca.diagnostics(beer)).hotellingT2), relative(column(ofPca.tables[0], "Q"), (await pca.diagnostics(beer)).qResiduals)), 1e-9);
  within("... its limits too", Math.max(Math.abs(ofPca.info.t2Limit / byHand.t2Limit - 1), Math.abs(ofPca.info.qLimit / byHand.pca.qLimits["jackson-mudholkar"] - 1)), 1e-9);
  const { limits } = await (await pw.pipeline(pw.pcr({ components: 3 })).fit(cal)).diagnostics();
  within("... and are those of a pcr()", Math.max(Math.abs(ofPca.info.t2Limit / limits.t2 - 1), Math.abs(ofPca.info.qLimit / limits.q - 1)), 1e-12);
  const apartFrom = await outlierMap(pca, beer.role("test"), { calibration: cal });
  is("... also of new samples alone, with those it was fitted on as calibration", [apartFrom.info.qLimit, column(apartFrom.tables[0], "Q").length], [ofPca.info.qLimit, 20]);
  const all = await outlierMap(await pw.pca().fit(cal.take([0, 1, 2, 3, 4, 5])), cal);
  sound("a PCA that leaves nothing", all);
  check("a PCA that leaves nothing has no limit of Q, and the note says so", Number.isNaN(all.info.qLimit) && /^Q has no limit: /.test(all.note) && marksOf(all, "rule").length === 1, all.note);
  const whitened = await outlierMap(await pw.pca({ numComponents: 3, whiten: true }).fit(cal), beer);
  within("... whitened or not", relative(column(whitened.tables[0], "T2"), byHand.pca.t2), 1e-9);
}
{
  const levels = new pw.Dataset({ ...beer, classes: Array.from(beer.y, (v) => (v < 10.5 ? "low" : "high")), className: "Level" });
  const classes = await pw.pipeline(pw.plsda({ components: 2 })).fit(levels.role("calibration"));
  const figure = await outlierMap(classes, levels, { colorBy: "class", numLabels: 2 });
  sound("a plsda()", figure);
  const { rows, limits } = await classes.sampleDiagnostics(levels);
  is("a plsda(): the numbers of sampleDiagnostics()", [Array.from(column(figure.tables[0], "T2")), Array.from(column(figure.tables[0], "Q")), figure.info.t2Limit, figure.info.qLimit], [rows.map((row) => row.t2), rows.map((row) => row.q), limits.t2Prediction, limits.q]);
  is("numLabels: so many names", [written(marksOf(figure, "points")[0]).length, written(marksOf(await outlierMap(classes, levels, { numLabels: 0 }), "points")[0]).length], [2, 0]);
  const moved = cal.withSamples([]);
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  const others = new pw.Dataset({ ...moved, X: cal.X.map((v) => v + 0.1) });
  is("calls are refused, each with its reason", await unrefused(outlierMap, {
    "a model with intervals": [[await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 }))).fit(cal), cal], new RegExp(`^UNSUPPORTED_MODEL.*\\(${cases.map.error}\\)`)],
    "a gaussianProcess()": [[await pw.pipeline(pw.gaussianProcess({ optimize: false })).fit(cal.take([0, 1, 2, 3, 4, 5])), cal], /^UNSUPPORTED_MODEL.*has none/],
    "a number": [[3, cal], /^UNSUPPORTED_MODEL.*got 3/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
    "a PCA without the samples it was fitted on": [[pca, beer.role("test")], /^NOT_CALIBRATION.*pw\.pca\(\) does not keep them.*C1/],
    "... or with others by their names": [[pca, others], /^NOT_CALIBRATION/],
    "a plsda() without them": [[classes, levels.role("test")], /^NOT_CALIBRATION/],
    "a plsda() with another limit": [[classes, levels, { qLimitMethod: "percentile" }], /^UNSUPPORTED_MODEL.*qLimitMethod is an option for pls\(\)/],
    "a limit that is none": [[ofTests, data(), { qLimitMethod: "box" }], /must be "jackson-mudholkar", "chi-square", "percentile"; got "?box/],
    "a confidence of 95": [[ofTests, data(), { confidence: 95 }], /between 0 and 1; got 95/],
    "half a name": [[ofTests, data(), { numLabels: 0.5 }], /whole number from 0; got 0\.5/],
    "a calibration that is no dataset": [[ofTests, data(), { calibration: [1] }], /calibration of .* is a dataset/],
    "one sample as calibration": [[ofTests, data(), { calibration: data().take([0]) }], /at least two calibration rows/],
    "no dataset": [[ofTests], /takes a dataset/],
    "no sample": [[ofTests, data().take([])], /^EMPTY/],
    "another axis": [[ofTests, cal], /^AXIS_MISMATCH/],
  }), []);
}

const { distances } = pw.plots;
console.log("\nplots.distances(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { distances: stated, cooks, grey, map } = cases;
  const figure = await distances(ofTests, spikedData);
  sound("Hotelling T²", figure);
  const parts = await byParts(ofTests, spikedData);
  within("T² is the default, a bar for each sample", relative(marksOf(figure, "bars")[0].to, parts.t2), map.relTol);
  is("... under its name, over the order of the samples", [figure.title, figure.panels[0].x.label], [stated.title, stated.xLabel]);
  const ofQ = await distances(ofTests, spikedData, { statistic: "q", colorBy: "role" });
  sound("Q", ofQ);
  const values = column(ofQ.tables[0], "Q residual");
  within("Q", relative(values, parts.q), map.relTol);
  is("which are above the limit, the line at it, the parts of the study, and the names of at most five", [column(ofQ.tables[0], "Outside limit"), marksOf(ofQ, "rule")[0].at, labels(ofQ).slice(0, 2), written(marksOf(ofQ, "bars")[0]).length, written(marksOf(ofQ, "bars")[0]).includes("S25")], [Array.from(values, (v) => v > ofQ.info.limit), ofQ.info.limit, stated.groups, Math.min(stated.labels, ofQ.info.numOutside), true]);
  const cook = await distances(ofTests, data(), { statistic: "cooks" });
  sound("Cook's distance", cook);
  const own = await ofTests.regressionInfluence(data().role("calibration"));
  within("Cook's distance: of the calibration alone, as regressionInfluence() gives it", relative(marksOf(cook, "bars")[0].to, own.paths.at(-1).rows.map((row) => row.cooksDistance)), cooks.relTol);
  is("... with the rows that are theirs, the line at 4/n and its name", [column(cook.tables[0], "Row"), cook.info.limit, cook.title], [Array.from({ length: cooks.rows }, (_, i) => i + 1), 4 / cooks.rows, cooks.title]);
  const colorBy = data().ids.map((_, i) => (grey.rows.includes(i + 1) ? NaN : grey.constant));
  const even = await distances(ofTests, data(), { colorBy });
  sound("one value for all but two", even);
  is("samples without a value to colour them by are grey", [column(even.tables[0], "Missing").flatMap((yes, i) => (yes ? [i + 1] : [])), Array.from(marksOf(even, "bars")[0].values).flatMap((v, i) => (Number.isNaN(v) ? [i + 1] : []))], [grey.rows, grey.rows]);
}
{
  const [ofT2, ofQ, cook] = await Promise.all(["t2", "q", "cooks"].map((statistic) => distances(plain, beer, { statistic })));
  within("the bars of the beers are NumPy's, relative", Math.max(relative(marksOf(ofT2, "bars")[0].to, byHand.t2), relative(marksOf(ofQ, "bars")[0].to, byHand.q), relative(marksOf(cook, "bars")[0].to, byHand.cook)), 1e-8);
  is("the same limits as in outlierMap()", [ofT2.info.limit, ofQ.info.limit], await outlierMap(plain, beer).then(({ info }) => [info.t2Limit, info.qLimit]));
  // The samples in another order: each keeps its number.
  const turned = beer.take(beer.ids.map((_, i) => 59 - i));
  const other = await distances(plain, turned, { statistic: "cooks", colorBy: "response" });
  sound("the samples turned round", other);
  is("the samples of the model are found by their ids, whatever their order", [column(other.tables[0], "Sample"), Array.from(marksOf(other, "bars")[0].to), column(other.tables[0], "Row")[0], Array.from(marksOf(other, "bars")[0].values)], [cal.ids.slice().reverse(), Array.from(marksOf(cook, "bars")[0].to).reverse(), 21, Array.from(cal.y).reverse()]);
  const renamed = new pw.Dataset({ ...cal, ids: cal.ids.map((id) => `new ${id}`) });
  is("... or by their role, under other names", Array.from(marksOf(await distances(plain, renamed, { statistic: "cooks" }), "bars")[0].to), Array.from(marksOf(cook, "bars")[0].to));
  const three = (d) => new pw.Dataset({ ...d, X: d.X.filter((_, k) => k % d.cols < 3), axis: d.axis.slice(0, 3) });
  const linear = await distances(await pw.pipeline(pw.mlr()).fit(three(cal)), three(cal), { statistic: "cooks" });
  sound("mlr()", linear);
  const exact = await distances(await pw.pipeline(pw.mlr()).fit(madeUp({ X: cases.influence.X, y: cases.influence.exact })), madeUp({ X: cases.influence.X, y: cases.influence.exact }), { statistic: "cooks" });
  sound("an exact fit", exact);
  check("an exact fit has no Cook's distance, and the note says why", exact.info.numOutside === 0 && /No sample has Cook's distance: the model fits exactly/.test(exact.note), exact.note);
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  is("calls are refused, each with its reason", await unrefused(distances, {
    "a statistic that is none": [[plain, cal, { statistic: "leverage" }], /must be "t2", "q" or "cooks"; got "?leverage/],
    "Cook's distance of a PCA": [[pca, cal, { statistic: "cooks" }], /^UNSUPPORTED_MODEL.*\(patworks:plot:UnsupportedModel\)/],
    "... of samples it was not fitted on": [[plain, beer.role("test"), { statistic: "cooks" }], /^NOT_CALIBRATION/],
    "... without reference values": [[plain, new pw.Dataset({ ...cal, y: cal.y.map((v, i) => (i ? v : NaN)) }), { statistic: "cooks" }], /^MISSING_RESPONSES.*C1 has none.*\(patworks:plot:NoReference\)/],
    "T² of mlr()": [[await pw.pipeline(pw.mlr()).fit(three(cal)), three(cal)], /^UNSUPPORTED_MODEL/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal, { statistic: "cooks" }], /^NOT_FITTED/],
    "PATworks' other option": [[plain, cal, { response: 1 }], /response/],
  }), []);
}

const { latentDiagnostics } = pw.plots;
console.log("\nplots.latentDiagnostics(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { X, T, components, tol, weights, error } = cases.latent;
  const both = madeUp({ X: [...X, ...T], own: X.length });
  const pca = await pw.pca({ numComponents: components }).fit(both.role("calibration"));
  const figure = await latentDiagnostics(pca, both, { components: 2 });
  sound("the PCA of the tests, two components of three", figure);
  const p = pca.axis.length;
  const centred = T.map((row) => row.map((v, j) => v - pca.mean[j]));
  const scores = centred.map((row) => [0, 1].map((a) => row.reduce((sum, v, j) => sum + v * pca.components[a * p + j], 0)));
  const wanted = { t2: scores.map((row) => row.reduce((sum, t, a) => sum + t ** 2 / pca.explainedVariance[a], 0)), q: centred.map((row, i) => row.reduce((sum, v, j) => sum + (v - scores[i][0] * pca.components[j] - scores[i][1] * pca.components[p + j]) ** 2, 0)) };
  const last = (list) => Array.from(list).slice(X.length);
  within("T² and Q of new samples with the first two, without a new fit", Math.max(apart(last(column(figure.tables[0], "T2")), wanted.t2), apart(last(column(figure.tables[0], "Q")), wanted.q)), tol);
  is("all of them unless said", [(await latentDiagnostics(pca, both)).info.component, figure.info.component, figure.info.components], [3, 2, [1, 2, 3]]);
  const one = await latentDiagnostics(pca, both, { components: 1 });
  is("three panels: T² against Q, and each over the samples, with the lines of their limits", [one.panels.map(({ marks }) => marks.filter(({ mark }) => mark === "rule").map(({ axis, at }) => [axis, at])), Array.from(marksOf(one, "points")[0].x), Array.from(marksOf(one, "points")[1].x)], [[[["x", one.info.t2Limit], ["y", one.info.qLimit]], [["y", one.info.qLimit]], [["y", one.info.t2Limit]]], Array.from(column(one.tables[0], "T2")), both.ids.map((_, i) => i + 1)]);
  const shifted = madeUp({ X: X.map((row) => row.map((v) => v + 2)), y: X.map((row) => row.reduce((sum, v, j) => sum + v * weights[j], 0)) });
  const zero = await latentDiagnostics(await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(shifted), shifted);
  sound("pcr() without an intercept", zero);
  check("pcr() without an intercept: the distance is from zero, and is not called Hotelling's", zero.panels[2].y.label === "Score distance from zero" && !JSON.stringify([zero.says, zero.card, zero.panels.map(({ title }) => title)]).includes("Hotelling"));
  check("a number of components that the model does not have is refused", (await refusal(() => latentDiagnostics(pca, both, { components: 99 }))).endsWith(`(${error})`));
}
{
  for (const { components, t2, q, t2Limit, qLimit } of byHand.path) {
    const figure = await latentDiagnostics(plain, beer, { components });
    if (components === 2) sound("the beers", figure);
    within(`the beers with ${components}: T², Q and the percentiles of the calibration are NumPy's, relative`, Math.max(relative(column(figure.tables[0], "T2"), t2), relative(column(figure.tables[0], "Q"), q), Math.abs(figure.info.t2Limit / t2Limit - 1), Math.abs(figure.info.qLimit / qLimit - 1)), 1e-8);
  }
  const alone = await latentDiagnostics(plain, beer.role("test"), { confidence: 0.9 });
  sound("new samples alone", alone);
  const { qLimit } = await plain.latentDiagnostics(undefined, { confidence: 0.9 });
  is("new samples alone have the limits of the calibration too, which the model keeps", [alone.info.qLimit, alone.info.numReference, alone.legend.length], [qLimit[2], 40, 1]);
  const { columns } = alone.tables[1];
  is("a table of the limits with 1, 2, 3 components", [columns[0].values, Array.from(columns[2].values), columns[3].values.length], [[1, 2, 3], Array.from(qLimit), 3]);
  for (const [name, model, unit] of [["pw.robustPca()", await pw.robustPca({ numComponents: 2 }).fit(cal), "PC"], ["robustPls()", await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(cal), "LV"]]) {
    const figure = await latentDiagnostics(model, beer);
    sound(name, figure);
    const own = await model.latentDiagnostics(undefined, { test: beer });
    is(`${name}: the numbers of its own latentDiagnostics()`, [Array.from(column(figure.tables[0], "Q")), figure.info.qLimit, figure.panels[1].title], [own.test.q.map((row) => row[1]), own.qLimit[1], `Q, 2 ${unit}`]);
  }
  const levels = new pw.Dataset({ ...cal, classes: cal.ids.map((_, i) => "ab"[i % 2]) });
  // (Two different spectra leave one component.)
  const flat = madeUp({ X: [[1, 2, 3], [2, 4, 6], [3, 6, 9], [4, 8, 12.5]], y: [1, 2, 3, 4] });
  is("calls are refused, each with its reason", await unrefused(latentDiagnostics, {
    "a list of numbers": [[plain, cal, { components: [1, 2] }], /one whole number from 1.*got \[?1,2|got .*\(patworks:plotting:DiagnosticComponent\)/],
    "none": [[plain, cal, { components: 0 }], /got 0.*\(patworks:plotting:DiagnosticComponent\)/],
    "a plsda()": [[await pw.pipeline(pw.plsda({ components: 2 })).fit(levels), levels], /^UNSUPPORTED_MODEL.*\(patworks:diagnostics:InvalidModel\)/],
    "mlr()": [[await pw.pipeline(pw.mlr()).fit(flat), flat], /^UNSUPPORTED_MODEL/],
    "a PCA without the samples it was fitted on": [[await pw.pca({ numComponents: 2 }).fit(cal), beer.role("test")], /^NOT_CALIBRATION/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
    "no dataset": [[plain], /takes a dataset/],
    "PATworks' other name": [[plain, cal, { initialComponent: 2 }], /initialComponent/],
  }), []);
}

const { regressionInfluence } = pw.plots;
console.log("\nplots.regressionInfluence(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { X, y, exact, tol, leverageTol } = cases.influence;
  const set = madeUp({ X, y });
  const figure = await regressionInfluence(await pw.pipeline(pw.mlr()).fit(set), set);
  sound("the mlr() of the tests", figure);
  // By the normal equations of the design with an intercept.
  const design = X.map((row) => [1, ...row]);
  const k = 4;
  const S = Array.from({ length: k }, (_, a) => [...Array.from({ length: k }, (__, b) => design.reduce((sum, row) => sum + row[a] * row[b], 0)), ...Array.from({ length: k }, (__, b) => Number(a === b))]);
  for (let a = 0; a < k; a++) {
    const pivot = S[a][a];
    S[a] = S[a].map((v) => v / pivot);
    for (let b = 0; b < k; b++) if (b !== a) { const by = S[b][a]; S[b] = S[b].map((v, c) => v - by * S[a][c]); }
  }
  const inverse = S.map((row) => row.slice(k));
  const times = (row) => inverse.map((line) => line.reduce((sum, v, b) => sum + v * row[b], 0));
  const leverage = design.map((row) => times(row).reduce((sum, v, a) => sum + v * row[a], 0));
  const slope = times(Array.from({ length: k }, (_, a) => design.reduce((sum, row, i) => sum + row[a] * y[i], 0)));
  const residual = design.map((row, i) => y[i] - row.reduce((sum, v, a) => sum + v * slope[a], 0));
  const variance = residual.reduce((sum, v) => sum + v * v, 0) / (X.length - k);
  const cook = residual.map((e, i) => (e ** 2 * leverage[i]) / (k * variance * (1 - leverage[i]) ** 2));
  const [table] = figure.tables;
  within("Cook's distance by its equation", apart(column(table, "Cook's distance"), cook), tol);
  within("the leverage", apart(column(table, "Leverage"), leverage), leverageTol);
  within("the residual, measured minus fitted", apart(column(table, "Residual"), residual), tol);
  is("the line at 4/n, on the panel of Cook's distance alone; the zero of the residuals on the other", figure.panels.map(({ marks }) => marks.filter(({ mark }) => mark === "rule").map(({ at }) => at)), [[4 / 24], [0]]);
  const perfect = madeUp({ X, y: exact });
  const none = await regressionInfluence(await pw.pipeline(pw.mlr()).fit(perfect), perfect);
  sound("an exact fit", none);
  check("an exact fit has no Cook's distance, and the note says why", column(none.tables[0], "Cook's distance").every(Number.isNaN) && /not defined: the model fits every sample exactly/.test(none.note), none.note);
}
{
  const figure = await regressionInfluence(plain, beer);
  sound("the beers", figure);
  const [table] = figure.tables;
  within("Cook's distance and the leverage of the beers are NumPy's, relative", Math.max(relative(column(table, "Cook's distance"), byHand.cook), relative(column(table, "Leverage"), byHand.leverage)), 1e-8);
  within("... and the residuals", apart(column(table, "Residual"), byHand.residual), 1e-9);
  const again = await regressionInfluence(plain, cal, { method: "refit" });
  sound("fitted again without each", again);
  within("method: \"refit\": how far the predictions move without each, by 40 fits in NumPy, relative", relative(column(again.tables[0], "Cook's distance"), byHand.refitted), 1e-7);
  is("the panel says which it is", [figure.panels[0].title, again.panels[0].title], ["Cook's distance (conditional)", "Cook's distance (refit)"]);
  check("samples that the model does not know are left out, and the note says so", figure.info.component === 3 && column(table, "Sample").length === 40 && /Only the 40 samples/.test(figure.note), figure.note);
  const two = await regressionInfluence(plain, cal, { components: 2 });
  is("with fewer components: those of regressionInfluence()", [Array.from(column(two.tables[0], "Cook's distance")), two.info.component, two.subtitle.startsWith("PLS  ·  2 LV of 3  ·  ")], [(await plain.regressionInfluence(cal)).paths[1].rows.map((row) => row.cooksDistance), 2, true]);
  const tiny = cal.take([0, 7, 15]);
  const full = await regressionInfluence(await pw.pipeline(pw.pls({ components: 2 })).fit(tiny), tiny, { components: 2 });
  sound("as many terms as samples", full);
  check("as many terms as samples: the note says why there is no distance", /not defined: /.test(full.note), full.note);
  is("calls are refused, each with its reason", await unrefused(regressionInfluence, {
    "a fourth component of three": [[plain, cal, { components: 4 }], /has 3 components.*asked for 4.*\(patworks:plotting:DiagnosticComponent\)/],
    "components of mlr()": [[await pw.pipeline(pw.mlr()).fit(madeUp({ X: cases.influence.X, y: cases.influence.y })), madeUp({ X: cases.influence.X, y: cases.influence.y }), { components: 1 }], /mlr\(\) has none/],
    "a method that is none": [[plain, cal, { method: "jackknife" }], /must be "conditional" or "refit"; got "?jackknife/],
    "new samples": [[plain, beer.role("test")], /^NOT_CALIBRATION/],
    "a PCA": [[await pw.pca({ numComponents: 2 }).fit(cal), cal], /^UNSUPPORTED_MODEL.*\(patworks:diagnostics:InvalidModel\)/],
    "robustPls()": [[await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL/],
    "no reference values": [[plain, new pw.Dataset({ ...cal, y: cal.y.map(() => NaN) })], /^MISSING_RESPONSES/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
  }), []);
}

const { outlierTriage } = pw.plots;
console.log("\nplots.outlierTriage(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { triage, heldOut } = cases;
  const planted = madeUp({ X: triage.X, y: triage.y });
  const figure = await outlierTriage(await pw.pipeline(pw.pls({ components: 1 })).fit(planted), planted);
  sound("three samples that were made unusual", figure);
  const kinds = column(figure.tables[0], "Class");
  is("each has the class of what was done to it", Object.fromEntries(Object.keys(triage.classes).map((row) => [row, kinds[row - 1]])), triage.classes);
  is("... and is counted, and named", [Object.entries(figure.info.counts).map(([kind, n]) => kinds.filter((one) => one === kind).length === n), ["S2", "S10", "S80"].every((id) => written(marksOf(figure, "points")[0]).includes(id))], [[true, true, true, true, true], true]);
  const both = madeUp({ X: [...heldOut.own.X, ...heldOut.test.X], y: [...heldOut.own.y, ...heldOut.test.y], own: 24 });
  const model = await pw.pipeline(pw.pls({ components: 2 })).fit(both.role("calibration"));
  const held = await outlierTriage(model, both);
  sound("six new samples", held);
  const { xScores } = await model.latentVariables();
  const own = matrixOf(xScores, 2);
  const G = [0, 1].map((a) => [0, 1].map((b) => own.reduce((sum, row) => sum + row[a] * row[b], 0)));
  const d = G[0][0] * G[1][1] - G[0][1] * G[1][0];
  const { values } = await model.predict(both);
  const s2 = Array.from(values).slice(0, 24).reduce((sum, v, i) => sum + (v - both.y[i]) ** 2, 0) / 21;
  const expected = matrixOf((await model.transform(both)).scores, 2).slice(24).map(([a, b], i) => Math.abs(both.y[24 + i] - values[24 + i]) / Math.sqrt(s2 * (1 + 1 / 24 + (a * a * G[1][1] - 2 * a * b * G[0][1] + b * b * G[0][0]) / d)));
  within("the studentized residual of a new sample, by its leverage", relative(Array.from(column(held.tables[0], "Studentized residual")).slice(24), expected), heldOut.relTol);
  is("a new sample has no Cook's distance, and the size of an ordinary point", [Array.from(column(held.tables[0], "Cook's distance / (4/n)")).slice(24), marksOf(held, "points")[0].area.slice(24)], [Array(6).fill(NaN), Array(6).fill(1)]);
}
{
  const figure = await outlierTriage(plain, beer);
  sound("the beers", figure);
  const [table] = figure.tables;
  is("the class of each beer is NumPy's", column(table, "Class"), byHand.classes);
  const limit = (i) => (i < 40 ? byHand.t2CalibrationLimit : byHand.t2Limit);
  within("T² over the limit of its own part of the study, Q over its limit, Cook's distance over 4/n and the studentized residual are NumPy's, relative", Math.max(relative(column(table, "T2 / limit"), byHand.t2.map((v, i) => v / limit(i))), relative(column(table, "Q / limit"), byHand.q.map((v) => v / byHand.qLimits["jackson-mudholkar"])), relative(Array.from(column(table, "Cook's distance / (4/n)")).slice(0, 40), byHand.cook.map((v) => 10 * v)), relative(column(table, "Studentized residual"), byHand.studentized)), 1e-8);
  const [points] = marksOf(figure, "points");
  within("the area of a point grows with the root of its Cook's distance, as in PATworks", apart(points.area.slice(0, 40), byHand.cook.map((v) => Math.min(180, 44 + 28 * Math.sqrt(10 * v)) / 44)), 1e-8);
  is("the colour says the class, the shape the part of the study", [points.colour, points.shape], [byHand.classes.map((kind) => ({ inlier: 1, "good-leverage": 3, "spectral-residual": 2, "influential-assay-suspect": "ink" })[kind]), beer.ids.map((_, i) => (i < 40 ? "circle" : "diamond"))]);
  is("both limits are at 1", marksOf(figure, "rule").map(({ axis, at }) => [axis, at]), [["x", 1], ["y", 1]]);
  const wide = await outlierTriage(plain, beer, { confidence: 0.99 });
  check("another confidence, other limits", wide.info.qLimit > figure.info.qLimit && wide.info.t2CalibrationLimit > figure.info.t2CalibrationLimit && wide.panels[0].x.label.includes("99 %"));
  const unassayed = await outlierTriage(plain, new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (i < 40 ? v : NaN)) }));
  sound("test samples without reference values", unassayed);
  is("test samples without reference values are judged by their spectra", column(unassayed.tables[0], "Class").slice(40).filter((kind) => kind === "influential-assay-suspect").length, 0);
  const other = await outlierTriage(plain, new pw.Dataset({ ...beer, roles: beer.roles.map((role) => (role === "test" ? "calibration" : "validation")) }));
  sound("the parts under other names", other);
  is("the samples of the model are found by their ids, not by their role", column(other.tables[0], "Class"), byHand.classes);
  is("calls are refused, each with its reason", await unrefused(outlierTriage, {
    "new samples alone": [[plain, beer.role("test")], /^NOT_CALIBRATION.*Give the whole study.*\(patworks:diagnostics:InfluenceCalibrationOnly\)/],
    "other samples as the calibration": [[plain, new pw.Dataset({ ...beer.role("test"), roles: Array(20).fill("calibration") })], /^NOT_CALIBRATION/],
    "a PCA": [[await pw.pca({ numComponents: 2 }).fit(cal), cal], /^UNSUPPORTED_MODEL/],
    "robustPls()": [[await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL.*RobustPLS has none/],
    "a confidence of 1": [[plain, cal, { confidence: 1 }], /got 1/],
    "PATworks' 3-D view": [[plain, cal, { viewMode: "3d" }], /viewMode/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
  }), []);
}

const { influence } = pw.plots;
console.log("\nplots.influence(): PATworks' own tests, NumPy on the beers, and what it refuses\n");
{
  const { X, T, axis, components, tol, kept, features, errors } = cases.explorer;
  const both = madeUp({ X: [...X, ...T], own: X.length, axis });
  const own = both.role("calibration");
  const pca = await pw.pca({ numComponents: components }).fit(own);
  const bare = await influence(pca, both);
  sound("no sample named", bare);
  is("without samples: the map alone, without limits, and the note says how to go on", [bare.panels.length, marksOf(bare, "rule").length, bare.info.samples, bare.info.thresholds, /\{ samples: \["S1"\] \}/.test(bare.note)], [1, 0, [], null, true]);
  const figure = await influence(pca, both, { samples: ["S36", 34, "S36"] });
  sound("two samples", figure);
  is("samples by name and by number, each once, in their order", [figure.panels.length, figure.info.samples.map(({ sample, row }) => [sample, row])], [4, [["S36", 36], ["S34", 34]]]);
  const direct = await pca.modelContributions(both.take([35, 33]));
  const table = (name) => figure.tables.find((one) => one.name === name);
  is("the contributions are those of modelContributions(), the spectra as they are", [rowOf(table("Q contributions"), 0), rowOf(table("T2 contributions"), 1), rowOf(table("Spectra"), 0), Array.from(table("Q contributions").matrix.columns)], [Array.from(direct.qContributions[0]), Array.from(direct.t2Contributions[1]), T[3], axis]);
  const sum = (list) => list.reduce((total, v) => total + v, 0);
  within("their sums are Q and T²", Math.max(Math.abs(sum(rowOf(table("Q contributions"), 0)) - column(figure.tables[0], "Q")[35]), Math.abs(sum(rowOf(table("T2 contributions"), 0)) - column(figure.tables[0], "T2")[35])), tol);
  is("the variable that was changed in S36 has the largest part of its Q", figure.info.samples[0].largestQ, axis[4]);
  const signed = await influence(pca, both, { samples: "S36", contributionMode: "signed" });
  sound("signed", signed);
  is("signed: the amplitudes, whose squares these are", [rowOf(signed.tables[2], 0), signed.panels[2].y.label.includes("signed"), figure.panels[2].y.label.includes("squared")], [Array.from(direct.qAmplitude[0]), true, true]);
  const lines = await influence(pca, both, { thresholds: { q: 2, t2: 9 } });
  is("limits that are given are drawn, no others", [marksOf(lines, "rule").map(({ axis: on, at }) => [on, at]), lines.info.thresholds], [[["x", 9], ["y", 2]], { q: 2, t2: 9 }]);
  const chosen = await influence(await pw.pipeline(pw.selectFeatures({ features: features.map((k) => k - 1).sort() }), pw.pls({ components: 2 })).fit(own), own, { samples: 2 });
  is("behind a selector the contributions stand at the places it keeps, the spectrum is whole", [Array.from(chosen.tables[2].matrix.columns), chosen.tables[1].matrix.columns.length], [kept, 9]);
  const computed = await influence(await pw.pipeline(pw.pca({ numComponents: 3 }), pw.pls({ components: 2 })).fit(own), own, { samples: [2] });
  sound("behind a PCA", computed);
  is("behind a PCA they are of its scores, by number, and are not called wavelengths", [Array.from(computed.tables[2].matrix.columns), computed.panels[2].x.label, computed.tables[1].matrix.columns.length], [[1, 2, 3], "Variable of the model (number)", 9]);
  const numbered = madeUp({ X, axis, ids: X.map((_, i) => String(i + 2)) });
  const ends = (error) => new RegExp(`\\(${error}\\)$`);
  is("calls are refused, each with its reason", await unrefused(influence, {
    "a sample that is not there": [[pca, both, { samples: "absent" }], ends(errors.unknown)],
    "a number that is too high": [[pca, both, { samples: [37] }], ends(errors.unknown)],
    "a number that is the name of another": [[pca, numbered, { samples: 3 }], ends(errors.ambiguous)],
    "limits as a list": [[pca, both, { thresholds: [2, 9] }], ends(errors.thresholds)],
    "one limit": [[pca, both, { thresholds: { q: 2 } }], ends(errors.thresholds)],
    "eight samples": [[pca, both, { samples: [1, 2, 3, 4, 5, 6, 7, 8] }], /at most 7/],
    "a mode that is none": [[pca, both, { contributionMode: "absolute" }], /must be "squared" or "signed"; got "?absolute/],
    "a robust PCA": [[await pw.robustPca({ numComponents: 2 }).fit(own), own], /^UNSUPPORTED_MODEL/],
    "a PCA that is not fitted": [[pw.pca(), own], /^NOT_FITTED.*\(patworks:estimator:NotFitted\)/],
  }), []);
}
{
  const { asked, every, contributions } = byHand;
  const figure = await influence(plain, beer, { samples: asked.map((i) => beer.ids[i]), contributionMode: "signed" });
  sound("the beers", figure);
  const [q, t2] = [figure.tables[2], figure.tables[3]].map((table) => asked.map((_, k) => rowOf(table, k)));
  const some = (rows) => rows.map((row) => row.filter((_, j) => j % every === 0));
  const largest = (rows) => Math.max(...rows.flat().map(Math.abs));
  within("the residual spectrum of T3 and C1 is NumPy's, relative to the largest", apart(some(q).flat(), contributions.q.flat()) / largest(contributions.q), 1e-9);
  within("... and what their T² comes from, whose squares add up to it", Math.max(apart(some(t2).flat(), contributions.t2.flat()) / largest(contributions.t2), relative(t2.map((row) => row.reduce((sum, v) => sum + v * v, 0)), contributions.sumsOfT2)), 1e-8);
  within("the map has the T² and the Q of outlierMap()", Math.max(relative(column(figure.tables[0], "T2"), byHand.t2), relative(column(figure.tables[0], "Q"), byHand.q)), 1e-9);
}

const { mccvOutliers } = pw.plots;
console.log("\nplots.mccvOutliers(): PATworks' own test, the result it draws, and what it refuses\n");
{
  const { X, y, components, resamples, seed, row, classes } = cases.carlo;
  const set = madeUp({ X, y });
  const result = await pw.mccvOutlierMap(components, set, { numResamples: resamples, seed });
  const figure = await mccvOutliers(result);
  sound("a reference value that was changed", figure);
  const [table] = figure.tables;
  check("the sample whose reference value was changed is flagged, and named", classes.includes(column(table, "Class")[row - 1]) && written(marksOf(figure, "points")[0]).includes(`S${row}`), column(table, "Class")[row - 1]);
  const [points] = marksOf(figure, "points");
  // From the errors of every split, by definition.
  const errors = result.errors.map((list) => Array.from(list).filter(Number.isFinite));
  within("the mean size and the standard deviation of the errors of each, from all of its splits", Math.max(apart(points.x, errors.map((list) => list.reduce((sum, v) => sum + Math.abs(v), 0) / list.length)), apart(points.y, errors.map((list) => spreadOf(list).sd))), 1e-12);
  const cut = (list) => {
    const middle = (all) => { const s = all.slice().sort((a, b) => a - b); return (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2; };
    const centre = middle(list);
    return centre + 3 * 1.482602218505602 * middle(list.map((v) => Math.abs(v - centre)));
  };
  within("the lines are at three robust deviations above the median", Math.max(Math.abs(marksOf(figure, "rule")[0].at - cut(Array.from(points.x))), Math.abs(marksOf(figure, "rule")[1].at - cut(Array.from(points.y)))), 1e-12);
  is("the class by both lines, with its colour and its shape", points.colour, Array.from(points.x, (v, i) => [[1, 3], [2, "ink"]][Number(v > figure.info.meanCutoff)][Number(points.y[i] > figure.info.sdCutoff)]));
  is("the card counts them", [figure.info.numFlagged, figure.card[1].startsWith(`Flagged ${result.flaggedIds.length} of 45`)], [result.flaggedIds.length, true]);
  const changed = { ...result, failedSplits: 2, rows: result.rows.map((one, i) => (i === 3 ? { ...one, meanAbsError: NaN, errorSD: NaN, testCount: 0 } : i === 4 ? { ...one, testCount: 1 } : one)) };
  const some = await mccvOutliers(changed);
  sound("a sample that was never left out", some);
  check("what cannot be shown is said", some.info.numShown === 44 && /^1 sample was never left out, and is not shown\. 1 sample was left out only once.* 2 of 120 splits could not be fitted\./.test(some.note), some.note);
  is("... and the others keep their rows of the table", marksOf(some, "points")[0].rows.slice(2, 5), [2, 4, 5]);
  is("calls are refused, each with its reason", await unrefused(mccvOutliers, {
    "nothing": [[], /\(patworks:plotting:InvalidMCCVResult\)/],
    "another result": [[await plain.diagnostics()], /\(patworks:plotting:InvalidMCCVResult\)/],
    "no rows": [[{ ...result, rows: [] }], /\(patworks:plotting:InvalidMCCVResult\)/],
    "PATworks' other option": [[result, { annotateFlagged: false }], /annotateFlagged/],
  }), []);
}

// --------------------------------------------------------- several responses

{
  // Fat is the reference of beer, Water another: what needs no reference is drawn, what needs one asks which.
  const water = Float64Array.from(cal.y, (_, i) => Math.cos(i));
  const { y: fat, responseName: _name, responseUnit: _unit, ...rest } = cal;
  const both = new pw.Dataset({ ...rest, Y: Float64Array.from(cal.ids.flatMap((_, i) => [fat[i], water[i]])), responseNames: ["Fat", "Water"], responseUnits: ["%", ""] });
  const one = both.response("Water");
  const same = async (what, call) => is(`several responses: ${what}`, JSON.stringify(await call(both)), JSON.stringify(await call(one)));
  await same("the spectra as with one", (d) => pw.plots.spectra(d));
  await same("... coloured by the role", (d) => pw.plots.spectra(d, { colorBy: "role" }));
  await same("... by the name of a response", (d) => pw.plots.spectra(d, { colorBy: "water" }));
  const pca = await pw.pca({ numComponents: 2 }).fit(both);
  await same("the scores of a PCA, by the name of a response", (d) => pw.plots.scores(pca, d, { colorBy: "Water" }));
  const model = await pw.pipeline(pw.pls({ components: 2 })).fit(both);
  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), both, { folds: 4 });
  const told = async (what, run, expected) => check(`several responses: ${what}`, expected.test(await refusal(run)), await refusal(run));
  await told("colours by the response ask which", () => pw.plots.spectra(both, { colorBy: "response" }), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  await told("a column that is not there: the responses are named", () => pw.plots.spectra(both, { colorBy: "Starch" }), /^NO_COLUMN.*is not a response \(Fat, Water\)/);
  await told("reference values ask which", () => pw.plots.predicted(model, both), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  // (the two values of a sample stand side by side: read as one per sample they would be drawn at the wrong samples)
  for (const [what, by] of Object.entries({ "a model": model, "its predictions": await model.predict(one), "a cross-validation": cv, "a model by name": { mine: model } })) {
    await told(`${what} of several against one is refused`, () => pw.plots.predicted(by, one), /^SEVERAL_RESPONSES.*are of 2 \("Fat", "Water"\)/);
  }
  for (const name of ["residuals", "blandAltman", "qq", "residualDistribution"]) {
    await told(`plots.${name}() of a model of several asks which`, () => pw.plots[name](model, one), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
    await told("... and of data of several", () => pw.plots[name](Array.from(water), both), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  }
  await told("plots.intervals() of data of several asks which", () => pw.plots.intervals(Array.from(water), both, { lower: water, upper: water }), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  await told("... and of a model of several", () => pw.plots.intervals(model, one, { lower: water, upper: water }), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  await told("plots.innerRelation() of a model of several asks which", () => pw.plots.innerRelation(model, one), /data\.response\("Fat"\)/);
  await told("... and of data of several", () => pw.plots.innerRelation(ofTests, both), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  const ofBoth = await pw.pipeline(pw.pls({ components: 2 })).fit(one);
  await same("the outlier map, which is of the spectra alone", (d) => pw.plots.outlierMap(ofBoth, d));
  check("... also of a model of several, whose limits it has", (await pw.plots.outlierMap(model, both)).info.qLimit === (await model.diagnostics(both)).limits.q);
  await same("the distances of the spectra", (d) => pw.plots.distances(ofBoth, d, { statistic: "q" }));
  await told("Cook's distance of data of several asks which", () => pw.plots.distances(ofBoth, both, { statistic: "cooks" }), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  await same("T² and Q with a number of components", (d) => pw.plots.latentDiagnostics(ofBoth, d, { components: 1 }));
  await told("... of a model of several asks which", () => pw.plots.latentDiagnostics(model, one), /data\.response\("Fat"\)/);
  await told("the influence in a model of several asks which", () => pw.plots.regressionInfluence(model, one), /data\.response\("Fat"\)/);
  await told("... and in data of several", () => pw.plots.regressionInfluence(ofBoth, both), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  await told("the triage of a model of several asks which", () => pw.plots.outlierTriage(model, one), /data\.response\("Fat"\)/);
  await told("... and of data of several", () => pw.plots.outlierTriage(ofBoth, both), /^SEVERAL_RESPONSES.*data\.response\("Water"\)/);
  await same("where Q and T² come from", (d) => pw.plots.influence(ofBoth, d, { samples: 1 }));
  await told("... of a model of several asks which", () => pw.plots.influence(model, one), /data\.response\("Fat"\)/);
  await told("the scores of a model of several", () => pw.plots.scores(model, both), /^UNSUPPORTED_MODEL.*data\.response\("Fat"\)/);
}

// ------------------------------------------------------ what a caller changes

const ofBeer = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
await called("plots.spectra(): the arguments of a call", (d) => pw.plots.spectra(d, { colorBy: "response" }), { data: cal });
await called("plots.scores(): the arguments of a call", (d) => pw.plots.scores(ofBeer, d, { colorBy: "response" }), { data: cal });
await called("plots.predicted(): the arguments of a call", (d) => pw.plots.predicted(ofBeer, d, { colorBy: "response" }), { data: cal });
const withIntervals = await pw.splitConformal(pw.pipeline(pw.pls({ components: 3 }))).fit(cal);
await called("plots.residuals(): the arguments of a call", (d) => pw.plots.residuals(ofBeer, d, { limits: true, colorBy: "response" }), { data: cal });
await called("plots.blandAltman(): the arguments of a call", (d) => pw.plots.blandAltman(ofBeer, d, { colorBy: "response" }), { data: cal });
await called("plots.qq(): the arguments of a call", (d) => pw.plots.qq(ofBeer, d, { addConfidenceBand: true }), { data: cal });
await called("plots.residualDistribution(): the arguments of a call", (d) => pw.plots.residualDistribution(ofBeer, d), { data: cal });
await called("plots.intervals(): the arguments of a call", (d) => pw.plots.intervals(withIntervals, d), { data: cal });
await called("plots.innerRelation(): the arguments of a call", (d) => pw.plots.innerRelation(ofBeer, d, { components: [1, 2], colorBy: "response" }), { data: cal });
await called("plots.outlierMap(): the arguments of a call", (d) => pw.plots.outlierMap(ofBeer, d, { colorBy: "response", calibration: d }), { data: cal });
await called("plots.distances(): the arguments of a call", (d) => pw.plots.distances(ofBeer, d, { statistic: "cooks", colorBy: "response" }), { data: cal });
await called("plots.latentDiagnostics(): the arguments of a call", (d) => pw.plots.latentDiagnostics(ofBeer, d, { components: 2 }), { data: cal });
await called("plots.regressionInfluence(): the arguments of a call", (d) => pw.plots.regressionInfluence(ofBeer, d), { data: cal });
await called("plots.outlierTriage(): the arguments of a call", (d) => pw.plots.outlierTriage(ofBeer, d), { data: cal });
await called("plots.influence(): the arguments of a call", (d) => pw.plots.influence(ofBeer, d, { samples: ["C1"] }), { data: cal });
{
  // Predictions, reference and options, changed right after the call.
  const given = () => [{ mine: Array.from(cal.y, (v) => v + 0.5), "cross-validation": Array.from(cal.y, (v) => 2 * v) }, new pw.Dataset({ ...cal, y: cal.y.slice() }), { metrics: "compact", title: "Mine" }];
  const [changed, left] = [given(), given()];
  const coming = pw.plots.predicted(...changed);
  changed[0].mine.fill(0);
  changed[0].test = changed[0].mine;
  changed[1].y.fill(1);
  Object.assign(changed[2], { metrics: "none", title: "" });
  check("what plots.predicted() was given and changes right after the call does not reach its figure", JSON.stringify(await coming) === JSON.stringify(await pw.plots.predicted(...left)));
}
{
  // The options of the scores, changed right after the call.
  const options = { components: [1, 2], colorBy: cal.ids.map((_, i) => ["a", "b"][i % 2]), ellipse: "group" };
  const [given, left] = [structuredClone(options), structuredClone(options)];
  const coming = pw.plots.scores(ofBeer, cal, given);
  given.components[1] = 3;
  given.colorBy.fill("a");
  given.ellipse = false;
  check("options of plots.scores() that change right after the call do not reach its figure", JSON.stringify(await coming) === JSON.stringify(await pw.plots.scores(ofBeer, cal, left)));
}
{
  // The figure is the script's: everything in it changes, and no later figure does, nor the model.
  const pca = await pw.pca({ numComponents: 3 }).fit(cal);
  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), cal, { folds: 5 });
  const carlo = await pw.mccvOutlierMap(3, cal, { numResamples: 20 });
  const spoil = (value) => {
    if (ArrayBuffer.isView(value)) return void value.fill(7);
    for (const [key, inner] of Object.entries(value)) {
      if (inner !== null && typeof inner === "object") spoil(inner);
      else value[key] = "changed";
    }
    if (Array.isArray(value)) value.push("more");
  };
  const calls = {
    "spectra(data)": () => pw.plots.spectra(cal),
    "spectra(data, { colorBy: \"role\", summary: \"mean\" })": () => pw.plots.spectra(beer, { colorBy: "role", summary: "mean" }),
    "scores(model)": () => pw.plots.scores(ofBeer),
    "scores(pca)": () => pw.plots.scores(pca),
    "scores(model, data, { colorBy: \"role\", ellipse: \"group\" })": () => pw.plots.scores(ofBeer, beer, { colorBy: "role", ellipse: "group" }),
    "predicted(model, data)": () => pw.plots.predicted(ofBeer, beer),
    "predicted(cv, data)": () => pw.plots.predicted(cv, cal),
    "residuals(cv, data)": () => pw.plots.residuals(cv, cal, { limits: true, addConfidenceBand: true }),
    "blandAltman(model, data)": () => pw.plots.blandAltman(ofBeer, cal),
    "qq(model, data)": () => pw.plots.qq(ofBeer, cal, { addConfidenceBand: true }),
    "residualDistribution(model, data)": () => pw.plots.residualDistribution(ofBeer, cal),
    "intervals(model, data)": () => pw.plots.intervals(withIntervals, cal),
    "innerRelation(model, data)": () => pw.plots.innerRelation(ofBeer, beer, { components: [1, 2] }),
    "outlierMap(model, data)": () => pw.plots.outlierMap(ofBeer, beer, { colorBy: "role" }),
    "outlierMap(pca, data)": () => pw.plots.outlierMap(pca, beer),
    "distances(model, data)": () => pw.plots.distances(ofBeer, beer, { statistic: "cooks" }),
    "latentDiagnostics(model, data)": () => pw.plots.latentDiagnostics(ofBeer, beer),
    "regressionInfluence(model, data)": () => pw.plots.regressionInfluence(ofBeer, beer),
    "outlierTriage(model, data)": () => pw.plots.outlierTriage(ofBeer, beer),
    "influence(model, data)": () => pw.plots.influence(ofBeer, beer, { samples: ["T3"] }),
    "mccvOutliers(result)": () => pw.plots.mccvOutliers(carlo),
  };
  const held = () => JSON.stringify([cal, beer, ofBeer.trainIds, pca.trainIds, pca.scores, cv.predictions, carlo]);
  const before = held();
  const reached = [];
  for (const [what, call] of Object.entries(calls)) {
    const first = await call();
    const left = JSON.stringify(first);
    spoil(first);
    if (JSON.stringify(await call()) !== left || held() !== before) reached.push(what);
  }
  is(`a script that changes everything in a figure changes no later one, no model and no data, ${Object.keys(calls).length} calls`, reached, []);
}
{
  // An option of PATworks' plots with a class of their own that is not here: refused by name, and named where the documentation says what is missing.
  const said = [await refusal(() => pw.plots.spectra(cal, { colorMode: "continuous" })), await refusal(() => pw.plots.scores(ofBeer, cal, { colorMode: "continuous" })), await refusal(() => pw.plots.predicted(ofBeer, cal, { colorMode: "continuous" }))];
  const rows = text("docs/PORTING.md").split("\n").filter((line) => /\| `?(plotting\.)?(SpectraPlot|ScoresPlot|PredictedVsActualPlot)\b/.test(line));
  is("ColorMode is refused by name, and docs/PORTING.md says that it is missing", [said.every((line) => /colorMode/.test(line)), rows.length, rows.filter((line) => line.includes("ColorMode")).length], [true, 3, 3]);
}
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

{
  // What runs the examples of the Library sees the figures that the script cell would draw.
  const { figures, error } = await run(pw, "const f = await pw.plots.spectra(cal); plot(f, f); plot([f]);", { cal });
  is("plot(a, b) shows both figures to the check of the examples, as in the script cell", [figures.length, error, (await run(pw, "plot();", {})).error?.name], [3, null, "TypeError"]);
}

finish("plots.js and the form of its figures passed.");

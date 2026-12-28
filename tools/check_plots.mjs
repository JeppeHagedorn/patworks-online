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
import { LIMITS, THEMES, csvCell, csvOf, divergingColor, faultOf, words } from "../web/figure.js";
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
  figure: 1, kind: "example", title: "Example", subtitle: "six panels", says: "Three lines and a band, points, bars and intervals.",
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
      { mark: "points", x: [1, 2], y: [2, 3], colour: [1, "muted"], shape: ["circle", "diamond"], labels: ["a", ""], names: ["a", "b"], rows: [1, 0] },
    ] },
    { x: { label: "x", domain: [2.5, 0.5] }, y: { label: "y", domain: [3.5, 0.5], categories: ["one", "two", "three"] }, scale: { map: "diverging", domain: [-1, 1], label: "r" }, marks: [
      { mark: "cells", x: [2, 1], y: [1, 2, 3], values: [0, 1, -1, 0.5, NaN, 0] },
      { mark: "cells", x: [1], y: [1, 2], colour: [1, "muted"], names: ["a", "b"], rows: [1, 0] },
    ] },
    { x: { label: "x", domain: [0.1, 1000], scale: "log", ticks: [{ at: 1, text: "one" }] }, y: { label: "y", domain: [0, 2], names: ["first", "second"] }, marks: [
      { mark: "cells", x: [1, 10, 100], y: [1], codes: Uint8Array.of(0, 1, 1), kinds: [{ label: "none", colour: null }, { label: "test", colour: 3 }], what: "It is", text: ["", "a", "b"], framed: [2] },
      { mark: "lines", x: [1, 100], y: [0, 1], count: 1, strong: true }, { mark: "points", x: [10], y: [1], ring: true, quiet: true },
    ] },
    { bare: true, x: { label: "", domain: [0, 2] }, y: { label: "", domain: [1, 0] }, scale: { map: "sequential", domain: [0, 1], label: "z" }, marks: [
      { mark: "boxes", x0: [0, 1], x1: [0.8, 1.8], y0: [0, 0], y1: [1, 1], text: [["Step", "a setting"], []], values: [0.2, NaN], strong: [true, false], names: ["a", "b"], rows: [0, 1] },
      { mark: "boxes", x0: [0], x1: [1], y0: [0], y1: [1], text: [["said"]], open: true, light: true, quiet: true },
    ] },
  ],
  legend: [{ label: "a", colour: 1, shape: "line" }, { label: "band", colour: "ink", shape: "band" }, { label: "limit", colour: "limit", shape: "dash" }, { label: "b", colour: 3, shape: "triangle" }],
  card: ["R² 0.98"], note: "One value is missing.",
  tables: [{ name: "Lines", columns: [{ name: "Name", values: ["b", "a"] }, { name: "Drawn", values: [true, false], quiet: true }], matrix: { columns: [1, 2], values: [1, NaN, -3, 1 / 3] } }],
  info: {},
});
is("a figure with six panels, every mark and a table has no fault", faultOf(whole()), null);
{
  const [one, two, three, four, five, six] = [0, 1, 2, 3, 4, 5].map((k) => (figure) => figure.panels[k]);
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
    "a legend of another shape": [(f) => ((f.legend[3].shape = "star"), f), /legend .*line, dash, area, band, ring, frame, circle, square, triangle, diamond/],
    "a panel that is a slit": [(f) => ((three(f).height = 20), f), /height of panel 3/],
    "another aspect": [(f) => ((three(f).aspect = 2), f), /aspect of panel 3/],
    "a bar without an end": [(f) => (three(f).marks[0].to.pop(), f), /"bars" of panel 3 has 1 values in to, not 2/],
    "a bar at no place": [(f) => ((three(f).marks[0].at[1] = NaN), f), /at that is no number/],
    "a beginning too many": [(f) => (three(f).marks[0].from.push(1), f), /3 values in from, not 2/],
    "bars askew": [(f) => ((three(f).marks[1].direction = "x"), f), /direction/],
    "a rule of a room that is no length": [(f) => ((three(f).marks[2].room = -1), f), /room that is no length/],
    "panels aligned to something": [(f) => ((f.aligned = "left"), f), /aligned is true/],
    "a rule that goes nowhere": [(f) => (delete three(f).marks[2].at, f), /"rule" of panel 3 needs an axis/],
    "a slope without an intercept": [(f) => (delete three(f).marks[3].intercept, f), /"rule" of panel 3 needs an axis/],
    "an interval without an end": [(f) => (three(f).marks[6].high.pop(), f), /1 values in high, not 2/],
    "an interval along no axis": [(f) => ((three(f).marks[6].axis = "z"), f), /neither x nor y/],
    "a point without a height": [(f) => (three(f).marks[7].y.pop(), f), /1 values in y, not 2/],
    "a shape that is none": [(f) => ((three(f).marks[7].shape[0] = "star"), f), /shape that is none \(circle, square, triangle, diamond\)/],
    "a shape too few": [(f) => (three(f).marks[7].shape.pop(), f), /1 values in shape, not 2/],
    "a label too few": [(f) => (three(f).marks[7].labels.pop(), f), /1 values in labels, not 2/],
    "a point of a row that is not there": [(f) => ((three(f).marks[7].rows[0] = -1), f), /row that its table does not have/],
    "a cell too few": [(f) => (four(f).marks[0].values.pop(), f), /"cells" of panel 4 has 5 values in values, not 6/],
    "a colour too few for the cells": [(f) => (four(f).marks[1].colour.pop(), f), /1 values in colour, not 2/],
    "cells without a colour": [(f) => (delete four(f).marks[0].values, f), /neither values nor codes nor a list of colours/],
    "cells that stand in no order": [(f) => ((four(f).marks[0].y = [1, 3, 2]), f), /places in y that neither rise nor fall/],
    "two columns of cells at one place": [(f) => ((four(f).marks[0].x = [1, 1]), f), /places in x that neither rise nor fall/],
    "a category without a name": [(f) => ((four(f).y.categories[1] = 2), f), /categories of the y axis of panel 4/],
    "a scale of an axis that is none": [(f) => ((five(f).x.scale = "root"), f), /scale of the x axis of panel 5 is "log"/],
    "a log axis from zero": [(f) => ((five(f).x.domain = [0, 10]), f), /x axis of panel 5 has a log scale/],
    "a tick without a text": [(f) => ((five(f).x.ticks = [{ at: 1 }]), f), /ticks of the x axis of panel 5/],
    "names that are no list": [(f) => ((five(f).y.names = "a"), f), /names of the y axis of panel 5/],
    "a code that is no kind": [(f) => ((five(f).marks[0].codes[1] = 2), f), /codes that are none of its kinds/],
    "a kind without a label": [(f) => (delete five(f).marks[0].kinds[0].label, f), /a kind without a label/],
    "a text too few": [(f) => (five(f).marks[0].text.pop(), f), /2 values in text, not 3/],
    "a frame around no cell": [(f) => ((five(f).marks[0].framed = [3]), f), /frame around a cell that is not there/],
    "a box without an end": [(f) => (six(f).marks[0].x1.pop(), f), /"boxes" of panel 6 has 1 values in x1, not 2/],
    "a box with a text that is no list": [(f) => ((six(f).marks[0].text[0] = "Step"), f), /no list of lines/],
    "a box at no place": [(f) => ((six(f).marks[0].y0[0] = NaN), f), /y0 that is no number/],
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

{
  // The colours of a scale with a middle: grey there, blue below and red above it, and no share is darker than one farther out (lighter on a dark ground).
  // (its lightness in OKLab)
  const light = (colour) => (([r, g, b]) => 0.2104542553 * Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) + 0.793617785 * Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) - 0.0040720468 * Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b))(colour.match(/\d+/g).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)));
  const wrong = [];
  for (const dark of [false, true]) {
    const shares = Array.from({ length: 57 }, (_, k) => k / 56);
    const seen = shares.map((share) => divergingColor(share, dark));
    const [r, g, b] = seen[28].match(/\d+/g).map(Number);
    if (r !== g || g !== b) wrong.push(`the middle is ${seen[28]}`);
    const way = dark ? 1 : -1;
    for (const side of [1, -1]) for (let k = 4; k <= 28; k += 4) if (way * (light(seen[28 + side * k]) - light(seen[28 + side * (k - 4)])) <= 0.02) wrong.push(`${dark ? "dark" : "light"} at ${side * k}`);
    for (const [k, index] of [[0, 2], [56, 0]]) { const parts = seen[k].match(/\d+/g).map(Number); if (!parts.every((v, i) => i === index || v < parts[index])) wrong.push(`${seen[k]} at the end`); }
  }
  is("a diverging scale is grey in the middle, and each of the seven steps from it is farther from the ground, blue below and red above", wrong, []);
}

// ----------------------------------------------------------------- spectra

/** What holds for every figure of a function. */
function sound(what, figure) {
  const faults = [faultOf(figure)].filter(Boolean);
  const within = ([a, b], values) => Array.prototype.every.call(values, (v) => !Number.isFinite(v) || (v >= Math.min(a, b) && v <= Math.max(a, b)));
  for (const [k, { marks, ...axes }] of figure.panels.entries()) for (const [mark, x, y] of marks.map((mark) => (mark.direction === "h" ? [mark, axes.y, axes.x] : [mark, axes.x, axes.y]))) if (mark.mark === "rule" ? mark.dash && !within({ x, y }[mark.axis].domain, [mark.at]) : !within(x.domain, mark.x ?? mark.at ?? [...(mark.from ?? mark.x0), ...(mark.to ?? mark.x1)]) || !within(y.domain, mark.y ?? mark.y0?.concat(mark.y1) ?? [...(mark.at ? [...mark.to, 0] : []), ...(mark.low ?? []), ...(mark.high ?? [])])) faults.push(`panel ${k + 1} does not hold its ${mark.mark}`);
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
      "classes, on splits": [await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), classes, { splits: await splits({ numRepeats: 3 }) }), /this cross-validation predicts classes/],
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

// ------------------------------------------------ what a model is made of

const { biplot, correlation, correlationLoadings, loadings, loadingsHeatmap, scree } = pw.plots;
/** A column of a table as a plain list. */
const col = (table, name) => Array.from(column(table, name));
const flat = (rows) => Float64Array.from(rows.flat());
const plain = (X, more = {}) => new pw.Dataset({ name: "rows", axis: X[0].map((_, j) => j + 1), X: flat(X), y: new Float64Array(X.length).fill(NaN), ids: X.map((_, i) => `r${i + 1}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...more });
/** Columns of a matrix that is flat by row, as rows: components x variables. */
const across = (matrix, cols, list) => list.flatMap((c) => Array.from({ length: matrix.length / cols }, (_, j) => matrix[j * cols + c - 1]));
const wide = (figure) => figure.tables[0].matrix.values;
const every25 = (list) => Array.from(list).filter((_, j) => j % 25 === 0);
const views = upstream.loadings;
const bands = ((d) => plain(d.X, { name: d.name, axis: Float64Array.from(d.axis), axisName: d.axisName, axisUnit: d.axisUnit, y: Float64Array.from(d.y), responseName: d.responseName }))(views.data);
const thirds = (d) => new pw.Dataset({ ...d, classes: Array.from(d.y, (v) => ["low", "medium", "high"][Array.from(d.y).filter((w) => w < v).length * 3 / d.rows | 0]), className: "Level" });
const ofBands = await pw.pca({ numComponents: 4 }).fit(bands);
const plsOfBands = await pw.pipeline(pw.pls({ components: 3 })).fit(bands);
const classesOfBands = await pw.pipeline(pw.plsda({ components: 2 })).fit(thirds(bands));

console.log(`\nplots.correlation(): PATworks' own tests (${upstream.patworksCommit.slice(0, 7)}), and NumPy\n`);
{
  const { pearson, missing, pairwise } = upstream.correlation;
  const d = data();
  const figure = await correlation(d, { exclude: pearson.exclude });
  sound("a made-up study", figure);
  const [table] = figure.tables;
  within("r of every variable", apart(col(table, "r"), pearson.r), pearson.absTol);
  const at = pearson.r.reduce((best, v, j) => (Math.abs(v) > Math.abs(pearson.r[best]) ? j : best), 0);
  is("the axes and the range to shade are named, and the largest r has its place", [figure.panels[0].x.label, figure.panels[0].y.label.replace(" (mg)", ""), marksOf(figure, "span")[0].from.length, figure.info.axisAtMaxAbsR, marksOf(figure, "points")[0].x], [pearson.xLabel, pearson.yLabel, 1, d.axis[at], [d.axis[at]]]);
  const X = d.X.slice();
  const y = d.y.slice();
  for (let i = 0; i < d.rows; i++) X[i * d.cols + missing.flat - 1] = 2;
  for (const row of missing.without) y[row - 1] = NaN;
  const lacking = await correlation(data({ X, y }));
  sound("references that are missing", lacking);
  is("a variable that does not vary has none, samples without a reference are left out", [col(lacking.tables[0], "r").flatMap((v, j) => (Number.isNaN(v) ? [j + 1] : [])), lacking.info.n, /28 with a value/.test(lacking.subtitle), lacking.note], [[missing.flat], missing.n, true, "1 variable has no correlation: it does not vary, or fewer than three samples have a value."]);
  within("... the others are those of the samples that are left", Math.abs(col(lacking.tables[0], "r")[missing.column - 1] - missing.r), missing.absTol);
  const broken = d.X.slice();
  broken[(pairwise.gap[0] - 1) * d.cols + pairwise.gap[1] - 1] = NaN;
  const gap = await correlation(data({ X: broken }));
  sound("a gap", gap);
  within("a gap leaves its sample out of its variable alone", Math.max(...Object.entries(pairwise.columns).map(([j, r]) => Math.abs(col(gap.tables[0], "r")[j - 1] - r))), pairwise.absTol);
  is("... and the table counts them", [gap.info.n, col(gap.tables[0], "N")[pairwise.gap[1] - 1], col(gap.tables[0], "N").filter((n) => n !== 30).length], [pairwise.n, pairwise.nOfGap, 1]);
}
{
  const { r, gaps } = reference.correlation;
  within("beer: r at all 926 wavelengths, NumPy", apart(col((await correlation(cal)).tables[0], "r"), r), 1e-11);
  const X = cal.X.slice();
  const y = cal.y.slice();
  for (const i of gaps.rows) for (const j of gaps.columns) X[i * cal.cols + j] = NaN;
  for (const i of gaps.without) y[i] = NaN;
  const [table] = (await correlation(new pw.Dataset({ ...cal, X, y }))).tables;
  within("... with gaps and references that are missing", apart(col(table, "r"), gaps.r), 1e-11);
  is("... of so many samples", gaps.columns.map((j) => col(table, "N")[j]), gaps.n);
  const fitted = await pw.pipeline(pw.snv(), pw.selectFeatures({ features: [10, 11, 12, 40, 41] }), pw.pls({ components: 2 })).fit(cal);
  const seen = await correlation(fitted, cal);
  sound("as a model sees them", seen);
  const prepared = pw.preprocess(cal, [pw.snv()]);
  const own = col((await correlation(prepared)).tables[0], "r");
  within("with a model: of the variables that reach it, prepared as it has them", apart(col(seen.tables[0], "r"), [10, 11, 12, 40, 41].map((j) => own[j])), 1e-13);
  is("... at their places, with a gap where there are others between them", [Array.from(col(seen.tables[0], "Wavelength (nm)")), Array.from(marksOf(seen, "lines")[0].x), Array.from(marksOf(seen, "lines")[0].y, Number.isNaN)], [[10, 11, 12, 40, 41].map((j) => cal.axis[j]), [10, 11, 12, 13, 39, 40, 41].map((j) => cal.axis[j]), [false, false, false, true, true, false, false]]);
  const twice = Array.from(cal.y, (v) => 7 - 2 * v);
  within("y: a list, here one that falls with the response", apart(col((await correlation(cal, { y: twice })).tables[0], "r"), r.map((v) => -v)), 1e-11);
  const known = cal.withSamples([{ name: "Oven", values: twice }]);
  is("... or a column of the samples, by its name", [(await correlation(known, { y: "Oven" })).panels[0].y.label, same(col((await correlation(known, { y: "Oven" })).tables[0], "r"), col((await correlation(cal, { y: twice })).tables[0], "r"))], ["Correlation r with Oven", true]);
  const flatY = await correlation(cal, { y: cal.ids.map(() => 0.1) });
  sound("a response that does not vary", flatY);
  is("a response that does not vary has no correlation, and rounding makes none", [col(flatY.tables[0], "r").every(Number.isNaN), flatY.info.maxAbsR, flatY.info.axisAtMaxAbsR, marksOf(flatY, "points").length, /^No variable has a correlation/.test(flatY.note)], [true, NaN, null, 0, true]);
}

console.log(`\nplots.loadings(), loadingsHeatmap(), scree(): PATworks' own tests, and what Matplotlib drew\n`);
{
  const { lines, weights, scree: shares, heatmap, errors } = views;
  const d = data();
  const pca = await pw.pca({ numComponents: lines.numComponents }).fit(d);
  const figure = await loadings(pca, d);
  sound("a PCA", figure);
  const [line] = marksOf(figure, "lines");
  is("three lines over the axis, the first named with its share", [line.count, same(line.x, d.axis), labels(figure)[0], figure.title, figure.panels[0].x.label], [lines.lines, true, `PC1 (${(100 * pca.explainedVarianceRatio[0]).toFixed(1)} %)`, lines.title, "Wavelength (nm)"]);
  check("... which are its loadings, bit for bit, in the table too", same(line.y, across(pca.loadings, 3, [1, 2, 3])) && same(wide(figure), line.y));
  const no = await refusal(() => loadings(pca, { kind: "weights" }));
  check(`a PCA has no weights: ${lines.noWeights}`, no.endsWith(`(${lines.noWeights})`), no);
  const beyond = await refusal(() => loadings(pca, { components: lines.beyond }));
  check(`a component that the model does not have: ${lines.components}`, beyond.endsWith(`(${lines.components})`), beyond);

  const model = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(d.role("calibration"));
  const { xWeights, explainedXVarianceRatio: ofX, explainedYVarianceRatio: ofY } = await model.latentVariables();
  const second = await loadings(model, { kind: "weights", components: weights.component });
  sound("weights without a dataset", second);
  within("the weights of the second latent variable", apart(wide(second), across(xWeights, 2, [2])), weights.absTol);
  is("... named, without a legend of one line; the axis is known by its unit alone", [second.title, second.panels[0].y.label, second.legend, second.panels[0].x.label, marksOf(second, "lines")[0].colour], ["Weights", "Weight of LV2 (preprocessed)", [], "Spectral axis (nm)", [2]]);

  const bars = await scree(model);
  sound("the shares of X and Y", bars);
  const sums = (list) => Array.from(list, (_, k) => list.slice(0, k + 1).reduce((a, b) => a + b, 0) * 100);
  within("the shares of a PLS and their sums", Math.max(apart(bars.info.explainedX, ofX.map((v) => 100 * v)), apart(bars.info.cumulativeY, sums(ofY))), shares.absTol);
  is("X and Y stand side by side, each with bars and a line", [col(bars.tables[0], "Block"), marksOf(bars, "bars").length, bars.legend.length, bars.panels[0].y.label], [shares.blocks, shares.bars, shares.legend, shares.yLabel]);
  const alone = await scree(ofBands);
  sound("the shares of a PCA", alone);
  is("a PCA has those of X alone", [alone.tables[0].columns[0].values.length, alone.panels[0].x.label, marksOf(alone, "bars").length], [4, shares.xLabel, 1]);
  within("... their sums", apart(alone.info.cumulativeX, sums(ofBands.explainedVarianceRatio)), shares.absTol);

  const map = await loadingsHeatmap(ofBands, bands);
  sound("a map", map);
  const [cells] = marksOf(map, "cells");
  const P = across(ofBands.loadings, 4, [1, 2, 3, 4]);
  const top = Math.max(...P.map(Math.abs));
  check("the map has the loadings, bit for bit, a row for each component", same(cells.values, P) && same(wide(map), P) && same(cells.x, bands.axis) && same(cells.y, [1, 2, 3, 4]));
  is("... on a scale with zero in its middle, the first component at the top", [map.panels[0].scale, map.panels[0].y.domain, map.panels[0].y.categories[0].startsWith("PC1 (")], [{ map: "diverging", domain: [-top, top], label: heatmap.label }, [4.5, 0.5], true]);
  is("... each cell from half-way to half-way, also at the ends", map.panels[0].x.domain, [995, 1395]);
  const scaled = await loadingsHeatmap(ofBands, { components: heatmap.normalized, normalize: "component" });
  sound("a map of two components", scaled);
  const largest = heatmap.normalized.map((c) => Math.max(...across(ofBands.loadings, 4, [c]).map(Math.abs)));
  within("divided by the largest of each", apart(wide(scaled), across(ofBands.loadings, 4, heatmap.normalized).map((v, i) => v / largest[Math.floor(i / 40)])), heatmap.absTol);
  is("... which the table names, on a scale from -1 to 1", [col(scaled.tables[0], "Divided by"), scaled.panels[0].scale.domain], [largest, [-1, 1]]);
  check("the weights of a PLS as a map", same(wide(await loadingsHeatmap(plsOfBands, { kind: "weights" })), across((await plsOfBands.latentVariables()).xWeights, 3, [1, 2, 3])));
  const none = await refusal(() => loadingsHeatmap(ofBands, { kind: "weights" }));
  check(`... of a PCA none: ${heatmap.noWeights}`, none.endsWith(`(${heatmap.noWeights})`), none);
  const many = await loadingsHeatmap(await pw.pca({ numComponents: heatmap.of }).fit(bands));
  is(`of ${heatmap.of} components the first ${heatmap.most}`, many.info.components, Array.from({ length: heatmap.most }, (_, k) => k + 1));
  const told = [];
  for (const [what, call, id] of [
    ["an unfitted PCA", () => biplot(pw.pca({ numComponents: 2 })), errors.notFitted], ["an unfitted pipeline", () => biplot(pw.pipeline(pw.snv(), pw.pls({ components: 2 }))), errors.notFitted],
    ["... in the correlation loadings", () => correlationLoadings(pw.pca({ numComponents: 2 }), bands), errors.notFitted], ["... in the map", () => loadingsHeatmap(pw.pca({ numComponents: 2 })), errors.notFitted],
    ["a component too many", () => biplot(ofBands, { components: [1, 5] }), errors.components], ["one twice", () => biplot(ofBands, { components: [2, 2] }), errors.components], ["one too many", () => correlationLoadings(ofBands, bands, { components: [2, 5] }), errors.components],
    ["the seventh of four", () => loadingsHeatmap(ofBands, { components: 7 }), errors.components], ["a model with one component", async () => biplot(await pw.pca({ numComponents: 1 }).fit(bands)), errors.components],
    ["two labels for 40 variables", () => biplot(ofBands, { variableLabels: ["a", "b"] }), errors.variableLabels],
  ]) { const said = await refusal(call); if (!said.endsWith(`(${id})`)) told.push(`${what}: ${said}`); }
  is("what PATworks' tests refuse is refused, by the same name", told, []);
}
for (const { name, inputs: [given], options, legend, lines } of upstream.drawn.cases.filter(({ className }) => className === "LoadingsPlot")) {
  // (A matrix of loadings there; here a result of pw.pca() that has them.)
  const { Components: components = [1], FeatureNames: names, ComponentLabel: unit } = options;
  const numbered = typeof names?.[0] !== "number";
  const model = { transformLatent: () => null, numComponentsFitted: given[0].length, loadings: flat(given), axis: numbered ? given.map((_, j) => j + 1) : names };
  const study = numbered && names ? plain([names.map(() => 0)], { source: { featureNames: names } }) : undefined;
  const figure = await loadings(model, study, { components });
  sound(name, figure);
  const [line] = marksOf(figure, "lines");
  const wanted = lines.filter(({ label }) => !label.startsWith("_"));
  is(`${name}: the same ${wanted.length === 1 ? "line" : "lines"}${names ? ", at the same places" : " (its places are counted from 0 there)"}`, [wanted.map((_, k) => Array.from(line.y.slice(k * line.x.length, (k + 1) * line.x.length))), Array.from(line.x), figure.panels[0].x.categories, line.names.map((label) => label.replace("PC", unit ?? "PC")).filter(() => components.length > 1)], [wanted.map(({ y }) => y), numbered ? wanted[0].x.map((v) => v + 1) : wanted[0].x, numbered ? names : undefined, legend]);
}
for (const { name, inputs: [ratios], options, legend, lines } of upstream.drawn.cases.filter(({ className }) => className === "ExplainedVariancePlot")) {
  const threshold = "Threshold" in options ? (Array.isArray(options.Threshold) ? null : options.Threshold) : 0.95;
  const figure = await scree({ transformLatent: () => null, numComponentsFitted: 4, explainedVarianceRatio: ratios.flat(), axis: [1] }, { threshold });
  sound(name, figure);
  const [sum, limit] = lines;
  within(`${name}: the same sums (in % here)`, apart(marksOf(figure, "lines")[0].y, sum.y.map((v) => 100 * v)), 1e-12);
  is("... the same line across, and as many entries in the legend", [marksOf(figure, "rule").map(({ at }) => at), figure.legend.length], [limit ? [100 * limit.y[0]] : [], legend.length]);
  if (threshold !== null) is("... and the first component that reaches it, as PATworks writes it", [figure.info.reachedX, figure.card], threshold === 0.9 ? [3, ["3 components explain 90 % of X"]] : [4, ["4 components explain 95 % of X"]]);
}

console.log("\nplots.loadings(), loadingsHeatmap(), scree(): beer, against NumPy\n");
{
  const { pca, pls } = reference.loadings;
  const [ofPca, ofPls] = [await pw.pca({ numComponents: 3 }).fit(cal), await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal)];
  const compare = (figure, wanted, turn) => {
    const rows = [0, 1, 2].map((k) => Array.from(wide(figure).slice(k * cal.cols, (k + 1) * cal.cols)));
    const signs = rows.map((row) => (turn ? Math.sign(row.reduce((best, v) => (Math.abs(v) > Math.abs(best) ? v : best), 0)) : 1));
    return Math.max(...rows.map((row, k) => Math.max(apart(every25(row).map((v) => v * signs[k]), wanted.every[k]), Math.abs(row.reduce((sum, v) => sum + Math.abs(v), 0) / wanted.sums[k] - 1))));
  };
  within("three principal components: the loadings (singular vectors)", compare(await loadings(ofPca, cal), pca.loadings, true), 1e-10);
  within("three latent variables after SNV: the loadings (NIPALS)", compare(await loadings(ofPls, cal), pls.loadings), 1e-9);
  within("... the weights, as a map", compare(await loadingsHeatmap(ofPls, cal, { kind: "weights" }), pls.weights), 1e-9);
  const [a, b] = [(await scree(ofPca)).info, (await scree(ofPls)).info];
  within("the shares of the variance that each explains", Math.max(apart(a.explainedX, pca.explainedX.map((v) => 100 * v)), apart(b.explainedX, pls.explainedX.map((v) => 100 * v)), apart(b.explainedY, pls.explainedY.map((v) => 100 * v))), 1e-9);
}
{
  // PLS-DA: P = X'T (T'T)^-1 of the prepared rows, and the share of X that T P' has.
  const classes = thirds(cal);
  const model = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(classes);
  const Z = pw.preprocess(cal, [pw.snv()]).X;
  const mean = Array.from({ length: cal.cols }, (_, j) => cal.ids.reduce((sum, _, i) => sum + Z[i * cal.cols + j], 0) / cal.rows);
  const T = matrixOf(model.scores, 3);
  const P = [0, 1, 2].map((c) => mean.map((m, j) => T.reduce((sum, t, i) => sum + t[c] * (Z[i * cal.cols + j] - m), 0) / T.reduce((sum, t) => sum + t[c] ** 2, 0)));
  const figure = await loadings(model, classes);
  sound("a PLS-DA", figure);
  within("PLS-DA: its loadings are those that its scores and the spectra ask for", apart(wide(figure), P.flat()), 1e-11);
  const own = (await scree(model)).info;
  within("... and its shares of X those of these", apart(own.explainedX, model.explainedX.map((v) => 100 * v)), 1e-12);
  const whole = Z.reduce((sum, v, k) => sum + (v - mean[k % cal.cols]) ** 2, 0);
  within("... which T P' has", apart(own.explainedX, P.map((p, c) => (100 * p.reduce((sum, v) => sum + v * v, 0) * T.reduce((sum, t) => sum + t[c] ** 2, 0)) / whole)), 1e-11);
  is("... with the shares of the classes beside them, on the axes of its scores too", [own.explainedY.length, / Y\)$/.test((await scores(model)).panels[0].x.label)], [3, true]);
}
{
  // Models that have loadings and no scores figure of their own.
  const own = (figure) => [figure.subtitle.split("  ·  ").slice(0, 2).join(" "), figure.tables[0].columns[0].values];
  const robust = await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(bands);
  const rotated = await pw.rotatedPca({ numComponents: 2 }).fit(bands);
  const turned = await pw.rotatedPredictor(plsOfBands, [[0.6, -0.8, 0], [0.8, 0.6, 0], [0, 0, 1]]);
  const wanted = { robust: [robust, robust.details.xLoadings.flat(), 2, ["RobustPLS 2 LV", ["LV1", "LV2"]]], rotated: [rotated, rotated.loadings, 2, ["RotatedPCA 2 PC", ["PC1", "PC2"]]], turned: [turned, turned.loadings, 3, ["PLS 3 LV", ["LV1", "LV2", "LV3"]]] };
  for (const [what, [model, matrix, cols, says]] of Object.entries(wanted)) {
    const figure = await loadings(model, bands);
    sound(what, figure);
    is(`${what}: its own loadings, bit for bit`, [own(figure), same(wide(figure), across(matrix, cols, figure.info.components))], [says, true]);
  }
  sound("the shares of a rotated model", await scree(turned));
  const told = await refusal(() => scree(robust));
  check("a robust PLS does not say its shares, and is refused", /^UNSUPPORTED_MODEL: .*RobustPLS.*\(patworks:plot:NoExplainedVariance\)$/.test(told), told);
}
{
  // The variables: those that steps left out, named ones, and more of them than have room.
  const at = [3, 4, 5, 20, 30, 31];
  const chosen = await pw.pipeline(pw.selectFeatures({ features: at }), pw.pls({ components: 2 })).fit(bands);
  const [line, map] = [await loadings(chosen, bands), await loadingsHeatmap(chosen, bands)];
  sound("chosen variables", line);
  sound("... as a map", map);
  const places = [3, 4, 5, 6, 19, 20, 21, 29, 30, 31].map((j) => bands.axis[j]);
  const open = [3, 4, 6, 7];
  is("where variables were left out the line has a gap and the map is open", [marksOf(line, "lines"), marksOf(map, "cells")].flat().map(({ x, y, values }) => [Array.from(x), [...(values ?? y)].slice(0, 10).flatMap((v, j) => (Number.isNaN(v) ? [j] : []))]), [[places, open], [places, open]]);
  is("... the table has the variables of the model alone", [Array.from(line.tables[0].matrix.columns), wide(line).length], [at.map((j) => bands.axis[j]), 12]);
  const blocks = await pw.pipeline(pw.columnTransformer([["a", pw.snv(), { start: 1000, end: 1200 }], ["b", "passthrough", { start: 1150, end: 1390 }]]), pw.pls({ components: 2 })).fit(bands);
  const two = await loadings(blocks, bands);
  sound("two blocks that overlap", two);
  is("variables that stand in no order on the axis are numbered, and the note says so", [two.panels[0].x.label, two.panels[0].x.domain, two.note, two.tables[0].matrix.columns.slice(0, 2)], ["Variable", [0.5, blocks.features.length + 0.5], "The variables stand in the order in which they reach the model, not on an axis.", blocks.features.slice(0, 2).map(({ name }) => name)]);
  const scoresFirst = await pw.pipeline(pw.pca({ numComponents: 3 }), pw.pls({ components: 2 })).fit(bands);
  is("computed ones have their names", (await loadings(scoresFirst, bands)).panels[0].x.categories, scoresFirst.features.map(({ name }) => name));
  const falling = new pw.Dataset({ ...bands, axis: bands.axis.slice().reverse() });
  const down = await loadingsHeatmap(await pw.pca({ numComponents: 2 }).fit(falling), falling);
  sound("a falling axis", down);
  is("a falling axis falls", [down.panels[0].x.domain, (await loadings(await pw.pca({ numComponents: 2 }).fit(falling), falling)).panels[0].x.domain], [[1395, 995], [1390, 1000]]);
  sound("one variable", await loadings(await pw.pipeline(pw.selectFeatures({ features: [5] }), pw.pls({ components: 1 })).fit(bands), bands));
}

console.log(`\nplots.biplot(): PATworks' own tests, and NumPy\n`);
{
  const { biplot: whole, largest, pls } = views;
  const coordinates = (figure, table) => ((columns) => Array.from(columns[0], (v, i) => [v, columns[1][i]]))(figure.tables[table].columns.slice(1, 3).map(({ values }) => values));
  const product = (figure) => { const [T, P] = [0, 1].map((k) => coordinates(figure, k)); return T.flatMap(([a, b]) => P.map(([u, v]) => a * u + b * v)); };
  for (const [scaling, alpha] of Object.entries(whole.alphas)) {
    const figure = await biplot(ofBands, { scaling });
    sound(`scaling "${scaling}"`, figure);
    within("points times arrows are the first two components of the spectra", apart(product(figure), whole.approximation.flat()), whole.absTol);
    within("... the singular values, relative", Math.max(...figure.info.singularValues.map((v, k) => Math.abs(v / whole.singularValues[k] - 1))), whole.absTol);
    is("... a, the shares and equal axes", [figure.info.alpha, figure.info.explainedVariance, figure.panels[0].aspect], [alpha, Array.from(ofBands.explainedVarianceRatio.slice(0, 2), (v) => 100 * v), "equal"]);
  }
  const plainOnes = await biplot(ofBands, { scaling: "scores" });
  within('"scores": the points are the scores and the arrows the loadings', Math.max(apart(coordinates(plainOnes, 0).flat(), pick(matrixOf(ofBands.scores, 4), 1, 2).flat()), apart(coordinates(plainOnes, 1).flat(), pick(matrixOf(ofBands.loadings, 4), 1, 2).flat())), 1e-12);
  const unit = coordinates(await biplot(ofBands, { scaling: "loadings" }), 0);
  within('"loadings": the points have columns of length one', apart([0, 1].map((k) => Math.hypot(...unit.map((row) => row[k]))), [1, 1]), 1e-12);
  const [kept, projected] = [await biplot(ofBands), await biplot(ofBands, bands)];
  within("the samples given again stand where the model has them", apart(coordinates(projected, 0).flat(), coordinates(kept, 0).flat()), whole.absTol);
  is("a variable is called by its place on the axis", projected.tables[1].columns[0].values[0], whole.firstLabel);

  const five = await biplot(ofBands, { maxVariables: largest.count });
  sound("five variables", five);
  const [arrows] = marksOf(five, "arrows");
  is("maxVariables: those with the longest arrows, in their order", [five.info.selected, arrows.x.length, arrows.labels.length, col(five.tables[1], "Drawn").filter(Boolean).length, five.info.arrows], [largest.selected, 5, 5, 5, true]);
  within("... each times one factor, which the legend says", apart(arrows.x, largest.selected.map((j) => five.info.loadingDisplayFactor * coordinates(five, 1)[j][0])), largest.absTol);
  within("... so that the longest has 80 % of the reach of the samples", Math.abs(Math.max(...Array.from(arrows.x, (v, i) => Math.hypot(v, arrows.y[i]))) / Math.max(...coordinates(five, 0).map((row) => Math.hypot(...row))) - 0.8), 1e-12);
  const every = await biplot(ofBands, { maxVariables: "all" });
  sound("all variables", every);
  is("all 40 are a line without arrows", [every.info.selected.length, every.info.arrows, marksOf(every, "arrows").length, marksOf(every, "lines")[0].x.length], [largest.every, false, 0, 40]);
  const marks = await biplot(ofBands, { maxVariables: 3, showArrows: false });
  sound("diamonds", marks);
  is("showArrows: false draws diamonds", [marksOf(marks, "arrows").length, marksOf(marks, "points")[0].shape, marksOf(marks, "points")[0].x.length], [0, "diamond", 3]);
  for (const count of [0, 2.5, "some"]) { const said = await refusal(() => biplot(ofBands, { maxVariables: count })); check(`maxVariables: ${JSON.stringify(count)} is refused`, said.endsWith(`(${largest.error})`), said); }

  const state = await plsOfBands.latentVariables();
  const other = await biplot(plsOfBands, { components: pls.components });
  sound("two components of a PLS", other);
  const [T, P] = [state.xScores, state.xLoadings].map((matrix) => pick(matrixOf(matrix, 3), ...pls.components));
  within("a PLS: points times arrows are its scores times its loadings", apart(product(other), T.flatMap(([a, b]) => P.map(([u, v]) => a * u + b * v))), pls.absTol);
  check("... on axes named LV", other.panels[0].x.label.startsWith("LV1 (") && other.panels[0].y.label.startsWith("LV3 ("));
  const byClass = await biplot(classesOfBands, thirds(bands), { colorBy: "class" });
  sound("a PLS-DA in the colours of its classes", byClass);
  is("three classes and the variables in the legend", [byClass.legend.length, labels(byClass).slice(0, 3).toSorted()], [pls.legend, ["high", "low", "medium"]]);
  const named = plain(matrixOf(bands.X, 40).map((row) => row.slice(8, 12)), { source: { featureNames: ["length", "width", "height", "weight"] } });
  const measures = await pw.pca({ numComponents: 2 }).fit(named);
  is("measures have the names of their columns; variableLabels gives others", [marksOf(await biplot(measures, named), "arrows")[0].labels, marksOf(await biplot(measures, named, { variableLabels: ["a", "b", "c", "d"] }), "arrows")[0].labels], [["length", "width", "height", "weight"], ["a", "b", "c", "d"]]);
}
{
  const { alpha, points, arrows, longest } = reference.loadings.biplot;
  const figure = await biplot(await pw.pca({ numComponents: 3 }).fit(cal), cal, { colorBy: "response" });
  sound("beer, coloured by its response", figure);
  const [samples, variables] = figure.tables;
  is("beer: the 30 wavelengths with the longest arrows are NumPy's", [figure.info.alpha, figure.info.selected], [alpha, longest]);
  within("... the lengths of the points and of the arrows", Math.max(apart(Array.from(col(samples, "PC1"), (v, i) => Math.hypot(v, col(samples, "PC2")[i])), points), apart(every25(col(variables, "Length")), arrows.every), Math.abs(col(variables, "Length").reduce((a, b) => a + b, 0) / arrows.sum - 1)), 1e-10);
  is("... the colours are a scale", [figure.panels[0].scale.label, figure.legend.length], ["Original extract (% Plato)", 1]);
}

console.log(`\nplots.correlationLoadings(): PATworks' own tests, and NumPy\n`);
{
  const { correlationLoadings: whole, inTheScores, responses, pipeline } = views;
  const of = (figure) => ((columns) => Array.from(columns[0], (v, i) => [v, columns[1][i]]))(figure.tables[0].columns.slice(1, 3).map(({ values }) => values));
  const figure = await correlationLoadings(ofBands, bands, { components: whole.components });
  sound("two components of a PCA", figure);
  const signs = whole.components.map((_, k) => Math.sign(of(figure)[0][k] * whole.r[0][k]));
  within("r of each variable with the scores of components 1 and 3", apart(of(figure).flatMap((row) => row.map((v, k) => v * signs[k])), whole.r.flat()), whole.absTol);
  within("... and the share that the two explain", apart(col(figure.tables[0], "Explained share"), whole.r.map(([a, b]) => a * a + b * b)), whole.absTol);
  const written = marksOf(figure, "points")[0].labels.filter(Boolean);
  is("... how many of them more than half, on equal axes a little wider than 1, coloured from 0 to 1, with the names of at most 20", [figure.info.numOuter, figure.panels[0].x.domain, figure.panels[0].y.domain, figure.panels[0].aspect, figure.panels[0].scale.domain, written.length], [whole.numOuter, whole.limits, whole.limits, "equal", [0, 1], Math.min(whole.named, whole.numOuter)]);
  const circles = marksOf(figure, "lines");
  within("the circles have the radii 1 and the root of a half", Math.max(...circles.flatMap(({ x, y }, k) => Array.from(x, (v, i) => Math.abs(Math.hypot(v, y[i]) - [1, Math.sqrt(0.5)][k])))), 1e-12);
  const two = plain(inTheScores.two);
  within("of spectra that are two components all is explained", apart(col((await correlationLoadings(await pw.pca({ numComponents: 2 }).fit(two), two)).tables[0], "Explained share"), Array(12).fill(1)), inTheScores.absTol);
  const first = plain(inTheScores.first);
  within("a variable that is the first component stands at its end", apart(of(await correlationLoadings(await pw.pca({ numComponents: 2 }).fit(first), first))[0].map(Math.abs), [1, 0]), inTheScores.absTol);

  const places = responses.highlighted.map((j) => bands.axis[j - 1]);
  const pls = await correlationLoadings(plsOfBands, bands, { highlight: places });
  sound("a PLS with its response", pls);
  const { xScores } = await plsOfBands.latentVariables();
  const centred = (list) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return list.map((v) => v - m); };
  const r = (a, b) => ((u, v) => u.reduce((sum, w, i) => sum + w * v[i], 0) / Math.hypot(...u) / Math.hypot(...v))(centred(Array.from(a)), centred(Array.from(b)));
  within("... which stands at its own correlations", apart(pls.info.responseCorrelations[0], [1, 2].map((c) => r(bands.y, matrixOf(xScores, 3).map((row) => row[c - 1])))), responses.absTol);
  is("... by its name; highlight writes the names that are asked for, by their place on the axis or as text", [pls.info.responseNames, col(pls.tables[0], "Highlighted").flatMap((yes, j) => (yes ? [j + 1] : [])), same(marksOf(await correlationLoadings(plsOfBands, bands, { highlight: places.map(String) }), "points")[0].labels, marksOf(pls, "points")[0].labels)], [responses.names, responses.highlighted, true]);
  const bare = await correlationLoadings(plsOfBands, bands, { showResponses: false, highlight: "none", colorBy: "none" });
  sound("without names, colours and responses", bare);
  is("without them", [bare.info.responseCorrelations, marksOf(bare, "points").length, marksOf(bare, "points")[0].labels, bare.panels[0].scale], [[], 1, undefined, undefined]);
  is('"all" writes every name', marksOf(await correlationLoadings(plsOfBands, bands, { highlight: "all" }), "points")[0].labels.filter(Boolean).length, 40);
  is("a PCA has no response", figure.info.responseNames, []);
  const said = await refusal(() => correlationLoadings(plsOfBands, bands, { highlight: "nope" }));
  check(`a name that no variable has: ${responses.error}`, said.endsWith(`(${responses.error})`) && said.includes("nope"), said);
  const kinds = await correlationLoadings(classesOfBands, thirds(bands));
  sound("a PLS-DA with its classes", kinds);
  is("a PLS-DA: each class", kinds.info.responseNames, classesOfBands.classes.map((name) => `Class ${name}`));

  const pipe = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(bands);
  const prepared = pw.preprocess(bands, [pw.snv()]);
  const alone = await pw.pipeline(pw.pls({ components: 3 })).fit(prepared);
  within("a pipeline: as its model on the spectra that its steps prepared", Math.max(apart(of(await correlationLoadings(pipe, bands)).flat(), of(await correlationLoadings(alone, prepared)).flat()), ...(await Promise.all([[pipe, bands], [alone, prepared]].map(async ([m, d]) => biplot(m, d)))).map(({ tables }, _, [one, other]) => Math.max(...[0, 1].flatMap((k) => [1, 2].map((c) => apart(one.tables[k].columns[c].values, other.tables[k].columns[c].values))))), apart(wide(await loadingsHeatmap(pipe, bands)), wide(await loadingsHeatmap(alone, prepared)))), pipeline.absTol);
}
{
  const { pca, pls } = reference.loadings;
  const [a, b] = [await correlationLoadings(await pw.pca({ numComponents: 3 }).fit(cal), cal), await correlationLoadings(await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal), cal)];
  sound("beer", b);
  is("the titles are PATworks'", [b.title, (await correlation(cal)).title, (await scree(ofBands)).title, (await biplot(ofBands)).title, (await loadingsHeatmap(ofBands)).title], ["Correlation loadings", "Correlation with the response", "Explained variance", "Biplot", "Loadings"]);
  const off = ({ tables: [table] }, wanted, turn) => Math.max(...wanted.r.map((r, k) => { const own = every25(table.columns[k + 1].values); const sign = turn ? Math.sign(own[5] * r[5]) : 1; return apart(own.map((v) => v * sign), r); }), Math.abs(col(table, "Explained share").reduce((x, y) => x + y, 0) / wanted.sumOfExplained - 1));
  within("beer: r of every 25th wavelength with two principal components, and what they explain of all", off(a, pca, true), 1e-10);
  within("... with two latent variables after SNV", off(b, pls), 1e-9);
  within("... and of the response", apart(b.info.responseCorrelations[0], pls.ofY), 1e-9);
  const X = cal.X.slice();
  for (let i = 0; i < cal.rows; i++) X[i * cal.cols + 7] = 1;
  const still = new pw.Dataset({ ...cal, X });
  const figure = await correlationLoadings(await pw.pca({ numComponents: 2 }).fit(still), still);
  sound("a wavelength that does not vary", figure);
  is("a wavelength that does not vary is not drawn, and the note says so", [Number.isNaN(col(figure.tables[0], "Explained share")[7]), figure.note.startsWith("1 variable does not vary or has gaps")], [true, true]);
}

console.log("\nWhat a model is made of: what is refused\n");
{
  const pca = ofBands;
  const refusals = {
    "no model": [() => loadings(), /^UNSUPPORTED_MODEL: plots\.loadings\(\) shows the loadings of/],
    "a promise": [() => loadings(pw.pca({ numComponents: 2 }).fit(bands)), /^INVALID_OPTION: .*await/],
    "a model without loadings": [async () => loadings(await pw.pipeline(pw.knnRegression({ neighbors: 3 })).fit(bands)), /^UNSUPPORTED_MODEL: .*knnRegression has none/],
    "a kernel PLS in a biplot": [async () => biplot(await pw.pipeline(pw.kernelPls({ components: 2 })).fit(bands)), /^UNSUPPORTED_MODEL: .*KernelPLS/],
    "a Huber PLS in the correlation loadings": [async () => correlationLoadings(await pw.pipeline(pw.huberPls({ components: 2 })).fit(bands), bands), /^UNSUPPORTED_MODEL: .*HuberPLS/],
    "eight lines": [async () => loadings(await pw.pca({ numComponents: 9 }).fit(bands), { components: [1, 2, 3, 4, 5, 6, 7, 8] }), /^INVALID_OPTION: .*seven.*loadingsHeatmap/],
    "a component 0": [() => loadings(pca, { components: 0 }), /^INVALID_OPTION: components .*got 0/],
    "no components": [() => loadings(pca, { components: [] }), /^INVALID_OPTION: components/],
    "one component of two": [() => biplot(pca, { components: 1 }), /^INVALID_OPTION: components .*two/],
    "a kind that is none": [() => loadings(pca, { kind: "rotations" }), /^INVALID_OPTION: kind .*got "rotations"/],
    "a way to normalize that is none": [() => loadingsHeatmap(pca, { normalize: "all" }), /^INVALID_OPTION: normalize/],
    "exclude on a map": [() => loadingsHeatmap(pca, { exclude: [1, 2] }), /^INVALID_OPTION: .*exclude/],
    "spectra on another axis": [() => loadings(pca, cal), /^AXIS_MISMATCH: .*926.*40/],
    "a threshold in per cent": [() => scree(pca, { threshold: 95 }), /^INVALID_OPTION: threshold .*got 95.*InvalidThreshold/],
    "a scaling that is none": [() => biplot(pca, { scaling: "row" }), /^INVALID_OPTION: scaling/],
    "names of the samples": [() => biplot(pca, { labels: true }), /^INVALID_OPTION: .*labels/],
    "a column without samples": [() => biplot(pca, { colorBy: "role" }), /^INVALID_OPTION: colorBy.*second argument.*ColorBy/],
    "arrows that are no yes or no": [() => biplot(pca, { showArrows: 1 }), /^INVALID_OPTION: showArrows/],
    "correlation loadings without samples": [() => correlationLoadings(pca), /^INVALID_OPTION: .*dataset/],
    "... of two samples": [() => correlationLoadings(pca, bands.take([0, 1])), /^TOO_FEW_ROWS: .*TooFewSamples/],
    "... coloured by a column": [() => correlationLoadings(pca, bands, { colorBy: "response" }), /^INVALID_OPTION: colorBy/],
    "a correlation without a dataset": [() => correlation(pca), /^INVALID_OPTION: .*dataset/],
    "... without references": [() => correlation(new pw.Dataset({ ...bands, y: new Float64Array(30).fill(NaN) })), /^MISSING_RESPONSES: .*TooFewSamples/],
    "... with two": [() => correlation(bands.take([0, 1])), /^TOO_FEW_ROWS: .*TooFewSamples/],
    "... with text": [() => correlation(bands, { y: "role" }), /^INVALID_OPTION: y .*Role is text/],
    "... with a list too short": [() => correlation(bands, { y: [1, 2] }), /^SHAPE_MISMATCH: y .*30, not 2/],
    "... with a column that is not there": [() => correlation(bands, { y: "Oven" }), /^NO_COLUMN: y .*"Oven"/],
    "... of an unfitted pipeline": [() => correlation(pw.pipeline(pw.pls({ components: 2 })), bands), /^NOT_FITTED/],
  };
  const missed = [];
  for (const [what, [run, told]] of Object.entries(refusals)) { const said = await refusal(run); if (!told.test(said)) missed.push(`${what}: ${said}`); }
  is(`${Object.keys(refusals).length} calls are refused, each with its reason`, missed, []);
  const disposed = await pw.pipeline(pw.plsda({ components: 2 })).fit(thirds(bands));
  disposed.dispose?.();
  if (!disposed.model) check("a model that was disposed of says so", (await refusal(() => loadings(disposed))).startsWith("STALE_HANDLE"));
  // Rows that a fit left out for want of a reference have no scores, and are not in the figure.
  const y = cal.y.slice();
  y[3] = NaN;
  const omitted = await pw.pipeline(pw.pls({ components: 2, missingY: "omit" })).fit(new pw.Dataset({ ...cal, y }));
  const [figure, samples] = [await scores(omitted), col((await biplot(omitted)).tables[0], "Sample")];
  sound("a fit that left a sample out", figure);
  is("... shows the 39 it was fitted on", [figure.tables[0].columns[0].values, samples], [cal.ids.filter((_, i) => i !== 3), cal.ids.filter((_, i) => i !== 3)]);
}

// ------------------------------------------------------ what the model uses

const { bootstrap, coefficients, contributions, importance, regions, stability } = pw.plots;
const relative = (a, b) => (a.length === b.length ? Math.max(...Array.from(a, (v, i) => Math.abs(v / b[i] - 1))) : Infinity);
const uses = upstream.uses;
/** The refusal of each call ends with the identifier that PATworks' tests name. */
const refusedAs = async (what, calls) => {
  const missed = [];
  for (const [call, id, told] of calls) { const said = await refusal(call); if (!said.endsWith(`(${id})`) || (told && !told.test(said))) missed.push(said); }
  is(`${what}: ${calls.length} calls are refused, by the names that PATworks gives`, missed, []);
};
const twoLV = (d, ...steps) => pw.pipeline(...steps, pw.pls({ components: 2 })).fit(d.role("calibration"));
/** NumPy's numbers of beer: every 25th of a list, and the sum over all. */
const asNumPy = (list, wanted) => Math.max(apart(every25(list), wanted.every) / Math.max(...wanted.every.map(Math.abs)), Math.abs(list.reduce((sum, v) => sum + Math.abs(v), 0) / wanted.sum - 1));
const beerPls = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
/** Two responses: that of beer, and another that the spectra know nothing of. */
const bothOf = (() => { const { y, responseName: _name, responseUnit: _unit, ...rest } = cal; return new pw.Dataset({ ...rest, Y: Float64Array.from(cal.ids.flatMap((_, i) => [y[i], Math.cos(i)])), responseNames: ["Fat", "Water"], responseUnits: ["%", ""] }); })();

console.log(`\nplots.coefficients(): PATworks' own tests, and NumPy\n`);
{
  const { coefficients: whole } = uses;
  const d = data();
  const model = await twoLV(d, pw.meanCenter());
  const figure = await coefficients(model, d);
  sound("a made-up study", figure);
  within("the regression vector, by a NIPALS in NumPy", apart(col(figure.tables[0], "Coefficient"), whole.values), 1e-10);
  check("... which is the model's own, bit for bit, in the line too", same(col(figure.tables[0], "Coefficient"), model.coef) && same(marksOf(figure, "lines")[0].y, model.coef) && same(marksOf(figure, "lines")[0].x, d.axis));
  is("the axis, the space of the coefficients and the response are named, zero is drawn", [figure.panels[0].x.label, /preprocessed/.test(figure.panels[0].y.label), figure.subtitle.startsWith(`${whole.response}  ·  `), marksOf(figure, "rule")[0].at, figure.title], [whole.xLabel, true, true, 0, "Regression vector"]);
  const bare = await twoLV(d);
  is("without steps before the model nothing is called preprocessed", [(await coefficients(bare, d)).panels[0].y.label, (await coefficients(bare)).info.preprocessed], ["Coefficient", false]);
  within("... and the intercept is NumPy's", Math.abs((await coefficients(bare)).info.intercept - whole.intercept), 1e-9);
  is("the response by its name, whatever its capitals", JSON.stringify(await coefficients(model, d, { response: "api" })), JSON.stringify(figure));
  await refusedAs("another response", [[() => coefficients(model, d, { response: whole.other }), whole.error, /"API".*"Moisture"/], [() => coefficients(bare, { response: 2 }), whole.error]]);
  const own = await coefficients(beerPls, cal, { exclude: [1400, 1500] });
  sound("beer", own);
  within("beer, PLS after SNV: the regression vector is NumPy's, relative", asNumPy(col(own.tables[0], "Coefficient"), reference.uses.coefficients), 1e-9);
  is("... with the range to shade", [marksOf(own, "span")[0].from, labels(own)], [[1400], ["Excluded"]]);
}
{
  // Every regression with one coefficient per variable: spectrum times b plus the intercept is what it predicts.
  const steps = [pw.snv(), pw.selectFeatures({ features: Array.from({ length: 30 }, (_, k) => 30 * k) })];
  const Z = matrixOf(pw.preprocess(cal, steps).X, 30);
  const off = {};
  for (const [what, model] of Object.entries({ pls: pw.pls({ components: 3, scale: true }), pcr: pw.pcr({ components: 3 }), mlr: pw.mlr(), robustPls: pw.robustPls({ numComponents: 3 }), huberPls: pw.huberPls({ components: 3 }), predictorEnvelope: pw.predictorEnvelope({ dimension: 2 }), svr: pw.svr({ kernel: "linear" }), lssvm: pw.lssvm({ kernel: "linear" }) })) {
    const fitted = await pw.pipeline(...steps, model).fit(cal);
    const figure = await coefficients(fitted, cal);
    sound(what, figure);
    const b = col(figure.tables[0], "Coefficient");
    off[what] = apart(Z.map((row) => row.reduce((sum, v, j) => sum + v * b[j], figure.info.intercept)), (await fitted.predict(cal)).values);
  }
  within(`${Object.keys(off).join(", ")}: spectrum times b plus the intercept is the prediction`, Math.max(...Object.values(off)), 1e-9);
  const several = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(bothOf);
  const water = await coefficients(several, bothOf, { response: "Water" });
  sound("one of several responses", water);
  is("several responses: the one that is asked for", [same(col(water.tables[0], "Coefficient"), several.coef.slice(926)), water.info.intercept, water.info.response, water.subtitle.startsWith("Water  ·  ")], [true, several.intercept[1], "Water", true]);
  const asks = await refusal(() => coefficients(several, bothOf));
  check("... without a name it asks which", /^SEVERAL_RESPONSES.*"Fat", "Water".*response: "Fat"/.test(asks), asks);
  const turned = await pw.rotatedPredictor(await twoLV(bands), [[0.6, -0.8], [0.8, 0.6]]);
  is("a rotated PLS has those of the PLS", same(col((await coefficients(turned)).tables[0], "Coefficient"), turned.base.coef), true);
  const none = "patworks:plot:NoCoefficients";
  await refusedAs("what has no regression vector", [[async () => coefficients(await pw.pipeline(pw.knnRegression({ neighbors: 3 })).fit(cal)), none, /^UNSUPPORTED_MODEL.*knnRegression has none/], [async () => coefficients(await pw.pipeline(pw.svr()).fit(bands)), none, /kernel: "linear"/], [() => coefficients(ofBands), none], [() => coefficients(pw.pipeline(pw.pls({ components: 2 }))), none, /^NOT_FITTED/], [() => coefficients(cal), none], [() => coefficients(pw.pipeline(pw.pls({ components: 2 })).fit(cal)), none, /await/]]);
}

console.log(`\nplots.importance(): PATworks' own tests, and NumPy\n`);
{
  const { importance: whole } = uses;
  const d = data();
  const model = await twoLV(d, pw.meanCenter());
  const figure = await importance(model, d);
  sound("VIP", figure);
  const vip = col(figure.tables[0], "VIP");
  within("the textbook formula, by a NIPALS in NumPy, relative", relative(vip, whole.vip), whole.vipRelTol);
  within("... whose squares have the mean 1", Math.abs(vip.reduce((sum, v) => sum + v * v, 0) / vip.length - 1), whole.vipRelTol);
  is("a dashed line at 1, and how many are above it", [marksOf(figure, "rule").map(({ at, dash }) => [at, dash]), figure.info.numAbove, col(figure.tables[0], "Above").filter(Boolean).length, figure.subtitle.endsWith(`${whole.numAbove} of 50 above 1`), figure.panels[0].x.label], [[[whole.threshold, true]], whole.numAbove, whole.numAbove, true, "Wavelength (nm)"]);
  const half = d.role("calibration");
  const ratio = await importance(model, half, { method: "sr" });
  sound("the selectivity ratio", ratio);
  within("the selectivity ratio of the calibration, by NumPy, relative", relative(col(ratio.tables[0], "Selectivity ratio"), whole.sr), whole.srRelTol);
  is("... without a line; the model keeps its calibration, so without the samples it is the same", [marksOf(ratio, "rule").length, ratio.legend, same(col((await importance(model, { method: "sr" })).tables[0], "Selectivity ratio"), col(ratio.tables[0], "Selectivity ratio"))], [0, [], true]);
  const others = await importance(model, d.role("test"), { method: "sr", threshold: 2 });
  sound("the ratio of other samples, with a line", others);
  is("the ratio of other samples is theirs, and the note says so", [/^The ratio is that of the 10 samples given, not of the 20/.test(others.note), others.info.numAbove, others.legend.length], [true, col(others.tables[0], "Selectivity ratio").filter((v) => v > 2).length, 2]);
  is("threshold: null draws none, another one counts anew", [(await importance(model, { threshold: null })).tables[0].columns.length, (await importance(model, { threshold: 1.5 })).info.numAbove], [2, whole.vip.filter((v) => v > 1.5).length]);
  const [a, b] = [await importance(beerPls, cal), await importance(beerPls, cal, { method: "sr", exclude: [[1400, 1500]] })];
  sound("beer, VIP", a);
  sound("beer, the ratio", b);
  within("beer, PLS after SNV: VIP and selectivity ratio are NumPy's, relative", Math.max(asNumPy(col(a.tables[0], "VIP"), reference.uses.vip), asNumPy(col(b.tables[0], "Selectivity ratio"), reference.uses.sr)), 1e-8);
  is("... as many above 1", a.info.numAbove, reference.uses.above);
  const chosen = await importance(await twoLV(bands, pw.selectFeatures({ features: [3, 4, 5, 20, 30] })), bands);
  sound("of chosen variables", chosen);
  is("where variables were left out the line has a gap", [chosen.tables[0].columns[1].values.length, Array.from(marksOf(chosen, "lines")[0].y).filter(Number.isNaN).length], [5, 4]);
  const id = "patworks:plot:NotFitted";
  await refusedAs("an unfitted model", [[() => importance(pw.pipeline(pw.pls({ components: 2 }))), id]]);
  const missed = [];
  for (const [call, told] of [[async () => importance(await pw.pipeline(pw.pcr({ components: 2 })).fit(cal)), /^UNSUPPORTED_MODEL.*pls\(\).*pcr/], [() => importance(ofBands), /^UNSUPPORTED_MODEL/], [() => importance(classesOfBands), /^UNSUPPORTED_MODEL.*plsda/], [async () => importance(await pw.pipeline(pw.pls({ components: 2 })).fit(bothOf)), /^UNSUPPORTED_MODEL.*data\.response\("Fat"\)/], [() => importance(model, { method: "coefficients" }), /^INVALID_OPTION: method/], [() => importance(model, { threshold: "1" }), /^INVALID_OPTION: threshold/], [() => importance(model, bands), /^AXIS_MISMATCH/]]) { const said = await refusal(call); if (!told.test(said)) missed.push(said); }
  is("other models, methods and axes are refused, each with its reason", missed, []);
}

console.log(`\nplots.contributions(): PATworks' own tests, and NumPy\n`);
{
  const { contributions: whole } = uses;
  const plainOne = data();
  const [centre, width, height] = whole.band;
  const X = plainOne.X.slice();
  for (let j = 0; j < 50; j++) X[(whole.row - 1) * 50 + j] += height * Math.exp(-(((plainOne.axis[j] - centre) / width) ** 2));
  const spiked = data({ X });
  const model = await twoLV(plainOne, pw.meanCenter());
  const figure = await contributions(model, spiked, { row: whole.sample });
  sound("a band that the model has never seen", figure);
  const [table] = figure.tables;
  const own = col(table, "Contribution");
  const average = col(table, table.columns[3].name);
  within("what each variable adds to Q, by NumPy", apart(own, whole.contributions), 1e-10);
  within("... adds up to it, relative", Math.max(Math.abs(own.reduce((a, b) => a + b, 0) / whole.q - 1), Math.abs(figure.info.total / whole.q - 1)), whole.relTol);
  within("... the squares of the amplitudes", apart(own, col(table, "Amplitude").map((v) => v * v)), whole.absTol);
  within("... and what the calibration has on average", apart(average, whole.average), whole.absTol);
  const spike = spiked.axis.map((v) => Math.abs(v - centre) <= width);
  const mean = (list) => list.filter((_, j) => spike[j]).reduce((a, b) => a + b, 0) / spike.filter(Boolean).length;
  check(`at the band it is more than ${whole.times} times the average`, mean(own) > whole.times * mean(average));
  is("the sample and the average are named, the five largest told", [figure.info.row, labels(figure), figure.info.top5.length, figure.info.top5[0], figure.panels[0].x.label, figure.title], [whole.row, [`Sample ${whole.sample}`, "Mean of the calibration (n = 20)"], 5, spiked.axis[own.indexOf(Math.max(...own))], "Wavelength (nm)", "Q contributions"]);
  const byNumber = await contributions(model, spiked, { row: whole.row, statistic: "t2" });
  sound("T²", byNumber);
  within("by its number, of T²: what the variables add is T², relative", Math.abs(col(byNumber.tables[0], "Contribution").reduce((a, b) => a + b, 0) / whole.t2 - 1), whole.t2RelTol);
  const numbers = data({ ids: plainOne.ids.map((_, i) => String(i + 1)) });
  const even = numbers.take(numbers.ids.flatMap((_, i) => ((i + 1) % whole.numbered.every ? [] : [i])));
  const [id, at] = [30, 15];
  is(`names that are numbers: ${id} is the name of the one at ${at}, 3 is the third, "4" is a name`, [(await contributions(model, even, { row: id })).info.row, (await contributions(model, even, { row: whole.numbered.row })).info, (await contributions(model, even, { row: "4" })).info.row].map((v) => v.row ?? v), [at, whole.numbered.row, 2]);
  await refusedAs("a sample that is not one", [[() => contributions(model, even, { row: whole.numbered.ambiguous }), whole.errors.ambiguous, /"4".*"8"/], [() => contributions(model, spiked, { row: "nope" }), whole.errors.sample, /nope/], [() => contributions(model, spiked), whole.errors.sample, /row: "S1"/], [() => contributions(model, spiked, { row: 0 }), whole.errors.sample], [() => contributions(model, spiked, { row: 31 }), whole.errors.sample, /1 to 30/], [() => contributions(model, spiked, { row: 2.5 }), whole.errors.sample]]);
  const test = spiked.role("test");
  is("without calibration samples among the data the average is that of all of them, and the legend says so; another dataset may give it", [(await contributions(model, test, { row: "S25" })).legend[1].label, (await contributions(model, test, { row: "S25", calibration: plainOne.role("calibration") })).tables[0].columns[3].name, same(col((await contributions(model, test, { row: "S25", calibration: spiked.role("calibration") })).tables[0], "Mean of the 20 samples given for it"), average)], ["Mean of all 10 samples", "Mean of the 20 samples given for it", true]);
}
{
  const { row, q, t2 } = reference.uses.contributions;
  for (const [statistic, wanted] of [["q", q], ["t2", t2]]) {
    const figure = await contributions(beerPls, cal, { row: cal.ids[row], statistic, exclude: [1400, 1500] });
    sound(`beer, ${statistic}`, figure);
    const [table] = figure.tables;
    within(`beer, PLS after SNV: the ${statistic === "q" ? "Q" : "T²"} of one spectrum over 926 wavelengths, and the average, NumPy, relative`, Math.max(asNumPy(col(table, "Contribution"), wanted), asNumPy(col(table, table.columns[3].name), wanted.average)), 1e-7);
  }
  const rotated = await pw.rotatedPca({ numComponents: 2 }).fit(bands);
  const sparse = await pw.sparsePca({ numComponents: 2 }).fit(bands);
  const turned = await pw.rotatedPredictor(await twoLV(bands), [[0.6, -0.8], [0.8, 0.6]]);
  const pcr = await pw.pipeline(pw.pcr({ components: 2 })).fit(bands);
  for (const [what, model] of Object.entries({ "a PCA": ofBands, "a PCR": pcr, "a rotated PCA": rotated, "a sparse PCA": sparse, "a rotated PLS": turned })) {
    const figure = await contributions(model, bands, { row: "r3" });
    sound(what, figure);
    is(`${what}: its own numbers`, same(col(figure.tables[0], "Contribution"), (await model.modelContributions(bands)).qContributions[2]), true);
  }
  const classes = thirds(cal);
  const id = "patworks:plot:UnsupportedModel";
  await refusedAs("other models", [[async () => contributions(await pw.pipeline(pw.simca({ components: 2 })).fit(classes), classes, { row: 1 }), id, /class/], [async () => contributions(await pw.pipeline(pw.knnRegression({ neighbors: 3 })).fit(cal), cal, { row: 1 }), id], [() => contributions(classesOfBands, thirds(bands), { row: 1 }), id], [() => contributions(pw.pca({ numComponents: 2 }), bands, { row: 1 }), id, /^NOT_FITTED/]]);
  const several = await refusal(async () => contributions(await pw.pipeline(pw.pls({ components: 2 })).fit(bothOf), bothOf, { row: 1 }));
  check("a model of several responses is refused, with what to do", /^UNSUPPORTED_MODEL.*modelContributions\(\).*data\.response\("Fat"\)/.test(several), several);
}

console.log(`\nplots.stability(): PATworks' own tests\n`);
{
  const { stability: whole } = uses;
  const d = data();
  const covariance = (train) => {
    const [n, p] = [train.rows, train.cols];
    const m = train.y.reduce((a, b) => a + b, 0) / n;
    const c = Array.from({ length: p }, (_, j) => Math.abs(train.y.reduce((sum, v, i) => sum + (v - m) * train.X[i * p + j], 0)));
    return c.map((v) => v >= Math.max(...c) / 2);
  };
  const result = await pw.selectionStability(covariance, d, { numResamples: whole.resamples, seed: whole.seed });
  const figure = await stability(result, d);
  sound("a result of selectionStability()", figure);
  const [bars] = marksOf(figure, "bars");
  is("a bar for each variable with the share it was chosen in, the threshold and the stable ones of the result", [same(bars.to, result.selectionFrequency), same(col(figure.tables[0], "Frequency"), result.selectionFrequency), same(bars.at, d.axis), figure.info.threshold, marksOf(figure, "rule")[0].at, figure.info.stableIndices, figure.info.numStable, figure.info.numResamples], [true, true, true, result.threshold, result.threshold, result.stableIndices, result.stableIndices.length, result.successfulResamples]);
  is("... from 0 to a little more than 1, on the axis of the data", [figure.panels[0].y.domain, figure.panels[0].x.label, figure.panels[0].x.domain, labels(figure)], [whole.limits, "Wavelength (nm)", [995, 1495], ["Selection frequency", "Mean spectrum (scaled)", "Threshold 0.8"]]);
  const spectrum = marksOf(figure, "lines")[0].y;
  const mean = Array.from({ length: 50 }, (_, j) => d.ids.reduce((sum, _, i) => sum + d.X[i * 50 + j], 0) / 30);
  const [low, high] = [Math.min(...mean), Math.max(...mean)];
  within("... the mean spectrum from 0 to 1 behind it", apart(spectrum, mean.map((v) => (v - low) / (high - low))), 1e-12);
  is("without the data: at the same places; without the spectrum, or a line", [Array.from(marksOf(await stability(result), "bars")[0].at), marksOf(await stability(result, d, { meanSpectrum: false }), "lines").length, marksOf(await stability(result, { threshold: null }), "rule").length], [Array.from(d.axis), 0, 0]);
  const list = await stability(whole.frequency);
  sound("a list of shares", list);
  is("a list has no threshold of its own, and its variables are counted", [marksOf(list, "rule").length, list.panels[0].x.label, col(list.tables[0], "Variable"), list.legend], [0, "Variable", [1, 2, 3, 4, 5, 6], []]);
  is("... but may be given one", (await stability(whole.frequency, { threshold: whole.threshold })).info.stableIndices.map((j) => j + 1), whole.stable);
  const wideOne = await stability(await pw.selectionStability(covariance, cal, { numResamples: 5 }), cal);
  sound("926 variables", wideOne);
  is("more than 150 variables are an area", [marksOf(wideOne, "bars").length, marksOf(wideOne, "band").length, wideOne.panels[0].x.domain], [0, 1, [400, 2250]]);
  const gap = d.X.slice();
  gap[3] = NaN;
  within("a gap leaves its spectrum out of the mean there", Math.abs(marksOf(await stability(result, data({ X: gap })), "lines")[0].y[3] - (() => { const m = mean.slice(); m[3] = (mean[3] * 30 - d.X[3]) / 29; const [a, b] = [Math.min(...m), Math.max(...m)]; return (m[3] - a) / (b - a); })()), 1e-12);
  const names = plain([[1, 2, 3], [2, 3, 5]], { source: { featureNames: ["width", "height", "weight"] } });
  is("measures have their names", (await stability([0.2, 1, 0.5], names)).panels[0].x.categories, ["width", "height", "weight"]);
  await refusedAs("what is no result", [[() => stability(whole.beyond), whole.error], [() => stability({ x: 1 }), whole.error], [() => stability([0.5, NaN]), whole.error], [() => stability(), whole.error], [() => stability([]), whole.error], [() => stability(whole.frequency, d), "patworks:plot:Axis", /50.*6/], [() => stability(result, data({ axis: d.axis.map((v) => v + 1) })), "patworks:plot:Axis", /other places/]]);
  is("a threshold in per cent is refused", /^INVALID_OPTION: threshold.*got 80/.test(await refusal(() => stability(result, { threshold: 80 }))), true);
}

console.log(`\nplots.regions(): PATworks' own tests, and what Matplotlib drew\n`);
{
  const { regions: whole } = uses;
  const d = data();
  const select = (from, to) => pw.selectFeatures({ features: Array.from({ length: to - from + 1 }, (_, k) => from + k - 1) });
  const fitted = await pw.fitSteps([pw.selectFeatures({ features: whole.features.map((j) => j - 1) })], d);
  const figure = await regions(fitted, d);
  sound("a selection of single variables and runs", figure);
  const [table] = figure.tables;
  is("each run of selected variables is a region", [figure.info.regions.map(({ first }) => first + 1), figure.info.regions.map(({ last }) => last + 1), col(table, "From"), col(table, "To"), col(table, "Variables"), figure.info.numSelected], [whole.first, whole.last, whole.low, whole.high, whole.count, 11]);
  const [span] = marksOf(figure, "span");
  is("... shaded half a step beyond its variables, not beyond the axis", span.from.map((from, k) => [from, span.to[k]]), whole.shaded);
  within("... over the mean spectrum", Math.max(apart(marksOf(figure, "lines")[0].y, whole.mean), apart(col(figure.tables[1], "Mean"), whole.mean)), whole.absTol);
  is("... with the two in the legend", [labels(figure), figure.title, figure.panels[0].x.label], [["Mean spectrum (n = 30)", "Selected (11 of 50 variables)"], "Selected regions", "Wavelength (nm)"]);
  const [outer, inner] = whole.pipeline.steps;
  const model = await pw.pipeline(select(...outer), pw.snv(), select(...inner), pw.pls({ components: 2 })).fit(d);
  const composed = await regions(model, d);
  sound("two selections one after the other", composed);
  is("two selections one after the other are brought back to the axis", [composed.info.regions.map(({ first, last }) => [first + 1, last + 1]), composed.info.supportMask.filter(Boolean).length], [[whole.pipeline.selected], 10]);
  const mask = Array.from({ length: 50 }, (_, j) => whole.mask.includes(j + 1));
  is("a list with true and false, also as numbers of one byte", [(await regions(mask, d)).info.regions.length, (await regions(Uint8Array.from(mask), d)).info.regions.length], [2, 2]);
  const { from, to, components, score, card, width, most } = whole.search;
  const made = await regions({ supportMask: Array.from({ length: 50 }, (_, j) => j >= from - 1 && j < to), intervals: [{}, {}, {}, {}, {}], bestInterval: 2, bestComponents: components, bestScore: score, scoring: "rmse" }, d);
  is("the result of a search says its score and components", [made.card[1].startsWith(card), made.card[1].endsWith(`${components} LV`), made.info.intervals, made.info.components], [true, true, [2], components]);
  const half = d.role("calibration");
  const search = await pw.intervalPLSSearch(half, { width, components: Array.from({ length: most }, (_, k) => k + 1), folds: 4 });
  const multi = await pw.multiIntervalPLSSearch(half, { width, components: [1, 2], folds: 4 });
  for (const [what, result] of Object.entries({ "intervalPLSSearch()": search, "multiIntervalPLSSearch()": multi })) {
    const own = await regions(result, half);
    sound(what, own);
    is(`${what}: its variables`, [own.info.supportMask, own.info.numSelected, own.info.score], [Array.from(result.supportMask, Boolean), result.selected.columns.length, result.bestScore]);
  }
  const { axis, spectrum, support, leftOut } = whole.falling;
  const falling = plain([spectrum], { axis: Float64Array.from(axis) });
  const down = await regions(support, falling);
  sound("a falling axis", down);
  is("a falling axis: what was left out (FeatureSelectionPlot)", [down.info.leftOut, down.panels[0].x.domain], [leftOut, [10, 2]]);
  for (const { name, inputs: [places, X, kept], excluded } of upstream.drawn.cases.filter(({ className }) => className === "FeatureSelectionPlot")) {
    const own = await regions(kept.map(Boolean), plain(X, { axis: Float64Array.from(places) }));
    sound(name, own);
    is(`${name}: the same regions are left out`, own.info.leftOut, excluded);
  }
  const vip = await beerPls.vip();
  const important = await regions(vip, cal);
  sound("what a VIP selects", important);
  is("a VIP, a selector on its own, and a model with it: the variables that each says", [important.info.supportMask.flatMap((yes, j) => (yes ? [j] : [])), (await regions(await pw.carsSelect(cal, { numIterations: 5 }), cal)).subtitle.startsWith("CARSSelector  ·  ")], [vip.selected.columns, true]);
  const derived = await pw.pipeline(select(11, 40), pw.pca({ numComponents: 2 }), pw.pls({ components: 2 })).fit(d);
  is("before a PCA the ranges are still known", (await regions(derived, d)).info.regions.map(({ first, last }) => [first + 1, last + 1]), [[11, 40]]);
  const nothing = await regions(Array(50).fill(false), d);
  sound("nothing selected", nothing);
  is("nothing selected: the spectrum alone, and a note", [marksOf(nothing, "span").length, nothing.note], [0, "No variable is selected."]);
  sound("one variable", await regions([true], plain([[1], [2]])));
  sound("everything", await regions(Array(50).fill(true), d));
  const searched = await pw.pipeline(pw.foldPLSSelector({ topK: 5 }), pw.pca({ numComponents: 2 }), pw.pls({ components: 1 })).fit(d);
  await refusedAs("what is no selection of these variables", [[() => regions(Array(7).fill(true), d), whole.size, /7.*50/], [() => regions({ x: 1 }, d), whole.none], [() => regions(model, half.window(1000, 1200)), whole.size], [() => regions(vip, d), whole.size], [async () => regions(await pw.pipeline(pw.snv(), pw.pls({ components: 1 })).fit(d), d), whole.none, /No step/], [() => regions(pw.pipeline(select(1, 5), pw.pls({ components: 1 })), d), whole.none, /^NOT_FITTED/], [() => regions(select(1, 5), d), whole.none, /fitSteps/], [() => regions([1, 2, 3], d), whole.none, /columns/], [() => regions({ selectionFrequency: [1] }, d), whole.none, /stability/], [() => regions(searched, d), whole.none, /^UNSUPPORTED_MODEL.*fitSteps/], [() => regions(pw.intervalPLSSearch(half, { width }), half), whole.none, /await/]]);
}

console.log(`\nplots.bootstrap(): PATworks' own tests\n`);
{
  const { bootstrap: whole } = uses;
  const d = data().role("calibration");
  const quantities = ["loadings", "weights", "reg", "vip", "scores"];
  const result = await pw.bootstrapPLS(whole.components, d, { numBootstraps: whole.bootstraps, method: "percentile", seed: whole.seed, quantities });
  const figure = await bootstrap(result, d);
  sound("the VIP of a PLS", figure);
  const [table] = figure.tables;
  const block = (field, part, c = 1) => ((m) => Array.from({ length: m.rows }, (_, j) => m.values[j * m.cols + c - 1]))(result[field][part]);
  is("the estimate, both intervals, and which lie above 1", [figure.info.quantity, col(table, "Estimate"), col(table, "Lower"), col(table, "Upper"), col(table, "Simultaneous lower"), col(table, "Simultaneous upper"), col(table, "Significant")], ["vip", block("vip", "original"), block("vip", "lower"), block("vip", "upper"), block("vip", "simultaneousLower"), block("vip", "simultaneousUpper"), block("vip", "lower").map((v) => v > 1)]);
  is("... at their places, with a line at 1", [Array.from(marksOf(figure, "lines")[0].x), marksOf(figure, "rule").map(({ at }) => at), marksOf(figure, "band").length, figure.panels[0].x.label, labels(figure).filter((label) => label !== "Interval above 1").length], [Array.from(d.axis), [1], 2, "Wavelength (nm)", 4]);
  const all = await bootstrap(result, { quantity: "coefficients", bands: "simultaneous" });
  sound("the coefficients, all together", all);
  const [low, high] = [block("regressionCoefficients", "simultaneousLower"), block("regressionCoefficients", "simultaneousUpper")];
  is("the coefficients: marked by the interval that is drawn, against zero; the result names the axis by itself", [col(all.tables[0], "Significant"), marksOf(all, "band").length, marksOf(all, "rule").map(({ at }) => at), col(all.tables[0], "Wavelength (nm)"), all.info.simultaneousCriticalValue], [low.map((v, j) => v > 0 || high[j] < 0), 1, [0], Array.from(d.axis), Array.from(result.regressionCoefficients.simultaneousCriticalValue)]);
  is('... "reg" is another name of it', JSON.stringify(await bootstrap(result, { quantity: "reg", bands: "simultaneous" })), JSON.stringify(all));
  const two = await bootstrap(result, d, { quantity: "loadings", column: [1, 2] });
  sound("two loadings", two);
  is("two components are two panels, each with its table", [two.panels.map(({ title }) => title.split(":")[0]), two.tables.map((t) => col(t, "Estimate"))], [["LV1", "LV2"], [1, 2].map((c) => block("loadings", "original", c))]);
  const ofSamples = await bootstrap(result, d, { quantity: "scores", column: 2 });
  sound("scores", ofSamples);
  is("scores: a point for each sample with its intervals, none marked, and the limits of all", [marksOf(ofSamples, "points").length, marksOf(ofSamples, "points")[0].names, marksOf(ofSamples, "errors").length, marksOf(ofSamples, "rule").slice(-2).map(({ at }) => at), col(ofSamples.tables[0], "Sample")], [1, d.ids, 2, ["lower", "upper"].map((side) => result.scoreGlobalLimits[side][1]), d.ids]);
  const pca = await pw.bootstrapPCA(2, d, { numBootstraps: 50, method: "basic" });
  const first = await bootstrap(pca, d);
  sound("a PCA", first);
  is("a PCA has loadings first, its components are PC", [first.info.quantity, first.subtitle.startsWith("PCA  ·  2 PC  ·  PC1  ·  ")], ["loadings", true]);
  const { original, halfWidth, marked } = whole;
  const matrix = (values) => ({ rows: 6, cols: 1, values: Float64Array.from(values) });
  const made = { regressionCoefficients: { original: matrix(original), lower: matrix(original.map((v, j) => v - halfWidth[j])), upper: matrix(original.map((v, j) => v + halfWidth[j])) }, confidence: 0.95, method: "percentile", numValid: 100, type: "PLS", numComponents: 1, keptColumns: [0, 1, 2, 3, 4, 5], featureAxis: Float64Array.of(1, 2, 3, 4, 5, 6), axisName: "Variable", axisUnit: "" };
  const points = marksOf(await bootstrap(made), "points");
  is("marked are the variables whose interval leaves out zero (plotBootstrapCI)", points.map(({ x, y }) => x.map((v, k) => [v, y[k]])), [marked]);
  is("with a threshold those whose interval is above it, and a line there", (({ info, panels: [{ marks }] }) => [info.numSignificant, marks.filter(({ mark }) => mark === "rule").map(({ at }) => at)])(await bootstrap(made, { threshold: 0.2 })), [[1], [0, 0.2]]);
  const kept = await pw.bootstrapPLS(pw.pipeline(pw.selectFeatures({ features: [3, 4, 5, 20, 30, 31] }), pw.pls({ components: 1 })), d, { numBootstraps: 50, method: "percentile" });
  for (const [what, given] of [["with the data", [d]], ["without them", []]]) {
    const own = await bootstrap(kept, ...given);
    sound(`chosen variables, ${what}`, own);
    is(`chosen variables, ${what}: a gap where others were left out`, [Array.from(marksOf(own, "lines")[0].x), Array.from(marksOf(own, "lines")[0].y, Number.isNaN), col(own.tables[0], "Wavelength (nm)")], [[3, 4, 5, 6, 19, 20, 21, 29, 30, 31].map((j) => d.axis[j]), [false, false, false, true, true, false, true, true, false, false], [3, 4, 5, 20, 30, 31].map((j) => d.axis[j])]);
  }
  const features = await pw.bootstrapPLS(pw.pipeline(pw.spectralBandFeatures({ bands: [[1000, 1100], [1200, 1300]], measures: ["area"] }), pw.pls({ components: 1 })), d, { numBootstraps: 50, method: "percentile" });
  is("computed variables have their names", (await bootstrap(features, d)).panels[0].x.categories, features.featureNames);
  const none = "patworks:plot:BootstrapResult";
  await refusedAs("what the result does not have", [[() => bootstrap({ x: 1 }), none], [() => bootstrap(null), none], [() => bootstrap(pca, { quantity: "vip" }), none, /loadings and scores/], [() => bootstrap(result, { column: 2 }), "patworks:plot:Column", /one column/], [() => bootstrap(result, { quantity: "loadings", column: [1, 3] }), "patworks:plot:Column"], [() => bootstrap(result, { quantity: "loadings", column: 0 }), "patworks:plot:Column"], [() => bootstrap(made, { bands: "simultaneous" }), "patworks:plot:NoSimultaneous"], [() => bootstrap(result, cal), "patworks:plot:Axis"], [() => bootstrap(result, data(), { quantity: "scores" }), "patworks:plot:Axis"]]);
}

// ------------------------------------------------------ plans and searches

const { candidates, cvCurve, cvSchemes, preprocessing, screening, searchPath, splits, tuning } = pw.plots;
const { plans } = upstream;
/** Rows and places from 0, of those that PATworks counts from 1. */
const from0 = (list) => list.map((v) => v - 1);
const splitOf = ([train, test]) => ({ trainIndices: from0(train), testIndices: from0(test) });
const values = ({ values: list }) => Array.from(list);
const lotsOf = (count, each) => Array.from({ length: count }, (_, i) => `P${String(Math.floor(i / each) + 1).padStart(2, "0")}`);
/** Beer in eight batches of five. */
const batched = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `b${Math.floor(i / 5) + 1}`), groupName: "Batch" });

console.log(`\nplots.splits(): PATworks' own tests\n`);
{
  const { splits: whole } = plans;
  const { explicit, repeated, inner, time, foldIds, large } = whole;
  const given = plain(explicit.ids.map((_, i) => [i, 1]), { ids: explicit.ids, groups: explicit.groups });
  const figure = await splits(explicit.splits.map(splitOf), given, { groupBy: "group" });
  sound("two splits of our own", figure);
  is("training, test and unused samples, how often each is tested, and what both sides share (plotCVSplits)", [values(figure.info.roleCodes), figure.info.testCounts, figure.info.sharedGroups, Array.from(column(figure.tables[1], "Not used"))], [explicit.roles, explicit.tested, explicit.shared, explicit.unused]);
  is("... the drawing and the table hold the same, and the second panel the counts", [Array.from(marksOf(figure, "cells")[0].codes), rowOf(figure.tables[0], 2), marksOf(figure, "bars")[0].to, column(figure.tables[0], "Sample")], [explicit.roles, [2, 1], explicit.tested, explicit.ids]);
  is("... a tap finds the name of a sample, and not its number", [figure.panels[0].x.names, figure.panels[0].x.ticks.map(({ text: t }) => t)], [explicit.ids, ["A", "B", "C", "D"]]);

  const lots = lotsOf(repeated.samples, repeated.each);
  const drawn = await pw.makeSplits(repeated.samples, { method: "random", numFolds: repeated.folds, numRepeats: repeated.repeats, groups: lots, seed: repeated.seed });
  const repeats = await splits(drawn, plain(lots.map((_, i) => [i, 0]), { groups: lots }), { groupBy: "group" });
  sound("repeats by group", repeats);
  is("repeats have their names, and no group is on both sides", [[2, 3].map((k) => repeats.panels[0].y.categories[k]), repeats.panels[0].y.label, repeats.info.sharedGroups], [repeated.names, "Repeat / fold", Array(6).fill(0)]);

  const nested = { testCounts: Array(inner.samples).fill(1), splits: [splitOf(inner.outer)], outerFolds: [{ innerSplits: inner.splits.map(([train, test]) => ({ trainIndices: train.map((v) => inner.outer[0].indexOf(v)), testIndices: test.map((v) => inner.outer[0].indexOf(v)) })) }] };
  const within1 = await splits(nested, { innerOf: 1 });
  sound("the inner splits of a design", within1);
  is("inner splits stand among all rows, those of the outer test unused", [values(within1.info.roleCodes), within1.info.testCounts], [inner.roles, inner.tested]);
  const real = await pw.nestedValidate((train, folds) => pw.gridSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1, 2] }, train, folds), cal, { folds: 4 });
  const second = await splits(real, cal, { innerOf: 2 });
  sound("the inner folds of nestedValidate()", second);
  const outer = cal.ids.flatMap((_, i) => (real.foldIds[i] === 1 ? [] : [i]));
  is("... those of nestedValidate() by its fold ids", values(second.info.roleCodes).slice(0, 40), cal.ids.map((_, i) => (outer.includes(i) ? (real.outerFolds[1].innerFoldIds[outer.indexOf(i)] === 0 ? 2 : 1) : 0)));

  const windows = await splits(await pw.makeSplits(time.samples, time.options));
  sound("windows in time", windows);
  is("windows in time: the first, and what is never tested", [values(windows.info.roleCodes).slice(0, time.samples), windows.info.testCounts], [time.first, time.tested]);
  const gapped = await splits(await pw.makeSplits(batched, { method: "group-time", groups: true, numFolds: 3, gap: 1 }), batched);
  is("a gap that the design names is one", [labels(gapped), Math.max(...column(gapped.tables[1], "Gap"))], [["Not used", "Training", "Test", "Gap"], 5]);

  is("fold ids: each fold against all others", values((await splits(foldIds.ids)).info.roleCodes), foldIds.roles);
  const single = await splits(Array.from({ length: large.samples }, (_, i) => i + 1));
  sound("more splits than are drawn", single);
  is("... so many are drawn, the first and the last among them, and it says so", [single.info.roleCodes.rows, single.info.splitIndices[0], single.info.splitIndices.at(-1), column(single.tables[1], "Fold").length, /^80 of 113/.test(single.note), single.info.testCounts.every((v) => v === 1)], [large.drawn, 0, large.samples - 1, large.samples, true, true]);

  const cv = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), batched, { method: "groups" });
  const byBatch = await splits(cv, batched, { groupBy: "group" });
  sound("a cross-validation", byBatch);
  is("a cross-validation by group: its folds have the names of the groups, in their order, none on both sides", [byBatch.panels[0].y.categories, byBatch.info.sharedGroups, byBatch.card[0], byBatch.panels.length], [cv.foldNames, Array(8).fill(0), "Each of the 40 samples is tested once", 1]);
  const search = await pw.gridSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1] }, cal, { folds: 5 });
  is("a search, and a cross-validation of a design without fold ids", [(await splits(search, cal)).info.numSplits, (await splits(await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, { splits: await pw.makeSplits(40, { method: "holdout", numRepeats: 3 }) }), cal)).info.numSplits], [5, 3]);
  const mask = [true, true, false, false];
  is("splits as lists of true and false", values((await splits([{ trainIndices: mask, testIndices: mask.map((v) => !v) }])).info.roleCodes), [1, 1, 2, 2]);
  await refusedAs("what is no plan", [[() => splits({ x: 1 }), "patworks:plot:Splits"], [() => splits(3), "patworks:plot:Splits"], [() => splits([1, 1, 1]), "patworks:plot:Splits", /at least two folds/], [() => splits(pw.makeSplits(10)), "patworks:plot:Splits", /await/], [() => splits(cv, beer), "patworks:plotting:CVSampleCount", /40.*60/], [() => splits(cv, new pw.Dataset({ ...cal, ids: cal.ids.slice().reverse() })), "patworks:plotting:CVSampleCount", /another order/], [() => splits(cv, { innerOf: 1 }), "patworks:plotting:CVInnerFold"], [() => splits(real, { innerOf: 5 }), "patworks:plotting:CVInnerFold", /1 to 4; got 5/], [() => splits(cv, 40, { groupBy: "group" }), "patworks:plot:GroupBy"], [() => splits(cv, cal, { groupBy: "nothing" }), "patworks:plot:GroupBy"], [() => splits(cv, "beer"), "patworks:plot:Data"], [() => splits([{ trainIndices: [0, 1], testIndices: [1] }], 4), "patworks:modelSelection:InvalidSplits", /overlap/]]);
}

console.log(`\nplots.cvSchemes(): PATworks' own tests\n`);
{
  const { methods, folds, seed, each, samples, testFraction } = plans.schemes;
  const specimens = lotsOf(30, each);
  const d = data({ groups: specimens, groupName: "Specimen" });
  const figure = await cvSchemes(d, methods, { groupBy: "group", numFolds: folds, seed });
  sound("four methods", figure);
  const own = [];
  for (const method of methods) {
    const design = await pw.makeSplits(30, { method, numFolds: folds, seed, ...(method === "group" ? { groups: specimens } : {}) });
    own.push({ test: figure.info.order.map((i) => design.foldIds[i] + 1), shared: new Set(design.splits.flatMap(({ trainIndices, testIndices }) => testIndices.map((i) => specimens[i]).filter((lot) => trainIndices.some((i) => specimens[i] === lot)))).size });
  }
  is("each method as pw.makeSplits() draws it, with the split that tests each sample and the groups that are on both sides", [values(figure.info.foldCodes), figure.info.sharedGroups, figure.info.numSplits, figure.info.coverage, figure.info.names], [own.flatMap(({ test }) => test), own.map(({ shared }) => shared), [3, 3, 3, 3], [1, 1, 1, 1], methods]);
  is("... venetian blinds tear groups, the design by group does not", [figure.info.sharedGroups[0] > 0, figure.info.sharedGroups[3], figure.panels[0].y.categories[3], labels(figure)], [true, 0, "group (3 splits, 0 shared)", ["Split 1", "Split 2", "Split 3"]]);
  const holdout = await pw.makeSplits(samples, { method: "holdout", testFraction });
  const two = await cvSchemes(samples, { Holdout: holdout, KFold: await pw.makeSplits(samples, { numFolds: 4 }) });
  sound("designs of our own", two);
  is("what a design never tests is grey, and its share is told", [two.info.names, two.info.coverage, values(two.info.foldCodes).slice(0, samples).filter((v) => v === 0).length, labels(two).at(-1), two.info.sharedGroups], [["Holdout", "KFold"], [testFraction, 1], samples * (1 - testFraction), "Not tested", null]);
  const repeats = await pw.makeSplits(samples, { method: "holdout", numRepeats: 4 });
  const first = await cvSchemes(samples, [repeats]);
  is("a sample that is tested again shows the first split", values(first.info.foldCodes), Array.from({ length: samples }, (_, i) => repeats.splits.findIndex(({ testIndices }) => testIndices.includes(i)) + 1));
  const many = await cvSchemes(batched, ["loo", "group", "stratified"], { labels: cal.ids.map((_, i) => (i % 3 ? "a" : "b")) });
  sound("more splits than colours", many);
  is("the groups of the dataset serve where none are named; with many splits the colours come again, and it says so", [many.info.numSplits, /more than seven/.test(many.note), many.legend], [[40, 5, 5], true, []]);
  await refusedAs("what cannot be drawn", [[() => cvSchemes(samples, "group"), "patworks:plot:Groups"], [() => cvSchemes(samples, "stratified"), "patworks:plot:Labels"], [() => cvSchemes(samples, 42), "patworks:plot:Schemes"], [() => cvSchemes(samples, []), "patworks:plot:Schemes"], [() => cvSchemes(samples, [{ x: 1 }]), "patworks:plot:Schemes"], [() => cvSchemes(null, "random"), "patworks:plot:Data"], [() => cvSchemes(samples, "random", { groupBy: "group" }), "patworks:plot:GroupBy"], [() => cvSchemes(samples, "sideways"), "MATLAB:validators:mustBeMember"]]);
}

console.log(`\nplots.cvCurve(): PATworks' own tests, and NumPy\n`);
/** The recipes of PATworks' tests: mean centring, SNV, and a smoother before it. */
const RECIPES = [[pw.meanCenter()], [pw.snv(), pw.meanCenter()], [pw.savgol({ window: 7, polyOrder: 2 }), pw.meanCenter()]];
{
  const { relTol, scores: six, highest, lowest } = plans.curve;
  const d = data().role("calibration");
  const search = await pw.plsPathSearch(RECIPES.slice(0, 1), [1, 2, 3, 4], d, { folds: 5 });
  const figure = await cvCurve(search, d);
  sound("a search over components", figure);
  const rmsec = [];
  for (let a = 1; a <= 4; a++) { const p = (await (await pw.pipeline(pw.meanCenter(), pw.pls({ components: a })).fit(d)).predict(d)).values; rmsec.push(Math.sqrt(p.reduce((sum, v, i) => sum + (v - d.y[i]) ** 2, 0) / 20)); }
  is("the scores of the search, and what it chose", [Array.from(figure.info.values), figure.info.chosen, figure.info.components, column(figure.tables[0], "Components")], [search.results.map(({ score }) => score), search.bestNumComponents, [1, 2, 3, 4], [1, 2, 3, 4]]);
  within("... and beside them the error of the calibration, as a model with each number of components has it, relative", relative(Array.from(figure.info.calibration), rmsec), relTol);
  is("... with the unit, the ring and the line at the chosen one", [figure.panels[0].y.label, labels(figure), marksOf(figure, "rule")[0].at, marksOf(figure, "points").at(-1).x], ["RMSE (mg)", ["RMSEC (calibration)", "RMSECV", "Chosen"], search.bestNumComponents, [search.bestNumComponents]]);
  const alone = await cvCurve(search);
  is("without the data the cross-validation alone", [alone.info.calibration, alone.tables[0].columns.length, alone.panels[0].y.label], [null, 2, "RMSECV (mg)"]);

  const { components, rmsec: own, rmsecv } = reference.plans;
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 6 }));
  const cv = await pw.crossValidate(template, cal, { folds: 5 });
  const ofBeer = await pw.plsPathSearch([[pw.snv()]], components, cal, { folds: 5 });
  for (const [what, drawn] of [["a cross-validation", await cvCurve(cv, cal)], ["a search", await cvCurve(ofBeer, cal)]]) {
    sound(`beer, ${what}`, drawn);
    within(`beer after SNV, ${what}: RMSEC and RMSECV with 1 to 6 components, by a NIPALS in NumPy, relative`, Math.max(relative(Array.from(drawn.info.calibration), own), relative(Array.from(drawn.info.values), rmsecv)), 1e-8);
  }
  const made = (direction) => ({ results: six.map((score, k) => ({ candidate: Math.floor(k / 3), components: (k % 3) + 1, score, status: "passed" })), bestIndex: 4, scoring: "balancedAccuracy", direction, numFolds: 5 });
  for (const [direction, [count, score]] of [["maximize", highest], ["minimize", lowest]]) { const other = await cvCurve(made(direction), { candidate: 0 }); sound(`a score to ${direction}`, other); is(`... to ${direction}: another candidate is marked at its own best`, [other.info.chosen, other.info.chosenScore, labels(other).at(-1)], [count, score, "Its best"]); }

  const kinds = await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components: 3 })), thirds(cal), { folds: 5 });
  const ofClasses = await cvCurve(kinds);
  sound("PLS-DA", ofClasses);
  is("PLS-DA has its own score, and no error of the calibration", [Array.from(ofClasses.info.values), ofClasses.panels[0].y.label, ofClasses.info.calibration], [Array.from(kinds.scores), "CV balanced accuracy, higher is better", null]);
  const classSearch = await pw.plsdaPathSearch([[], [pw.snv()]], [1, 2, 3], thirds(cal), { splits: await pw.makeSplits(40, { method: "holdout", numRepeats: 6 }) });
  const without = await cvCurve(classSearch);
  sound("a search on splits without fold ids", without);
  is("a result without fold ids is read as well", [classSearch.foldIds, without.subtitle.includes("6 splits")], [null, true]);

  const both = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), bothOf, { folds: 5 });
  const water = await cvCurve(both, { response: "Water" });
  sound("one of two responses", water);
  is("of several responses the one that is asked for", [Array.from(water.info.values), Array.from(water.info.calibration)], [Array.from(both.rmsecvPerResponse[1]), Array.from(both.rmsecPerResponse[1])]);
  check("... and without a name it asks which", /^SEVERAL_RESPONSES.*"Fat", "Water"/.test(await refusal(() => cvCurve(both))), await refusal(() => cvCurve(both)));
  const pooled = await cvCurve(await pw.plsPathSearch([[pw.snv()]], [1, 2], bothOf, { folds: 5 }), bothOf);
  sound("a search of two responses", pooled);
  is("a search of several says that its score is their mean", labels(pooled)[1], "Mean RMSECV of 2 responses");
  const none = "patworks:plot:Search";
  await refusedAs("what has no such line", [[() => cvCurve({ x: 1 }), none], [() => cvCurve(cal), none], [async () => cvCurve(await pw.gridSearch(({ components: c }) => pw.pipeline(pw.pls({ components: c })), { components: [1, 2] }, d, { folds: 4 })), none, /tuning/], [async () => cvCurve(await pw.crossValidate(template, cal, { splits: await pw.makeSplits(40, { method: "holdout" }) })), none, /tests? each sample once|no score for each/], [() => cvCurve(search, { candidate: 3 }), "patworks:plot:Candidate"], [() => cvCurve(cv, { candidate: 0 }), "patworks:plot:Candidate"], [() => cvCurve(ofBeer, cal.take([1, 2, 3])), "patworks:plot:NoReference"], [() => cvCurve(ofBeer, { response: "Fat" }), "patworks:plot:Response"]]);
}

console.log(`\nplots.candidates(): PATworks' own tests\n`);
{
  const { tolerance, elbow } = plans.candidates;
  const d = data().role("calibration");
  const search = await pw.plsPathSearch(RECIPES, [1, 2, 3, 4], d, { folds: 4 });
  const best = [0, 1, 2].map((c) => Math.min(...search.results.filter(({ candidate }) => candidate === c).map(({ score }) => score)));
  const order = [0, 1, 2].sort((a, b) => best[a] - best[b]);
  const figure = await candidates(search, d, { topK: 2 });
  sound("two of three recipes", figure);
  is("the best score of each, their order, those that are drawn, and the chosen one", [figure.info.bestScores, figure.info.ranking, figure.info.shown, figure.info.chosen, figure.info.chosenComponents, figure.info.labels], [best, order, order.slice(0, 2), search.bestCandidate, search.bestNumComponents, ["MC", "SNV + MC", "SG7 + MC"]]);
  is("... each line has the scores of the search, the chosen one is the thick one", [marksOf(figure, "lines").map(({ names, y, strong }) => [names[0], Array.from(y), Boolean(strong)]).sort()], [order.slice(0, 2).map((c) => [figure.info.labels[c], search.results.filter(({ candidate }) => candidate === c).map(({ score }) => score), c === search.bestCandidate]).sort()]);
  is("... it says how many there are", [figure.subtitle.startsWith("best 2 of 3 candidates"), figure.panels[0].y.label, marksOf(figure, "rule").length], [true, "RMSECV (mg), lower is better", 0]);
  const tolerant = await pw.plsPathSearch(RECIPES.slice(0, 2), [1, 2, 3, 4, 5], d, { folds: 4, scoreTolerance: tolerance });
  const limited = await candidates(tolerant);
  sound("with a tolerance", limited);
  within("the limit of the tolerance", Math.abs(marksOf(limited, "rule")[0].at - tolerant.optimalScore - tolerance), 1e-12);
  is("... and the best score beside the chosen one", [limited.info.optimalComponents, limited.info.chosenComponents, labels(limited).includes("Best score")], [tolerant.optimalNumComponents, tolerant.bestNumComponents, tolerant.optimalIndex !== tolerant.bestIndex]);

  const grid = await pw.gridSearch(({ name, numComponents }) => pw.pipeline(...RECIPES[["MC", "SNV"].indexOf(name)], pw.pls({ components: numComponents })), { name: ["MC", "SNV"], numComponents: [1, 2, 3] }, d, { folds: 4 });
  const other = { ...grid, results: grid.results.map((row, k) => ({ ...row, score: row.score + 0.01 * k })) };
  const compared = await candidates(grid, d, { compare: other });
  sound("a grid beside another", compared);
  is("a grid: the setting that is no number of components names the lines", [compared.info.labels, compared.info.numCandidates, compared.tables[0].columns[0].values.filter((v) => v === "Compared").length], [["MC", "SNV"], 2, 6]);
  within("... the largest difference to the other search", Math.abs(compared.info.maxAbsDifference - 0.05), 1e-12);
  const { scores, best: at, optimal, tolerance: band } = elbow;
  const bent = await candidates({ results: scores.map((score, k) => ({ candidate: 0, components: k + 1, score, status: "passed" })), bestIndex: at - 1, optimalIndex: optimal - 1, scoreTolerance: band, scoring: "rmse", direction: "minimize", numFolds: 5 });
  sound("the bend of PATworks' own", bent);
  is("the chosen, the best and the limit (plotPLSComponentSelection)", [bent.info.chosenComponents, bent.info.optimalComponents, marksOf(bent, "rule")[0].at, bent.info.atUpperLimit], [at, optimal, scores[optimal - 1] + band, false]);
  const failing = await pw.gridSearch(({ window, components }) => pw.pipeline(pw.savgol({ window, polyOrder: 2 }), pw.pls({ components })), { window: [5, 7, 9, 11, 13, 15, 17, 19, 21], components: [1, 2, 60] }, d, { folds: 4 });
  const nine = await candidates(failing);
  sound("nine candidates, a third of the fits failed", nine);
  is("eight are drawn, the eighth in grey, and a failed fit is a gap", [marksOf(nine, "lines").length, marksOf(nine, "lines").filter(({ colour }) => colour === "muted").length, marksOf(nine, "lines").every(({ y }) => Number.isNaN(y[2])), /9 fits failed/.test(nine.note)], [8, 1, true, true]);
  is("two recipes with one short name are told apart by their settings", (await candidates(await pw.plsPathSearch([[pw.step("AsLS", { lambda: 1e4 })], [pw.step("AsLS", { lambda: 1e6 })], [pw.snv()]], [1, 2], d, { folds: 4 }))).info.labels, ["AsLS", "AsLS · Lambda 1000000", "SNV"]);
  const id = "patworks:plot:ComponentParameter";
  await refusedAs("a setting that is no number, or not there", [[() => candidates(grid, { componentParameter: "name" }), id], [() => candidates(grid, { componentParameter: "x" }), id], [async () => candidates(await pw.gridSearch(({ window }) => pw.pipeline(pw.savgol({ window, polyOrder: 2 }), pw.pls({ components: 1 })), { window: [5, 7] }, d, { folds: 4 })), id, /window/], [() => candidates(grid, { compare: failing }), "patworks:plot:Compare"], [() => candidates({ x: 1 }), "patworks:plot:Search"]]);
}

console.log(`\nplots.searchPath(): PATworks' own tests\n`);
{
  const { rmsecv, choices, options: names, path, on, long } = plans.path;
  const ok = (v) => (v === null ? NaN : v);
  const screen = { stageNames: ["stage1", "stage2"], stageLabels: { stage1: ["none", "SNV"], stage2: ["MC", "Autoscale"] }, bestModelId: 5, models: rmsecv.map((v, k) => ({ modelId: k, stage1: ["none", "SNV"][choices[k >> 1][0] - 1], stage2: ["MC", "Autoscale"][choices[k >> 1][1] - 1], numComponents: (k % 2) + 1, rmsecv: ok(v), status: v === null ? "failed" : "passed" })) };
  const figure = await searchPath(screen, { topK: 3 });
  sound("a screen of eight models", figure);
  const [table] = figure.tables;
  is("a box for each option, those of the chosen model on its way", [column(table, "Option"), column(table, "Of the model"), figure.info.chosenPath, figure.info.chosenScore, figure.info.numPaths], [names, on, from0(path), 0.3, 3]);
  const own = [...[0, 1].flatMap((s) => [1, 2].map((o) => (k) => choices[k >> 1][s] === o)), (k) => k % 2 === 0, (k) => k % 2 === 1].map((has) => rmsecv.filter((v, k) => v !== null && has(k)));
  is("... with the best score of any model that has the option", column(table, "Best RMSECV"), own.map((list) => Math.min(...list)));
  is("another model by its number", [(await searchPath(screen, { chosen: 0, topK: 0 })).info.chosenPath, marksOf(await searchPath(screen, { chosen: 0, topK: 0 }), "lines").length], [[0, 0, 0], 1]);
  const windows = { stageNames: ["window"], stageLabels: { window: ["5", "7", "9", "11", "13"] }, bestModelId: long.best - 1, models: long.rmsecv.map((v, k) => ({ modelId: k, window: ["5", "7", "9", "11", "13"][k], numComponents: 1, rmsecv: v, status: "passed" })) };
  const short = await searchPath(windows, { maxNodes: 3 });
  sound("a long column", short);
  is("a long column keeps its best and the chosen one, and puts the others together", [column(short.tables[0], "Option").slice(0, 3), column(short.tables[0], "Best RMSECV")[2], column(short.tables[0], "Models")[2]], [[...long.shown.map((k) => windows.models[k - 1].window), long.more], long.moreScore, 3]);
  is("... the chosen one also where it is not among the best", column((await searchPath(windows, { chosen: long.other - 1, maxNodes: 3 })).tables[0], "Option").slice(0, 2), long.othersShown.map((k) => windows.models[k - 1].window));
  const d = data().role("calibration");
  const grid = await pw.gridSearch(({ numComponents, name }) => pw.pipeline(...RECIPES[["MC", "SNV"].indexOf(name)], pw.pls({ components: numComponents })), { numComponents: [1, 2, 3], name: ["MC", "SNV"] }, d, { folds: 4 });
  const byGrid = await searchPath(grid);
  sound("a grid", byGrid);
  is("a grid: the number of components last, and the settings of the best", [byGrid.info.stageNames, byGrid.info.chosenOptions, byGrid.info.chosenScore], [["name", "Latent variables"], [grid.bestParameters.name, `${grid.bestParameters.numComponents} LV`], grid.bestScore]);
  const over = await pw.plsPathSearch(RECIPES.slice(0, 2), [1, 2, 3, 4], d, { folds: 4 });
  const byPath = await searchPath(over);
  sound("a search over components", byPath);
  is("a search over components: two stages", [byPath.info.stageNames, byPath.info.chosenPath, column(byPath.tables[0], "Models").slice(2)], [["Preprocessing", "Latent variables"], [over.bestCandidate, over.bestNumComponents - 1], [2, 2, 2, 2]]);
  const real = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2], thirds(cal));
  const classes = await searchPath(real);
  sound("a screen of classes", classes);
  is("screenPLSDA() by its balanced error", [classes.info.stageNames, classes.info.chosenScore, classes.info.scoring], [["scatter", "Latent variables"], real.bestScore, "balancedError"]);
  await refusedAs("another model, or no search", [[() => searchPath(screen, { chosen: 99 }), "patworks:plot:Chosen"], [() => searchPath(over, { chosen: 8 }), "patworks:plot:Chosen", /0 to 7/], [() => searchPath({ x: 1 }), "patworks:plot:SearchResult"], [() => searchPath(cal), "patworks:plot:SearchResult"]]);
}

console.log(`\nplots.tuning(): PATworks' own tests\n`);
{
  const { order, decades, ends } = plans.tuning;
  const d = data().role("calibration");
  const sd = (list) => { const m = list.reduce((a, b) => a + b, 0) / list.length; return Math.sqrt(list.reduce((sum, v) => sum + (v - m) ** 2, 0) / (list.length - 1)); };
  const one = await pw.gridSearch(({ numComponents }) => pw.pipeline(pw.pls({ components: numComponents })), order.map((numComponents) => ({ numComponents })), d, { folds: 4 });
  const line = await tuning(one, d);
  sound("one setting", line);
  const sorted = [1, 2, 3, 4].map((c) => order.indexOf(c));
  is("one setting is a line by its size, whatever the order of the search", [line.info.layout, column(line.tables[0], "numComponents"), column(line.tables[0], "RMSECV"), column(line.tables[0], "Candidate"), column(line.tables[0], "Chosen").indexOf(true), line.panels[0].y.label, line.info.logScale], ["line", [1, 2, 3, 4], sorted.map((k) => one.results[k].score), sorted, sorted.indexOf(one.bestIndex), "RMSECV (mg), lower is better", [false]]);
  within("... with the standard deviation between the folds", Math.max(apart(column(line.tables[0], "SD of the folds"), sorted.map((k) => sd(one.results[k].foldScores))), Math.abs(line.info.bestFoldSD - sd(one.bestCV.foldScores))), 1e-12);
  /** A grid of 16 whose scores say where they stand. */
  const pairs = decades.flatMap((boxConstraint) => decades.map((kernelScale) => ({ kernelScale, boxConstraint })));
  const score = ({ kernelScale, boxConstraint }) => 0.9 - Math.abs(Math.log10(kernelScale) - 1) / 10 - Math.abs(Math.log10(boxConstraint)) / 20;
  const made = (parameters, more = {}) => ({ results: parameters.map((one) => ({ parameters: one, score: score(one), status: "passed", foldScores: [] })), bestIndex: parameters.reduce((k, one, j) => (score(one) > score(parameters[k]) ? j : k), 0), scoring: "balancedAccuracy", direction: "maximize", numFolds: 3, ...more });
  const map = await tuning(made(pairs));
  sound("a map on two log axes", map);
  const [cells] = marksOf(map, "cells");
  is("two settings with every pair are a map, over decades on log axes", [map.info.layout, map.info.parameters, map.info.logScale, map.panels[0].x.scale, Array.from(cells.values), cells.framed, map.panels[0].scale.label], ["map", ["kernelScale", "boxConstraint"], [true, true], "log", pairs.map(score), [pairs.findIndex((one) => one.kernelScale === 10 && one.boxConstraint === 1)], "CV balanced accuracy, higher is better"]);
  within("... whose cells reach half-way to the next, as the axis shows it", relative(map.panels[0].x.domain, ends), 1e-12);
  is("... a log axis can be refused or asked for", [(await tuning(made(pairs), { logScale: "none" })).info.logScale, (await tuning(made(pairs), { logScale: "boxConstraint" })).info.logScale], [[false, false], [false, true]]);
  const three = await pw.gridSearch(({ components, scale, window }) => pw.pipeline(pw.savgol({ window, polyOrder: 2 }), pw.pls({ components, scale })), { components: [1, 2, 3], scale: [true, false], window: [5, 9] }, d, { folds: 4 });
  const best = await tuning(three, { parameters: ["components", "scale"] });
  sound("two of three settings", best);
  is("of the settings that are not drawn the best", [best.info.summarised, column(best.tables[0], "RMSECV")], [["window"], ["true", "false"].flatMap((scale) => [1, 2, 3].map((components) => Math.min(...three.results.filter(({ parameters: p }) => p.components === components && String(p.scale) === scale).map((row) => row.score))))]);
  const some = await pw.randomSearch(({ components, window }) => pw.pipeline(pw.savgol({ window, polyOrder: 2 }), pw.pls({ components })), { components: [1, 2, 3, 4], window: [5, 9, 13] }, d, { folds: 4, numCandidates: 5, seed: 3 });
  const points = await tuning(some);
  sound("a random search", points);
  is("where pairs are missing they are points", [points.info.layout, column(points.tables[0], "RMSECV").slice().sort(), points.subtitle.includes("random search")], ["points", some.results.map((row) => row.score).sort(), true]);
  const failing = await tuning(await pw.gridSearch(({ components, window }) => pw.pipeline(pw.savgol({ window, polyOrder: 2 }), pw.pls({ components })), { components: [1, 2, 60], window: [5, 9] }, d, { folds: 4 }));
  sound("a map with failures", failing);
  is("what failed is open and says so; values that are too uneven stand side by side", [marksOf(failing, "cells")[0].text.filter((t) => t === "failed").length, failing.info.numFailed, failing.panels[0].x.categories], [2, 2, ["1", "2", "60"]]);
  const paths = await tuning(await pw.plsPathSearch(RECIPES, [1, 2], d, { folds: 4 }));
  sound("a search over components", paths);
  is("a search over components has two settings, steps with their names", [paths.info.parameters, paths.panels[0].x.categories], [["preprocessing", "components"], ["MC", "SNV + MC", "SG7 + MC"]]);
  await refusedAs("what is not there", [[() => tuning({ x: 1 }), "patworks:plot:Search"], [() => tuning(three, { parameters: "nope" }), "patworks:plot:Parameter"], [() => tuning(three, { parameters: ["window", "scale", "components"] }), "patworks:plot:Parameter"], [() => tuning(three, { parameters: ["scale", "window"], logScale: ["scale", "window"] }), "patworks:plot:LogScale"], [() => tuning(three, { logScale: "x" }), "patworks:plot:LogScale"]]);
}

console.log(`\nplots.screening(): PATworks' own tests\n`);
{
  const { rmsec, rmsecv, components, best, pareto, limits, failed } = plans.screening;
  const n = (v) => v ?? NaN;
  const screen = { bestModelId: best, numPipelines: 3, thresholds: { maxRatio: limits[1], rmsecvLimit: limits[0] }, models: rmsec.map((v, k) => ({ modelId: k + 1, recipe: "recipe", numComponents: components[k], numVariables: k < 3 ? 50 : 25, rmsec: n(v), rmsecv: n(rmsecv[k]), ratio: n(rmsecv[k]) / n(v), isPareto: k < 2, inSweetSpot: k < 2, status: k + 1 === failed ? "failed" : "passed" })) };
  const figure = await screening(screen);
  sound("six models", figure);
  const there = [0, 1, 2, 3, 5];
  is("each model that ran at its error and its ratio", [column(figure.tables[0], "Model"), Array.from(marksOf(figure, "points")[0].x), Array.from(marksOf(figure, "points")[0].y), figure.info.numFailed], [there.map((k) => k + 1), there.map((k) => rmsecv[k]), there.map((k) => rmsecv[k] / rmsec[k]), 1]);
  is("... those no other beats by their error, the limits, the chosen one", [figure.info.paretoModelIds, marksOf(figure, "rule").filter(({ dash }) => dash).map(({ at }) => at), figure.info.chosenModelId, marksOf(figure, "points").at(-1).x, labels(figure).slice(0, 3), figure.info.colorKind], [pareto, limits, best, [rmsecv[best - 1]], ["1 LV", "2 LV", "3 LV"], "categorical"]);
  is("a column of the screen, a list, or no colour", [(await screening(screen, { colorBy: "rmsec" })).info.colorKind, (await screening(screen, { colorBy: ["a", "b", "a", "b", "a", "b"] })).info.colorKind, (await screening(screen, { colorBy: null })).info.colorKind, (await screening(screen, { colorBy: "variables" })).legend.slice(0, 2).map(({ label }) => label)], ["continuous", "categorical", "none", ["Variables 25", "Variables 50"]]);
  const real = await pw.screenPLS({ scatter: [null, pw.snv()], range: [null, pw.selectRange({ start: 1100, end: 1800 })] }, [1, 2, 3], cal);
  const all = await screening(real, cal, { panels: "all", colorBy: "scatter" });
  sound("a screen of beer with three panels", all);
  const row = real.models.find(({ modelId }) => modelId === real.bestModelId);
  const [, measured, own, left] = all.tables[1].columns.map(({ values: v }) => v);
  const rmse = (v) => Math.sqrt(v.reduce((sum, p, i) => sum + (p - measured[i]) ** 2, 0) / measured.length);
  within("... the predictions that are drawn have the errors of the model", Math.max(Math.abs(rmse(own) / row.rmsec - 1), Math.abs(rmse(left) / row.rmsecv - 1)), 1e-9);
  is("... and the variables the share of the best models that use each", [Array.from(column(all.tables[2], "Share of the models")), column(all.tables[2], `Model ${real.bestModelId}`).filter(Boolean).length], [Array.from(real.elitePool.consensusFrequency), row.numVariables]);
  const classes = await pw.screenPLSDA({ scatter: [null, pw.snv()] }, [1, 2], thirds(cal));
  const ofClasses = await screening(classes, { colorBy: "scatter" });
  sound("a screen of classes", ofClasses);
  is("screenPLSDA() by its balanced error, with its own limit", [Array.from(marksOf(ofClasses, "points")[0].x), ofClasses.info.scoreLimit, ofClasses.info.scoreName], [classes.models.map((one) => one.balancedErrorCV), classes.thresholds.errorLimit, "balancedErrorCV"]);
  const many = { ...screen, models: Array.from({ length: 25000 }, (_, k) => ({ modelId: k, recipe: "r", numComponents: 1, numVariables: 9, rmsec: 1, rmsecv: 1 + ((k * 7919) % 25000) / 25000, ratio: k === 77 ? 40 : 1 + ((k * 7919) % 25000) / 25000, isPareto: k === 0, inSweetSpot: false, status: "passed" })), bestModelId: 24998 };
  const crowd = await screening(many);
  is("25,000 models, one far beyond the others: they can be drawn", faultOf(crowd), null);
  is("... so many are drawn, the chosen one among them; what lies beyond the panel is told", [marksOf(crowd, "points")[0].x.length, marksOf(crowd, "points")[0].rows.includes(24998), crowd.info.numBeyond, /1 model with a ratio above/.test(crowd.note)], [20000, true, 1, true]);
  await refusedAs("what it does not have", [[() => screening(screen, { colorBy: "r2CV" }), "patworks:plot:ColorBy"], [() => screening({ x: 1 }), "patworks:plot:ScreeningResult"], [() => screening(screen, { chosen: failed }), "patworks:plot:Chosen", /failed/], [() => screening(classes, thirds(cal), { panels: "all" }), "patworks:inspector:ClassificationScreen"], [() => screening(real, { panels: "all" }), "patworks:plot:Data"], [() => screening(real, beer, { panels: "all" }), "patworks:plot:Data"], [() => screening({ models: screen.models.slice(failed - 1, failed) }), "patworks:plot:ScreeningResult"]]);
}

console.log(`\nplots.preprocessing(): PATworks' own tests\n`);
{
  const { range, snv, centred, absTol } = plans.preprocessing;
  const d = data();
  const half = d.role("calibration");
  const model = await pw.pipeline(pw.snv(), pw.selectRange({ start: range[0], end: range[1] }), pw.meanCenter(), pw.pls({ components: 2 })).fit(half);
  const figure = await preprocessing(model, half);
  sound("three steps", figure);
  is("the spectra as they are and after each step, the model not among them", [figure.panels.map(({ title }) => title), figure.panels.map(({ y }) => y.label), figure.tables.map(({ matrix }) => matrix.columns.length)], [["Spectra as they are", "1  SNV", "2  Range", "3  MC"], ["Signal", ...Array(3).fill("Preprocessed signal")], [50, 50, 30, 30]]);
  within("... by the formulas of the tests", Math.max(apart(figure.tables[1].matrix.values, snv.flat()), apart(figure.tables[3].matrix.values, centred.flat())), absTol);
  is("... on the axis of the data", [figure.info.stages[2].axisRange, figure.panels[2].x.label], [range, "Wavelength (nm)"]);
  is("one step", [(await preprocessing(model, half, { steps: 3 })).panels.length, (await preprocessing(model, half, { steps: 3 })).info.stages[0].step], [1, "MC"]);

  // The last panel is what reaches the model, bit for bit, whatever the steps learn.
  const learned = { "a supervised selection": [pw.snv(), pw.foldPLSSelector({ topK: 12 }), pw.meanCenter()], "a filter that learns from the response": [pw.msc(), pw.osc({ numComponents: 1 })], "a later family": [pw.snv(), pw.kernelPcaStep?.({ numComponents: 2 }) ?? pw.pca({ numComponents: 2 })] };
  for (const [what, steps] of Object.entries(learned)) {
    const fitted = await pw.pipeline(...steps, pw.pls({ components: 1 })).fit(half);
    const own = await preprocessing(fitted, half);
    sound(what, own);
    check(`${what}: the last panel is what reached the model, bit for bit`, same(own.tables.at(-1).matrix.values, fitted.calibration.X));
  }
  const all = await preprocessing(model, d, { colorBy: "role", exclude: [1100, 1150] });
  sound("calibration and test samples", all);
  const mean = Array.from({ length: 30 }, (_, j) => snv.reduce((sum, row) => sum + row[j], 0) / 20);
  const test = d.role("test");
  const own = await preprocessing(model, test, { calibration: half });
  within("new samples go through what the calibration samples taught: found among the data, or given", Math.max(apart(all.tables[3].matrix.values.slice(20 * 30), own.tables[3].matrix.values), Math.abs(own.tables[3].matrix.values[0] - (own.tables[2].matrix.values[0] - mean[0]))), 1e-12);
  is("... a step before anything is learned needs none of them", (await preprocessing(model, test, { steps: [0, 1] })).panels.length, 2);
  const parted = await preprocessing(await pw.pipeline(pw.selectFeatures({ features: [3, 4, 5, 20, 21] }), pw.pls({ components: 1 })).fit(half), half);
  is("a line has a gap where a step left variables out", [Array.from(marksOf(parted, "lines")[1].x), Array.from(marksOf(parted, "lines")[1].y.slice(0, 7), Number.isNaN)], [[3, 4, 5, 6, 19, 20, 21].map((j) => d.axis[j]), [false, false, false, true, true, false, false]]);
  const wide = await preprocessing(await pw.pipeline(pw.snv(), pw.pls({ components: 1 })).fit(small(300, 5, { X: Float64Array.from({ length: 1500 }, (_, k) => Math.sin(k)) })), small(300, 5, { X: Float64Array.from({ length: 1500 }, (_, k) => Math.sin(k)) }), { colorBy: Array.from({ length: 300 }, (_, i) => i / 7) });
  sound("300 spectra", wide);
  is("of many spectra 200 are drawn, and it says so", [wide.info.numDrawn, wide.tables.map(({ columns }) => columns[0].values.length), /^200 of 300/.test(wide.note)], [200, [200, 200], true]);
  const id = "patworks:plot:Calibration";
  await refusedAs("without what the steps learned from", [[() => preprocessing(model, test), id, /MC learned from.*calibration: cal/], [() => preprocessing(model, new pw.Dataset({ ...half, X: half.X.map((v, k) => v + (k === 7)) })), id, /other values/], [() => preprocessing(model, half, { steps: 4 }), "patworks:plot:Steps", /to 3/], [() => preprocessing(pw.pipeline(pw.snv(), pw.pls({ components: 1 })), half), "patworks:plot:NotFitted"], [() => preprocessing(ofBands, bands), "patworks:plot:Model"], [() => preprocessing(model, half.window(1000, 1200)), "patworks:plot:Data"]]);
}

console.log(`\nplots.pipeline(): PATworks' own tests\n`);
{
  const { names, widths, range, selected, selectedName, kept, off } = plans.pipeline;
  const { pipeline: draw } = pw.plots;
  const d = data();
  const half = d.role("calibration");
  const template = pw.pipeline(pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), pw.snv(), pw.selectRange({ start: range[0], end: range[1] }), pw.meanCenter(), pw.pls({ components: 2 }));
  const model = await template.fit(half);
  const said = (figure, k) => column(figure.tables[0], "Said in the box")[k];
  const figure = await draw(model, half);
  sound("five steps", figure);
  const [table] = figure.tables;
  is("a box for the data and for each step, by its name and its settings", [column(table, "Name"), column(table, "Kind"), figure.info.numSteps, figure.info.orientation], [names, ["data", "preprocessing", "preprocessing", "selection", "preprocessing", "model"], 5, "vertical"]);
  is("... with the variables that go in and out, what is kept and what was learned", [column(table, "Out"), column(table, "Variables in"), column(table, "Range")[3], /kept 30 of 50/.test(said(figure, 3)), /mean spectrum/.test(said(figure, 4)), /explains X /.test(said(figure, 5))], [widths, [50, 50, 50, 50, 30, 30], "1100–1390 nm", true, true, true]);
  const predictions = (await model.predict(half)).values;
  within("... and the error of the model", Math.abs(figure.info.metrics.rmse[0] - Math.sqrt(predictions.reduce((sum, v, i) => sum + (v - half.y[i]) ** 2, 0) / 20)), 1e-10);
  const crossed = await draw(model, half, { predictions: Array.from(half.y, (v) => v + off) });
  within("predictions of a cross-validation give the RMSECV", Math.abs(crossed.info.metrics.rmsecv[0] - off), 1e-12);
  const cv = await pw.crossValidate(template, half, { folds: 4 });
  within("... also its result", Math.abs((await draw(model, half, { predictions: cv })).info.metrics.rmsecv[0] - cv.rmse), 1e-10);
  is("test samples have an RMSEP, samples of both kinds an RMSE", [(await draw(model, d.role("test"))).info.metrics.name, (await draw(model, d)).info.metrics.name], ["RMSEP", "RMSE"]);
  const alone = await draw(model);
  sound("without data", alone);
  is("without data the widths are those of the fit, and there is no error", [column(alone.tables[0], "Out"), alone.card, alone.info.metrics], [widths, [], null]);
  const lying = await draw(model, { orientation: "horizontal" });
  const boxes = (one) => marksOf(one, "boxes").at(-1);
  is("boxes lie side by side or one below the other", [boxes(lying).x0[1] > boxes(lying).x1[0], boxes(figure).y0[1] > boxes(figure).y1[0]], [true, true]);
  const labelled = new pw.Dataset({ ...half, classes: Array.from(half.y, (v) => (v > 5.5 ? "high" : "low")) });
  const chosen = await pw.pipeline(pw.snv(), pw.selectFeatures({ features: from0(selected) }), pw.plsda({ components: 2 })).fit(labelled);
  const ofClasses = await draw(chosen, labelled);
  sound("a classifier", ofClasses);
  is("a selection of several ranges, and a classifier with its classes and no error", [column(ofClasses.tables[0], "Name")[2], said(ofClasses, 2), /2 classes/.test(said(ofClasses, 3)), ofClasses.card], [selectedName, kept, true, []]);
  // What several selections kept, one after the other, and computed variables: against a fit of the steps alone.
  const steps = [pw.snv(), pw.foldPLSSelector({ topK: 30 }), pw.selectFeatures({ features: [...Array(20).keys()] }), pw.covSelSelector({ topK: 8 }), pw.meanCenter(), pw.pca({ numComponents: 3 })];
  const deep = await draw(await pw.pipeline(...steps, pw.pls({ components: 2 })).fit(half), half);
  sound("several selections, and a PCA", deep);
  is("each selection by what it kept of the one before", column(deep.tables[0], "Out"), [50, 50, 30, 20, 8, 8, 3, 2]);
  const more = await pw.fitSteps([pw.snv(), pw.meanCenter()], half);
  is("steps alone, a PCA alone, a model alone", [column((await draw(more)).tables[0], "Name"), column((await draw(ofBands)).tables[0], "Name"), column((await draw(await pw.pipeline(pw.pls({ components: 3 })).fit(half))).tables[0], "Name")], [["Spectra", "SNV", "MC"], ["Spectra", "PCA · 4 PC"], ["Spectra", "PLS · 3 LV"]]);
  for (const [what, last, on] of [["knnRegression", pw.knnRegression({ neighbors: 3 }), half], ["svr", pw.svr(), half], ["simca", pw.simca({ components: 2 }), labelled], ["knn", pw.knn({ neighbors: 3 }), labelled], ["mlr", pw.mlr(), half]]) sound(what, await draw(await pw.pipeline(pw.selectFeatures({ features: [1, 9, 25] }), last).fit(on), on));
  const two = await draw(await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(bothOf), bothOf);
  sound("two responses", two);
  is("each of several responses has its error, by its name", [two.info.metrics.responses, two.card.map((one) => one.split(":")[0])], [["Fat", "Water"], ["Fat", "Water"]]);
  await refusedAs("what is not fitted, or does not fit", [[() => draw(template, half), "patworks:plot:NotFitted"], [() => draw(half), "patworks:plot:Model"], [() => draw(model, half.window(1000, 1200)), "patworks:plot:Data"], [() => draw(model, half, { predictions: [1, 2] }), "patworks:plot:Predictions"], [() => draw(model, { predictions: cv }), "patworks:plot:Predictions"]]);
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
  await same("the loadings of a PCA as with one", (d) => pw.plots.loadings(pca, d));
  await same("the biplot of a PCA, coloured by the name of a response", (d) => pw.plots.biplot(pca, d, { colorBy: "Water" }));
  await same("the regions of a mask", (d) => pw.plots.regions(Array.from(d.axis, (v) => v < 1000), d));
  await same("the shares of a selection", (d) => pw.plots.stability(Array.from(d.axis, () => 0.5), d));
  await same("the contributions of a PCA", (d) => pw.plots.contributions(pca, d, { row: 1 }));
  await same("the correlation with the one that is named", (d) => pw.plots.correlation(d, { y: "Water" }));
  await told("a correlation asks with which", () => pw.plots.correlation(both), /^SEVERAL_RESPONSES.*data\.response\("Fat"\)/);
  is("several responses: each stands among the correlation loadings of a model of one", (await pw.plots.correlationLoadings(await pw.pipeline(pw.pls({ components: 2 })).fit(one), both)).info.responseNames, ["Fat", "Water"]);
  for (const name of ["loadings", "loadingsHeatmap", "scree", "biplot", "correlationLoadings"]) await told(`plots.${name}() of a model of several`, () => pw.plots[name](model, ...(name === "scree" ? [] : [both])), /^UNSUPPORTED_MODEL.*data\.response\("Fat"\)/);
  await told("the scores of a model of several", () => pw.plots.scores(model, both), /^UNSUPPORTED_MODEL.*data\.response\("Fat"\)/);
}

// ------------------------------------------------------ what a caller changes

const ofBeer = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
await called("plots.spectra(): the arguments of a call", (d) => pw.plots.spectra(d, { colorBy: "response" }), { data: cal });
await called("plots.scores(): the arguments of a call", (d) => pw.plots.scores(ofBeer, d, { colorBy: "response" }), { data: cal });
await called("plots.predicted(): the arguments of a call", (d) => pw.plots.predicted(ofBeer, d, { colorBy: "response" }), { data: cal });
const kindsOfBeer = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(thirds(cal));
await called("plots.loadings(): the arguments of a call", (d) => pw.plots.loadings(ofBeer, d, { exclude: [1400, 1500] }), { data: cal });
await called("plots.loadingsHeatmap(): the arguments of a call", (d) => pw.plots.loadingsHeatmap(ofBeer, d, { components: [1, 2] }), { data: cal });
await called("plots.scree(): the data of its model", async (d) => {
  const pca = await pw.pca({ numComponents: 3 }).fit(d);
  const figure = await pw.plots.scree(pca);
  pca.dispose();
  return figure;
}, { data: cal });
await called("plots.correlation(): the arguments of a call", (d) => pw.plots.correlation(d, { y: Array.from(cal.y) }), { data: cal });
await called("plots.biplot(): the arguments of a call", (d) => pw.plots.biplot(ofBeer, d, { colorBy: Array.from(cal.y) }), { data: cal });
// (Of a dataset with several responses all are among the correlation loadings.)
await called("plots.correlationLoadings(): the arguments of a call", (d) => pw.plots.correlationLoadings(ofBeer, d, { highlight: [1450], showResponses: false }), { data: cal });
await called("plots.coefficients(): the arguments of a call", (d) => pw.plots.coefficients(ofBeer, d, { exclude: [1400, 1500] }), { data: cal });
await called("plots.importance(): the arguments of a call", (d) => pw.plots.importance(ofBeer, d, { method: "sr" }), { data: cal });
await called("plots.contributions(): the arguments of a call", (d) => pw.plots.contributions(ofBeer, d, { row: 7 }), { data: cal });
// ------------------------------------------- results of the later families

const { later } = upstream;
/** Spectra of the tests that explain a known function, rows of a matrix. */
const spectraOf = (rows, axis, more = {}) => new pw.Dataset({ name: "known", axis: Float64Array.from(axis), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(rows.flat()), y: Float64Array.from(rows, () => 0), ids: rows.map((_, i) => `Q${i + 1}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i), responseName: "API", responseUnit: "mg", ...more });
/** The linear function of the spectra with these coefficients, for the functions that explain one. */
const linear = (beta, constant = 0) => ({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => constant + beta.reduce((sum, b, j) => sum + b * X[i * cols + j], 0));
const bands40 = [0, 10, 20, 30].map((k) => Array.from({ length: 10 }, (_, j) => k + j));

console.log(`\nplots.shapley(): PATworks' own tests\n`);
{
  const { beta, rows, background, parts, axis, low, high, first, few, absTol } = later.shapley;
  const { shapley: draw } = pw.plots;
  const query = spectraOf(rows, axis);
  const names = bands40.map((_, k) => `band ${k + 1}`);
  const result = await pw.permutationShapley(linear(beta, 2), query, spectraOf(background, axis), { variableGroups: bands40, variableGroupNames: names, numPermutations: 16 });
  const mean = (of) => names.map((_, k) => parts.reduce((sum, row) => sum + of(row[k]), 0) / parts.length);
  const figure = await draw(result, query);
  sound("a summary along the axis", figure);
  const [table] = figure.tables;
  const bars = marksOf(figure, "bars")[0];
  within("the mean of the absolute values, and that with the sign, of a known function", Math.max(apart(column(table, "Mean |Shapley value|"), mean(Math.abs)), apart(column(table, "Signed mean"), mean((v) => v))), absTol);
  is("each band where it lies, one bar for each", [figure.info.layout, column(table, "From"), column(table, "To"), column(table, "First column").map((j) => j + 1), bars.to.length, bars.colour, bars.at.map((v, k) => [v - bars.thick[k] / 2, v + bars.thick[k] / 2])], ["axis", low, high, first, 4, [1, 1, 1, 1], [[1000, 1095], [1095, 1195], [1195, 1295], [1295, 1390]]]);
  is("the axis, the unit, what was explained", [figure.panels[0].x.label, figure.panels[0].y.label, /16 permutations/.test(figure.subtitle), figure.info.numExplained, figure.info.baseValue, figure.info.kind], ["Wavelength (nm)", "Mean |Shapley value| (mg)", true, 4, result.baseValue, "shapley"]);
  const signed = await draw(result, query, { signed: true });
  sound("with the signed mean", signed);
  within("... the signed mean as a line", apart(marksOf(signed, "lines")[0].y, mean((v) => v)), absTol);
  is("... two entries in the legend", labels(signed), ["Mean |value|", "Signed mean"]);

  const third = await draw(result, query, { view: "sample", sample: "Q3" });
  sound("one sample", third);
  within("the parts of one sample, by its name", apart(column(third.tables[0], "Shapley value"), parts[2]), absTol);
  within("... add up to its prediction", Math.abs(third.info.accountingError), absTol);
  is("... what raises it is blue, what lowers it orange", [third.info.row, third.info.sample, third.info.prediction, marksOf(third, "bars")[0].colour, /Q3/.test(third.title), /^Base /.test(third.card[0])], [3, "Q3", result.prediction[2], parts[2].map((v) => (v < 0 ? 2 : 1)), true, true]);
  within("... by its number, without the data", apart(column((await draw(result, { view: "sample", sample: 2 })).tables[0], "Shapley value"), parts[1]), absTol);
  is("without the data the axis is that of the result", (await draw(result)).panels[0].x, figure.panels[0].x);

  const plainAxis = [1, 2, 3, 4, 5];
  const bare = { axisName: "", axisUnit: "", responseUnit: "" };
  const small5 = await pw.permutationShapley(linear(few.weights), spectraOf(few.rows, plainAxis, bare), spectraOf(few.background, plainAxis, bare), { variableGroupNames: few.names, numPermutations: 8 });
  const sorted = await draw(small5);
  sound("few variables", sorted);
  const order = [0, 1, 2, 3, 4].sort((a, b) => few.mean[b] - few.mean[a]);
  within("few variables as bars, the largest on top", apart(marksOf(sorted, "bars")[0].to, order.map((k) => few.mean[k])), absTol);
  is("... by their names", [sorted.info.layout, sorted.panels[0].y.categories, sorted.panels[0].y.domain[0] > sorted.panels[0].y.domain[1], sorted.panels[0].x.label], ["bars", order.map((k) => few.names[k]), true, "Mean |Shapley value|"]);
  const local = marksOf(await draw(small5, { view: "sample" }), "bars")[0];
  is("... of one sample by size, whatever the sign", [local.to.every((v, k) => k === 0 || Math.abs(v) <= Math.abs(local.to[k - 1])), local.colour], [true, Array.from(local.to, (v) => (v < 0 ? 2 : 1))]);

  const response = linear(beta)(spectraOf([...rows, ...background], axis));
  const whole = spectraOf([...rows, ...background], axis, { y: Float64Array.from(response) });
  const importance = await pw.permutationImportance(linear(beta), whole, { variableGroups: bands40, variableGroupNames: names, numRepeats: 3 });
  const ofScore = await draw(importance, whole);
  sound("permutation importance", ofScore);
  const spans = marksOf(ofScore, "errors")[0];
  is("the importance and its deviation are those of the result", [same(column(ofScore.tables[0], "Δ RMSE when permuted"), importance.meanImportance), same(column(ofScore.tables[0], "SD"), importance.standardDeviation), ofScore.panels[0].y.label, spans.x.length, /^Baseline RMSE/.test(ofScore.card[0])], [true, true, "Δ RMSE when permuted (mg)", 4, true]);
  within("... with one deviation to each side", apart(Array.from(spans.high, (v, k) => v - spans.low[k]), Array.from(importance.standardDeviation, (v) => 2 * v)), 1e-14);

  // plotting of explain.plotImportance
  const { values, mean: averaged, sd } = later.importance;
  const two = await pw.permutationShapley(linear([1, -1]), spectraOf([[3, 4], [1, 2]], [1300, 1400]), spectraOf([[0, 0], [1, 1]], [1300, 1400]), { numPermutations: 5 });
  const both = await draw(two, { layout: "axis" });
  sound("two variables on an axis", both);
  within("explain.plotImportance: values, their means and the deviation between the samples", Math.max(apart(two.values.flatMap((row) => Array.from(row)), values.flat()), apart(column(both.tables[0], "Mean |Shapley value|"), averaged), apart(column(both.tables[0], "SD"), sd)), 1e-12);
  is("... a variable without a name of its own stands by its place", column(both.tables[0], "Variable"), ["1300", "1400"]);
  const third24 = Array.from({ length: 8 }, (_, i) => Array.from({ length: 200 }, (_, j) => ((i * 200 + j) % 17) / (j + 3)));
  const wide = spectraOf(third24, Array.from({ length: 200 }, (_, j) => 2500 - 7 * j), { y: Float64Array.from(third24, (row) => row[2]) });
  const single = await pw.permutationImportance(({ X, rows: n, cols }) => Array.from({ length: n }, (_, i) => X[i * cols + 2]), wide, { numRepeats: 2 });
  const line = await draw(single, wide);
  sound("many variables, one by one", line);
  const drawn = marksOf(line, "lines")[0];
  is("many variables are a line with a band, and only the one in use counts", [drawn.x.length, marksOf(line, "band").length, drawn.y[2] > 0, drawn.y.filter((v) => v !== 0).length, line.panels[0].x.domain], [200, 1, true, 1, [2500, 1107]]);
  const cut = await draw(single, { layout: "bars" });
  sound("many bars", cut);
  is("... of many bars the 40 largest are drawn, and it says so", [marksOf(cut, "bars")[0].to.length, /40 largest of 200/.test(cut.note), cut.tables[0].columns[0].values.length], [40, true, 200]);
  const scattered = await pw.permutationImportance(linear(beta), whole, { variableGroups: [[0, 1, 2, 20, 21], [30, 35]], numRepeats: 2 });
  const parted = await draw(scattered);
  sound("groups in parts", parted);
  is("a group in parts has a bar for each", [marksOf(parted, "bars")[0].rows, column(parted.tables[0], "Group")], [[0, 0, 1, 1], ["group_1", "group_2"]]);
  is("... one of neighbours is called by where they lie", column((await draw(await pw.permutationImportance(linear(beta), whole, { variableGroups: bands40, numRepeats: 2 }))).tables[0], "Group"), ["1000 – 1090", "1100 – 1190", "1200 – 1290", "1300 – 1390"]);
  // A real model, of a dataset of two responses the one that is asked for.
  const fat = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(bothOf);
  const water = await draw(await pw.permutationImportance(fat, bothOf, { response: 1, variableGroups: [[...Array(400).keys()]], numRepeats: 2 }), bothOf);
  sound("the second of two responses", water);
  check("of two responses the figure names the one that was explained", water.subtitle.startsWith("Water  ·  PLS"), water.subtitle);
  const labelled = new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v > 11 ? "strong" : "light")) });
  const kinds = await pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(labelled);
  const score = await draw(await pw.permutationShapley(kinds, labelled.take([0, 1]), labelled.take([2, 3, 4]), { variableGroups: [[...Array(400).keys()], Array.from({ length: 526 }, (_, j) => 400 + j)], classLabel: "strong", numPermutations: 2 }), labelled, { view: "sample" });
  sound("the score of a class", score);
  check("of a classifier it is the score of a class, not the response", /strong/.test(score.subtitle) && !/extract/i.test(score.subtitle) && score.panels[0].y.label === "Shapley value", [score.subtitle, score.panels[0].y.label].join());
  await refusedAs("another result, sample or view", [[() => draw({ x: 1 }), "patworks:plot:ExplanationResult"], [() => draw(query), "patworks:plot:ExplanationResult"], [() => draw(importance, whole, { view: "sample" }), "patworks:plot:View"], [() => draw(result, query, { view: "sample", sample: "nope" }), "patworks:plot:Sample"], [() => draw(result, { view: "sample", sample: 9 }), "patworks:plot:Sample"], [() => draw(result, cal), "patworks:plot:Axis"], [() => draw(pw.permutationImportance(linear(beta), whole)), "patworks:plot:ExplanationResult", /write await/]]);
  const missed = [];
  for (const [options, told] of [[{ sample: 1 }, /view: "sample"/], [{ signed: true, view: "sample" }, /signed/], [{ layout: "x" }, /"auto", "axis" or "bars"/], [{ units: "mg" }, /units/]]) if (!told.test(await refusal(() => draw(result, options)))) missed.push(options);
  is("options without a meaning are refused", missed, []);
}

console.log(`\nplots.effects(): PATworks' own tests\n`);
{
  const { slopes, absTol } = later.effects;
  const { effects: draw } = pw.plots;
  const beta = later.shapley.beta.map((v, j) => slopes[j + 1] ?? v);
  const d = spectraOf([...later.shapley.background], later.shapley.axis);
  const f = linear(beta, 1);
  const pdp = await pw.partialDependence(f, d, { feature: 2, numGridPoints: 7 });
  const figure = await draw(pdp, d);
  sound("a partial dependence", figure);
  const [table, samples] = figure.tables;
  is("the curve is that of the result, with a line for each sample", [same(column(table, "Value"), pdp.grid), same(column(table, "Effect"), pdp.partialDependence), figure.info.numICE, figure.info.centered, figure.info.kinds, samples.columns[0].values], [true, true, 12, false, ["PDP"], d.ids]);
  within("... each as in the result", Math.max(...pdp.ice.map((row, i) => apart(rowOf(samples, i), row))), 0);
  within("... and spans the slope times the values", Math.abs(figure.info.ranges[0] - slopes[3] * (pdp.grid.at(-1) - pdp.grid[0])), absTol);
  const ticks = marksOf(figure, "lines").at(-1);
  is("a stroke at each value in the data", [...new Set(ticks.x)], Array.from({ length: 12 }, (_, i) => d.X[i * d.cols + 2]).sort((a, b) => a - b));
  is("the names", [figure.panels[0].x.label, figure.panels[0].y.label, figure.title], ["Value at wavelength 1020 nm", "Predicted API (mg)", "Partial dependence"]);
  const sixth = await pw.partialDependence(f, d, { feature: 5, numGridPoints: 9 });
  const ale = await pw.accumulatedLocalEffects(f, d, { feature: 5, numBins: 6 });
  const pair = await draw([sixth, ale], d);
  sound("PDP and ALE", pair);
  const level = sixth.partialDependence.reduce((a, b) => a + b, 0) / 9;
  within("beside an ALE the PDP is moved to a mean of zero, with its lines", Math.max(apart(column(pair.tables[0], "Effect"), [...Array.from(sixth.partialDependence, (v) => v - level), ...ale.effects]), apart(rowOf(pair.tables[1], 0), Array.from(sixth.ice[0], (v) => v - level))), absTol);
  is("... the ALE at the middle of its bins, two in the legend and a line at zero", [same(column(pair.tables[0], "Value").slice(9), ale.binCenters), labels(pair).slice(0, 2), marksOf(pair, "rule")[0].at, pair.panels[0].y.label, pair.title], [true, ["PDP", "ALE"], 0, "Centred effect (mg)", "Partial dependence and accumulated local effects"]);
  const alone = await draw(sixth, { ice: false });
  sound("without lines and data", alone);
  is("ice: false and no data leave the curve alone", [marksOf(alone, "lines").length, alone.info.numICE, alone.tables.length], [1, 0, 1]);
  is("centered and rug by hand", [(await draw(sixth, d, { centered: true })).info.centered, (await draw([sixth, ale], d, { centered: false })).info.centered, marksOf(await draw(sixth, d, { rug: false }), "lines").length], [true, false, 2]);
  const some = await draw(sixth, { maxICE: 5 });
  is("maxICE: so many lines, spread over all, and the note says so", [some.info.numICE, marksOf(some, "lines")[0].rows, /5 of 12/.test(some.note), some.tables[1].columns[0].values.length], [5, [0, 3, 6, 8, 11], true, 12]);
  const holes = await pw.accumulatedLocalEffects(f, d, { feature: 5, edges: [-9, -8, -7, 9] });
  const open = await draw(holes, d);
  sound("bins without a sample", open);
  is("a bin without a sample is a gap, and the note says so", [open.info.hasGaps, /gap/.test(open.note), Array.from(column(open.tables[0], "Effect")).map(Number.isNaN)], [true, true, Array.from(holes.effects, Number.isNaN)]);
  const other = await pw.partialDependence(f, d, { feature: 9, numGridPoints: 4 });
  const variables = await draw([sixth, other], d);
  sound("two variables", variables);
  is("two variables on one axis", [variables.info.features, variables.panels[0].x.label], [[5, 9], "Value of the variable"]);
  const still = spectraOf(later.shapley.background.map((row) => row.map((v, j) => (j === 5 ? 1 : v))), later.shapley.axis);
  sound("a variable that never changes", await draw([await pw.partialDependence(f, still, { feature: 5 }), await pw.accumulatedLocalEffects(f, still, { feature: 5 })], still));
  const two = await pw.pipeline(pw.pls({ components: 2 })).fit(bothOf);
  const [fat, water] = [await pw.partialDependence(two, bothOf, { feature: 5, response: 0, numGridPoints: 4 }), await pw.partialDependence(two, bothOf, { feature: 5, response: 1, numGridPoints: 4 })];
  is("of two responses the one that was explained; both together are refused", [(await draw(water, bothOf)).panels[0].y.label.startsWith("Predicted Water"), /^SEVERAL_RESPONSES.*Fat, Water/.test(await refusal(() => draw([fat, water])))], [true, true]);
  await refusedAs("too many variables, and what is no effect", [[() => draw([pdp, sixth, other]), "patworks:plot:Features"], [() => draw({ a: 1 }), "patworks:plot:EffectsResult"], [() => draw([]), "patworks:plot:EffectsResult"], [() => draw(pdp, d.window(1100, 1200)), "patworks:plot:Data"], [() => draw([pdp, pw.partialDependence(f, d)]), "patworks:plot:EffectsResult", /write await/]]);
}

console.log(`\nplots.embedding(): PATworks' own tests, and NumPy\n`);
{
  const { X, axis, classes, chance, absTol } = later.embedding;
  const { embedding: draw } = pw.plots;
  const d = spectraOf(X, axis, { ids: X.map((_, i) => `K${i + 1}`), classes });
  const options = { numNeighbors: 5, maxIterations: 60, transformEpochs: 20, seed: 3 };
  const umap = await pw.umap(options).fit(d);
  const at = (flat, c) => Float64Array.from({ length: flat.length / 2 }, (_, i) => flat[2 * i + c]);
  const figure = await draw(umap, d, { colorBy: "class" });
  sound("a map coloured by class", figure);
  const [table] = figure.tables;
  is("the samples of the map where they are", [figure.info.isTraining, same(column(table, "UMAP 1"), at(umap.embedding, 0)), same(column(table, "UMAP 2"), at(umap.embedding, 1)), column(table, "Sample"), /5 neighbours.*min dist 0\.1/.test(figure.subtitle), figure.info.settings, figure.legend.length], [true, true, true, d.ids, true, { numNeighbors: 5, minDist: 0.1 }, 3]);
  /** Every distance sorted: the way of PATworks' test. */
  const brute = (points, groups, k) => points.map((p, i) => points.map((q, j) => [Math.hypot(p[0] - q[0], p[1] - q[1]), j]).filter(([, j]) => j !== i).sort(([a, i1], [b, j1]) => a - b || i1 - j1).slice(0, k).filter(([, j]) => groups[j] === groups[i]).length / k);
  const expected = brute(matrixOf(umap.embedding, 2), classes, 5);
  within("the neighbours of the same class, every distance sorted", Math.max(apart(column(table, "Neighbours alike"), expected), Math.abs(figure.info.purity - expected.reduce((a, b) => a + b, 0) / 30), Math.abs(figure.info.chancePurity - chance)), absTol);
  check("... stand under the figure, with chance", /^5 nearest on the map: \S+ % of the same class, 31 % by chance$/.test(figure.card[0]), figure.card[0]);
  const coordinates = await umap.transform(d);
  const plain = await draw(coordinates, d, { colorBy: "class" });
  sound("coordinates alone", plain);
  is("the same from its coordinates, in every form", [plain.panels[0].x.label, plain.info.purity, plain.info.isTraining, ...(await Promise.all([{ X: umap.embedding, rows: 30, cols: 2 }, matrixOf(umap.embedding, 2)].map((one) => draw(one, d, { colorBy: "class" })))).map(({ info }) => info.purity)], ["Embedding 1", figure.info.purity, false, figure.info.purity, figure.info.purity]);
  const free = await draw(umap, { colorBy: X.map((_, i) => i / 7) });
  sound("without data", free);
  is("without data the samples it was made from, on a scale", [free.info.isTraining, free.info.colorKind, free.info.purity, /the samples of the map, n = 30/.test(free.subtitle)], [true, "continuous", NaN, true]);
  const { points, groups, neighbors, shares, purity, chance: byChance } = reference.map;
  const made = await draw({ X: Float64Array.from(points.flat()), rows: 60, cols: 2 }, { colorBy: groups, neighbors });
  sound("samples without a group", made);
  within("against NumPy, samples without a group left out", Math.max(...Array.from(column(made.tables[0], "Neighbours alike"), (v, i) => (shares[i] === null ? (Number.isNaN(v) ? 0 : 1) : Math.abs(v - shares[i]))), Math.abs(made.info.purity - purity), Math.abs(made.info.chancePurity - byChance)), 1e-12);
  is("of three samples each has two others", (await draw([[0, 0], [1, 0], [0, 2]], { colorBy: ["a", "a", "b"] })).info.numNeighbors, 2);

  const fresh = d.take([0, 1, 2, 3]);
  const shifted = new pw.Dataset({ ...fresh, X: fresh.X.map((v) => v + 0.01), ids: ["n1", "n2", "n3", "n4"] });
  const placed = await draw(umap, shifted, { showReference: true });
  sound("new samples", placed);
  const [behind, before] = marksOf(placed, "points");
  is("new samples where umap() puts them, among those of the map", [placed.info.isTraining, same(column(placed.tables[0], "UMAP 1"), at((await umap.transform(shifted)).scores, 0)), same(column(placed.tables[1], "UMAP 2"), at(umap.embedding, 1)), behind.x.length, before.x.length, labels(placed), /new samples/.test(placed.subtitle)], [false, true, true, 30, 4, ["Samples of the map", "New samples"], true]);
  const chain = await pw.fitSteps([pw.meanCenter(), pw.umap(options)], d);
  const piped = await draw(chain, d);
  sound("behind steps", piped);
  is("behind other steps the samples of the map are known too", [piped.info.isTraining, /MC/.test(piped.subtitle), same(column(piped.tables[0], "UMAP 1"), at(chain.stepDetails.at(-1).embedding, 0)), (await draw(chain)).info.isTraining], [true, true, true, true]);
  const tsne = await pw.tsne(d, { perplexity: 5, maxIterations: 200, exaggerationIterations: 50, learningRate: 50, seed: 3 });
  const other = await draw(tsne, d, { colorBy: "class" });
  sound("t-SNE", other);
  is("t-SNE", [other.panels[0].x.label, same(column(other.tables[0], "t-SNE 2"), at(tsne.embedding, 1)), other.info.settings.perplexity, /perplexity 5/.test(other.subtitle)], ["t-SNE 1", true, 5, true]);
  const pca = await pw.pca({ numComponents: 2 }).fit(d);
  await refusedAs("new samples on a t-SNE, and what is no map", [[() => draw(tsne, d.take([0, 1, 2, 3, 4])), "patworks:plot:Transductive"], [() => draw(tsne, { components: [1, 3] }), "patworks:plot:Components"], [() => draw(pca), "patworks:plot:EmbeddingModel"], [() => draw(pw.umap()), "patworks:plot:EmbeddingModel"], [() => draw(pw.umap(options).fit(d)), "patworks:plot:EmbeddingModel", /write await/], [() => draw([[0], [0], [1]]), "patworks:plot:Embedding"], [() => draw([[0, 0], [1, 1]], d), "patworks:plot:Data"], [() => draw([[0, 0], [1, 1]], { showReference: true }), "patworks:plot:Reference"], [() => draw(umap, { colorBy: "class" }), "patworks:plot:ColorBy"]]);
  check("a map that was made of other samples is told from its coordinates", /patworks:plot:Data/.test(await refusal(() => draw(coordinates, d.take([...Array(30).keys()].reverse())))));
}

console.log(`\nplots.multiwayLoadings(): PATworks' own test\n`);
{
  const { multiwayLoadings: draw } = pw.plots;
  const { axis } = later.multiway;
  const wave = (n, r, by) => Array.from({ length: n * r }, (_, k) => 1 + Math.sin(by * (k + 1)));
  const [A, B, C] = [wave(6, 2, 1.3), wave(5, 2, 0.7), wave(12, 2, 2.1)];
  const array = { data: Array.from({ length: 360 }, (_, k) => { const [i, j, l] = [Math.floor(k / 60), Math.floor(k / 12) % 5, k % 12]; return [0, 1].reduce((sum, r) => sum + A[2 * i + r] * B[2 * j + r] * C[2 * l + r], 0.001 * Math.sin(97 * k)); }), shape: [6, 5, 12] };
  const model = await pw.parafac({ numComponents: 2, sampleMode: 3 }).fit(array);
  const columns = ({ X, rows, cols }) => Array.from({ length: cols }, (_, c) => Array.from({ length: rows }, (_, i) => X[i * cols + c]));
  const figure = await draw(model, { mode: 2, axis, axisLabel: "Emission (nm)" });
  sound("a mode of a PARAFAC", figure);
  is("the profiles of the mode, a line for each component", [rowOf(figure.tables[0], 0), rowOf(figure.tables[0], 1), column(figure.tables[0], "Component"), labels(figure), figure.panels[0].x.label, figure.panels[0].x.domain, figure.info.modeSize], [...columns(model.factors[1]), [1, 2], ["Component 1", "Component 2"], "Emission (nm)", [300, 380], 5]);
  const scores = await draw(model, { mode: 3 });
  sound("the samples", scores);
  is("the first mode without samples; that of the samples has their scores", [(await draw(model)).info.mode, scores.title, scores.panels[0].x.label, marksOf(scores, "points").length], [1, "Scores (mode 3)", "Sample", 2]);
  const tucker = await pw.tucker({ ranks: [2, 2, 2], sampleMode: 3 }).fit(array);
  const ofTucker = await draw(tucker, { mode: 1, components: 2 });
  sound("a Tucker", ofTucker);
  is("tucker(), one component, in the colour of its number", [rowOf(ofTucker.tables[0], 0), marksOf(ofTucker, "lines")[0].colour, /ranks 2, 2, 2/.test(ofTucker.subtitle)], [columns(tucker.factors[0])[1], [2], true]);
  const labelled = await pw.parafac({ numComponents: 2, sampleMode: 3 }).fit({ ...array, labels: [["a", "b", "c", "d", "e", "f"], [380, 360, 340, 320, 300], Array.from({ length: 12 }, (_, i) => `S${i}`)] });
  const [first, second, third] = [await draw(labelled), await draw(labelled, { mode: 2 }), await draw(labelled, { mode: 3 })];
  for (const [what, one] of [["names along a mode", first], ["a falling axis", second], ["named samples", third]]) sound(what, one);
  is("the labels of the array are the axis, names where they are text", [first.panels[0].x.categories, second.panels[0].x.domain, third.panels[0].x.categories[11]], [["a", "b", "c", "d", "e", "f"], [380, 300], "S11"]);
  const mixed = await draw(model, { mode: 2, axis: [3, 1, 2, 5, 4] });
  sound("an axis in no order", mixed);
  is("... entries in no order are drawn in that of the axis", Array.from(marksOf(mixed, "lines")[0].x), [1, 2, 3, 4, 5]);
  const id = "patworks:plot:MultiwayModel";
  await refusedAs("another mode, axis or model", [[() => draw(model, { mode: 4 }), "patworks:plot:Mode"], [() => draw(model, { mode: 2, axis: [1, 2] }), "patworks:plot:Axis"], [() => draw(model, { components: 3 }), "patworks:plot:Components"], [() => draw(pw.parafac({ numComponents: 2 })), id], [() => draw(cal), id], [() => draw(pw.parafac({ numComponents: 2 }).fit(array)), id, /write await/]]);
}

console.log(`\nplots.targetDetection(): PATworks' own tests, and a real detection\n`);
{
  const { result: given, maps, rows: byRow } = later.detection;
  const { targetDetection: draw } = pw.plots;
  const result = (more = {}) => ({ ...given, scores: { X: Float64Array.from(given.scores.flat()), rows: 6, cols: 2 }, qResiduals: Float64Array.from(given.qResiduals), ...more });
  const nulls = (list) => Array.from(list, (v) => (Number.isNaN(v) ? null : v));
  const figure = await draw(result(), { target: 2 });
  sound("an image", figure);
  const cells = marksOf(figure, "cells");
  is("score, decision and Q of the second target, every pixel in its place", [nulls(cells[0].values), Array.from(cells[1].codes, (code) => code + 1), nulls(cells[2].values)], [maps.score, maps.decision, maps.q]);
  is("... rows counted downwards, the limit in the title", [figure.panels[0].y.domain, figure.panels[2].title, figure.title, cells[0].names[1]], [[2.5, 0.5], "Q residual (limit 4.5)", "PS", "Row 1, column 2"]);
  const list = await draw(result({ imageSize: null }));
  sound("spectra by their number", list);
  const [score, decision, q] = ["Score", "Decision", "Q"].map((name) => column(list.tables[0], name));
  is("without an imageSize by the number of the spectrum, with the limit of Q", [nulls(score), decision.map((call) => ["clutter", "possible", "detected", "no-call", "excluded"].indexOf(call) + 1), marksOf(list, "rule")[0].at, list.panels[1].y.categories, Number.isNaN(q[5])], [byRow.score, byRow.decision, given.qLimit, ["clutter", "possible", "detected", "no-call", "excluded"], true]);
  is("a target by its name", (await draw(result(), { target: "PS" })).tables, figure.tables);
  await refusedAs("another target, size, call or result", [[() => draw(result(), { target: 3 }), "patworks:plotting:PlotTarget"], [() => draw(result({ imageSize: [3, 3] })), "patworks:plotting:PlotImageSize"], [() => draw(result({ classifications: Array(6).fill(["what", "what"]) })), "patworks:plotting:PlotClass"], [() => draw({}), "patworks:plotting:PlotResult"], [() => draw(result({ targetNames: ["one"] })), "patworks:plotting:PlotResult"]]);
  // 12 x 10 pixels, a target in three of them.
  const target = Array.from({ length: 30 }, (_, j) => 0.2 + Math.exp(-(((j - 15) / 2) ** 2)));
  const at = [15, 16, 70];
  const pixels = Array.from({ length: 120 }, (_, i) => target.map((v, j) => 1 + 0.3 * (1 + Math.sin(i)) * (j / 30) + 0.01 * Math.sin(12.9898 * (i * 30 + j)) * (((i * 31 + j * 17) % 13) / 13) + (at.includes(i) ? 0.5 * v : 0)));
  const mask = pixels.map((_, i) => i !== 119);
  const found = await pw.iterativeTargetDetection(pixels, [target], { imageSize: [12, 10], mask, targetNames: ["polymer"] });
  for (const [what, one] of [["found in a scene", found], ["of a fitted detector", await pw.applyTargetDetection(found.model, pixels, { imageSize: [12, 10], mask })], ["in strips", await pw.scoreTargetTiles(found.model, pixels, { imageSize: [12, 10], mask, tileHeight: 5 })], ["of a dataset", await pw.applyTargetDetection(found.model, pixels)]]) {
    const drawn = await draw(one);
    sound(what, drawn);
    const { counts } = drawn.info;
    const [table] = drawn.tables;
    is(`${what}: the calls and the numbers of the result`, [counts.detected >= 3, column(table, "Decision"), column(table, "Score").every((v, i) => (one.classifications[i][0] === "excluded" ? Number.isNaN(v) : v === one.scores.X[i]))], [true, one.classifications.map(([call]) => call), true]);
  }
  const spot = marksOf(await draw(found), "cells")[1];
  is("a real pixel lies in its row and column", at.map((i) => spot.codes[(i % 12) * 10 + Math.floor(i / 12)]), [2, 2, 2]);
}

console.log(`\nplots.methodPerformance(): PATworks' own test, and two conditions\n`);
{
  const { reference: levels, bias, scatter } = later.performance;
  const { methodPerformance: draw } = pw.plots;
  const study = levels.flatMap((level, k) => scatter.map((v, i) => ({ Reference: level, Result: level + bias[k] + v, ReportID: `${level}-${i + 1}`, Condition: "standard" })));
  const assessment = await pw.assessMethodPerformance(study, { units: "mg/mL", independentUnit: "ReportID", biasLimit: 0.4, errorLimit: 1 });
  const figure = await draw(assessment);
  sound("a study of one laboratory", figure);
  const [table, precision, results] = figure.tables;
  within("the mean error at each level", apart(column(table, "Mean error"), bias), 1e-12);
  is("... with the intervals of the assessment, and every result", [same(column(table, "Prediction interval from"), assessment.levels.map((row) => row.futureLower)), column(results, "Error").length, figure.panels.length, figure.panels[0].x.label, marksOf(figure, "rule").filter(({ dash }) => dash).map(({ at }) => at)], [true, 20, 2, "Reference (mg/mL)", [1, -1]]);
  is("what the study cannot tell says so, with the reason", [Array.from(column(precision, "SD")).every(Number.isNaN), marksOf(figure, "boxes")[0].text, /not enough evidence for scan/.test(figure.note), figure.subtitle], [true, Array(4).fill(["N/E"]), true, `standard  ·  ${assessment.conclusion}`]);
  const nested = [];
  for (const condition of ["cold", "warm"]) for (const lab of ["A", "B", "C"]) for (const day of [1, 2, 3]) for (const level of [80, 100, 120]) for (const p of ["a", "b"]) for (const scan of [1, 2]) nested.push({ Condition: condition, Reference: level, Result: level + (condition === "warm" ? 2 : 0) + Math.sin(7 * lab.charCodeAt(0)) + 0.5 * Math.sin(31 * day + lab.charCodeAt(0)) + 0.3 * Math.sin(17 * nested.length), Lab: lab, Day: lab + day, Preparation: [condition, lab, day, level, p].join("-"), ReportID: [condition, lab, day, level, p].join("-") });
  const full = await pw.assessMethodPerformance(nested, { units: "mg", scope: "intermediate", scansPerResult: 2, projectedErrorLimit: 5, precisionLimit: 2, numSimulations: 50, independentUnit: "Lab" });
  const [cold, warm] = [await draw(full), await draw(full, { condition: "warm" })];
  sound("the first condition", cold);
  sound("the second condition", warm);
  const own = (list) => list.filter(({ condition }) => condition === "warm");
  is("a condition by its name, the first without one", [cold.info.condition, same(column(warm.tables[1], "SD"), own(full.precision).map(({ sd }) => sd)), same(column(warm.tables[1], "to"), own(full.precision).map(({ upper }) => upper)), same(column(warm.tables[0], "Projected error from"), own(full.levels).map((row) => row.projectedLower)), marksOf(warm, "lines").filter(({ dash }) => dash)[0].count, warm.panels[1].title], ["cold", true, true, true, 2, "Precision (2 scans per result)"]);
  const bare = await draw(await pw.assessMethodPerformance({ Result: [1, 2, 3] }));
  sound("results without a reference", bare);
  is("without a reference value there is no level, and the note says so", [bare.tables[0].columns[0].values.length, /3 results without a reference value/.test(bare.note)], [0, true]);
  await refusedAs("another condition or result", [[() => draw(full, { condition: "hot" }), "patworks:validation:Condition"], [() => draw({}), "patworks:validation:Assessment"], [() => draw(pw.assessMethodPerformance(nested)), "patworks:validation:Assessment", /write await/]]);
}


const shares = Array.from(cal.axis, (_, j) => (j % 11) / 10);
await called("plots.stability(): the arguments of a call", (d) => pw.plots.stability(shares, d, { threshold: 0.7 }), { data: cal });
await called("plots.regions(): the arguments of a call", (d) => pw.plots.regions(shares.map((v) => v > 0.7), d), { data: cal });
const resampled = await pw.bootstrapPLS(2, cal, { numBootstraps: 50, method: "percentile", quantities: ["reg", "vip", "scores"] });
await called("plots.bootstrap(): the arguments of a call", (d) => pw.plots.bootstrap(resampled, d, { quantity: "reg" }), { data: cal });
const divided = await pw.makeSplits(40, { numFolds: 5 });
await called("plots.splits(): the arguments of a call", (d) => pw.plots.splits(divided, d, { groupBy: Array.from(cal.y, (v) => Math.round(v)) }), { data: cal });
await called("plots.cvSchemes(): the arguments of a call", (d) => pw.plots.cvSchemes(d, { mine: divided, blinds: divided.splits }, { groupBy: Array.from(cal.y, (v) => Math.round(v)) }), { data: cal });
const searched = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3], cal, { folds: 5 });
await called("plots.cvCurve(): the arguments of a call", (d) => pw.plots.cvCurve(searched, d), { data: cal });
await called("plots.candidates(): the arguments of a call", (d) => pw.plots.candidates(searched, d, { compare: searched }), { data: cal });
await called("plots.searchPath(): the arguments of a call", () => pw.plots.searchPath(searched, { topK: 3 }), { data: cal });
await called("plots.tuning(): the arguments of a call", (d) => pw.plots.tuning(searched, d, { parameters: ["components"] }), { data: cal });
const screened = await pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2], cal);
await called("plots.screening(): the arguments of a call", (d) => pw.plots.screening(screened, d, { panels: "all" }), { data: cal });
await called("plots.preprocessing(): the arguments of a call", (d) => pw.plots.preprocessing(ofBeer, d, { colorBy: Array.from(cal.y) }), { data: cal });
await called("plots.pipeline(): the arguments of a call", (d) => pw.plots.pipeline(ofBeer, d, { predictions: Array.from(cal.y) }), { data: cal });
const halves = [[...Array(463).keys()], Array.from({ length: 463 }, (_, j) => 463 + j)];
const parts = await pw.permutationShapley(ofBeer, cal.take([0, 1, 2]), cal.take([3, 4]), { variableGroups: halves, numPermutations: 2 });
await called("plots.shapley(): the arguments of a call", (d) => pw.plots.shapley(parts, d, { view: "sample", sample: 2 }), { data: cal });
const effect = await pw.partialDependence(ofBeer, cal, { feature: 200, numGridPoints: 4 });
await called("plots.effects(): the arguments of a call", (d) => pw.plots.effects([effect], d), { data: cal });
const mapped = await pw.umap({ numNeighbors: 4, maxIterations: 10 }).fit(cal);
await called("plots.embedding(): the arguments of a call", (d) => pw.plots.embedding(mapped, d, { colorBy: Array.from(cal.y, (v) => (v > 11 ? "strong" : "light")) }), { data: cal });
const cube = await pw.parafac({ numComponents: 1 }).fit({ data: Array.from({ length: 60 }, (_, k) => 1 + Math.sin(k)), shape: [5, 4, 3] });
await called("plots.multiwayLoadings(): the arguments of a call", () => pw.plots.multiwayLoadings(cube, { axis: [1, 2, 3, 4] }), { data: cal });
const onTarget = { scores: { X: Float64Array.from([1, 6, 3, 0]), rows: 4, cols: 1 }, classifications: [["clutter"], ["detected"], ["possible"], ["excluded"]], targetNames: ["one"], qResiduals: Float64Array.from([1, 2, 1, 0]), qLimit: 3, imageSize: [2, 2] };
await called("plots.targetDetection(): the arguments of a call", () => pw.plots.targetDetection(onTarget), { data: cal });
const assessed = await pw.assessMethodPerformance({ Reference: [1, 1, 2, 2, 3, 3], Result: [1.1, 0.9, 2, 2.1, 3, 2.8] }, { independentUnit: "ScanID" });
await called("plots.methodPerformance(): the arguments of a call", () => pw.plots.methodPerformance(assessed), { data: cal });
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
  const chosen = { selectionFrequency: Float64Array.from(shares), threshold: 0.8, axis: cal.axis.slice(), successfulResamples: 10 };
  const search = await pw.intervalPLSSearch(cal, { width: 200, components: 2, folds: 4 });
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
    "loadings(pca)": () => pw.plots.loadings(pca, { exclude: [1400, 1500] }),
    "loadings(pls-da, data)": () => pw.plots.loadings(kindsOfBeer, cal),
    "loadingsHeatmap(model)": () => pw.plots.loadingsHeatmap(ofBeer),
    "scree(pca)": () => pw.plots.scree(pca, { threshold: 0.9 }),
    "scree(model)": () => pw.plots.scree(ofBeer),
    "correlation(data)": () => pw.plots.correlation(cal),
    "correlation(model, data)": () => pw.plots.correlation(ofBeer, cal),
    "biplot(pca, data)": () => pw.plots.biplot(pca, cal),
    "biplot(model)": () => pw.plots.biplot(ofBeer, { maxVariables: "all" }),
    "correlationLoadings(model, data)": () => pw.plots.correlationLoadings(ofBeer, cal),
    "correlationLoadings(pca, data)": () => pw.plots.correlationLoadings(pca, cal),
    "coefficients(model)": () => pw.plots.coefficients(ofBeer),
    "importance(model, data)": () => pw.plots.importance(ofBeer, cal),
    "contributions(pca, data, { row })": () => pw.plots.contributions(pca, cal, { row: 3 }),
    "stability(result, data)": () => pw.plots.stability(chosen, cal),
    "regions(search, data)": () => pw.plots.regions(search, cal),
    "bootstrap(result)": () => pw.plots.bootstrap(resampled, { quantity: "coefficients" }),
    "bootstrap(result, data, { quantity: \"scores\" })": () => pw.plots.bootstrap(resampled, cal, { quantity: "scores" }),
    "splits(plan, data)": () => pw.plots.splits(divided, cal),
    "splits(cv)": () => pw.plots.splits(cv),
    "cvSchemes(data, designs)": () => pw.plots.cvSchemes(cal, [divided]),
    "cvCurve(cv)": () => pw.plots.cvCurve(cv),
    "cvCurve(search, data)": () => pw.plots.cvCurve(searched, cal),
    "candidates(search)": () => pw.plots.candidates(searched),
    "searchPath(search)": () => pw.plots.searchPath(searched),
    "tuning(search)": () => pw.plots.tuning(searched),
    "screening(screen, data, { panels })": () => pw.plots.screening(screened, cal, { panels: "all" }),
    "preprocessing(model, data)": () => pw.plots.preprocessing(ofBeer, beer),
    "pipeline(model, data)": () => pw.plots.pipeline(ofBeer, cal, { predictions: cv }),
    "shapley(result, data)": () => pw.plots.shapley(parts, cal),
    "effects(result, data)": () => pw.plots.effects(effect, cal),
    "embedding(map)": () => pw.plots.embedding(mapped),
    "embedding(map, data)": () => pw.plots.embedding(mapped, cal, { colorBy: "response" }),
    "multiwayLoadings(model)": () => pw.plots.multiwayLoadings(cube, { mode: 1 }),
    "targetDetection(result)": () => pw.plots.targetDetection(onTarget),
    "methodPerformance(assessment)": () => pw.plots.methodPerformance(assessed),
  };
  const held = () => JSON.stringify([cal, beer, ofBeer.trainIds, pca.trainIds, pca.scores, cv.predictions, ofBeer.keptColumns, ofBeer.outputAxis, ofBeer.calibration.ids, kindsOfBeer.scores, kindsOfBeer.outputAxis, chosen, search.supportMask, search.intervals, resampled, ofBeer.coef, pca.axis, pca.components, pca.explainedVarianceRatio, divided, searched.results, searched.candidates, screened.models, screened.elitePool, parts, effect, mapped.embedding, mapped.trainIds, cube.factors, cube.modeSizes, onTarget, assessed]);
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

// ------------------------------------------------- what a review once found

console.log("\nWhat a review once found\n");
{
  const { plots } = pw;
  const every = (figure) => JSON.stringify([figure.title, figure.subtitle, figure.card, figure.note ?? "", figure.says, figure.legend, figure.panels.map(({ x, y }) => [x.label, y.label])]);
  const drawable = (what, figure) => is(`${what}: it can be drawn`, faultOf(figure), null);
  const few = cal.take([...Array(24).keys()]).window(1100, 1160);
  const kindsOf = new pw.Dataset({ ...few, classes: few.ids.map((_, i) => ["a", "b"][i % 2]) });

  // A function and a class have no unit: null in the results.
  const f = ({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => X[i * cols]);
  const knn = await pw.pipeline(pw.knn()).fit(kindsOf);
  const [halves, two] = [[[...Array(8).keys()], Array.from({ length: few.cols - 8 }, (_, j) => 8 + j)], few.take([0, 1])];
  const curveOf = (classLabel) => pw.partialDependence(knn, kindsOf, { feature: 3, classLabel, numGridPoints: 4 });
  const unitless = [
    await plots.shapley(await pw.permutationShapley(f, two, few, { variableGroups: halves, numPermutations: 2 })),
    await plots.shapley(await pw.permutationShapley(f, two, few, { variableGroups: halves, numPermutations: 2 }), { view: "sample" }),
    await plots.shapley(await pw.permutationImportance(f, few, { variableGroups: halves, numRepeats: 2 })),
    await plots.effects(await pw.partialDependence(f, few, { feature: 0, numGridPoints: 3 })),
    await plots.shapley(await pw.permutationShapley(knn, kindsOf.take([0, 1]), kindsOf, { variableGroups: halves, classLabel: "b", numPermutations: 2 }), kindsOf),
    await plots.effects(await curveOf("b"), kindsOf),
  ];
  is("an output without a unit has none in the words of its figure", unitless.map(every).filter((text) => /null|undefined/.test(text)), []);
  check("results of two classes have no common axis", /^SEVERAL_RESPONSES.*score of a, score of b/.test(await refusal(async () => plots.effects([await curveOf("a"), await curveOf("b")], kindsOf))));
  const plsOf = (components) => pw.pipeline(pw.pls({ components })).fit(few);
  const onOne = async (model) => pw.partialDependence(model, few, { feature: 3, numGridPoints: 4 });
  is("two models on one variable have names of their own", labels(await plots.effects([await onOne(await plsOf(1)), await onOne(await plsOf(3))])).slice(0, 2), ["PDP", "PDP (2)"]);
  is("... by their kind where that differs", labels(await plots.effects([await onOne(await plsOf(1)), await onOne(await pw.pipeline(pw.pcr({ components: 2 })).fit(few))])).slice(0, 2), ["PDP · PLS", "PDP · PCR"]);

  // A choice within a tolerance is not the best at its place.
  const search = await pw.plsPathSearch([[], [pw.snv()]], [1, 2, 3, 4, 5, 6, 7, 8], cal, { folds: 5, scoreTolerance: 0.4 });
  const over = await plots.tuning(search, cal, { parameters: "preprocessing" });
  const ring = marksOf(over, "points").find((mark) => mark.ring);
  const [low, high] = over.panels[0].y.domain;
  is("the ring of tuning() stands at the score of the chosen candidate, within the axis, and the table marks its place", [ring.y, low < ring.y[0] && ring.y[0] < high, column(over.tables[0], "Chosen"), /another candidate scores better, 1\.09 % Plato; .*tolerance/.test(over.note), search.results[search.bestIndex].score > Math.min(...column(over.tables[0], "RMSECV"))], [[search.results[search.bestIndex].score], true, [false, true], true, true]);
  const grid = (settings, best) => ({ results: settings.map((parameters, k) => ({ parameters, score: k === best ? 0 : 1 + k })), bestIndex: best, scoring: "rmse" });
  const noteOf = async (settings, best) => (await plots.tuning(grid(settings, best))).note ?? "";
  is("nothing lies below one component; other ends are named", [await noteOf([1, 2, 3].map((components) => ({ components })), 0), await noteOf([1, 2, 3].map((components) => ({ components })), 2), await noteOf([1, 2, 3].map((lambda) => ({ lambda })), 0)], ["", "The chosen one has the largest number of components that was tried: a better one might lie beyond.", "The chosen one has the smallest lambda that was tried: a better one might lie beyond."]);
  is("the settings of the best are those of the search", (await plots.tuning(grid([{ scale: true, k: 3 }, { scale: false, k: 3 }], 1))).info.bestParameters, { scale: false, k: 3 });
  const windows = [5, 9].flatMap((window) => [1, 2].map((components) => ({ window, components })));
  is("a line named by a number says of which setting", (await plots.candidates(grid(windows, 1))).info.labels, ["window=5", "window=9"]);
  const single = await plots.candidates(grid([{ components: 2 }], 0));
  check("one candidate has no others after it", /, 0\.$/.test(single.says) && !/then|none/.test(single.says), single.says);
  check("a search over components has no other setting to stand along the axis", /patworks:plot:ComponentParameter/.test(await refusal(() => plots.candidates(search, cal, { componentParameter: "nope" }))));
  drawable("the path of a search with one model", await plots.searchPath(grid([{ components: 2 }], 0)));

  // Shares of other samples are none.
  const model = await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
  const [own, other] = [await plots.correlationLoadings(model, cal), await plots.correlationLoadings(model, beer.role("test").take([0, 1, 2, 3, 4, 5]))];
  check("the samples of the fit: a share of the best variable, and no note", /most of \S+ \(\d+\.\d %\)/.test(own.says) && !/correlate/.test(own.note ?? ""), own.says);
  check("other samples: no percentage, and a note that says why", !/%\)\.$/.test(other.says) && /scores on the two components correlate \(r = /.test(other.note), other.says);

  // One response against another.
  const both = new pw.Dataset({ ...Object.fromEntries(Object.entries(cal).filter(([key]) => !["y", "responseName", "responseUnit"].includes(key))), Y: Float64Array.from({ length: 2 * cal.rows }, (_, k) => (k % 2 ? 5 + Math.sin(k) : cal.y[k >> 1])), responseNames: ["Extract", "Water"], responseUnits: ["%", ""] });
  const [extract, water] = [both.response("Extract"), both.response("Water")];
  const steps = pw.pipeline(pw.snv(), pw.pls({ components: 2 }));
  const [ofExtract, ofWater] = [await steps.fit(extract), await steps.fit(water)];
  const crossed = await pw.crossValidate(steps, extract, { folds: 4 });
  const path = await pw.plsPathSearch([[]], [1, 2, 3], extract, { folds: 4 });
  const screen = await pw.screenPLS({ scatter: [null] }, [1, 2], extract, { folds: 4 });
  const mixed = [];
  for (const [what, call] of Object.entries({ model: () => plots.pipeline(ofExtract, water), predictions: () => plots.pipeline(ofWater, water, { predictions: crossed }), search: () => plots.cvCurve(path, water), screen: () => plots.screening(screen, water, { panels: "all" }) })) if (!/^RESPONSE_MISMATCH.*Extract.*Water/.test(await refusal(call))) mixed.push(what);
  is("what is of one response is not compared with the values of another", mixed, []);
  is("... and is with its own, also among several", [(await plots.pipeline(ofExtract, both)).info.metrics.responses, (await plots.cvCurve(path, both)).info.calibration.length, (await plots.screening(screen, extract, { panels: "all" })).panels.length], [["Extract"], 3, 3]);
  const ofBoth = await steps.fit(both);
  const silent = await plots.pipeline(ofBoth, water);
  is("a model of two responses beside one of them: no errors, and it says so", [silent.info.metrics, /^No errors are given: the model is of Extract and Water/.test(silent.note)], [null, true]);
  const several = await plots.cvCurve(await pw.plsPathSearch([[]], [1, 2, 3], both, { folds: 4 }), both);
  is("a mean over the responses is called one on both lines", labels(several).slice(0, 2), ["Mean RMSEC of 2 responses", "Mean RMSECV of 2 responses"]);
  const changed = [pw.preprocess(cal, [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })]), new pw.Dataset({ ...cal, y: cal.y.map((v, i) => v + (i % 3)) })];
  is("the samples of a search with other spectra, or other reference values, give no RMSEC of it", await Promise.all(changed.map(async (data) => /^NOT_CALIBRATION.*other spectra or reference values/.test(await refusal(() => plots.cvCurve(search, data))))), [true, true]);

  // Models and results that are not for a figure, or that have less.
  const oneClass = await plots.pipeline(await pw.pipeline(pw.snv(), pw.oneClassSvm()).fit(kindsOf), kindsOf);
  is("a detector among data with reference values has no error", [faultOf(oneClass), oneClass.card, oneClass.info.metrics], [null, [], null]);
  const alone = { "umap()": pw.umap({ numNeighbors: 5, maxIterations: 20 }), "sparsePca()": pw.sparsePca({ numComponents: 2 }), "robustPca()": pw.robustPca({ numComponents: 2 }) };
  for (const [what, step] of Object.entries(alone)) {
    const [bare, chain] = [await plots.preprocessing(await step.fit(few), few), await plots.preprocessing(await pw.fitSteps([step], few), few)];
    is(`preprocessing() of ${what} fitted on its own is that of fitSteps()`, [faultOf(bare), JSON.stringify(bare.tables)], [null, JSON.stringify(chain.tables)]);
  }
  check("predictions of a classifier have no RMSECV: refused", /predicts no numbers: leave them out.*patworks:plot:Predictions/.test(await refusal(() => plots.pipeline(knn, kindsOf, { predictions: few.y }))));
  const design = await pw.makeSplits(cal, { method: "holdout", numRepeats: 3 });
  const repeated = await pw.crossValidate(steps, cal, { splits: design });
  check("a cross-validation without one prediction per sample: the refusal says that", /no one prediction for each sample/.test(await refusal(() => plots.pipeline(model, cal, { predictions: repeated }))));
  check("contributions of knn(): the refusal is about the model", /^UNSUPPORTED_MODEL.*knn is none of them/.test(await refusal(() => plots.contributions(knn, kindsOf, { row: 1 }))), await refusal(() => plots.contributions(knn, kindsOf, { row: 1 })));

  // Words.
  is("one component is named at the axis", [(await plots.loadings(model, { components: 2 })).panels[0].y.label, (await plots.loadings(model)).panels[0].y.label], ["Loading of LV2 (preprocessed)", "Loading (preprocessed)"]);
  const array = { data: Array.from({ length: 60 }, (_, k) => (1 + Math.floor(k / 15)) * (1 + (Math.floor(k / 5) % 3)) * (1 + (k % 5)) + Math.sin(k)), shape: [4, 3, 5] };
  is("... that of an array too", (await plots.multiwayLoadings(await pw.parafac({ numComponents: 1 }).fit(array))).panels[0].y.label, "Loading of component 1");
  const lying = await pw.pipeline(...Array(5).fill(pw.snv()), pw.pls({ components: 1 })).fit(cal);
  is("many boxes side by side say that their texts are cut, upright ones do not", [/^Side by side 7 boxes have little room/.test((await plots.pipeline(lying, { orientation: "horizontal" })).note), (await plots.pipeline(lying)).note], [true, undefined]);
  check("a component twice, or none, is refused", /are different ones; got 1 and 1/.test(await refusal(() => plots.loadings(model, { components: [1, 1] }))) && /got an empty list/.test(await refusal(() => plots.loadings(model, { components: [] }))));
  const lonely = small(5, 1, { X: Float64Array.of(1, 3, 2, 5, 4) });
  is("one variable", [await plots.correlation(lonely), await plots.loadings(await pw.pipeline(pw.pls({ components: 1 })).fit(lonely))].map(({ says }) => /\b1 variable\b/.test(says)), [true, true]);
  const calls = (call) => ({ scores: { X: Float64Array.of(1, 2, 3), rows: 3, cols: 1 }, classifications: ["clutter", "detected", call].map((one) => [one]), targetNames: ["one"], qResiduals: Float64Array.of(1, 2, 1), qLimit: 3 });
  is("one spectrum that was left out", (await plots.targetDetection(calls("excluded"))).note, "1 was left out, and has no score.");
  const map = await pw.umap({ numNeighbors: 5, maxIterations: 20, transformEpochs: 10 }).fit(cal);
  const partly = await plots.embedding(map, beer, { showReference: true });
  is("samples of the map among new ones are counted", [partly.info.numNew, partly.subtitle.includes(`${beer.rows - 40} new and 40 of the map`), labels(partly)], [beer.rows - 40, true, ["Samples of the map", "Samples given"]]);
  // ("missing" is the grey of an axis: 1.4 to 1 on the ground of the page.)
  const study = await plots.methodPerformance(await pw.assessMethodPerformance({ Reference: [1, 1, 2, 2, 3, 3], Result: [1.1, 0.9, 2, 2.1, 3, 2.8] }, { independentUnit: "ScanID" }));
  is("samples of a map behind new ones, and single results, have a grey that is seen", [marksOf(partly, "points")[0].colour, marksOf(study, "points")[0].colour, labels(study).filter((label) => /left|right/.test(label))], ["muted", "muted", []]);

  // A fold for each of many samples.
  const began = performance.now();
  const loo = await plots.splits(Array.from({ length: 5000 }, (_, i) => i), 5000, { groupBy: Array.from({ length: 5000 }, (_, i) => i >> 1) });
  const took = performance.now() - began;
  check(`leave-one-out of 5000 samples takes less than a second (${took.toFixed(0)} ms)`, took < 1000);
  is("... with what every fold trains on, and the groups it tears", [column(loo.tables[1], "Training").every((n) => n === 4999), column(loo.tables[1], "Groups on both sides").every((n) => n === 1), Array.from(loo.info.roleCodes.values.subarray(0, 3))], [true, true, [2, 1, 1]]);
}

{
  // What runs the examples of the Library sees the figures that the script cell would draw.
  const { figures, error } = await run(pw, "const f = await pw.plots.spectra(cal); plot(f, f); plot([f]);", { cal });
  is("plot(a, b) shows both figures to the check of the examples, as in the script cell", [figures.length, error, (await run(pw, "plot();", {})).error?.name], [3, null, "TypeError"]);
}

finish("plots.js and the form of its figures passed.");

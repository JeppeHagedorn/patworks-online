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
      { mark: "points", x: [1, 2], y: [2, 3], colour: [1, "muted"], shape: ["circle", "diamond"], labels: ["a", ""], names: ["a", "b"], rows: [1, 0], area: [1, 4] },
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
    "an area that is too large": [(f) => ((three(f).marks[7].area = [1, 12]), f), /area that is not from 1 to 9/],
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

/** All places of a mark along each axis: of a bar both its sides, its foot and its top. */
const sides = ({ at, thick = 0.8 }) => Array.from(at).flatMap((v, i) => [-0.5, 0.5].map((half) => v + half * (Array.isArray(thick) ? thick[i] : thick) * (1 - 1e-12)));
const ends = ({ from = 0, to }) => [...[from].flat(), ...to];
/** From where to where the intervals of a mark go, on the axis that they lie along. */
const spread = ({ axis = "y", low = [], high = [] }, along) => (axis === along ? [...low, ...high] : []);
const xOf = (mark) => (mark.mark === "bars" ? (mark.direction === "h" ? ends : sides)(mark) : [...(mark.x ?? [...(mark.from ?? mark.x0), ...(mark.to ?? mark.x1)]), ...spread(mark, "x")]);
const yOf = (mark) => (mark.mark === "bars" ? (mark.direction === "h" ? sides : ends)(mark) : [...(mark.y ?? []), ...(mark.y0 ?? []), ...(mark.y1 ?? []), ...spread(mark, "y")]);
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
    "a classifier": [[await pw.pipeline(pw.plsda({ components: 2 })).fit(classes), test], /^UNSUPPORTED_MODEL: .*PLS-DA predicts classes\. plots\.confusion\(\) shows/],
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
    "the samples beside the model": [() => scree(pca, bands), /^INVALID_OPTION: plots\.scree\(\) takes no dataset: .*Give the model alone/],
    "samples in the place of the options": [() => loadings(pca, bands, bands), /^INVALID_OPTION: plots\.loadings\(\) takes no dataset in this place, where its options stand/],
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
  const ofTwo = await pw.pipeline(pw.pls({ components: 2 })).fit(bothOf);
  for (const [what, by, data] of [["a PLS-DA", classesOfBands, thirds(bands)], ["a PLS of several responses", ofTwo, bothOf]]) {
    const [vip, own, given] = [await importance(by), await importance(by, { method: "sr" }), await importance(by, data, { method: "sr" })];
    sound(`${what}: VIP`, vip);
    is(`${what}: its own VIP and selectivity ratio, of all together`, [col(vip.tables[0], "VIP"), col(own.tables[0], "Selectivity ratio"), col(given.tables[0], "Selectivity ratio")].map((v) => Array.from(v)), [await by.vip(), await by.selectivityRatio(), await by.selectivityRatio()].map(({ scores }) => Array.from(scores)));
  }
  const id = "patworks:plot:NotFitted";
  await refusedAs("an unfitted model", [[() => importance(pw.pipeline(pw.pls({ components: 2 }))), id]]);
  const missed = [];
  for (const [call, told] of [[async () => importance(await pw.pipeline(pw.pcr({ components: 2 })).fit(cal)), /^UNSUPPORTED_MODEL.*pls\(\).*pcr/], [() => importance(ofBands), /^UNSUPPORTED_MODEL/], [() => importance(model, { method: "coefficients" }), /^INVALID_OPTION: method/], [() => importance(model, { threshold: "1" }), /^INVALID_OPTION: threshold/], [() => importance(model, bands), /^AXIS_MISMATCH/]]) { const said = await refusal(call); if (!told.test(said)) missed.push(said); }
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
  for (const [what, model] of Object.entries({ "a PCA": ofBands, "a PCR": pcr, "a rotated PCA": rotated, "a sparse PCA": sparse, "a rotated PLS": turned, "a PLS-DA": classesOfBands })) {
    const figure = await contributions(model, bands, { row: "r3" });
    sound(what, figure);
    is(`${what}: its own numbers`, same(col(figure.tables[0], "Contribution"), (await model.modelContributions(bands)).qContributions[2]), true);
  }
  const classes = thirds(cal);
  const id = "patworks:plot:UnsupportedModel";
  await refusedAs("other models", [[async () => contributions(await pw.pipeline(pw.simca({ components: 2 })).fit(classes), classes, { row: 1 }), id, /class/], [async () => contributions(await pw.pipeline(pw.knnRegression({ neighbors: 3 })).fit(cal), cal, { row: 1 }), id], [() => contributions(pw.pca({ numComponents: 2 }), bands, { row: 1 }), id, /^NOT_FITTED/]]);
  const ofTwo = await pw.pipeline(pw.pls({ components: 2 })).fit(bothOf);
  is("of a model of several responses its own numbers", same(col((await contributions(ofTwo, bothOf, { row: 1 })).tables[0], "Contribution"), (await ofTwo.modelContributions(bothOf)).qContributions[0]), true);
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
  const named = ["row 16 on", "row 6 on", "row 36 on", "row 1 on", "pH 6.5", "pH 6.45", "b", "row 6 on", null];
  const counted = await splits(named.map((_, i) => i % 3), named.length, { groupBy: named });
  is("groups stand in the order of the numbers in their names", counted.panels[0].x.ticks.map(({ text }) => text), ["b", "pH 6.45", "pH 6.5", "row 1 on", "row 6 on", "row 16 on", "row 36 on", "(missing)"]);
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
  // (As PATworks' plot.splits: a design with repeats has the repeat and the fold in the name of each split.)
  const four = await splits(repeats);
  is("repeated hold-outs are named by repeat and fold, one alone is a split", [four.panels[0].y.label, four.panels[0].y.categories, (await splits(holdout)).panels[0].y.categories], ["Repeat / fold", ["R1 / F1", "R2 / F1", "R3 / F1", "R4 / F1"], ["Split 1"]]);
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
  const byR2 = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), bothOf, { folds: 5, scoring: "r2" });
  const mean = await cvCurve(byR2);
  sound("another score of several responses", mean);
  is("... is the mean over them, and is called that", [Array.from(mean.info.values), mean.info.calibration, mean.panels[0].y.label], [Array.from(byR2.scores), null, "Mean CV R² of 2 responses, higher is better"]);
  const ofEach = (await Promise.all(["Fat", "Water"].map((name) => pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 3 })), bothOf, { folds: 5 }).then(({ outOfFold, predictions }) => [name, outOfFold, predictions.responseNames])))).map(([name, held, names]) => {
    const [q, at] = [names.length, names.indexOf(name)];
    const y = Array.from(bothOf.response(name).y);
    const middle = y.reduce((sum, v) => sum + v, 0) / y.length;
    return [0, 1, 2].map((k) => 1 - y.reduce((sum, v, i) => sum + (v - held[k][i * q + at]) ** 2, 0) / y.reduce((sum, v) => sum + (v - middle) ** 2, 0));
  });
  within("... from the predictions of every fold", apart(mean.info.values, ofEach[0].map((v, k) => (v + ofEach[1][k]) / 2)), 1e-12);
  for (const [what, call, wanted] of [
    ["... of which no response has its own", () => cvCurve(byR2, { response: "Water" }), /^INVALID_OPTION: response of plots\.cvCurve\(\) is for the RMSE: this score is the mean over 2 responses/],
    ["repeats have no such line, whatever response is named", async () => cvCurve(await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), bothOf, { splits: await pw.makeSplits(bothOf, { method: "kfold", numFolds: 4, numRepeats: 2 }) }), { response: "Water" }), /^INVALID_OPTION: This cross-validation has no score for each number of components/],
  ]) check(what, wanted.test(await refusal(call)), await refusal(call));
  const searched = await pw.plsPathSearch([[], [pw.snv()]], [1, 2], bothOf, { folds: 4, scoring: "r2" });
  check("a candidate that was not chosen is a PLS, whatever the score", (await cvCurve(searched, { candidate: 1 - searched.results[searched.bestIndex].candidate })).subtitle.startsWith("PLS  ·  "));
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
  const nameless = new pw.Dataset({ ...cal, name: "" });
  is("... of samples without a name without brackets, in the trajectory too", [(await residuals(cv, nameless)).subtitle, (await pw.plots.trajectory(cv, nameless)).subtitle, (await pw.plots.trajectory(cv, cal)).subtitle], ["cross-validation, n = 40", "cross-validation, n = 40", "beer (cross-validation, n = 40)"]);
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
  // (A mean of 5.55e-17 is none.)
  const few = new pw.Dataset({ ids: ["a", "b", "c", "d"], axis: [1, 2, 3, 4, 5], X: [1, 2, 5, 0, 1, 2, 3, 5, 0, 2, 3, 1, 5, 0, 2, 4, 4, 5, 0, 9], y: [1, 2, 3, 4] });
  const rounded = await residualDistribution(await pw.pipeline(pw.pls({ components: 2 })).fit(few), few);
  is("a mean that is rounding reads 0, on the card, in the legend and in words", [rounded.card[0].includes("Mean 0  ·"), rounded.legend[1].label.startsWith("Normal (mean 0, SD"), rounded.says.includes(": mean 0, "), Math.abs(rounded.info.mean) < 1e-12], [true, true, true, true]);
  is("... also of a list; a small mean that is one stays", [(await residualDistribution([-0.3, 0.1, 0.2])).card[0], (await residualDistribution([-0.3, 0.1, 0.2001])).card[0]].map((text) => /Mean (\S+)/.exec(text)[1]), ["0", "3.33e−05"]);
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
  check("... as the note says", /^1 sample without an interval is left out\. 2 intervals do not have two ends\. The mean width is of the others\.$/.test(open.note), open.note);
  is("... and it is drawn to the end of the axis", [marksOf(open, "errors")[0].high[2], marksOf(open, "errors")[0].low[0]], [open.panels[0].y.domain[1], open.panels[0].y.domain[0]]);
  const few = await pw.splitConformal(pw.pipeline(pw.pls({ components: 1 }))).fit(cal.take([0, 1, 2, 3, 4, 5]));
  const unbounded = await intervals(few, cal);
  sound("a model with too few samples for its coverage", unbounded);
  is("a model with too few calibration samples says so", [unbounded.info.coverage, unbounded.card[1].includes("n/a"), /No interval has two ends: there are too few calibration samples/.test(unbounded.note)], [1, true, true]);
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
const threePls = await pw.pipeline(pw.pls({ components: byHand.numComponents })).fit(cal);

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
  const figure = await outlierMap(threePls, beer, { colorBy: "role" });
  sound("the beers", figure);
  const [t2, q] = ["T2", "Q"].map((name) => column(figure.tables[0], name));
  within("T² and Q of all 60 beers are NumPy's, relative", Math.max(relative(t2, byHand.t2), relative(q, byHand.q)), 1e-9);
  within("... and the limits, from the F and the beta distribution and by Jackson and Mudholkar", Math.max(Math.abs(figure.info.t2Limit / byHand.t2Limit - 1), Math.abs(figure.info.t2CalibrationLimit / byHand.t2CalibrationLimit - 1), Math.abs(figure.info.qLimit / byHand.qLimits["jackson-mudholkar"] - 1)), 1e-9);
  for (const qLimitMethod of ["chi-square", "percentile"]) {
    const other = await outlierMap(threePls, beer, { qLimitMethod });
    within(`... and that of Q by "${qLimitMethod}"`, Math.abs(other.info.qLimit / byHand.qLimits[qLimitMethod] - 1), 1e-9);
  }
  for (const [qLimitMethod, wanted] of Object.entries(byHand.qLimitsOfTest)) {
    const other = await outlierMap(threePls, cal, { calibration: beer.role("test"), qLimitMethod });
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
  const fresh = beer.role("test");
  const [ofFresh, percentile, reset] = [await outlierMap(classes, fresh), await outlierMap(classes, fresh, { qLimitMethod: "percentile" }), await outlierMap(classes, fresh, { calibration: levels.role("calibration") })];
  const { limits: known } = await classes.diagnostics(fresh);
  is("a plsda() has its limits without the samples it was fitted on, every kind of them", [ofFresh.info.t2Limit, ofFresh.info.qLimit, percentile.info.qLimit, column(ofFresh.tables[0], "Q").length], [known.t2, known.q, known.qPercentile, fresh.rows]);
  within("... and the samples it was fitted on, given as calibration, set the same", Math.abs(reset.info.qLimit / known.q - 1), 1e-12);
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  const alone = await outlierMap(pca, fresh, { qLimitMethod: "chi-square" });
  const { limits: kept, rows: judged } = await pca.diagnostics(fresh);
  is("a PCA has its limits without the samples it was fitted on too: those of its diagnostics()", [alone.info.t2Limit, alone.info.qLimit, Array.from(column(alone.tables[0], "T2"))], [kept.t2, kept.qChiSquare, judged.map((row) => row.t2)]);
  is("spectra that are all the same have none", /^UNSUPPORTED_MODEL.*all the same, and have no limits/.test(await refusal(async () => outlierMap(await pw.pca({ numComponents: 1 }).fit(new pw.Dataset({ ids: ["a", "b", "c"], axis: [1, 2], X: [1, 2, 1, 2, 1, 2] })), fresh))), true);
  is("calls are refused, each with its reason", await unrefused(outlierMap, {
    "a model with intervals": [[await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 }))).fit(cal), cal], new RegExp(`^UNSUPPORTED_MODEL.*\\(${cases.map.error}\\)`)],
    "a gaussianProcess()": [[await pw.pipeline(pw.gaussianProcess({ optimize: false })).fit(cal.take([0, 1, 2, 3, 4, 5])), cal], /^UNSUPPORTED_MODEL.*has none/],
    "a number": [[3, cal], /^UNSUPPORTED_MODEL.*got 3/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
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
  const [ofT2, ofQ, cook] = await Promise.all(["t2", "q", "cooks"].map((statistic) => distances(threePls, beer, { statistic })));
  within("the bars of the beers are NumPy's, relative", Math.max(relative(marksOf(ofT2, "bars")[0].to, byHand.t2), relative(marksOf(ofQ, "bars")[0].to, byHand.q), relative(marksOf(cook, "bars")[0].to, byHand.cook)), 1e-8);
  is("the same limits as in outlierMap()", [ofT2.info.limit, ofQ.info.limit], await outlierMap(threePls, beer).then(({ info }) => [info.t2Limit, info.qLimit]));
  // The samples in another order: each keeps its number.
  const turned = beer.take(beer.ids.map((_, i) => 59 - i));
  const other = await distances(threePls, turned, { statistic: "cooks", colorBy: "response" });
  sound("the samples turned round", other);
  is("the samples of the model are found by their ids, whatever their order", [column(other.tables[0], "Sample"), Array.from(marksOf(other, "bars")[0].to), column(other.tables[0], "Row")[0], Array.from(marksOf(other, "bars")[0].values)], [cal.ids.slice().reverse(), Array.from(marksOf(cook, "bars")[0].to).reverse(), 21, Array.from(cal.y).reverse()]);
  const renamed = new pw.Dataset({ ...cal, ids: cal.ids.map((id) => `new ${id}`) });
  is("... or by their role, under other names", Array.from(marksOf(await distances(threePls, renamed, { statistic: "cooks" }), "bars")[0].to), Array.from(marksOf(cook, "bars")[0].to));
  const three = (d) => new pw.Dataset({ ...d, X: d.X.filter((_, k) => k % d.cols < 3), axis: d.axis.slice(0, 3) });
  const linear = await distances(await pw.pipeline(pw.mlr()).fit(three(cal)), three(cal), { statistic: "cooks" });
  sound("mlr()", linear);
  const exact = await distances(await pw.pipeline(pw.mlr()).fit(madeUp({ X: cases.influence.X, y: cases.influence.exact })), madeUp({ X: cases.influence.X, y: cases.influence.exact }), { statistic: "cooks" });
  sound("an exact fit", exact);
  check("an exact fit has no Cook's distance, and the note says why", exact.info.numOutside === 0 && /No sample has Cook's distance: the model fits exactly/.test(exact.note), exact.note);
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  is("calls are refused, each with its reason", await unrefused(distances, {
    "a statistic that is none": [[threePls, cal, { statistic: "leverage" }], /must be "t2", "q" or "cooks"; got "?leverage/],
    "Cook's distance of a PCA": [[pca, cal, { statistic: "cooks" }], /^UNSUPPORTED_MODEL.*\(patworks:plot:UnsupportedModel\)/],
    "... of samples it was not fitted on": [[threePls, beer.role("test"), { statistic: "cooks" }], /^NOT_CALIBRATION/],
    "... without reference values": [[threePls, new pw.Dataset({ ...cal, y: cal.y.map((v, i) => (i ? v : NaN)) }), { statistic: "cooks" }], /^MISSING_RESPONSES.*C1 has none.*\(patworks:plot:NoReference\)/],
    "T² of mlr()": [[await pw.pipeline(pw.mlr()).fit(three(cal)), three(cal)], /^UNSUPPORTED_MODEL/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal, { statistic: "cooks" }], /^NOT_FITTED/],
    "PATworks' other option": [[threePls, cal, { response: 1 }], /response/],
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
    const figure = await latentDiagnostics(threePls, beer, { components });
    if (components === 2) sound("the beers", figure);
    within(`the beers with ${components}: T², Q and the percentiles of the calibration are NumPy's, relative`, Math.max(relative(column(figure.tables[0], "T2"), t2), relative(column(figure.tables[0], "Q"), q), Math.abs(figure.info.t2Limit / t2Limit - 1), Math.abs(figure.info.qLimit / qLimit - 1)), 1e-8);
  }
  const alone = await latentDiagnostics(threePls, beer.role("test"), { confidence: 0.9 });
  sound("new samples alone", alone);
  const { qLimit } = await threePls.latentDiagnostics(undefined, { confidence: 0.9 });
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
    "a list of numbers": [[threePls, cal, { components: [1, 2] }], /one whole number from 1.*got \[?1,2|got .*\(patworks:plotting:DiagnosticComponent\)/],
    "none": [[threePls, cal, { components: 0 }], /got 0.*\(patworks:plotting:DiagnosticComponent\)/],
    "a plsda()": [[await pw.pipeline(pw.plsda({ components: 2 })).fit(levels), levels], /^UNSUPPORTED_MODEL.*\(patworks:diagnostics:InvalidModel\)/],
    "mlr()": [[await pw.pipeline(pw.mlr()).fit(flat), flat], /^UNSUPPORTED_MODEL/],
    "a model that is not fitted": [[pw.pipeline(pw.pls({ components: 2 })), cal], /^NOT_FITTED/],
    "no dataset": [[threePls], /takes a dataset/],
    "PATworks' other name": [[threePls, cal, { initialComponent: 2 }], /initialComponent/],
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
  const figure = await regressionInfluence(threePls, beer);
  sound("the beers", figure);
  const [table] = figure.tables;
  within("Cook's distance and the leverage of the beers are NumPy's, relative", Math.max(relative(column(table, "Cook's distance"), byHand.cook), relative(column(table, "Leverage"), byHand.leverage)), 1e-8);
  within("... and the residuals", apart(column(table, "Residual"), byHand.residual), 1e-9);
  const again = await regressionInfluence(threePls, cal, { method: "refit" });
  sound("fitted again without each", again);
  within("method: \"refit\": how far the predictions move without each, by 40 fits in NumPy, relative", relative(column(again.tables[0], "Cook's distance"), byHand.refitted), 1e-7);
  is("the panel says which it is", [figure.panels[0].title, again.panels[0].title], ["Cook's distance (conditional)", "Cook's distance (refit)"]);
  check("samples that the model does not know are left out, and the note says so", figure.info.component === 3 && column(table, "Sample").length === 40 && /Only the 40 samples/.test(figure.note), figure.note);
  const two = await regressionInfluence(threePls, cal, { components: 2 });
  is("with fewer components: those of regressionInfluence()", [Array.from(column(two.tables[0], "Cook's distance")), two.info.component, two.subtitle.startsWith("PLS  ·  2 LV of 3  ·  ")], [(await threePls.regressionInfluence(cal)).paths[1].rows.map((row) => row.cooksDistance), 2, true]);
  const tiny = cal.take([0, 7, 15]);
  const full = await regressionInfluence(await pw.pipeline(pw.pls({ components: 2 })).fit(tiny), tiny, { components: 2 });
  sound("as many terms as samples", full);
  check("as many terms as samples: the note says why there is no distance", /not defined: /.test(full.note), full.note);
  is("calls are refused, each with its reason", await unrefused(regressionInfluence, {
    "a fourth component of three": [[threePls, cal, { components: 4 }], /has 3 components.*asked for 4.*\(patworks:plotting:DiagnosticComponent\)/],
    "components of mlr()": [[await pw.pipeline(pw.mlr()).fit(madeUp({ X: cases.influence.X, y: cases.influence.y })), madeUp({ X: cases.influence.X, y: cases.influence.y }), { components: 1 }], /mlr\(\) has none/],
    "a method that is none": [[threePls, cal, { method: "jackknife" }], /must be "conditional" or "refit"; got "?jackknife/],
    "new samples": [[threePls, beer.role("test")], /^NOT_CALIBRATION/],
    "a PCA": [[await pw.pca({ numComponents: 2 }).fit(cal), cal], /^UNSUPPORTED_MODEL.*\(patworks:diagnostics:InvalidModel\)/],
    "robustPls()": [[await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL/],
    "no reference values": [[threePls, new pw.Dataset({ ...cal, y: cal.y.map(() => NaN) })], /^MISSING_RESPONSES/],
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
  const figure = await outlierTriage(threePls, beer);
  sound("the beers", figure);
  const [table] = figure.tables;
  is("the class of each beer is NumPy's", column(table, "Class"), byHand.classes);
  const limit = (i) => (i < 40 ? byHand.t2CalibrationLimit : byHand.t2Limit);
  within("T² over the limit of its own part of the study, Q over its limit, Cook's distance over 4/n and the studentized residual are NumPy's, relative", Math.max(relative(column(table, "T2 / limit"), byHand.t2.map((v, i) => v / limit(i))), relative(column(table, "Q / limit"), byHand.q.map((v) => v / byHand.qLimits["jackson-mudholkar"])), relative(Array.from(column(table, "Cook's distance / (4/n)")).slice(0, 40), byHand.cook.map((v) => 10 * v)), relative(column(table, "Studentized residual"), byHand.studentized)), 1e-8);
  const [points] = marksOf(figure, "points");
  within("the area of a point grows with the root of its Cook's distance, as in PATworks", apart(points.area.slice(0, 40), byHand.cook.map((v) => Math.min(180, 44 + 28 * Math.sqrt(10 * v)) / 44)), 1e-8);
  is("the colour says the class, the shape the part of the study", [points.colour, points.shape], [byHand.classes.map((kind) => ({ inlier: 1, "good-leverage": 3, "spectral-residual": 2, "influential-assay-suspect": "ink" })[kind]), beer.ids.map((_, i) => (i < 40 ? "circle" : "diamond"))]);
  is("both limits are at 1", marksOf(figure, "rule").map(({ axis, at }) => [axis, at]), [["x", 1], ["y", 1]]);
  const wide = await outlierTriage(threePls, beer, { confidence: 0.99 });
  check("another confidence, other limits", wide.info.qLimit > figure.info.qLimit && wide.info.t2CalibrationLimit > figure.info.t2CalibrationLimit && wide.panels[0].x.label.includes("99 %"));
  const unassayed = await outlierTriage(threePls, new pw.Dataset({ ...beer, y: beer.y.map((v, i) => (i < 40 ? v : NaN)) }));
  sound("test samples without reference values", unassayed);
  is("test samples without reference values are judged by their spectra", column(unassayed.tables[0], "Class").slice(40).filter((kind) => kind === "influential-assay-suspect").length, 0);
  const other = await outlierTriage(threePls, new pw.Dataset({ ...beer, roles: beer.roles.map((role) => (role === "test" ? "calibration" : "validation")) }));
  sound("the parts under other names", other);
  is("the samples of the model are found by their ids, not by their role", column(other.tables[0], "Class"), byHand.classes);
  is("calls are refused, each with its reason", await unrefused(outlierTriage, {
    "new samples alone": [[threePls, beer.role("test")], /^NOT_CALIBRATION.*Give the whole study.*\(patworks:diagnostics:InfluenceCalibrationOnly\)/],
    "other samples as the calibration": [[threePls, new pw.Dataset({ ...beer.role("test"), roles: Array(20).fill("calibration") })], /^NOT_CALIBRATION/],
    "a PCA": [[await pw.pca({ numComponents: 2 }).fit(cal), cal], /^UNSUPPORTED_MODEL/],
    "robustPls()": [[await pw.pipeline(pw.robustPls({ numComponents: 2 })).fit(cal), cal], /^UNSUPPORTED_MODEL.*RobustPLS has none/],
    "a confidence of 1": [[threePls, cal, { confidence: 1 }], /got 1/],
    "PATworks' 3-D view": [[threePls, cal, { viewMode: "3d" }], /viewMode/],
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
  const levels = new pw.Dataset({ ...beer, classes: Array.from(beer.y, (v) => (v > 12 ? "high" : "low")) });
  const classes = await pw.pipeline(pw.snv(), pw.plsda({ components: 3 })).fit(levels.role("calibration"));
  const figure = await influence(classes, levels, { samples: ["T3", "C1"] });
  sound("a plsda()", figure);
  const at = ["T3", "C1"].map((id) => levels.ids.indexOf(id));
  const { qContributions, t2Contributions } = await classes.modelContributions(levels);
  is("a plsda(): the contributions of the two samples are its own", [2, 3].map((k) => [0, 1].map((i) => rowOf(figure.tables[k], i))), [qContributions, t2Contributions].map((rows) => at.map((i) => Array.from(rows[i]))));
  const map = await outlierMap(classes, levels);
  within("... and the map is that of outlierMap()", Math.max(...["T2", "Q"].map((name) => relative(column(figure.tables[0], name), column(map.tables[0], name)))), 1e-9);
  // What a plsda() has no numbers for says where its own are.
  const told = [];
  for (const name of ["latentDiagnostics", "regressionInfluence", "outlierTriage", "innerRelation"]) if (!/^UNSUPPORTED_MODEL.*plsda has none, as it learns classes and no numbers; its T² and Q are in plots\.outlierMap\(\)/.test(await refusal(() => pw.plots[name](classes, levels)))) told.push(name);
  is("the figures of a regression send a plsda() to those it has", told, []);
}
{
  const { asked, every, contributions } = byHand;
  const figure = await influence(threePls, beer, { samples: asked.map((i) => beer.ids[i]), contributionMode: "signed" });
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
    "another result": [[await threePls.diagnostics()], /\(patworks:plotting:InvalidMCCVResult\)/],
    "no rows": [[{ ...result, rows: [] }], /\(patworks:plotting:InvalidMCCVResult\)/],
    "PATworks' other option": [[result, { annotateFlagged: false }], /annotateFlagged/],
  }), []);
}

// ------------------------------------------------ comparisons and classes

const { comparison } = pw.plots;
console.log("\nplots.comparison(): PATworks' own tests, the result it draws, and what it refuses\n");
{
  const { paired, small: three } = upstream.compared;
  const against = ({ ids, batch, observed, a, b }, options) => {
    const set = new pw.Dataset({ name: "pairs", ids, axis: Float64Array.of(1), X: new Float64Array(ids.length), y: Float64Array.from(observed) });
    return pw.pairedModelComparison(set, { ids, values: a }, { ids, values: b }, { batches: batch, ...options });
  };
  const result = await against(paired, { modelNames: paired.names, numBootstraps: paired.bootstraps, bootstrapUnit: "batch" });
  const figure = await comparison(result);
  sound("two models of 24 samples", figure);
  const [table] = figure.tables;
  const errors = ["a", "b"].map((which) => paired[which].map((v, i) => Math.abs(v - paired.observed[i])));
  const rmse = errors.map((list) => Math.sqrt(list.reduce((sum, v) => sum + v * v, 0) / list.length));
  within("the size of the error of each sample with each model", Math.max(apart(column(table, "Error of PLS"), errors[0]), apart(column(table, "Error of SVR"), errors[1])), paired.tol);
  within("both RMSE, relative", Math.max(Math.abs(figure.info.rmseA / rmse[0] - 1), Math.abs(figure.info.rmseB / rmse[1] - 1)), paired.tol);
  within("the difference, second minus first, relative", Math.abs(figure.info.deltaRMSE / (rmse[1] - rmse[0]) - 1), paired.deltaTol);
  const { lower, upper } = result.intervals.find(({ metric }) => metric === "DeltaRMSE");
  is("the interval is that of the result, on the card too", [figure.info.deltaRMSELower, figure.info.deltaRMSEUpper, figure.card[1].startsWith(paired.card), /\[\S+ to \S+, 95 % interval\]/.test(figure.card[1])], [lower, upper, true, true]);
  const [{ x, y, aspect, marks }] = figure.panels;
  is("both axes are the same, with the line of equal errors", [x.domain, aspect, marks[0].slope, marks[0].intercept, x.label], [y.domain, "equal", 1, 0, "PLS: absolute error"]);
  is("how many the second is better for", figure.info.fractionBetterB, errors[1].filter((v, i) => v < errors[0][i]).length / 24);

  const groups = await comparison(result, { view: "groups" });
  sound("by batch", groups);
  const by = groups.tables[0];
  is("batches where the result has them, those the second gains most on first", [groups.info.level, same(Array.from(column(by, "ΔRMSE")).sort((a, b) => a - b), column(by, "ΔRMSE"))], [paired.level, true]);
  within("the change of each, by its definition", apart(column(by, "ΔRMSE"), column(by, "Batch").map((name) => {
    const of = (which) => Math.sqrt(errors[which].filter((_, i) => paired.batch[i] === name).reduce((sum, v) => sum + v * v, 0) / 6);
    return of(1) - of(0);
  })), paired.tol);
  const [bars] = marksOf(groups, "bars");
  is("a bar for each, orange where the first is better", [bars.direction, same(bars.to, column(by, "ΔRMSE")), bars.colour], ["h", true, Array.from(column(by, "ΔRMSE"), (v) => (v > 0 ? 2 : 1))]);
  is("the names of the batches along the axis", groups.panels[0].y.categories, column(by, "Batch"));

  const few = await comparison(await against(three), { view: "groups" });
  is("PATworks' three samples of two batches", [few.info.level, Array.from(few.tables[0].columns.at(-1).values), few.panels[0].y.categories], [three.level, three.delta, three.labels]);

  // Of a cross-validation, by its splits, with weights: each split by the definition.
  const folds = { folds: 5 };
  const [one, two] = [await pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), cal, folds), await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), cal, folds)];
  const weights = Float64Array.from(cal.ids, (_, i) => i % 3);
  const weighted = await pw.pairedModelComparison(cal, one, two, { weights, specimenIds: cal.ids.map((_, i) => `P${i % 8}`) });
  const splits = await comparison(weighted, { view: "groups", level: "split" });
  sound("by split", splits);
  const wanted = new Map([0, 1, 2, 3, 4].map((fold) => {
    const rmseOf = ({ predictions }) => {
      let [sum, all] = [0, 0];
      one.foldIds.forEach((f, i) => f === fold && ((sum += weights[i] * (predictions.values[i] - cal.y[i]) ** 2), (all += weights[i])));
      return Math.sqrt(sum / all);
    };
    return [`Split ${fold + 1}`, rmseOf(two) - rmseOf(one)];
  }));
  within("the change of each split, with the weights", apart(splits.tables[0].columns.at(-1).values, column(splits.tables[0], "Split").map((name) => wanted.get(name))), 1e-12);
  is("specimens where there are no batches", [(await comparison(weighted, { view: "groups" })).info.level, (await comparison(weighted, { view: "groups" })).tables[0].columns[0].values.length], ["specimen", 8]);
  is("samples of weight 0 are left out", (await comparison(weighted)).tables[0].columns[0].values.length, weights.filter(Boolean).length);

  // Two responses: the one that is asked for.
  const { y: fat, responseName: _n, responseUnit: _u, ...rest } = cal;
  const both = new pw.Dataset({ ...rest, Y: Float64Array.from(cal.ids.flatMap((_, i) => [fat[i], Math.cos(i)])), responseNames: ["Fat", "Water"] });
  const runs = await Promise.all([1, 3].map((components) => pw.crossValidate(pw.pipeline(pw.pls({ components })), both, folds)));
  const ofBoth = await pw.pairedModelComparison(both, ...runs);
  const water = await comparison(ofBoth, { response: "water" });
  {
    // Repeats: every sample is there once for each, under the split it was tested in.
    const { splits } = await pw.makeSplits(both, { method: "kfold", numFolds: 4, numRepeats: 2 });
    const [a, b] = [1, 3].map((components) => pw.crossValidate(pw.pipeline(pw.pls({ components })), both, { splits }));
    const twice = await pw.pairedModelComparison(both, await a, await b);
    const [points, bars] = [await comparison(twice, { response: "Water" }), await comparison(twice, { response: "Water", view: "groups" })];
    sound("two models on repeated folds", points), sound("... split by split", bars);
    is("... a point says of which split it is, and the card of how many samples", [new Set(marksOf(points, "points")[0].names).size, marksOf(points, "points")[0].names[0], points.card[1].endsWith(`n = 80, of 40 samples`), column(points.tables[0], "Repeat").filter((one) => one === 2).length], [80, `${twice.appearances.find((row) => row.response === "Water").id}, split 1 (repeat 1, fold 1)`, true, 40]);
    is("... and each split has its repeat and fold", bars.tables[0].columns[0].values.slice().sort(), [1, 2].flatMap((repeat) => [1, 2, 3, 4].map((fold) => `Split ${4 * (repeat - 1) + fold} (repeat ${repeat}, fold ${fold})`)));
  }
  const onlyWater = await comparison(await pw.pairedModelComparison(both.response("Water"), ...runs.map((run) => ({ ids: run.predictions.ids, values: run.predictions.values.filter((_, i) => i % 2) }))));
  is("of two responses the one that is named, with its own numbers", [water.info.response, apart(...[water, onlyWater].map(({ tables: [{ columns }] }) => cal.ids.map((id) => columns[4].values[columns[0].values.indexOf(id)]))) < 1e-12, Math.abs(water.info.rmseB - onlyWater.info.rmseB) < 1e-12], ["Water", true, true]);
  is("calls are refused, each with its reason", await unrefused(comparison, {
    "nothing": [[], /what pw\.pairedModelComparison\(cal, first, second\) gives.*\(patworks:plot:ComparisonResult\)/],
    "a comparison of classifiers": [[await pw.pairedClassifierComparison({ ids: ["a", "b"], truth: ["x", "y"], predicted: ["x", "x"] }, { ids: ["a", "b"], truth: ["x", "y"], predicted: ["x", "y"] }).catch(() => ({ summary: [] }))], /ComparisonResult/],
    "two responses, and none is named": [[ofBoth], /^SEVERAL_RESPONSES.*has 2 \("Fat", "Water"\).*\{ response: "Fat" \}/],
    "a response it does not have": [[result, { response: "nope" }], new RegExp(`"Response 1".*got "?nope.*\\(${paired.error}\\)`)],
    "batches that it does not have": [[weighted, { view: "groups", level: "batch" }], /has no batches.*\(patworks:plot:ComparisonGroups\)/],
    "no pair that can be compared": [[{ ...result, appearances: result.appearances.map((row) => ({ ...row, included: false })) }], /^MISSING_RESPONSES.*ComparisonResponse/],
    "a view that is none": [[result, { view: "both" }], /must be "errors" or "groups"; got "?both/],
    "a level that is none": [[result, { level: "row" }], /must be "auto", "batch", "specimen" or "split"/],
    "PATworks' unit": [[result, { units: "mg" }], /units/],
  }), []);
}

const { permutation } = pw.plots;
console.log("\nplots.permutation(): PATworks' own tests, and the rule of the critical value\n");
{
  const { observed, count, step, alphas, few, error } = upstream.compared.permutation;
  const nullStatistics = Array.from({ length: count }, (_, i) => (i + 1) * step);
  const missed = [];
  for (const direction of ["maximize", "minimize"]) {
    for (const alpha of alphas) {
      const { info, panels } = await permutation({ observedStatistic: observed, nullStatistics, pValue: 0.05, direction }, { alpha });
      // The least extreme score of the shuffles beyond which an observed one has p at most alpha, by trying each.
      const p = (c) => (1 + nullStatistics.filter((v) => (direction === "maximize" ? v >= c + 1e-9 : v <= c - 1e-9)).length) / (1 + count);
      const ordered = nullStatistics.slice().sort((a, b) => (direction === "maximize" ? b - a : a - b));
      const wanted = ordered.filter((c) => p(c) <= alpha + 1e-12).at(-1) ?? NaN;
      if (!Object.is(info.criticalValue, wanted) || panels[0].marks[1].at !== wanted) missed.push([direction, alpha, info.criticalValue, wanted]);
    }
  }
  is("the critical value is the last score that still gives p at most α, both ways, at three levels", missed, []);
  // The same as a property, on scores with ties.
  const tied = Array.from({ length: 99 }, (_, i) => Math.round(10 * Math.sin(i * i)) / 10);
  const pOf = (value) => (1 + tied.filter((v) => v >= value).length) / 100;
  const { criticalValue } = (await permutation({ observedStatistic: 2, nullStatistics: tied, direction: "maximize" })).info;
  check("with ties: just beyond it p is at most α, and at it above", pOf(criticalValue + 1e-9) <= 0.05 && pOf(criticalValue) > 0.05, `${pOf(criticalValue + 1e-9)} and ${pOf(criticalValue)}`);

  const result = await pw.permutationTest(pw.pipeline(pw.pls({ components: 2 })), cal, { numPermutations: count, seed: upstream.compared.permutation.seed });
  const figure = await permutation(result);
  sound("a result of permutationTest()", figure);
  is("the observed score, p and the scores of the shuffles are those of the result", [figure.info.observed, figure.info.pValue, same(figure.info.nullStatistics, result.nullStatistics), same(column(figure.tables[1], "Statistic"), result.nullStatistics)], [result.observedStatistic, result.pValue, true, true]);
  const bins = figure.tables[0];
  is("the bars count every shuffle", [column(bins, "Count").reduce((a, b) => a + b, 0), column(bins, "Count").length, same(marksOf(figure, "bars")[0].to, column(bins, "Count"))], [count, 5, true]);
  const { from, to } = { from: column(bins, "From"), to: column(bins, "To") };
  is("... each those between its edges, the last with both", column(bins, "Count"), Array.from(from, (low, k) => Array.from(result.nullStatistics).filter((v) => v >= low && (v < to[k] || (k === from.length - 1 && v === to[k]))).length));
  is("a low error is good: with 19 shuffles only the lowest can be passed", [figure.info.direction, figure.info.criticalValue], ["minimize", Math.min(...result.nullStatistics)]);
  is("a line for the observed score, and what it is a score of", [marksOf(figure, "lines")[0].x, figure.panels[0].x.label, figure.subtitle], [[result.observedStatistic, result.observedStatistic], "Test statistic (RMSE)", "19 permutations  ·  lower is better"]);
  const short = await permutation({ ...result, nullStatistics: result.nullStatistics.slice(0, few) });
  sound("too few shuffles", short);
  is("9 shuffles cannot reach 0.05: no critical value, and the card says so", [short.info.criticalValue, marksOf(short, "rule").length, short.card[1]], [NaN, 0, "p cannot reach 0.05 with 9 permutations"]);
  is("p is counted where the result does not say it", (await permutation({ observedStatistic: 1.75, nullStatistics, direction: "maximize" })).info.pValue, (1 + 2) / 20);
  const flat = await permutation({ observedStatistic: 3, nullStatistics: [2, 2, 2], direction: "minimize" }, { numBins: 3, alpha: 0.9 });
  sound("shuffles that all score the same", flat);
  is("... are in one bar", flat.info.criticalValue, 2);
  const rounding = await permutation({ observedStatistic: 7.61, nullStatistics: Array.from({ length: 99 }, (_, i) => 7.61 * (1 + (i % 3) * Number.EPSILON)), direction: "minimize" });
  sound("shuffles that differ by rounding alone", rounding);
  is("... are in one bar, as shuffles that are equal", rounding.tables[0].columns.at(-1).values.filter(Boolean), [99]);
  is("the number of bars can be set", (await permutation(result, { numBins: 12 })).tables[0].columns[2].values.length, 12);
  is("calls are refused, each with its reason", await unrefused(permutation, {
    "another result": [[{ a: 1 }], new RegExp(`permutationTest.*\\(${error}\\)`)],
    "nothing": [[], /PermutationResult/],
    "no shuffles": [[{ observedStatistic: 1, nullStatistics: [] }], /PermutationResult/],
    "a score that is no number": [[{ observedStatistic: 1, nullStatistics: [1, NaN] }], /PermutationResult/],
    "a level of 1": [[result, { alpha: 1 }], /alpha .*between 0 and 1; got 1/],
    "half a bar": [[result, { numBins: 2.5 }], /numBins .*got 2\.5/],
    "PATworks' label": [[result, { statisticLabel: "RMSECV" }], /statisticLabel/],
  }), []);
}

console.log("\nA logarithmic axis\n");
{
  const figureOf = (x, y, mark) => ({ figure: 1, kind: "log", says: "s", panels: [{ x: { label: "x", ...x }, y: { label: "y", ...y }, marks: [mark] }] });
  const [log, even] = [{ domain: [0.1, 100], scale: "log" }, { domain: [0, 1] }];
  const points = { mark: "points", x: [1], y: [1] };
  is("points, lines, limits and the line of equal values go with it", [points, { mark: "lines", x: [1, 2], y: [1, 2], count: 1 }, { mark: "rule", axis: "x", at: 1 }, { mark: "rule", slope: 1, intercept: 0 }].map((mark) => faultOf(figureOf(log, log, mark))), [null, null, null, null]);
  is("what cannot stand on one is refused", [
    figureOf({ domain: [0, 100], scale: "log" }, even, points), figureOf({ ...log, categories: ["a"] }, even, points), figureOf({ domain: [1, 2], scale: "sqrt" }, even, points),
    figureOf(log, even, { mark: "rule", slope: 1, intercept: 0 }), figureOf(log, log, { mark: "rule", slope: 1, intercept: 2 }),
    ...[{ mark: "bars", at: [1], to: [1] }, { mark: "cells", x: [1], y: [1], colour: [1] }, { mark: "span", from: [1], to: [2] }].map((mark) => figureOf(even, log, mark)),
  ].map((figure) => faultOf(figure) !== null), Array(8).fill(true));
}

const { classScores } = pw.plots;
/** The three classes of PATworks' tests, some rows changed. */
const threeKinds = (change = (X) => X, more = {}) => {
  const { X, axis, ids, classes } = upstream.classes;
  const rows = change(X.map((row) => row.slice()));
  return new pw.Dataset({ name: "classes", axis: Float64Array.from(axis), axisName: "Wavelength", axisUnit: "nm", X: Float64Array.from(rows.flat()), y: new Float64Array(rows.length).fill(NaN), ids, roles: (more.ids ?? ids).map(() => "calibration"), sourceRows: (more.ids ?? ids).map((_, i) => i), classes, className: "Class", ...more });
};
const ofKinds = { simca: await pw.pipeline(pw.simca({ components: upstream.classes.components })).fit(threeKinds()), plsda: await pw.pipeline(pw.plsda({ components: upstream.classes.components })).fit(threeKinds()) };
/** Beer in the window and with the classes for which NumPy made its SIMCA and its PLS-DA. */
const kinds = json(`${fixtures}classifiers_reference.json`);
const beerKinds = (part) => pw.datasets.withClasses(beer, (row) => (row.reference < kinds.data.beer.thresholds[0] ? "low" : row.reference < kinds.data.beer.thresholds[1] ? "medium" : "high"), { name: "extract class" }).role(part).window(...kinds.data.beer.window);
console.log("\nplots.classScores(): PATworks' own tests, and NumPy\n");
{
  const { simca, far, plsda } = upstream.classes;
  const d = threeKinds();
  const model = ofKinds.simca;
  const figure = await classScores(model, d, { logScale: "none" });
  sound("SIMCA of three classes", figure);
  const [table] = figure.tables;
  const found = await model.diagnostics(d);
  const reduced = (k, i) => Math.max(found.reducedQ[3 * i + k], found.reducedT2[3 * i + k]);
  within("the larger of Q and T², each over its limit, relative", relative(column(table, "Reduced distance to a"), d.ids.map((_, i) => reduced(0, i))), simca.tol);
  is("who is within the limits is the model's own word", column(table, "Within the limits of b"), found.membership.map((row) => row[1]));
  is("the limits, the classes and the label", [figure.info.limits, figure.info.classes, figure.panels[0].x.label, figure.info.scale], [simca.limits, simca.pair, simca.xLabel, "linear"]);
  is("a dashed line at 1 on each axis", marksOf(figure, "rule").map(({ axis, at, dash }) => [axis, at, dash]), [["x", 1, true], ["y", 1, true]]);
  const { numOnlyA, numOnlyB, numBoth, numNeither } = figure.info;
  is("every sample is in one of the four fields", [numOnlyA + numOnlyB + numBoth + numNeither, numNeither >= 10, figure.card.length], [30, true, 2]);
  is("a class for each colour", labels(figure), ["a", "b", "c", "Limit of each class (95 %)"]);
  const [points] = marksOf(figure, "points");
  is("a class takes a sample exactly where the point is at most at its line", [points.x, points.y].map((list) => Array.from(list, (v) => v <= 1)), [0, 1].map((k) => found.membership.map((row) => row[k])));

  const missed = [];
  for (const logScale of far.scales) {
    const own = await classScores(model, threeKinds((X) => (X[0].fill(far.value), X)), { logScale });
    sound(`a spectrum of 1e200, logScale "${logScale}"`, own);
    const [{ x, y }] = marksOf(own, "points");
    const [{ x: { domain } }] = own.panels;
    if (own.tables[0].columns[2].values[0] !== Infinity || own.info.numOffScale !== 1 || ![...x, ...y].every((v) => v >= domain[0] && v <= domain[1]) || !(domain[0] < 1 && domain[1] > 1) || x.length !== 30 || !/^1 sample is farther away/.test(own.note)) missed.push(logScale);
  }
  is("a distance too large for a number is at the edge, and the table keeps it", missed, []);
  const auto = await classScores(model, d);
  is("distances above 20 need logarithmic axes, by themselves", [auto.info.scale, auto.panels[0].x.scale, auto.panels[0].y.scale, Math.max(...Array.from(auto.tables[0].columns[2].values)) > 20], ["log", "log", "log", true]);

  const both = await classScores(ofKinds.plsda, d, { classes: plsda.pair, logScale: "none" });
  sound("PLS-DA of three classes", both);
  const { scores: T, labels: given } = await ofKinds.plsda.predict(d);
  const { centroids } = ofKinds.plsda;
  within("the distance to the mean scores of the class", apart(column(both.tables[0], "Score distance to c centroid"), d.ids.map((_, i) => Math.sqrt((T[2 * i] - centroids[4]) ** 2 + (T[2 * i + 1] - centroids[5]) ** 2))), plsda.tol);
  is("no limits; the line where both are as near", [both.info.kind, marksOf(both, "rule").map(({ slope, dash }) => [slope, dash]), both.info.numNearerA + both.info.numNearerB], [plsda.kind, [[1, undefined]], 30]);
  is("of the samples of these two classes, the nearer one is what the model says", d.ids.map((_, i) => i).filter((i) => i >= 10).every((i) => (column(both.tables[0], "Score distance to c centroid")[i] < column(both.tables[0], "Score distance to b centroid")[i] ? "c" : "b") === given[i]), true);

  for (const rule of ["q", "t2", "combined"]) {
    const own = await pw.pipeline(pw.simca({ components: 2, rule })).fit(d);
    const { membership } = await own.diagnostics(d);
    const drawn = await classScores(own, d);
    is(`rule "${rule}": the line at 1 is where the class ends`, [0, 1].map((k) => Array.from(drawn.info.plotted[k], (v) => v <= 1)), [0, 1].map((k) => membership.map((row) => row[k])));
  }

  // NumPy's class models of the beers (classifiers_reference.json, plsda_reference.json).
  const [calibration, test] = ["calibration", "test"].map(beerKinds);
  const wanted = kinds.simca.find(({ name }) => name === "beer SNV, 2 PCs");
  const ofBeers = await classScores(await pw.pipeline(pw.snv(), pw.simca({ components: 2 })).fit(calibration), test, { classes: ["low", "high"] });
  sound("SIMCA of the beers", ofBeers);
  const of = (name) => wanted.classes.indexOf(name);
  within("20 beers against two class models are NumPy's, relative", Math.max(...["low", "high"].map((name) => relative(column(ofBeers.tables[0], `Reduced distance to ${name}`), wanted.q.map((row, i) => Math.max(row[of(name)] / wanted.qLimits[of(name)], wanted.t2[i][of(name)] / wanted.t2Limits[of(name)]))))), 1e-7);
  const { models } = json(`${fixtures}plsda_reference.json`);
  const five = models.find(({ name }) => name === "beer SNV, centred, 5 LV");
  const near = await classScores(await pw.pipeline(pw.snv(), pw.plsda({ components: 5 })).fit(calibration), test, { classes: ["low", "medium"] });
  within("... and to two centroids in the scores of a PLS-DA", Math.max(...["low", "medium"].map((name) => relative(column(near.tables[0], `Score distance to ${name} centroid`), five.testScores.map((row) => Math.hypot(...row.map((v, a) => v - five.centroids[of(name)][a])))))), 1e-7);

  const bare = threeKinds(undefined, { classes: null, className: null });
  const plain = await classScores(model, bare);
  is("without true classes there is one colour and no column for them", [marksOf(plain, "points")[0].colour, column(plain.tables[0], "Class"), labels(plain).length], [undefined, undefined, 1]);
  is("truth takes their place, and one without a class is grey", labels(await classScores(model, bare, { truth: d.ids.map((_, i) => (i ? (i < 9 ? 1 : 2) : null)) })).slice(0, 3), ["1", "2", "(missing)"]);
  is("calls are refused, each with its reason", await unrefused(classScores, {
    "a class that is not there": [[model, d, { classes: ["a", "zzz"] }], new RegExp(`"zzz" is not a class of the model \\("a", "b", "c"\\).*\\(${simca.error}\\)`)],
    "one class": [[model, d, { classes: ["a"] }], /exactly two classes.*patworks:plot:Classes/],
    "the same twice": [[model, d, { classes: ["a", "a"] }], /exactly two classes/],
    "a regression": [[ofTests, data()], /^UNSUPPORTED_MODEL.*simca\(\) or plsda\(\); pls1 has none.*\(patworks:plot:ClassScoresModel\)/],
    "another classifier": [[await pw.pipeline(pw.knn()).fit(d), d], /^UNSUPPORTED_MODEL.*knn has none/],
    "what is not fitted": [[pw.pipeline(pw.simca()), d], /^NOT_FITTED/],
    "no dataset": [[model], /takes a dataset/],
    "a truth of other samples": [[model, d, { truth: ["a"] }], /^SHAPE_MISMATCH.*30, not 1.*\(patworks:plot:NoClass\)/],
    "a scale that is none": [[model, d, { logScale: true }], /must be "auto", "none" or "all"/],
  }), []);
}

const { confusion } = pw.plots;
console.log("\nplots.confusion(): PATworks' own tests, and confusionMatrix()\n");
{
  const { xLabel, scaleLabel, last, outlier, error } = upstream.classes.confusion;
  const d = threeKinds();
  // Classes that are harder to tell apart: some errors to count.
  const mixed = threeKinds((X) => X.map((row, i) => row.map((v, j) => v + (i % 7 === 0 ? 1.4 * X[(i + 11) % 30][j] : 0))));
  const model = ofKinds.plsda;
  const figure = await confusion(model, mixed);
  sound("PLS-DA of three classes", figure);
  const { labels: given } = await model.predict(mixed);
  const expected = ["a", "b", "c"].map((truth) => ["a", "b", "c"].map((other) => mixed.classes.filter((one, i) => one === truth && given[i] === other).length));
  is("how many of each class were given to each", [figure.info.counts, figure.info.counts.flat().filter(Boolean).length > 3], [expected, true]);
  is("... as confusionMatrix() counts them", figure.info.counts, pw.confusionMatrix(mixed.classes, given).counts.map((row) => Array.from(row)));
  within("the share that is right", Math.abs(figure.info.accuracy - pw.accuracy(mixed.classes, given)), 1e-15);
  const [table] = figure.tables;
  is("a row of the table for each cell", [table.columns[0].values.length, column(table, "Share of true class (%)")[0]], [9, (100 * expected[0][0]) / 10]);
  const [cells] = marksOf(figure, "cells");
  is("a cell for each, with the count and the share in it", [cells.text[0], cells.names[1], Array.from(cells.values, (v) => (Number.isNaN(v) ? 0 : v)).every((v, i) => v === column(table, "Share of true class (%)")[i])], [`${expected[0][0]}\n${(10 * expected[0][0]).toFixed(0)} %`, "a, predicted b", true]);
  is("the true classes down from the top, the predicted ones across", [figure.panels[0].x.label, figure.panels[0].y.domain, figure.panels[0].x.categories, figure.panels[0].scale.label, figure.panels[0].scale.domain], [xLabel, [3.5, 0.5], ["a", "b", "c"], scaleLabel, [0, 100]]);

  const only = await confusion(model, d.take([0, 1, 2]));
  sound("samples of one class", only);
  is("a class without a sample keeps its column, and has no row", [only.info.trueClasses, only.info.predictedClasses, only.info.counts, only.info.accuracy], [["a"], ["a", "b", "c"], [[3, 0, 0]], 1]);

  const strange = threeKinds((X) => [...X, X[0].map(() => outlier)], { ids: [...upstream.classes.ids, "OUT"], classes: [...upstream.classes.classes, "a"] });
  const strict = await confusion(ofKinds.simca, strange);
  sound("SIMCA with a sample of none", strict);
  is("what no class takes has a column of its own", [strict.info.numNotAssigned >= 1, strict.info.predictedClasses.at(-1), strict.info.counts.map((row) => row.length), strict.info.counts.flat().reduce((a, b) => a + b, 0)], [true, last, [4, 4, 4], 31]);

  const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.knn({ neighbors: 3 })), mixed, { folds: 5 });
  const crossed = await confusion(cv, mixed);
  sound("a cross-validation", crossed);
  is("... and its predictions, are counted by their ids", [crossed.info.accuracy, (await confusion({ ids: cv.predictions.ids.slice().reverse(), labels: Array.from(cv.predictions.labels).reverse() }, mixed)).info.accuracy], [pw.accuracy(mixed.classes, cv.predictions.labels), crossed.info.accuracy]);
  const table2 = pw.confusionMatrix(mixed.classes, given);
  is("what confusionMatrix() gives draws the same cells", (await confusion(table2, {})).info.counts, expected);
  const weighted = await confusion(pw.confusionMatrix(mixed.classes, given, { weights: mixed.ids.map((_, i) => 0.25 + (i % 2)) }), { title: "Weighted" });
  sound("counts with weights", weighted);
  is("... and one of weights is drawn as it is", [weighted.title, weighted.tables[0].columns[2].values.some((v) => !Number.isInteger(v))], ["Weighted", true]);

  is("classes in another order, with those left out after them", (await confusion(model, mixed, { classes: ["c", "a"] })).info.predictedClasses, ["c", "a", "b"]);
  const numbers = threeKinds(undefined, { classes: d.classes.map((name) => ({ a: 1, b: 2, c: 10 })[name]) });
  is("classes that are numbers", (await confusion(await pw.pipeline(pw.plsda({ components: 2 })).fit(numbers), numbers)).info.trueClasses, ["1", "2", "10"]);
  const some = await confusion(model, d, { truth: d.classes.map((name, i) => (i === 4 ? null : name)) });
  is("a sample without a true class is left out, and said", [some.info.numSamples, some.note], [29, "1 sample without a true class or a prediction is left out."]);
  is("calls are refused, each with its reason", await unrefused(confusion, {
    "no true classes": [[model, threeKinds(undefined, { classes: null, className: null })], new RegExp(`^NO_CLASSES.*\\(${error}\\)`)],
    "a regression": [[ofTests, d], /^UNSUPPORTED_MODEL.*pls1 predicts none.*\(patworks:plot:Classifier\)/],
    "predicted numbers": [[{ ids: d.ids, values: new Float64Array(30) }, d], /predicted numbers, not classes/],
    "what is not fitted": [[pw.pipeline(pw.plsda({ components: 2 })), d], /^NOT_FITTED/],
    "other samples": [[{ ids: ["x"], labels: ["a"] }, d], /^UNKNOWN_ID/],
    "a sample twice": [[{ ids: ["K1", "K1"], labels: ["a", "b"] }, d], /^DUPLICATE_IDS/],
    "a table that is not square": [[{ counts: [[1, 2]], classes: ["a", "b"] }], /^SHAPE_MISMATCH/],
    "classes twice": [[model, d, { classes: ["a", "a"] }], /each once/],
    "a truth beside a table": [[table2, { truth: ["a"] }], /truth/],
  }), []);
  const lettered = (text) => faultOf({ figure: 1, kind: "cells", says: "s", panels: [{ x: { label: "", domain: [0, 3] }, y: { label: "", domain: [0, 2] }, marks: [{ mark: "cells", x: [1, 2], y: [1], colour: [1, 2], text }] }] });
  is("a text for each cell, or none", [lettered(["a", "b"]), /1 values in text, not 2/.test(lettered(["a"]))], [null, true]);
}

{
  const { detectionPerformance: draw } = pw.plots;
  console.log("\nplots.detectionPerformance(): PATworks' own test, and every curve by its definition\n");
  const { truth, scores, threshold, cohort, rows, outcomes, error } = upstream.compared.detection;
  const four = await draw(await pw.detectionPerformance(truth, scores, { threshold, cohort, originalRows: rows }));
  sound("PATworks' four rows", four);
  const [points] = four.panels[2].marks;
  is("what was decided of each row, in its order", [Object.keys(outcomes).map((i) => four.panels[2].y.categories[points.y[i] - 1]), Array.from(points.x), points.names[2], points.table], [Object.values(outcomes), [1, 2, 3, 4], "test, row 12", 2]);

  // 60 rows in two cohorts (validation_reference.json), with the numbers of NumPy at the threshold.
  const made = json(`${fixtures}validation_reference.json`).detection;
  const specimenIds = made.truth.map((is, i) => `${made.cohort[i]} ${is ? "p" : "n"}${i % 9}`);
  const result = await pw.detectionPerformance(made.truth, made.scores, { cohort: made.cohort, specimenIds });
  const figure = await draw(result);
  sound("60 rows in two cohorts", figure);
  const cohorts = [...new Set(made.cohort)];
  is("a curve of each kind and a point for each cohort", [marksOf(figure, "lines").length, figure.panels.slice(0, 2).map(({ marks }) => marks.at(-1).names)], [2 * cohorts.length, [cohorts, cohorts]]);
  within("the numbers at the threshold are NumPy's", Math.max(...made.youden.summary.flatMap((row, k) => ["Sensitivity", "Specificity", "Precision"].map((name) => Math.abs(column(figure.tables[0], name)[k] - row[name.toLowerCase()])))), 1e-14);
  const worst = [0, 0, 0];
  cohorts.forEach((name, k) => {
    const [is, own] = [made.truth, made.scores].map((list) => list.filter((_, i) => made.cohort[i] === name));
    const [positives, negatives] = [is.filter(Boolean).length, is.filter((one) => !one).length];
    const called = (at) => ({ found: own.filter((v, i) => v >= at && is[i]).length, wrong: own.filter((v, i) => v >= at && !is[i]).length });
    const steps = [...new Set(own)].sort((a, b) => b - a).map(called);
    const [roc, recalled] = figure.panels.slice(0, 2).map(({ marks }) => marks.filter(({ mark }) => mark === "lines")[k]);
    worst[0] = Math.max(worst[0], apart(roc.x, [0, ...steps.map(({ wrong }) => wrong / negatives)]), apart(roc.y, [0, ...steps.map(({ found }) => found / positives)]));
    // At each recall the precision of the first threshold that reaches it.
    steps.forEach(({ found, wrong }, s) => (worst[1] = Math.max(worst[1], Math.abs(recalled.x[2 * s + 1] - found / positives), Math.abs(recalled.y[2 * s + 1] - found / (found + wrong)))));
    // The area under the steps is the average precision of the result.
    let area = 0;
    for (let i = 1; i < recalled.x.length; i++) if (recalled.x[i] > recalled.x[i - 1]) area += (recalled.x[i] - recalled.x[i - 1]) * recalled.y[i];
    worst[2] = Math.max(worst[2], Math.abs(area - column(figure.tables[1], "Average precision")[k]));
  });
  within("each point of the ROC curves counts the rows at or above its threshold", worst[0], 1e-15);
  within("... and those of precision over recall", worst[1], 1e-15);
  within("the area under the steps drawn is the average precision", worst[2], 1e-13);
  const bySpecimen = await draw(result, { unit: "specimen" });
  sound("by specimen", bySpecimen);
  is("the curves of the specimens, the decisions of the rows", [bySpecimen.panels[0].title, bySpecimen.info.cohorts[0].positives < figure.info.cohorts[0].positives, bySpecimen.panels[2].marks[0].x.length], ["ROC by specimen", true, 60]);

  const oneSided = await draw(await pw.detectionPerformance([0, 1, 0, 0], [0, 1, 0.2, 2], { cohort: ["calibration", "calibration", "blanks", "blanks"] }));
  sound("a cohort of negatives alone", oneSided);
  is("... has no curve and no point, and the note says why", [marksOf(oneSided, "lines").length, /^blanks has only positives or only negatives/.test(oneSided.note)], [2, true]);
  const silent = await draw(await pw.detectionPerformance([0, 1], [1, 0], { maxFalsePositiveRate: 0 }));
  sound("a threshold that raises no alarm", silent);
  is("it is infinite, and said so", silent.subtitle.startsWith("Threshold ∞, chosen on calibration with at most 0 % false alarms"), true);
  is("calls are refused, each with its reason", await unrefused(draw, {
    "nothing": [[], new RegExp(`pw\\.detectionPerformance\\(isPositive, scores\\).*\\(${error}\\)`)],
    "another result": [[{ rows: [] }], /DetectionReport/],
    "specimens that it does not have": [[await pw.detectionPerformance([0, 1], [0, 1]), { unit: "specimen" }], /nothing by specimen: .*specimenIds.*DetectionReport/],
    "a unit that is none": [[result, { unit: "batch" }], /must be "row" or "specimen"/],
    "PATworks' spectra": [[result, { axis: [1, 2] }], /axis/],
  }), []);
}

// ------------------------------------------ process, transfer and studies

console.log("\nA hollow point\n");
{
  const figureOf = (entry) => ({ figure: 1, kind: "hollow", says: "s", legend: [{ label: "a", colour: 1, ...entry }], panels: [{ x: { label: "x", domain: [0, 2] }, y: { label: "y", domain: [0, 2] }, marks: [{ mark: "points", x: [1], y: [1], hollow: true }] }] });
  is("a circle, a square and a diamond may be hollow in the legend, a line may not", ["circle", "square", "diamond", "line"].map((shape) => faultOf(figureOf({ shape, hollow: true })) === null), [true, true, true, false]);
}

const { trajectory } = pw.plots;
const processes = upstream.process;
/** A chart by its definition, one value after the other. */
const chartOf = (values, own, { lambda = 0.2, limitMultiplier = 3, allowance = 0.5, decisionInterval = 5, target } = {}) => {
  const mean = own.reduce((sum, v) => sum + v, 0) / own.length;
  const scale = Math.sqrt(own.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (own.length - 1));
  const centre = target ?? mean;
  let [z, high, low] = [0, 0, 0];
  const rows = values.map((v, k) => {
    const one = (v - centre) / scale;
    z = lambda * one + (1 - lambda) * z;
    [high, low] = [Math.max(0, high + one - allowance), Math.min(0, low + one + allowance)];
    const width = limitMultiplier * Math.sqrt((lambda / (2 - lambda)) * (1 - (1 - lambda) ** (2 * (k + 1))));
    return { ewma: centre + scale * z, upper: centre + scale * width, ewmaAlarm: Math.abs(z) > width, cusumAlarm: high > decisionInterval || low < -decisionInterval, outside: Math.abs(one) > limitMultiplier };
  });
  return { centre, scale, rows };
};
console.log("\nplots.trajectory(): PATworks' own tests, and NumPy\n");
{
  const cases = processes.trajectory;
  const byBatch = timed.withSamples([{ name: "Batch", values: upstream.spectra.data.Batch }]);
  const { values } = await ofTests.predict(timed);
  const reversed = timed.take(timed.ids.map((_, i) => 29 - i));
  const figure = await trajectory(ofTests, reversed);
  sound("one run", figure);
  const [table] = figure.tables;
  is("the samples stand in the order of time again, with their references", [column(table, "Sample"), Array.from(column(table, "Reference"))], [timed.ids, Array.from(timed.y)]);
  within("... and with the predictions of the model", apart(column(table, "Predicted"), values), cases.time.tol);
  is("its axes, its one line and the hollow points of the references", [figure.panels[0].x.label, figure.panels[0].y.label, marksOf(figure, "lines").length, marksOf(figure, "points").map(({ hollow, x }) => [hollow ?? false, x.length])], [cases.time.xLabel, cases.time.yLabel, 1, [[true, 30], [false, 30]]]);

  const groups = await trajectory(ofTests, byBatch, { groupBy: "Batch" });
  sound("a line for each batch", groups);
  is("the batches in the legend, and the rows of the first in the order of time", [labels(groups), column(groups.tables[0], "Row").filter((_, k) => column(groups.tables[0], "Group")[k] === cases.groups.legend[0])], [[...cases.groups.legend, "Reference value"], cases.groups.first]);
  is("a line of each has the times of its samples", marksOf(groups, "lines").map(({ x, colour }) => [x[0], x.length, colour]), [[6, 10, 1], [2, 10, 2], [4, 10, 3]]);
  const bare = data({ y: new Float64Array(30).fill(NaN) });
  const ordered = await trajectory(ofTests, bare);
  sound("samples without a time or a reference", ordered);
  is("they stand in their order, and no reference is drawn", [ordered.panels[0].x.label, marksOf(ordered, "points").length, labels(ordered)], [cases.groups.xLabel, 1, []]);

  const ewma = await trajectory(ofTests, timed, { chart: "ewma", lambda: cases.ewma.lambda });
  sound("an EWMA", ewma);
  const wanted = chartOf(Array.from(values), Array.from(values), { lambda: cases.ewma.lambda });
  within("the EWMA and its limits are those of the closed form", Math.max(apart(column(ewma.tables[0], "EWMA"), wanted.rows.map((row) => row.ewma)), apart(column(ewma.tables[0], "Upper limit"), wanted.rows.map((row) => row.upper))), cases.ewma.tol);
  is("... and so are its alarms", [column(ewma.tables[0], "Alarm"), ewma.info.numAlarms, labels(ewma).includes("EWMA limits")], [wanted.rows.map((row) => row.ewmaAlarm), wanted.rows.filter((row) => row.ewmaAlarm).length, true]);

  const first = Array.from(values).slice(0, cases.cusum.reference);
  const cusum = await trajectory(ofTests, timed, { chart: "cusum", chartReference: first.map((_, i) => i + 1) });
  sound("a CUSUM", cusum);
  const sums = chartOf(Array.from(values), first);
  is("the alarms are those of its recurrences, from ten reference samples, and there are no limits", [column(cusum.tables[0], "Alarm"), cusum.info.referenceCount, sums.rows.some((row) => row.cusumAlarm), column(cusum.tables[0], "Upper limit").every(Number.isNaN), marksOf(cusum, "points").at(-1).x.length], [sums.rows.map((row) => row.cusumAlarm), 10, true, true, sums.rows.filter((row) => row.cusumAlarm).length]);
  is("the reference by names, and by true and false, is the same", await Promise.all([first.map((_, i) => `S${i + 1}`), timed.ids.map((_, i) => i < 10)].map(async (chartReference) => JSON.stringify(await trajectory(ofTests, timed, { chart: "cusum", chartReference })) === JSON.stringify(cusum))), [true, true]);

  const { residuals: list, reference: own, target, tol } = cases.shewhart;
  const fixed = await trajectory(list, { chart: "shewhart", chartReference: list.map((_, i) => i < own), target });
  sound("fixed limits, of a list alone", fixed);
  const { scale } = chartOf(list, list.slice(0, own));
  within("they lie 3 standard deviations of the reference from the target", Math.max(Math.abs(fixed.info.referenceScale - scale), apart(column(fixed.tables[0], "Upper limit"), list.map(() => 3 * scale)), apart(column(fixed.tables[0], "Lower limit"), list.map(() => -3 * scale))), tol);
  is("what lies outside, the centre and both limits", [column(fixed.tables[0], "Alarm"), marksOf(fixed, "rule").map(({ at, dash }) => [at === 0 ? 0 : Math.sign(at), Boolean(dash)])], [list.map((v) => Math.abs(v) > 3 * scale), [[0, false], [-1, true], [1, true]]]);
  is("the axes of a list", [fixed.panels[0].x.label, fixed.panels[0].y.label, labels(fixed).at(-1)], [cases.shewhart.xLabel, cases.shewhart.yLabel, "Outside the limits"]);
  is("of those outside the farthest have their names", written(marksOf(fixed, "points")[0]).length, Math.min(12, fixed.info.numAlarms));

  const given = await trajectory(values, timed, { chart: "ewma" });
  sound("predictions in place of the model", given);
  is("they give the same chart, and say what they are of", [apart(column(given.tables[0], "EWMA"), column((await trajectory(ofTests, timed, { chart: "ewma" })).tables[0], "EWMA")), given.subtitle, given.panels[0].y.label], [0, cases.values.subtitle, cases.time.yLabel]);
  const bySpecimen = timed.withSamples([{ name: "Specimen", values: timed.ids.map((_, i) => `P${1 + Math.floor(i / 3)}`) }]);
  const specimens = await trajectory(values, bySpecimen, { groupBy: "Specimen", chart: "shewhart" });
  sound("ten groups", specimens);
  is("each has a chart of its own, from its first half", [specimens.info.groups.length, specimens.info.target.map((v, k) => Math.abs(v - (values[3 * k] + values[3 * k + 1]) / 2) < 1e-12)], [cases.values.specimens, Array(10).fill(true)]);
  is("the seventh has the last colour, and the others stand together", labels(specimens).slice(0, 8), [...Array.from({ length: 7 }, (_, k) => `P${k + 1}`), "Other (3 groups)"]);

  // Two responses: the one that is named.
  const { axis, X, Y, responseNames, responseUnits, calibration, length, lambda, tol: near } = cases.runs;
  const both = new pw.Dataset({ name: "two responses", axis: Float64Array.from(axis), axisName: "Wavelength", axisUnit: "nm", X: flat(X), Y: flat(Y), responseNames, responseUnits, ids: X.map((_, i) => `S${i + 1}`), roles: X.map((_, i) => (i < calibration ? "calibration" : "test")), sourceRows: X.map((_, i) => i) })
    .withSamples([{ name: "Time", values: X.map((_, i) => i % length) }, { name: "Run", values: X.map((_, i) => `R${1 + Math.floor(i / length)}`) }]);
  const pls2 = await pw.pipeline(pw.meanCenter(), pw.pls({ components: 2 })).fit(both.role("calibration"));
  const { values: ofBoth } = await pls2.predict(both);
  for (const [j, response] of responseNames.entries()) {
    const own2 = await trajectory(pls2, both, { groupBy: "Run", chart: "ewma", lambda, response });
    sound(`a chart for each run, ${response}`, own2);
    const worst = [0, 1, 2, 3].map((k) => {
      const p = Array.from({ length }, (_, i) => ofBoth[2 * (k * length + i) + j]);
      const one = chartOf(p, p.slice(0, length / 2), { lambda });
      const mine = Array.from(column(own2.tables[0], "EWMA")).filter((_, i) => column(own2.tables[0], "Group")[i] === `R${k + 1}`);
      return Math.max(Math.abs(own2.info.target[k] - one.centre), apart(mine, one.rows.map((row) => row.ewma)));
    });
    within("the limits of each come from its own first half", Math.max(...worst), near);
    is("its name, unit and references", [own2.panels[0].y.label, Array.from(column(own2.tables[0], "Reference"))], [`Predicted ${response} (${responseUnits[j]})`, Y.map((row) => row[j])]);
  }
  is("predictions of both, and a model of one of them, find their response", [
    JSON.stringify((await trajectory(await pls2.predict(both), both, { response: "Moisture" })).tables) === JSON.stringify((await trajectory(pls2, both, { response: "moisture" })).tables),
    (await trajectory(await pw.pipeline(pw.pls({ components: 2 })).fit(both.role("calibration").response("Moisture")), both)).panels[0].y.label,
  ], [true, "Predicted Moisture (%)"]);

  const { skipped } = cases;
  const lines = plain(skipped.values.map(() => [0])).withSamples([{ name: "Batch", values: skipped.batch }]);
  const some = await trajectory(skipped.values, lines, { groupBy: "Batch", chart: "shewhart" });
  sound("batches that cannot have a chart", some);
  const ofA = (name) => Array.from(column(some.tables[0], name)).slice(0, 6);
  is("they go without, by name, and the first has its own", [some.info.skippedGroups, some.info.target[0], some.info.referenceScale[0], ofA("Lower limit"), ofA("Upper limit"), ofA("Alarm"), some.info.numAlarms, /^No chart for B and C/.test(some.note), Array.from(column(some.tables[0], "Lower limit")).slice(6).every(Number.isNaN)], [skipped.names, skipped.target, skipped.scale, Array(6).fill(skipped.limits[0]), Array(6).fill(skipped.limits[1]), skipped.alarms, 1, true, true]);

  // NumPy and SciPy on the beers, in four batches whose clocks run against the order of the samples.
  const { chart: made } = reference.process;
  const { batch, clock, batches, ...settings } = made;
  const ofBatches = beer.withSamples([{ name: "Batch", values: batch }, { name: "Clock", values: clock, unit: "min" }]);
  for (const kind of ["ewma", "cusum", "shewhart"]) {
    const own3 = await trajectory(byNumPy, ofBatches, { groupBy: "Batch", timeColumn: "Clock", chart: kind, ...settings });
    sound(`four batches, ${kind}`, own3);
    const all = (key) => batches.flatMap((one) => one[key]);
    const table3 = own3.tables[0];
    is("the order of the samples and the alarms are NumPy's", [column(table3, "Row").map((row) => row - 1), column(table3, "Alarm")], [all("rows"), batches.flatMap((one) => one.alarms[kind])]);
    within("... and the statistics", Math.max(apart(own3.info.target, all("target")), apart(own3.info.referenceScale, all("sd")), apart(column(table3, "EWMA"), all("ewma")), apart(column(table3, "CUSUM above"), all("above")), apart(column(table3, "CUSUM below"), all("below")), ...(kind === "ewma" ? [apart(column(table3, "Upper limit"), all("upper")), apart(column(table3, "Lower limit"), all("lower"))] : [])), 1e-11);
  }

  // Samples without a time, of one time, and without a group.
  const odd = plain([[0], [0], [0], [0], [0]]).withSamples([{ name: "Time", values: [3, NaN, 1, 1, 2] }, { name: "Batch", values: ["a", "a", "", "a", "a"] }]);
  const holes = await trajectory([10, 20, 30, 40, 50], odd, { groupBy: "Batch" });
  sound("gaps in time and batch", holes);
  is("those of one time keep their order, one without a time comes last, one without a batch is a group of its own", [column(holes.tables[0], "Row"), column(holes.tables[0], "Group").at(-1), marksOf(holes, "lines").map(({ x, colour }) => [Array.from(x), colour])], [[4, 5, 1, 2, 3], "(missing)", [[[1, 2, 3], 1], [[1], "missing"]]]);
  check("... and the note says so", /^1 sample without a value in Time is not drawn/.test(holes.note), holes.note);
  const days = await trajectory([1, 2, 3], plain([[0], [0], [0]]).withSamples([{ name: "Taken", values: [new Date(2e11), new Date(2e11 + 36e5), new Date(2e11 - 72e5)] }]), { timeColumn: "Taken" });
  is("times are hours after the first", [days.panels[0].x.label, Array.from(days.tables[0].columns[2].values)], ["Taken (h from start)", [0, 2, 3]]);
  const partly = await trajectory([1, NaN, 3, 4], { chart: "ewma" });
  sound("a value missing", partly);
  is("... is a gap in the chart, which goes on", [Array.from(column(partly.tables[0], "EWMA"), Number.isNaN), partly.info.referenceCount], [[false, true, false, false], 3]);
  sound("one value", await trajectory([1]));

  is("calls are refused, each with its reason", await unrefused(trajectory, {
    "predictions of other samples": [[Array.from(values).slice(0, 5), timed], new RegExp(`Got 5 predictions for 30 samples.*\\(${cases.values.error}\\)`)],
    "no samples for a model": [[ofTests], /takes a dataset.*\(patworks:plot:Data\)/],
    "a column that is not there": [[ofTests, timed, { groupBy: "Nope" }], /^NO_COLUMN: groupBy of .*\(patworks:plot:GroupBy\)/],
    "groups as a list": [[ofTests, timed, { groupBy: ["a"] }], /name of a column.*patworks:plot:GroupBy/],
    "a time that is not there": [[ofTests, timed, { timeColumn: "Nope" }], /^NO_COLUMN.*patworks:plot:TimeColumn/],
    "a time of text": [[ofTests, byBatch.withSamples([{ name: "Who", values: byBatch.ids }]), { timeColumn: "Who" }], /holds text.*patworks:plot:TimeColumn/],
    "groups of a list alone": [[[1, 2], { groupBy: "Batch" }], /groupBy .* needs the dataset/],
    "a reference of another length": [[ofTests, timed, { chart: "ewma", chartReference: [true] }], /30, not 1.*\(patworks:plot:ChartReference\)/],
    "a reference that is not there": [[ofTests, timed, { chart: "ewma", chartReference: [1, 31] }], /from 1 to 30; got 31.*patworks:plot:ChartReference/],
    "a reference of one": [[ofTests, timed, { chart: "ewma", chartReference: [1] }], /patworks:monitoring:ReferenceScale/],
    "another chart": [[ofTests, timed, { chart: "p" }], /must be "none", "ewma", "cusum" or "shewhart"/],
    "a weight above 1": [[ofTests, timed, { chart: "ewma", lambda: 2 }], /Lambda must be at most 1/],
    "PATworks' label": [[ofTests, timed, { yLabel: "x" }], /yLabel/],
    "several responses": [[pls2, both], /^SEVERAL_RESPONSES.*"API", "Moisture".*\{ response: "API" \}/],
    "a response that is not there": [[pls2, both, { response: "Fat" }], /^INVALID_OPTION: response of .*patworks:plot:Response/],
  }), []);
}

const { residualControlChart: chartFigure } = pw.plots;
console.log("\nplots.residualControlChart(): the numbers of the chart, which PATworks worked out by hand\n");
{
  const { recurrences: hand } = json(`${fixtures}monitoring_patworks.json`).controlChart;
  const run = pw.residualControlChart(hand.options).fit(hand.reference).update(hand.residuals);
  const figure = await chartFigure(run);
  sound("four checks", figure);
  const [table] = figure.tables;
  within("EWMA, limits and both sums", Math.max(...Object.entries({ EWMA: hand.ewma, "Upper limit": hand.upperLimit, "Lower limit": hand.upperLimit.map((v) => -v), "CUSUM above": hand.cusumPositive, "CUSUM below": hand.cusumNegative }).map(([name, list]) => apart(column(table, name), list))), 1e-14);
  is("the alarms, and where each is drawn: at the statistic that raised it", [column(table, "EWMA alarm"), column(table, "CUSUM alarm"), figure.panels.map(({ marks }) => marks.filter(({ hollow }) => hollow).map(({ x, y }) => [x, y]))], [hand.ewmaAlarm, hand.cusumAlarm, [[[[2, 4], [1.25, -1.1875]]], [[[4], [-3]]]]]);
  is("both panels have one axis, and the limits are dashed", [JSON.stringify(figure.panels[0].x) === JSON.stringify(figure.panels[1].x), marksOf(figure, "rule").map(({ at, dash }) => [at, Boolean(dash)])], [true, [[0, false], [2, true], [-2, true], [0, false]]]);
  is("the card has the first alarm of each", figure.card, ["EWMA: 2 alarms, the first at check 2  ·  CUSUM: 1 alarm, the first at check 4"]);

  // Later checks go on counting; a missing one is a gap; of several responses one is named by its number.
  const later = await chartFigure(run.chart.update([0, NaN, 0]));
  sound("later checks with a gap", later);
  is("their numbers follow on, and the gap is told", [column(later.tables[0], "Check"), Array.from(column(later.tables[0], "EWMA"), Number.isNaN), later.note], [[5, 6, 7], [false, true, false], "1 check without a residual is a gap."]);
  const two = pw.residualControlChart().fit([[-1, 9], [0, 10], [1, 11]]).update([[0, 10], [1, 14]]);
  const second = await chartFigure(two, { response: 2 });
  sound("the second of two responses", second);
  is("its own residuals about its own mean", [Array.from(column(second.tables[0], "Residual")), second.info.target, second.subtitle], [[10, 14], 10, "Response 2 of 2  ·  n = 2"]);
  const calm = await chartFigure(pw.residualControlChart().fit([-1, 0, 1]).update([0, 0]));
  is("without an alarm none is in the legend", [labels(calm).includes("Alarm"), calm.info.numEwmaAlarms, calm.info.firstEwmaAlarm], [false, 0, NaN]);
  is("calls are refused, each with its reason", await unrefused(chartFigure, {
    "nothing": [[], /residualControlChart\(\)\.fit\(reference\)\.update\(residuals\).*\(patworks:plotting:ResidualChart\)/],
    "a chart that has charted nothing": [[run.chart], /patworks:plotting:ResidualChart/],
    "another result": [[{ row: [1] }], /patworks:plotting:ResidualChart/],
    "two responses": [[two], /^SEVERAL_RESPONSES.*2 columns.*\{ response: 1 \}/],
    "a third one": [[two, { response: 3 }], /from 1 to 2; got 3/],
    "PATworks' label": [[run, { responseLabel: "x" }], /responseLabel/],
  }), []);
}

const { transfer } = pw.plots;
console.log("\nplots.transfer(): PATworks' own tests, and NumPy\n");
{
  const { paired, matrix } = processes.transfer;
  const base = data();
  const cols = base.cols;
  const own = Array.from({ length: paired.rows }, (_, i) => rowOf({ matrix: { values: base.X, columns: base.axis } }, i));
  const setOf = (rows, ids, more = {}) => plain(rows, { name: "", axis: base.axis, axisName: "Wavelength", axisUnit: "nm", ids, ...more });
  const names = base.ids.slice(0, paired.rows);
  const second = own.map((row, i) => row.map((v, j) => paired.gain * v + paired.offset + paired.noise[i][j]));
  const third = own.map((row, i) => row.map((v, j) => v + paired.left[i][j]));
  const primary = setOf(own, names, { name: "standards" });
  const secondary = setOf(paired.order.map((k) => second[k - 1]), paired.order.map((k) => names[k - 1]));
  const figure = await transfer(primary, secondary, setOf(third, names));
  sound("before and after", figure);
  const [before, after] = [second, third].map((rows) => rows.map((row, i) => row.map((v, j) => v - own[i][j])));
  const meanOf = (rows) => rows[0].map((_, j) => rows.reduce((sum, row) => sum + row[j], 0) / rows.length);
  const sdOf = (rows) => meanOf(rows).map((mean, j) => Math.sqrt(rows.reduce((sum, row) => sum + (row[j] - mean) ** 2, 0) / (rows.length - 1)));
  const rmsOf = (rows) => Math.sqrt(rows.flat().reduce((sum, v) => sum + v * v, 0) / rows.flat().length);
  const [table] = figure.tables;
  within("samples are paired by their names: the mean difference and its deviation", Math.max(apart(column(table, "Mean before"), meanOf(before)), apart(column(table, "SD before"), sdOf(before)), apart(column(table, "Mean after"), meanOf(after)), apart(column(table, "SD after"), sdOf(after))), paired.tol);
  within("the RMS before and after, and the reduction, relative", relative([figure.info.rmsBefore, figure.info.rmsAfter, figure.info.reduction], [rmsOf(before), rmsOf(after), 100 * (1 - rmsOf(after) / rmsOf(before))]), 1e-10);
  is("the pairing, two lines, the label and the subtitle", [figure.info.pairing, marksOf(figure, "lines").length, figure.panels[0].y.label, figure.subtitle], ["SampleID", 2, paired.yLabel, "standards  ·  8 paired standards (by their names)"]);
  const spectraView = await transfer(primary, secondary, { view: "spectra" });
  sound("the spectra, without a transfer", spectraView);
  is("16 spectra, the second eight in the order of the first", [spectraView.tables[0].columns[1].values, Number.isNaN(spectraView.info.rmsAfter), apart(rowOf(spectraView.tables[0], 8), second[0]), marksOf(spectraView, "lines")[0].count], [[...names, ...names], true, 0, 16]);

  // What was changed row by row follows the pairing of what it was made of.
  const A = Array.from({ length: 5 }, (_, i) => Array.from({ length: 8 }, (_, j) => (i + 1) * (j + 1)));
  const ids = A.map((_, i) => `S${i + 1}`);
  const mixed = (rows) => matrix.order.map((k) => rows[k - 1]);
  const followed = await transfer(plain(A, { ids }), plain(mixed(A).map((row) => row.map((v) => v + matrix.offset)), { ids: mixed(ids) }), plain(mixed(A)));
  is("a transferred set with other names follows the secondary", [followed.info.pairing, followed.info.rmsBefore, followed.info.rmsAfter, followed.info.reduction], ["SampleID", matrix.offset, 0, 100]);
  const unnamed = await transfer(plain(A, { ids, name: "" }), plain(A.map((row) => row.map((v) => v + 1)), { name: "" }));
  is("other names altogether: in their order", [unnamed.info.pairing, unnamed.info.rmsBefore, unnamed.subtitle, unnamed.info.names], ["row order", 1, "5 paired standards (in their order)", ["primary", "secondary"]]);
  const single = await transfer(plain([[1, 2]], { name: "A" }), plain([[2, 4]], { name: "B", axis: [5, 6] }));
  sound("a single sample, on two axes", single);
  is("... has no deviation, and the note speaks of the axes", [Array.from(column(single.tables[0], "SD before")), labels(single)[0], /different axes/.test(single.note)], [[0, 0], "Before (B − A)", true]);
  const gap = await transfer(plain([[1, NaN, 3]]), plain([[2, 3, 4]]));
  sound("a value missing", gap);
  is("... leaves no mean there and no RMS", [Array.from(column(gap.tables[0], "Mean before")), Number.isNaN(gap.info.rmsBefore), gap.card], [[1, NaN, 1], true, ["RMS difference before n/a"]]);
  const many = plain(Array.from({ length: 150 }, (_, i) => [i, i + 1]));
  const drawn = await transfer(many, many, many, { view: "spectra" });
  is("of 150 samples 66 are drawn, the same of each", [marksOf(drawn, "lines")[0].count, marksOf(drawn, "lines")[0].names.slice(0, 66).join() === marksOf(drawn, "lines")[0].names.slice(66, 132).join(), drawn.tables[0].matrix.values.length], [198, true, 900]);

  // NumPy on eight beers.
  const made = reference.process.transfer;
  const standards = beer.take(made.rows);
  const other = new pw.Dataset({ ...standards, name: "other", X: standards.X.map((v, k) => 1.06 * v + 0.04 + 0.004 * Math.sin((k % beer.cols) / 40)) });
  const back = new pw.Dataset({ ...other, X: other.X.map((v) => (v - 0.04) / 1.06) });
  const ofBeers = await transfer(standards, other, back);
  sound("eight beers", ofBeers);
  const every = (name) => Array.from(column(ofBeers.tables[0], name)).filter((_, j) => j % made.every === 0);
  within("NumPy's means and deviations", Math.max(apart(every("Mean before"), made.mean[0]), apart(every("Mean after"), made.mean[1]), apart(every("SD before"), made.sd[0]), apart(every("SD after"), made.sd[1])), 1e-14);
  within("... and RMS, relative", relative([ofBeers.info.rmsBefore, ofBeers.info.rmsAfter], made.rms), 1e-12);
  is("calls are refused, each with its reason", await unrefused(transfer, {
    "fewer samples": [[primary, setOf(own.slice(0, 3), names.slice(0, 3))], new RegExp(`has 3 spectra and primary has 8.*\\(${paired.error}\\)`)],
    "fewer variables": [[primary, plain(own.map((row) => row.slice(1)))], new RegExp(`has ${cols - 1} variables, and primary has ${cols}.*\\(patworks:plot:TransferShape\\)`)],
    "one set": [[primary], /takes a dataset/],
    "another view": [[primary, secondary, { view: "mean" }], /must be "difference" or "spectra"/],
    "PATworks' names": [[primary, secondary, { names: ["a", "b"] }], /names/],
  }), []);
}

const { spectralRegistration: registered } = pw.plots;
console.log("\nplots.spectralRegistration(): PATworks' own test, and register()\n");
{
  const { from, to, status } = processes.registration;
  // The data of PiecewiseRegistrationTest: three peaks on an axis that is not even.
  const axis = Float64Array.from({ length: 351 }, (_, k) => k / 10 + 0.014 * Math.sin(k));
  const peaks = (a, b, c) => Array.from(axis, (x) => Math.exp(-(((x - a) / 0.75) ** 2)) + 0.8 * Math.exp(-(((x - b) / 0.8) ** 2)) + 0.5 * Math.exp(-(((x - c) / 0.64) ** 2)));
  const profile = peaks(10, 20, 28);
  const setOf = (rows, more = {}) => plain(rows, { axis, axisUnit: "nm", axisName: "wavelength", ...more });
  const template = pw.piecewiseSpectralRegistration({ anchorWindows: [[7, 13], [17, 23], [25, 31]], maxShift: 0.9, minProminence: 0.05, anchorNames: ["First", "Second", "Third"] });
  const fitted = await template.fit(setOf([profile]));
  const failed = await registered(fitted, setOf([profile.map((v, j) => (axis[j] >= from && axis[j] <= to ? 0 : v))]));
  sound("a spectrum without its first peak", failed);
  const [anchors] = failed.tables;
  is("the anchor is missing, its name says so, and nothing is aligned", [failed.info.valid, column(anchors, "Status"), marksOf(failed, "points")[1].labels, marksOf(failed, "lines").length, /^First is missing/.test(failed.note)], [false, [status, "matched", "matched"], ["First: missing", "Second", "Third"], 3, true]);

  const moved = setOf([profile, peaks(10.62, 19.55, 28)], { ids: ["same", "moved"] });
  const figure = await registered(fitted, moved, { row: "moved" });
  sound("a spectrum that is aligned", figure);
  const { data: aligned, displacements, outputAxis, candidatePositions } = await fitted.register(moved);
  is("its displacements, its peaks and the aligned spectrum are those of register()", [Array.from(column(figure.tables[0], "Displacement (nm)")), figure.info.candidatePositions, Array.from(column(figure.tables[3], "Aligned")), Array.from(column(figure.tables[3], "Wavelength (nm)"))], [displacements[1], candidatePositions[1], rowOf({ matrix: { values: aligned.X, columns: outputAxis } }, 1), Array.from(outputAxis)]);
  within("the first peak lies 0.62 above its place, the second 0.45 below", apart(figure.info.displacements.slice(0, 2), [0.62, -0.45]), 0.012);
  const [points] = marksOf(figure, "points");
  within("the peaks stand on the measured spectrum: near its maximum", Math.max(...[1, 0.8, 0.5].map((height, k) => Math.abs(points.y[k] - height))), 0.01);
  is("both panels have the axis of the spectra", figure.panels.map(({ x }) => x.domain), [[axis[0], axis[350]], [axis[0], axis[350]]]);
  is("by its number it is the same", JSON.stringify(await registered(fitted, moved, { row: 2 })) === JSON.stringify(figure), true);

  // On an axis that falls the figure has the same numbers, the other way round.
  const turn = (rows, more) => setOf(rows.map((row) => row.slice().reverse()), { axis: axis.slice().reverse(), ...more });
  const falling = await registered(await template.fit(turn([profile])), turn([peaks(10.62, 19.55, 28)]));
  sound("a falling axis", falling);
  is("the axis falls", falling.panels[0].x.domain, [axis[350], axis[0]]);
  within("the same displacements, and peaks on the spectrum", Math.max(apart(falling.info.displacements, figure.info.displacements), apart(marksOf(falling, "points")[0].y, points.y)), 1e-9);
  is("calls are refused, each with its reason", await unrefused(registered, {
    "one shift for all": [[await pw.spectralRegistration({ maxShift: 0.9 }).fit(setOf([profile])), moved, { row: 1 }], /^UNSUPPORTED_MODEL.*one shift/],
    "what is not fitted": [[template, moved], /^NOT_FITTED.*\(patworks:estimator:NotFitted\)/],
    "several samples": [[fitted, moved], /draws one sample: give row.*"same"/],
    "a sample that is not there": [[fitted, moved, { row: "x" }], /no sample is called "x"/],
    "another axis": [[fitted, plain([[1, 2]], { axisUnit: "nm" })], /patworks:adaptation:RegistrationAxis/],
    "nothing": [[], /^UNSUPPORTED_MODEL/],
  }), []);
}

const { designSpace } = pw.plots;
/** Whether every point of a line of equal value lies on a side of the grid where the value, taken evenly between the two ends, is that one; and whether each line is closed or ends at the edge or beside a gap. */
const contourFaults = ({ x, y }, xs, ys, values, level) => {
  const faults = [];
  const n = xs.length;
  const on = (list, v) => list.findIndex((other) => Math.abs(other - v) <= 1e-9 * Math.max(1, Math.abs(v)));
  const cellOf = (list, v) => list.findIndex((other, k) => k + 1 < list.length && (v - other) * (v - list[k + 1]) <= 0);
  const valueAt = (px, py) => {
    const [j, i] = [on(xs, px), on(ys, py)];
    if (j < 0 && i < 0) return NaN;
    const [k, l] = [j < 0 ? cellOf(xs, px) : j, i < 0 ? cellOf(ys, py) : i];
    if (j < 0) return values[l * n + k] + ((px - xs[k]) / (xs[k + 1] - xs[k])) * (values[l * n + k + 1] - values[l * n + k]);
    if (i < 0) return values[l * n + k] + ((py - ys[l]) / (ys[l + 1] - ys[l])) * (values[(l + 1) * n + k] - values[l * n + k]);
    return values[l * n + k];
  };
  const lines = [[]];
  Array.from(y).forEach((v, i) => (Number.isFinite(v) ? lines.at(-1).push([x[i], v]) : lines.push([])));
  for (const line of lines) {
    for (const [px, py] of line) if (!(Math.abs(valueAt(px, py) - level) <= 1e-9 * Math.max(1, Math.abs(level)))) faults.push(`${px}, ${py} has ${valueAt(px, py)}`);
    const [first, last] = [line[0], line.at(-1)];
    if (first[0] === last[0] && first[1] === last[1]) continue;
    for (const [px, py] of [first, last]) {
      const edge = [xs[0], xs.at(-1)].some((v) => Math.abs(v - px) < 1e-9) || [ys[0], ys.at(-1)].some((v) => Math.abs(v - py) < 1e-9);
      const [k, l] = [cellOf(xs, px), cellOf(ys, py)];
      const beside = [-1, 0, 1, 2].some((a) => [-1, 0, 1, 2].some((b) => Number.isNaN(values[(l + a) * n + k + b])));
      if (!edge && !beside) faults.push(`a line ends at ${px}, ${py}, in the middle`);
    }
  }
  return faults;
};
/** Whether a line crosses every side of the grid that the value `level` lies on, each once: how many it has too few or too many. A square with a gap at a corner is left out. */
const crossingsMissed = ({ x, y }, xs, ys, values, level) => {
  const n = xs.length;
  const wanted = new Set();
  const above = (i) => values[i] >= level;
  for (let i = 0; i + 1 < ys.length; i++) {
    for (let j = 0; j + 1 < n; j++) {
      const at = i * n + j;
      if ([at, at + 1, at + n, at + n + 1].some((k) => !Number.isFinite(values[k]))) continue;
      for (const [a, b] of [[at, at + 1], [at + n, at + n + 1], [at, at + n], [at + 1, at + n + 1]]) if (above(a) !== above(b)) wanted.add(`${a} ${b}`);
    }
  }
  let [points, start] = [0, 0];
  for (let i = 0; i <= y.length; i++) {
    if (i < y.length && Number.isFinite(y[i])) continue;
    points += i - start - (x[start] === x[i - 1] && y[start] === y[i - 1] ? 1 : 0); // (a closed line ends where it began)
    start = i + 1;
  }
  return points - wanted.size;
};
/** The area within closed lines, by the formula of the trapezes. */
const areaOf = ({ x, y }) => {
  let sum = 0;
  for (let i = 1; i < x.length; i++) if (Number.isFinite(y[i]) && Number.isFinite(y[i - 1])) sum += (x[i - 1] * y[i] - x[i] * y[i - 1]) / 2;
  return Math.abs(sum);
};
console.log("\nplots.designSpace(): PATworks' own tests, NumPy, and what a line of equal value must be\n");
{
  const { surface: hand, probability } = processes.designSpace;
  const factors = pw.doe.factorSchema(hand.names, { bounds: hand.bounds, units: hand.units });
  const plan = await pw.doe.design(factors, { family: "full-factorial", centerPoints: hand.center, randomize: false });
  const y = plan.codedRuns.map((run) => hand.coefficients[0] + hand.coefficients[1] * run.Temperature + hand.coefficients[2] * run.pH);
  const surface = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, y);
  const figure = await designSpace(plan, surface);
  sound("a plan and its surface", figure);
  const [runs, grid] = figure.tables;
  is("a row for each run, with the settings and how often they were run", [column(runs, hand.xLabel), plan.runTypes.map((kind, i) => (kind === "center" ? column(runs, "Runs there")[i] : null)).filter(Boolean)], [plan.physicalRuns.map((run) => run.Temperature), [3, 3, 3]]);
  within("the prediction at the runs, and the range on the grid", Math.max(apart(column(runs, "Predicted"), y), apart(figure.info.responseRange, hand.range)), hand.tol);
  is("the axes, one kind of point for each kind of run, five points", [figure.panels[0].x.label, figure.panels[0].y.label, labels(figure), figure.info.numPoints, marksOf(figure, "points")[0].area.at(-1)], [hand.xLabel, hand.yLabel, ["Design (4)", "Centre (3)"], 5, 2]);
  is("round values between the lowest and the highest", figure.info.levels, [44, 46, 48, 50, 52, 54, 56]);
  const pointsOnly = await designSpace(plan);
  sound("a plan alone", pointsOnly);
  is("without a surface there is no map", [marksOf(pointsOnly, "cells").length, pointsOnly.info.numPoints, column(pointsOnly.tables[0], "Predicted")], [0, 5, undefined]);
  is("a table of runs with the surface is as the plan, but for the kinds", [apart(column((await designSpace(plan.physicalRuns, surface)).tables[1], "pH"), column(grid, "pH")), labels(await designSpace(plan.physicalRuns, surface))], [0, ["Design (7)"]]);

  // NumPy's quadratic surface, and its lines.
  const made = reference.process.surface;
  const table = made.runs.map(([Temperature, pH]) => ({ Temperature, pH }));
  const bent = await pw.doe.fitResponseSurface(factors, table, made.y, { model: "quadratic" });
  const coarse = await designSpace(table, bent, { gridSize: made.gridSize });
  sound("a quadratic surface", coarse);
  within("NumPy's predictions at the runs and over the grid", Math.max(apart(column(coarse.tables[0], "Predicted"), made.predicted), apart(coarse.tables[1].matrix.values, made.grid)), 1e-11);
  const fine = await designSpace(table, bent);
  const map = fine.tables[1];
  const faults = fine.info.levels.flatMap((level, k) => contourFaults(marksOf(fine, "lines")[k], Array.from(map.matrix.columns), Array.from(column(map, "pH")), map.matrix.values, level));
  is(`every point of the ${fine.info.levels.length} lines has its value, and each line is closed or ends at the edge`, [marksOf(fine, "lines").length, faults], [fine.info.levels.length, []]);
  is("... and they cross every side of the grid where they should, once", fine.info.levels.map((level, k) => crossingsMissed(marksOf(fine, "lines")[k], map.matrix.columns, column(map, "pH"), map.matrix.values, level)), fine.info.levels.map(() => 0));

  // Three factors: one is held; two responses: one is named.
  const three = pw.doe.factorSchema(["A", "B", "Site"], { types: ["continuous", "continuous", "categorical"], levels: [null, null, ["north", "south"]] });
  const wide = await pw.doe.design(three, { family: "full-factorial" });
  const twoOf = await pw.doe.fitResponseSurface(three, wide.physicalRuns, wide.physicalRuns.map((run) => [run.A + (run.Site === "south" ? 5 : 0), 10 * run.B]));
  const [north, south, other] = await Promise.all([{ response: 1 }, { response: 1, fixed: { Site: "south" } }, { response: 2 }].map((options) => designSpace(wide, twoOf, options)));
  sound("a third factor held", south);
  within("it is held where it is said, or at its first level", Math.max(apart(north.info.responseRange, [-1, 1]), apart(south.info.responseRange, [4, 6]), apart(other.info.responseRange, [-10, 10])), 1e-12);
  is("the card says at what", [north.card, south.card, other.panels[0].scale.label], [["Held at Site = north"], ["Held at Site = south"], "Response 2"]);

  // Where the probability is known.
  const { names, bounds, units, runs: rows, y: both, specs, options } = probability;
  const spaces = pw.doe.factorSchema(names, { bounds, units });
  const settings = rows.map((row) => Object.fromEntries(names.map((one, k) => [one, row[k]])));
  const rsm = await pw.doe.fitResponseSurface(spaces, settings, both, { model: "quadratic" });
  const result = await pw.doe.designSpaceMC(rsm, specs, options);
  const chance = await designSpace(result, { designRuns: settings });
  sound("PATworks' two responses", chance);
  is("the map is the joint probability, with its line, the runs and the best setting", [same(chance.tables[0].matrix.values, result.jointProbability.X), labels(chance), chance.panels[0].scale.domain, marksOf(chance, "points").map(({ x }) => x.length)], [true, ["P = 90 %", `Most reliable setting (${+(100 * result.bestOperatingPoint.jointProbability).toPrecision(3)} %)`, "Runs (25)"], [0, 1], [25, 1]]);
  const [line] = marksOf(chance, "lines");
  is("the line is where the probability is the least that is asked for", contourFaults(line, Array.from(result.axis1), Array.from(result.axis2), result.jointProbability.X, 0.9), []);
  within("a line around the points within: as much of the map as of the grid, to a cell on each side", Math.abs(areaOf(line) / (40 * 200) - result.designSpaceFraction), 0.06);
  const single = await designSpace(await pw.doe.designSpaceMC(rsm, specs, { ...options, plotFactors: ["Speed"] }));
  sound("one factor", single);
  is("... is a line over it, with the limit", [marksOf(single, "lines").length, marksOf(single, "rule")[0].at, single.panels[0].y.domain], [1, 0.9, [0, 1.04]]);
  const never = await designSpace(await pw.doe.designSpaceMC(rsm, [[200, null], [null, null]], options));
  sound("limits that nothing meets", never);
  is("... have no line, and the note says why", [marksOf(never, "lines").length, /^P is below 90 % everywhere/.test(never.note)], [0, true]);
  const mixture = await pw.doe.design(pw.doe.factorSchema(["a", "b", "c"], { types: ["mixture", "mixture", "mixture"] }), { family: "mixture" });
  sound("the runs of a mixture", await designSpace(mixture));

  is("calls are refused, each with its reason", await unrefused(designSpace, {
    "a factor that is not there": [[plan, { factors: ["Temperature", "Nope"] }], new RegExp(`\\(Temperature and pH\\).*\\(${hand.error}\\)`)],
    "one factor": [[plan, { factors: ["pH"] }], /names of two factors/],
    "a category": [[wide, { factors: ["A", "Site"] }], /names of two factors that are numbers \(A and B\)/],
    "nothing": [[], /patworks:plot:DesignInput/],
    "a table of runs without a surface": [[plan.physicalRuns], /patworks:plot:DesignInput/],
    "a surface that is none": [[plan, 3], /patworks:plot:DesignSurface/],
    "a setting that is no factor": [[wide, twoOf, { response: 1, fixed: { site: "south" } }], /\(Site\), and "site" is none/],
    "two responses": [[wide, twoOf], /^SEVERAL_RESPONSES.*has 2.*\{ response: 1 \}/],
    "a third response": [[wide, twoOf, { response: 3 }], /from 1 to 2; got 3/],
    "a grid of 4": [[plan, surface, { gridSize: 4 }], /from 5 to 500; got 4/],
    "PATworks' label": [[plan, surface, { responseName: "Yield" }], /responseName/],
    "a surface beside a result": [[result, surface, {}], /takes no other/],
    "runs of other factors": [[result, { designRuns: plan.physicalRuns }], /Temperature and Speed.*patworks:plotting:InvalidDesignSpace/],
    "options of a plan for a result": [[result, { gridSize: 9 }], /gridSize/],
  }), []);
}

const { landscape } = pw.plots;
const extent = (list) => [Math.min(...list), Math.max(...list)];
console.log("\nplots.landscape(): PATworks' own tests\n");
{
  const { image, diverging, mask, study, uneven } = processes.landscape;
  // reshape(1:48, 6, 8) goes down the columns.
  const Z = Array.from({ length: image.rows }, (_, i) => Array.from({ length: image.cols }, (_, j) => (i + 1 === image.gap[0] && j + 1 === image.gap[1] ? NaN : j * image.rows + i + 1)));
  const figure = await landscape(Z);
  sound("an image with a gap", figure);
  is("its kind, range, gap, axes and words", [figure.info.kind, figure.info.range, figure.info.colorLimits, figure.info.numMissing, figure.panels[0].x.label, figure.panels[0].y.label, figure.subtitle.includes(image.subtitleHas)], ["image", image.range, image.range, 1, image.xLabel, image.yLabel, true]);
  is("square pixels, the first row at the top", [figure.panels[0].aspect, figure.panels[0].y.domain, figure.panels[0].x.domain], ["equal", [6.5, 0.5], [0.5, 8.5]]);
  is("the table has the matrix, row by row", [same(figure.tables[0].matrix.values, flat(Z)), Array.from(column(figure.tables[0], "Pixel row"))], [true, [1, 2, 3, 4, 5, 6]]);
  is("{ X, rows, cols } is the same", JSON.stringify(await landscape({ X: flat(Z), rows: 6, cols: 8 })) === JSON.stringify(figure), true);

  const own = await landscape(diverging.Z, { xAxis: diverging.xAxis, yAxis: diverging.yAxis, diverging: true });
  sound("signed values on two axes", own);
  is("zero is the middle of the colours, y goes up", [own.info.kind, own.info.colorLimits, own.panels[0].scale.map, own.panels[0].y.domain, own.panels[0].aspect], ["spectral", diverging.limits, "diverging", [247.5, 257.5], undefined]);
  is("colours of one's own", (await landscape(diverging.Z, { colorLimits: diverging.fixed })).panels[0].scale.domain, diverging.fixed);
  is("kind turns either into the other", [(await landscape(Z, { kind: "spectral" })).panels[0].y.domain, (await landscape(diverging.Z, { xAxis: diverging.xAxis, kind: "image" })).panels[0].aspect], [[0.5, 6.5], "equal"]);

  const flags = Array.from({ length: mask.size[0] }, () => new Array(mask.size[1]).fill(false));
  const noise = flags.map((row, i) => row.map((_, j) => Math.sin(7 * i + 3 * j)));
  flags[mask.at[0] - 1][mask.at[1] - 1] = true;
  const outlined = await landscape(noise, { mask: flags });
  sound("one marked pixel", outlined);
  const [line] = marksOf(outlined, "lines");
  const corners = (mark) => Array.from(mark.y).flatMap((v, i) => (Number.isFinite(v) ? [[mark.x[i], v]] : []));
  is("four sides around it", [corners(line).length, extent(corners(line).map(([x]) => x)), extent(corners(line).map(([, y]) => y)), outlined.info.numMasked, labels(outlined)], [mask.points[0], mask.x, mask.y, 1, ["Marked (1)"]]);
  flags[mask.at[0] - 1][mask.at[1]] = true;
  const pair = await landscape(noise, { mask: flags });
  is("two side by side have no line between them", corners(marksOf(pair, "lines")[0]).length, mask.points[1]);
  is("a flat list and { X, rows, cols } mark the same", (await Promise.all([flags.flat(), { X: Uint8Array.from(flags.flat(), Number), rows: 4, cols: 5 }].map((given) => landscape(noise, { mask: given })))).map((one) => JSON.stringify(one) === JSON.stringify(pair)), [true, true]);

  const toy = { name: study.name, tensor: { data: study.tensor, shape: study.shape }, sampleMode: 1, axes: study.axes, modeNames: study.modeNames, axisUnits: study.axisUnits, sampleIds: study.sampleIds };
  const third = await landscape(toy, { sample: "c", contours: 3 });
  sound("a sample of a study", third);
  is("its values, axes, names and lines", [same(third.tables[0].matrix.values, flat(study.third)), Array.from(third.info.xAxis), Array.from(third.info.yAxis), third.info.sample, third.info.kind, third.panels[0].x.label, third.panels[0].y.label, third.title, third.subtitle.includes(study.subtitleHas), third.panels[0].scale.label, marksOf(third, "lines").length, third.info.levels.every((v) => v > third.info.range[0] && v < third.info.range[1])], [true, study.axes[2], study.axes[1], "c", "spectral", study.xLabel, study.yLabel, study.title, true, study.colour, 3, true]);
  // permute(T, [2 3 1]): the samples go last.
  const [a, b, c] = study.shape;
  const turned = { shape: [b, c, a], data: Array.from({ length: a * b * c }, (_, k) => study.tensor[(k % a) * b * c + Math.floor(k / a)]) };
  const moved = await landscape(turned, { sample: 2, sampleMode: 3 });
  is("samples along the third dimension", [same(moved.tables[0].matrix.values, flat(study.second)), moved.info.kind, moved.title], [true, "image", "Landscape of sample 2"]);
  const labelled = await landscape({ ...toy.tensor, labels: [study.sampleIds, study.axes[1], study.axes[2]] }, { sample: "b" });
  is("the labels of an array are its axes and the names of its samples", [labelled.info.kind, Array.from(labelled.info.yAxis), labelled.info.sample, same(labelled.tables[0].matrix.values, flat(study.second))], ["spectral", study.axes[1], "b", true]);
  is("lists in lists are the same array", same((await landscape([study.second, study.third], { sample: 2 })).tables[0].matrix.values, flat(study.third)), true);

  const steps = await landscape(uneven.Z, { xAxis: uneven.xAxis, contours: [5, 10] });
  sound("columns at uneven places", steps);
  is("each reaches half-way to the next", [steps.panels[0].x.domain, Array.from(marksOf(steps, "cells")[0].x)], [uneven.xLimits, uneven.xAxis]);
  const faults = steps.info.levels.flatMap((level, k) => contourFaults(marksOf(steps, "lines")[k], uneven.xAxis, [1, 2, 3, 4], flat(uneven.Z), level));
  is("the lines of a magic square, saddles too, have their values, end nowhere within, and none is missing", [faults, steps.info.levels.map((level, k) => crossingsMissed(marksOf(steps, "lines")[k], uneven.xAxis, [1, 2, 3, 4], flat(uneven.Z), level))], [[], [0, 0]]);
  const falling = await landscape(uneven.Z, { xAxis: uneven.xAxis.slice().reverse(), contours: [5, 10] });
  is("a falling axis: the same map the other way round, the axis still rising", [falling.panels[0].x.domain, falling.info.levels.flatMap((level, k) => contourFaults(marksOf(falling, "lines")[k], uneven.xAxis.slice().reverse(), [1, 2, 3, 4], flat(uneven.Z), level))], [uneven.xLimits, []]);

  // A cone: the lines are circles of a known radius; with a hole in the map they end beside it.
  const side = Array.from({ length: 81 }, (_, k) => k / 10 - 4);
  const cone = side.map((y) => side.map((x) => Math.hypot(x, y)));
  const rings = await landscape(cone, { xAxis: side, yAxis: side, contours: [1, 2, 3] });
  within("lines around a cone enclose pi r²", Math.max(...[1, 2, 3].map((r, k) => Math.abs(areaOf(marksOf(rings, "lines")[k]) / (Math.PI * r * r) - 1))), 5e-3);
  const broken = cone.map((row, i) => row.map((v, j) => (i === 40 && j > 40 ? NaN : v)));
  const open = await landscape(broken, { xAxis: side, yAxis: side, contours: [1, 2, 3] });
  sound("a map with a slit", open);
  is("... has lines that end at it", open.info.levels.flatMap((level, k) => contourFaults(marksOf(open, "lines")[k], side, side, flat(broken), level)), []);
  const flatMap = await landscape([[2, 2], [2, 2]], { contours: 4 });
  sound("one value all over", flatMap);
  is("... has room on its scale and no lines", [flatMap.info.colorLimits, marksOf(flatMap, "lines").length], [[1, 3], 0]);
  sound("nothing but gaps", await landscape([[NaN, null]], { diverging: true, contours: 2 }));
  is("calls are refused, each with its reason", await unrefused(landscape, {
    "a text": [["x"], new RegExp(`\\(${uneven.errors.input}\\)`)],
    "a dataset": [[cal], /got a dataset: pw\.plots\.spectra/],
    "rows of two lengths": [[[[1, 2], [3]]], new RegExp(`list of rows of one length.*\\(${uneven.errors.input}\\)`)],
    "an axis too short": [[uneven.Z, { xAxis: [1, 2, 3] }], new RegExp(`each column: 4, not 3.*\\(${uneven.errors.axis}\\)`)],
    "an axis that turns": [[uneven.Z, { yAxis: [1, 3, 2, 4] }], /to rise or to fall/],
    "limits the wrong way": [[uneven.Z, { colorLimits: [2, 1] }], new RegExp(`\\(${uneven.errors.limits}\\)`)],
    "a mask of another size": [[noise, { mask: [[true, true], [true, true]] }], new RegExp(`4 x 5.*\\(${mask.error}\\)`)],
    "a sample that is not there": [[toy, { sample: "z" }], new RegExp(`a, b, c and d.*\\(${study.error}\\)`)],
    "a ninth sample": [[toy.tensor, { sample: 9 }], new RegExp(`from 1 to 4; got 9.*\\(${study.error}\\)`)],
    "a sample of a matrix": [[Z, { sample: 1 }], /this is a matrix/],
    "half a line": [[Z, { contours: 2.5 }], /patworks:plot:Contours/],
    "PATworks' label": [[Z, { colorLabel: "x" }], /colorLabel/],
  }), []);
}

const { challenge } = pw.plots;
console.log("\nplots.challenge(): PATworks' own tests, of its studies\n");
{
  const states = processes.challenge;
  const { cases, shiftConfounded: made } = json(`${fixtures}validation_patworks.json`).challenge;
  const setOf = (rows, y) => plain(rows, y ? { y: Float64Array.from(y) } : {});
  const named = (name) => cases.find((one) => one.name === name);
  const linear = (b, b0 = 0) => ({ predict: async (d) => ({ ids: d.ids.slice(), values: Float64Array.from(d.ids, (_, i) => rowOf({ matrix: { values: d.X, columns: d.axis } }, i).reduce((sum, v, j) => sum + v * b[j], b0)) }) });
  const calibration = setOf(made.Xcal, made.ycal);
  const model = await pw.pipeline(pw.selectFeatures({ features: made.features }), pw.pls({ components: made.components })).fit(calibration);
  const silent = named("silent shift failure");
  const study = await pw.challengeModel(model, setOf(silent.X), silent.disturbance, silent.severity, { ...silent.options, calibration });
  const figure = await challenge(study);
  sound("a shift that T² and Q do not see", figure);
  const [table] = figure.tables;
  is("the rates, and what is judged", [Array.from(column(table, "Failed")), Array.from(column(table, "Any alarm")), Array.from(column(table, "Largest change of a prediction"))], [states.failureRate, states.alarmRate, study.summary.map((row) => row.criterionValue)]);
  is("no size passes: nothing is shaded; both failures are silent", [marksOf(figure, "span").length, labels(figure).slice(0, 3), figure.info.numSilent, marksOf(figure, "points").filter(({ shape }) => shape === "diamond").map(({ x }) => x)], [0, ["Largest change of a prediction", "Limit 0.1", "Fails without an alarm, or partly"], 2, [[-1, 1]]]);
  is("the axis names the disturbance", [figure.panels[0].x.label, marksOf(figure, "points")[0].names[0]], ["Shift (channel)", "Shift −1 channel"]);
  is("the curves of the alarms, with the share of false ones", [labels(figure).slice(3), marksOf(figure, "rule").map(({ at }) => +at.toFixed(12))], [["Spectra that fail", "Any alarm", "T² alarms", "Q alarms", "False alarms to expect of each (5 %)"], [0.1, 0.05]]);

  const gain = named("gain of a linear predictor");
  const oneSided = await challenge(await pw.challengeModel(linear(gain.model.b, gain.model.b0), setOf(gain.X), "gain", gain.severity, { limit: 0.6 }));
  sound("a gain, without diagnostics", oneSided);
  is("what passes is shaded on one side; the failure is not judged by T² and Q", [marksOf(oneSided, "span").map(({ from, to }) => [from[0], to[0]]), labels(oneSided), /give pw\.challengeModel\(\) the calibration/.test(oneSided.note)], [[states.passes], ["Passes, from zero on", "Largest change of a prediction", "Limit 0.6", "Fails, T² and Q not known", "Spectra that fail"], true]);
  is("the card has PATworks' words for each side", oneSided.card, ["Downwards: passes to 0, fails at −0.5", "Upwards: passes up to the tested extreme 0.25; the limit is unresolved"]);

  const lost = named("abstentions");
  const { b } = lost.model;
  const both = await challenge(await pw.challengeModel(linear(b), setOf(lost.X), lost.disturbance, lost.severity, lost.options));
  sound("sizes at which nothing is predicted", both);
  const at = marksOf(both, "points").find(({ shape }) => shape === "square");
  is("shaded on both sides, one entry; the lost sizes stand at the limit", [marksOf(both, "span")[0].from.length, labels(both).filter((one) => /Passes/.test(one)).length, at.x, at.y], [2, 1, states.abstained, states.abstained.map(() => 100)]);

  const again = states.repeats;
  const repeated = await challenge(await pw.challengeModel(linear(again.b), setOf(again.X), "noise", again.severity, { limit: again.limit, numRepeats: again.numRepeats }));
  sound("three repeats", repeated);
  is("the quantile that is judged, and the mean", labels(repeated).slice(1, 4), ["Largest change of a prediction, 0.95 quantile of 3 repeats (judged)", "Mean of the repeats", "Limit 1"]);
  is("calls are refused, each with its reason", await unrefused(challenge, {
    "another result": [[{ summary: 1 }], new RegExp(`\\(${states.error}\\)`)],
    "nothing": [[], /pw\.challengeModel\(model, data, disturbance, severity, \{ limit \}\)/],
    "an option": [[study, { limit: 1 }], /limit/],
  }), []);
}

const { spectralPrecision } = pw.plots;
console.log("\nThe numbers that an axis asks for\n");
{
  const figureOf = (at) => ({ figure: 1, kind: "at", says: "s", panels: [{ x: { label: "x", domain: [1, 8], at }, y: { label: "y", domain: [0, 2] }, marks: [{ mark: "points", x: [1], y: [1] }] }] });
  is("are a list of numbers", [[1, 2, 4], undefined, [], [NaN], "1"].map((at) => faultOf(figureOf(at)) === null), [true, true, false, false, false]);
}
console.log("\nplots.spectralPrecision(): PATworks' own tests\n");
{
  const { gain, model, targetSD, numSimulations, errors } = processes.precision;
  const { nestedStudy: nested } = json(`${fixtures}precision_patworks.json`).precision;
  const withCondition = (names) => Object.fromEntries([...Object.entries(nested.study).map(([key, list]) => [key, names.flatMap(() => list)]), ["Condition", names.flatMap((name) => nested.X.map(() => name))]]);
  const result = await pw.assessSpectralPrecision([...nested.X, ...nested.X.map((row) => row.map((v) => gain * v))], withCondition(["static", "moving"]), { model: model.map(([v]) => v), targetSD, numSimulations });
  const figure = await spectralPrecision(result, { condition: "moving" });
  sound("two conditions", figure);
  const mine = result.components.filter((row) => row.condition === "moving" && row.estimable);
  is("three panels; the deviations of each source", [figure.panels.length, figure.tables[1].columns[0].values, Array.from(figure.tables[1].matrix.values)], [3, mine.map((row) => row.source), mine.flatMap((row) => row.sd)]);
  // (The variances of nestedStudy are 2, 7, 28 and 112; what is 1.5 times as large scatters 1.5 times as much.)
  within("PATworks' variances, times 1.5²", apart(Array.from({ length: 4 }, (_, k) => figure.tables[1].matrix.values[2 * k] ** 2), [2, 7, 28, 112].map((v) => gain ** 2 * v)), 1e-9);
  within("and what they differ by from the other condition", apart(Array.from({ length: 4 }, (_, k) => figure.tables[2].matrix.values[2 * k]), [2, 7, 28, 112].map((v) => (gain ** 2 - 1) * v)), 1e-9);
  const plan = result.planning.filter((row) => row.condition === "moving");
  is("the plan is that of the result, with the numbers of scans on the axis", [Array.from(column(figure.tables[0], "SD (result units)")), figure.panels[1].x.at, figure.panels[1].x.scale], [plan.map((row) => row.sd), [1, 2, 4, 8], "log"]);
  is("the floor and the target", marksOf(figure, "rule").filter(({ at }) => at).map(({ at, dash }) => [at, Boolean(dash)]), [[plan[0].floorSD, true], [targetSD, false]]);
  is("a source has one colour in both panels", figure.panels.filter((_, k) => k !== 1).map(({ marks }) => marks.find(({ mark }) => mark === "lines").colour), [[1, 2, 3, 4], [1, 2, 3, 4]]);
  const first = await spectralPrecision(result);
  sound("the first condition", first);
  is("without a word it is the first, and the note names the other", [first.info.condition, first.panels.length, first.note], ["static", 3, "This is the condition static; name another, moving, with condition."]);
  const single = await spectralPrecision(await pw.assessSpectralPrecision(nested.X, nested.study, { numSimulations: 0 }));
  sound("one condition, no model", single);
  is("two panels, and no intervals", [single.panels.length, marksOf(single, "errors").length, single.panels[1].title], [2, 0, "RMS over channels, repeatability"]);

  // Without two scans of one preparation the scan cannot be told apart: no floor, one line for the target.
  const alone = nested.X.filter((_, i) => i % 2 === 0);
  const columns = Object.fromEntries(Object.entries(nested.study).map(([key, list]) => [key, list.filter((_, i) => i % 2 === 0)]));
  const floorless = await spectralPrecision(await pw.assessSpectralPrecision(alone, columns, { model: model.map(([v]) => v), scansPerResult: [1, 2, 4], targetSD: 1, numSimulations: 0 }));
  sound("a plan without a floor", floorless);
  is("the missing floor is left out", [marksOf(floorless, "rule").map(({ at }) => at), labels(floorless).some((one) => /Floor/.test(one))], [[1], false]);

  const two = await pw.assessSpectralPrecision(nested.X, nested.study, { model: [[1, 0], [0, 1]], responseNames: ["Fat", "Water"], numSimulations: 0, preparationsPerResult: [1, 2] });
  const water = await spectralPrecision(two, { response: "Water" });
  sound("the second of two responses, two numbers of preparations", water);
  is("its own plan, and a shape for each number of preparations", [water.info.quantity, water.panels[1].title, labels(water).slice(-3, -1)], ["Water", "Water, repeatability", ["1 preparation of a result", "2 preparations of a result"]]);
  is("calls are refused, each with its reason", await unrefused(spectralPrecision, {
    "another result": [[{ a: 1 }], new RegExp(`\\(${errors.result}\\)`)],
    "a condition that is not there": [[result, { condition: "none" }], new RegExp(`"static" and "moving".*got "none".*\\(${errors.condition}\\)`)],
    "two responses": [[two], /^SEVERAL_RESPONSES.*"Fat", "Water".*\{ response: "Fat" \}/],
    "a response that is not there": [[two, { response: "Salt" }], /"Fat" and "Water"/],
  }), []);
}

// ------------------------------------------- the same data in another order

console.log("\nThe same samples in another order, and what a figure does not say by itself\n");
{
  // The whole study backwards, and with the calibration as a selection of samples may leave it.
  const orders = { "backwards": beer.ids.map((_, i) => 59 - i), "two samples changed places": beer.ids.map((_, i) => ({ 0: 1, 1: 0 })[i] ?? i), "new samples among them": beer.ids.map((_, i) => (i * 17 + 5) % 60) };
  const kinds = (d) => new pw.Dataset({ ...d, classes: Array.from(d.y, (v) => (v > 12 ? "high" : "low")) });
  const classes = await pw.pipeline(pw.plsda({ components: 3 })).fit(kinds(cal));
  const pcr = await pw.pipeline(pw.pcr({ components: 3 })).fit(cal);
  const calls = {
    "outlierTriage": (d) => outlierTriage(threePls, d), "outlierTriage of a pcr()": (d) => outlierTriage(pcr, d),
    "outlierMap": (d) => outlierMap(threePls, d), "outlierMap of a plsda()": (d) => outlierMap(classes, kinds(d)), "distances of a plsda()": (d) => distances(classes, kinds(d), { statistic: "q" }), "influence of a plsda()": (d) => influence(classes, kinds(d)),
    "distances, Cook's": (d) => distances(threePls, d, { statistic: "cooks" }), "latentDiagnostics": (d) => latentDiagnostics(threePls, d), "regressionInfluence": (d) => regressionInfluence(threePls, d), "innerRelation": (d) => innerRelation(threePls, d),
  };
  const wrong = [];
  const byName = (figure) => {
    const { columns } = figure.tables[0];
    const names = column(figure.tables[0], "Sample");
    return new Map(names.map((id, i) => [id, columns.filter(({ name }) => name !== "Row").map(({ values }) => values[i])]));
  };
  for (const [what, call] of Object.entries(calls)) {
    const before = byName(await call(beer));
    for (const [order, rows] of Object.entries(orders)) {
      const moved = beer.take(rows);
      const figure = await call(moved).catch((error) => error);
      if (figure instanceof Error) wrong.push(`${what}, ${order}: ${figure.message}`);
      else {
        const after = byName(figure);
        const names = column(figure.tables[0], "Sample");
        const near = (a, b) => (typeof a === "number" ? Object.is(a, b) || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : a === b);
        if (names.join() !== moved.ids.filter((id) => before.has(id)).join() || ![...before].every(([id, row]) => row.every((v, k) => near(v, after.get(id)[k])))) wrong.push(`${what}, ${order}: other numbers, or in another order`);
      }
    }
  }
  is(`${Object.keys(calls).length} figures of the samples in three other orders have the same numbers for each sample, in the order of the data`, wrong, []);

  const changed = new pw.Dataset({ ...beer, X: beer.X.map((v, k) => (k < beer.cols ? v + 0.1 * Math.sin(k) : v)) });
  const missing = /^NOT_CALIBRATION: plots\.\w+\(\) needs the samples that the model was fitted on among the data \(C1, C2 and C3|^NOT_CALIBRATION: plots\.\w+\(\) needs the samples that the model was fitted on among the data \(C1, C2, C3 and 37 more\).*Give the whole study/;
  const noY = new pw.Dataset({ ...beer.role("test"), y: new Float64Array(20).fill(NaN) });
  is("without the samples of the fit, or with one of them changed, each says which are missing and what to give", [
    ...(await unrefused(regressionInfluence, { "new samples": [[threePls, beer.role("test")], missing], "... without reference values": [[threePls, noY], missing], "a changed sample": [[threePls, changed], missing] })),
    ...(await unrefused(distances, { "new samples": [[threePls, beer.role("test"), { statistic: "cooks" }], missing], "... without reference values": [[threePls, noY, { statistic: "cooks" }], missing] })),
    ...(await unrefused(outlierTriage, { "a changed sample": [[threePls, changed], missing] })),
  ], []);
}
{
  // What is said beside the figure.
  const alone = await distances(threePls, beer, { statistic: "t2" });
  const other = await distances(threePls, beer, { statistic: "t2", calibration: beer.role("test") });
  is("calibration changes no limit of T², and the note says so", [other.info.limit === alone.info.limit, /limit of Q alone/.test(other.note), /^the 40 samples/.test(other.info.limitReference), alone.note], [true, true, true, undefined]);
  const seven = await influence(threePls, beer, { samples: [1, 2, 3, 4, 5, 6, 7] });
  is("four of seven samples have their numbers on the card, and the note says so", [seven.card.length, /first 4 of the 7 samples; the table Distances/.test(seven.note), /first 4/.test((await influence(threePls, beer, { samples: [1, 2, 3, 4] })).note ?? "")], [4, true, false]);
  const parts = new pw.Dataset({ ...beer, roles: beer.roles.map((role, i) => (i < 40 ? role : ["test", "validation", "later"][i % 3])) });
  const inner = await innerRelation(threePls, parts);
  is("... and so with four parts of a study", [inner.card.length, /first 3 of 4 parts of the study; the table Sets/.test(inner.note)], [4, true]);
  is("a transfer between two instruments that were alike has no reduction, and no unit for it", (await Promise.all([[cal, cal, cal], [cal, cal, new pw.Dataset({ ...cal, X: cal.X.map((v) => v + 3) })]].map((given) => pw.plots.transfer(...given)))).map(({ card, info }) => [card.at(-1), info.reduction]), [["Reduction n/a", NaN], ["Reduction n/a", NaN]]);
  const once = await permutation({ observedStatistic: 1, nullStatistics: [2], direction: "minimize" });
  is("one permutation is one", [once.subtitle.split("  ")[0], once.says.startsWith("How the scores of 1 model fitted"), once.card[1].endsWith("with 1 permutation")], ["1 permutation", true, true]);
  const lost = await pw.challengeModel(threePls, beer.role("test"), "shift", [-4, -2, 0, 2, 4], { limit: 1, calibration: cal });
  const shifted = await pw.plots.challenge(lost);
  is("sizes at which nothing was predicted fail, and are counted", [shifted.info.numFailed, shifted.info.numFailed], [lost.summary.filter(({ status }) => status === "fail").length, 4]);
  const moved = await pw.plots.challenge(await pw.challengeModel(threePls, beer.role("test"), "shift", [-1, 0, 1], { limit: 1, calibration: cal }));
  const { domain: [under, over] } = moved.panels[0].y;
  is("the undisturbed size, whose change is 0, has room for its point", [marksOf(moved, "points")[0].y[1], -under / (over - under) > 0.02], [0, true]);
}
{
  // The limits of what is drawn at the end of an axis.
  const long = Array.from({ length: 1000 }, (_, i) => Math.sin(i));
  const run = await trajectory(long, { chart: "ewma" });
  const [from, to] = run.panels[0].x.domain;
  const near = { appearances: [0, 1, 2].map((i) => ({ response: "y", included: true, id: `s${i}`, split: 1, observed: 1, predictionA: 1 + i, predictionB: 1 })), summary: [{ response: "y", pairs: 3, rmseA: 1, rmseB: 0, deltaRMSE: -1 }], modelNames: ["a", "b"] };
  const room = [...(await outlierMap(threePls, beer)).panels, ...(await outlierTriage(threePls, beer)).panels, (await influence(threePls, beer)).panels[0], ...(await pw.plots.comparison(near)).panels].flatMap(({ x, y }) => [x, y].map(({ domain: [low, high] }) => -low / (high - low)));
  is("a point at zero, and the first and the last of 1000, have room for all of them", [1 - from > 15 && to - 1000 > 15, room.length, room.every((share) => share > 0.02 && share < 0.05)], [true, 8, true]);
  is("many points of a trajectory are small, its lines of the chart are over them; few are of full size", [marksOf(run, "points").map(({ thin, hollow }) => hollow || thin), marksOf(run, "lines").map(({ over }) => over ?? false), marksOf(await trajectory(long.slice(0, 50)), "points").map(({ thin }) => thin)], [marksOf(run, "points").map(() => true), [false, true, true, true], [undefined]]);
  is("the points of a chart are in its legend, also without reference values", [labels(run)[0], labels(await trajectory(ofTests, data({ y: new Float64Array(30).fill(NaN) }), { chart: "ewma" }))[0], labels(await trajectory(long.slice(0, 50)))], ["Value", "Predicted", []]);
  const jumps = [3, 4, 3, 5, 4, 3, 16, 18, 19, 20];
  is("... and where an alarm is all that the chart adds", await Promise.all(["cusum", "ewma", "shewhart"].map(async (chart) => ((all) => [all[0], all.at(-1)])(labels(await trajectory(jumps, { chart, chartReference: [1, 2, 3, 4, 5, 6] }))))), [["Value", "CUSUM alarm"], ["Value", "EWMA alarm"], ["Value", "Outside the limits"]]);
  is("what cannot be a chart says why", await unrefused(trajectory, {
    "values that are all the same": [[[2, 2, 2, 2], { chart: "cusum" }], /all the values, which must have two or more different values; they have only one\. \(patworks:monitoring:ReferenceScale\)/],
    "a target of text": [[[1, 2, 3], { chart: "ewma", target: "zero" }], /target of plots\.trajectory\(\) is a number.*got "?zero/],
    "a target without an end": [[[1, 2, 3], { chart: "ewma", target: Infinity }], /target of plots/],
  }), []);
  const cells = { X: Float64Array.from({ length: 1200 * 2000 }, (_, k) => Math.sin(Math.floor(k / 2000) / 90) * Math.cos((k % 2000) / 90)), rows: 1200, cols: 2000 };
  const full = await landscape(cells);
  is("a map whose lines are too many to draw beside it is refused before the page does; without them it is drawn", [faultOf(full), await unrefused(landscape, { "forty contours": [[cells, { contours: 40 }], /^TOO_LARGE.*fewer contours/] })], [null, []]);
  const small3 = await landscape([[1, 2], [3, 4]]);
  is("rows and columns that are counted have whole numbers, those with places have not", [small3.panels[0].x.whole, small3.panels[0].y.whole, (await landscape([[1, 2], [3, 4]], { xAxis: [0.5, 1] })).panels[0].x.whole], [true, true, undefined]);
}
{
  // The slice that a map is.
  const factors3 = pw.doe.factorSchema(["T", "pH", "time"], { bounds: [[20, 80], [4, 8], [10, 20]] });
  const plan3 = await pw.doe.design(factors3, { family: "central-composite", centerPoints: 3, model: "quadratic" });
  const fitted3 = await pw.doe.fitResponseSurface(factors3, plan3.physicalRuns, plan3.physicalRuns.map(({ T, pH, time }, i) => 60 + T / 4 + pH - ((time - 15) ** 2) / 9 + 0.1 * Math.sin(i)), { model: "quadratic" });
  const chances3 = await pw.doe.designSpaceMC(fitted3, [[70, null]], { gridSize: 7, numSimulations: 100, fixedValues: { time: 15 } });
  const slice = await designSpace(chances3, { designRuns: plan3.physicalRuns });
  sound("a slice through three factors", slice);
  is("the map of the probability says at which setting the third factor is held, everywhere", [slice.card.at(-1), slice.info.fixed, slice.says.endsWith("with time = 15."), column(slice.tables[1], "time"), /larger point is several runs/.test(slice.note)], ["Held at time = 15", { time: 15 }, true, [15], true]);
  is("options of a surface that was not given, and data beside a table of counts, are refused; a class that nobody has is named", [
    ...(await unrefused(designSpace, { "fixed and response": [[plan3, { fixed: { time: 15 }, response: 2 }], /^INVALID_OPTION: fixed and response of plots\.designSpace\(\) are options of the map/], "gridSize": [[plan3, { gridSize: 20 }], /gridSize .* is an option of the map/] })),
    ...(await unrefused(confusion, { "a dataset": [[{ classes: ["a"], counts: [[1]] }, cal], /takes no dataset beside it/] })),
    /"heigh" of the option classes is no class/.test((await confusion({ ids: cal.ids, labels: thirds(cal).classes }, thirds(cal), { classes: ["low", "heigh"] })).note),
  ], [true]);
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
  // (the two values of a sample stand side by side: read as one per sample they would be drawn at the wrong samples)
  const inOrder = [...both.ids.keys()];
  const second = (values) => inOrder.map((i) => values[2 * i + 1]);
  const drawnBy = async (by, d, options) => (await pw.plots.predicted(by, d, options)).tables[0].columns.slice(2, 4).map(({ values }) => Array.from(values));
  const wanted = (values) => [Array.from(one.y), second(values)];
  const { values: fittedValues } = await model.predict(both);
  // PlotApiReviewFixesTest namedPredictionsSelectTheResponseByName: the columns of the predictions in another order.
  const swapped = { ids: both.ids, values: fittedValues.map((_, k) => fittedValues[k ^ 1]), responseNames: ["Water", "Fat"] };
  for (const [what, [by, values]] of Object.entries({ "a model": [model, fittedValues], "its predictions": [await model.predict(one), fittedValues], "... with the responses in another order": [swapped, fittedValues], "a cross-validation": [cv, cv.predictions.values], "a model by name": [{ mine: model }, fittedValues] })) {
    is(`several responses: ${what}, of the second by its name, by its place, and against that one alone`, await Promise.all([drawnBy(by, both, { response: "water" }), drawnBy(by, both, { response: 1 }), drawnBy(by, one)]), [wanted(values), wanted(values), wanted(values)]);
  }
  is("several responses: the first when none is named", [await drawnBy(model, both), (await pw.plots.predicted(model, both)).info.response], [[inOrder.map((i) => both.Y[2 * i]), inOrder.map((i) => fittedValues[2 * i])], "Fat"]);
  is("several responses: a second dataset, its responses found by name", (await pw.plots.predicted(model, both, both.response(["Water", "Fat"]), { response: "Water" })).info.metrics.map(({ rmse }) => rmse), Array(2).fill((await pw.plots.predicted(model, one)).info.metrics[0].rmse));
  is("several responses: a cross-validation has its own RMSE of each, so nothing is said of it", [(await pw.plots.predicted(cv, both)).note, (await pw.plots.predicted(cv, both, { response: 1 })).note], [undefined, undefined]);
  is("several responses: coloured by the one shown, and by the other", (await Promise.all(["response", "Fat"].map((colorBy) => pw.plots.predicted(model, both, { response: "Water", colorBy })))).map(({ panels: [{ marks }] }) => Array.from(marks[1].values)), [Array.from(one.y), inOrder.map((i) => both.Y[2 * i])]);
  const alone = await pw.pipeline(pw.pls({ components: 2 })).fit(one);
  is("a model of one response, on data of several: that one", await drawnBy(alone, both, { response: "Water" }), [Array.from(one.y), Array.from((await alone.predict(one)).values)]);
  // PlotApiReviewFixesTest fewerResponseColumnsThanResponseErrors
  await told("a model of one response against another is refused, with the way to its own", () => pw.plots.predicted(alone, both), /^RESPONSE_MISMATCH: The predictions are of Water, and the reference values of .* of Fat\. .*\{ response: "Water" \}/);
  await told("a response that is not there", () => pw.plots.predicted(model, both, { response: "Starch" }), /^UNKNOWN_RESPONSE.*Fat, Water/);
  await told("... by place", () => pw.plots.predicted(model, both, { response: 2 }), /^UNKNOWN_RESPONSE.*There is no response 2, counted from 0/);
  await told("a dataset of a response that the model does not predict", () => pw.plots.predicted(model, new pw.Dataset({ ...one, responseName: "Starch" })), /^RESPONSE_MISMATCH: The predictions are of 2 responses \("Fat", "Water"\)/);
  await told("... with how to call it so, and no option that would not help", () => pw.plots.predicted(model, new pw.Dataset({ ...one, responseName: "Starch" })), /none of them\. The data have no reference values of any of them\. If .* new pw\.Dataset\(\{ \.\.\.data, responseName: "Fat" \}\)\./);
  const starch = new pw.Dataset({ ...both, responseNames: ["Fat", "Starch"] });
  await told("a model of one response that the data do not have", () => pw.plots.predicted(alone, starch), /^RESPONSE_MISMATCH: The predictions are of Water, .* of Fat\. The data have no reference values of it\. If .* \.\.\.data\.response\(name\), responseName: "Water" \}\)\./);
  await told("... data of one other response", () => pw.plots.predicted(alone, new pw.Dataset({ ...one, responseName: "Starch" })), /^RESPONSE_MISMATCH: (?!.*option response)/);
  is("... and with that name it is drawn", await drawnBy(alone, new pw.Dataset({ ...starch.response("Starch"), responseName: "Water" })), await drawnBy(alone, one));
  for (const which of [["Fat", "Water"], [1], { name: "Fat" }, true]) await told(`response: ${JSON.stringify(which)}`, () => pw.plots.predicted(model, both, { response: which }), /^INVALID_OPTION: response of plots\.predicted\(\) is the name of one response, or its place/);
  {
    // Two names that differ in capitals alone, and an accent written as one character and as two
    const named = (names) => new pw.Dataset({ ...both, responseNames: names });
    const twins = named(["CO", "Co"]);
    const ofTwins = await pw.pipeline(pw.pls({ components: 2 })).fit(twins);
    const first = [inOrder.map((i) => both.Y[2 * i]), inOrder.map((i) => fittedValues[2 * i])];
    is("several responses: of CO and Co each by its name, by its place and by itself", await Promise.all([[twins, { response: "CO" }], [twins, { response: 0 }], [twins, { response: "Co" }], [twins, { response: 1 }], [twins.response("Co"), {}]].map(([d, options]) => drawnBy(ofTwins, d, options))), [first, first, wanted(fittedValues), wanted(fittedValues), wanted(fittedValues)]);
    is("... in a second dataset too", (await pw.plots.predicted(ofTwins, twins, twins.response(["Co", "CO"]), { response: 1 })).info.metrics.map(({ rmse }) => rmse), Array(2).fill((await pw.plots.predicted(model, one)).info.metrics[0].rmse));
    is("... and as the colours", Array.from((await pw.plots.predicted(ofTwins, twins, { colorBy: "Co" })).panels[0].marks[1].values), Array.from(one.y));
    await told("... but not of a name that could be either", () => pw.plots.predicted(ofTwins, twins, { colorBy: "co" }), /^NO_COLUMN: colorBy .*"co" is not a response \(CO, Co\)/);
    await told("a name that could be either", () => pw.plots.predicted(ofTwins, twins, { response: "co" }), /^UNKNOWN_RESPONSE.*CO, Co/);
    await told("... of the data, with no option that says it again", () => pw.plots.predicted(ofTwins, new pw.Dataset({ ...one, responseName: "co" })), /^RESPONSE_MISMATCH: (?!.*option response).*new pw\.Dataset/);
    const ofCO = await pw.pipeline(pw.pls({ components: 2 })).fit(twins.response("CO"));
    await told("a model of CO beside data of both, of which Co is asked for", () => pw.plots.predicted(ofCO, twins, { response: 1 }), /^RESPONSE_MISMATCH: The predictions are of CO, .* of Co\. .*\{ response: "CO" \}/);
    const ofAccent = await pw.pipeline(pw.pls({ components: 2 })).fit(named(["Fat", "S\u00e4ure"]));
    is("several responses: an accent written in two ways is one name", await Promise.all([drawnBy(ofAccent, named(["Fat", "Sa\u0308ure"]), { response: 1 }), drawnBy(ofAccent, named(["Fat", "Sa\u0308ure"]), { response: "S\u00e4ure" })]), [wanted(fittedValues), wanted(fittedValues)]);
    is("... of a model of one response too", await drawnBy(await pw.pipeline(pw.pls({ components: 2 })).fit(named(["Fat", "S\u00e4ure"]).response(1)), named(["Fat", "Sa\u0308ure"]).response(1)), await drawnBy(alone, one));
  }
  await told("values that are not two for each sample", () => pw.plots.predicted({ ...swapped, values: swapped.values.slice(1) }, both), /^SHAPE_MISMATCH: .* of 2 responses/);
  const { xScores, explainedYVarianceRatio: [share] } = await model.latentVariables();
  const { panels: [{ x, marks }] } = await pw.plots.scores(model, both);
  check("several responses: the scores of a model of several, with the share of all of them", marks.some((mark) => mark.mark === "points" && JSON.stringify(Array.from(mark.x)) === JSON.stringify(Array.from(both.ids, (_, i) => xScores[2 * i]))) && x.label.includes(`${(100 * share).toFixed(1)} % Y`), x.label);
  await same("the loadings of a PCA as with one", (d) => pw.plots.loadings(pca, d));
  await same("the biplot of a PCA, coloured by the name of a response", (d) => pw.plots.biplot(pca, d, { colorBy: "Water" }));
  await same("the regions of a mask", (d) => pw.plots.regions(Array.from(d.axis, (v) => v < 1000), d));
  await same("the shares of a selection", (d) => pw.plots.stability(Array.from(d.axis, () => 0.5), d));
  await same("the contributions of a PCA", (d) => pw.plots.contributions(pca, d, { row: 1 }));
  await same("the correlation with the one that is named", (d) => pw.plots.correlation(d, { y: "Water" }));
  await same("... by response, as in the other figures", (d) => pw.plots.correlation(d, { response: "Water" }));
  is("... and by either name of the option", JSON.stringify(await pw.plots.correlation(both, { response: " water" })), JSON.stringify(await pw.plots.correlation(both, { y: "Water" })));
  await told("a correlation asks with which", () => pw.plots.correlation(both), /^SEVERAL_RESPONSES: plots\.correlation\(\) draws one response, and there are 2 \("Fat", "Water"\): say which, as in \{ response: "Fat" \}/);
  await told("... also of a model of both", async () => pw.plots.correlation(await pw.pipeline(pw.pls({ components: 2 })).fit(both), both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
  await told("... and takes no other name", () => pw.plots.correlation(both, { response: "Starch" }), /^INVALID_OPTION: response of plots\.correlation\(\) is the name of one of "Fat" and "Water"; got "Starch"/);
  await told("... nor two answers", () => pw.plots.correlation(both, { response: "Fat", y: "Water" }), /^INVALID_OPTION.*not both/);
  is("... of a model of one it is that one", (await pw.plots.correlation(await pw.pipeline(pw.pls({ components: 2 })).fit(one), both)).info.responseName, "Water");
  is("several responses: each stands among the correlation loadings of a model of one", (await pw.plots.correlationLoadings(await pw.pipeline(pw.pls({ components: 2 })).fit(one), both)).info.responseNames, ["Fat", "Water"]);
  // A figure of one response: of several its name says which; a model or data of one alone say it themselves.
  const ofOne = await pw.pipeline(pw.pls({ components: 2 })).fit(one);
  const itsOwn = { ids: both.ids, values: Float64Array.from(second(fittedValues)), responseName: "Water" };
  for (const name of ["residuals", "blandAltman", "qq", "residualDistribution"]) {
    const draw = pw.plots[name];
    const tables = async (...given) => JSON.stringify((await draw(...given)).tables);
    is(`several responses: plots.${name}() draws the one that is named`, new Set(await Promise.all([tables(model, both, { response: "Water" }), tables(model, both, { response: " water" }), tables(model, one), tables(itsOwn, one), tables(itsOwn, both), tables(second(fittedValues), both, { response: "Water" }), tables(await model.predict(both), one)])).size, 1);
    is("... of a cross-validation and of a model of one too", [await tables(cv, both, { response: "Water" }), await tables(ofOne, both)], [await tables({ "cross-validation": cv.predictions.response("Water") }, one), await tables(ofOne, one)]);
    await told("... and asks which when none is, of a model and of data", () => draw(model, both), /^SEVERAL_RESPONSES: plots\.\w+\(\) draws one response, and there are 2 \("Fat", "Water"\): say which, as in \{ response: "Fat" \}/);
    await told("... of data of several alone", () => draw(Array.from(water), both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
    await told("... of one that is not there", () => draw(model, both, { response: "Starch" }), /^INVALID_OPTION: response of plots\.\w+\(\) is the name of one of "Fat" and "Water"; got "Starch"/);
    await told("... of data of another", () => draw(model, new pw.Dataset({ ...one, responseName: "Starch" })), /^RESPONSE_MISMATCH: The predictions are of 2 responses \("Fat", "Water"\).*"Starch", which is none of them/);
    await told("... of a model of one that they lack", () => draw(ofOne, new pw.Dataset({ ...both, responseNames: ["Fat", "Starch"] })), /^RESPONSE_MISMATCH: The predictions are of Water, and .* of "Fat", "Starch"\. The data have no reference values of it/);
  }
  is("several responses: residuals coloured by the other one", Array.from((await pw.plots.residuals(model, both, { response: "Water", colorBy: "Fat" })).panels[0].marks.find(({ values }) => values).values), Array.from(fat));
  await told("residuals of a list have no response", () => pw.plots.qq([1, 2, 3, 4], { response: "Fat" }), /^INVALID_OPTION: response of plots\.qq\(\) is that of a model and its samples/);
  await told("two lists have none", () => pw.plots.blandAltman([1, 2, 3], [1, 2, 4], { response: "Fat" }), /^INVALID_OPTION: response of plots\.blandAltman/);
  {
    // CO and Co, of which one is asked for and the model has the other
    const twins = new pw.Dataset({ ...both, responseNames: ["CO", "Co"] });
    const ofCO = await pw.pipeline(pw.pls({ components: 2 })).fit(twins.response("CO"));
    await told("residuals of a model of CO, asked for Co", () => pw.plots.residuals(ofCO, twins, { response: "Co" }), /^RESPONSE_MISMATCH: The predictions are of CO, .* of Co\. .*\{ response: "CO" \}/);
    const ofBothTwins = await pw.pipeline(pw.pls({ components: 2 })).fit(twins);
    is("several responses: of CO and Co each by its name", await Promise.all(["CO", "Co"].map(async (response) => (await pw.plots.residuals(ofBothTwins, twins, { response })).panels[0].y.label)), ["Residual CO (%)", "Residual Co"]);
    // Data of CO alone: Co is not in them, though one name is as near as can be.
    const twinOnly = twins.response("CO");
    const twinBoot = await pw.bootstrapPLS(2, twins, { numBootstraps: 50, queryX: twins });
    const twinScreen = await pw.screenPLS({ scatter: [null] }, [1, 2], twins, { folds: 4 });
    for (const [what, draw] of Object.entries({
      ...Object.fromEntries(["residuals", "blandAltman", "qq", "residualDistribution"].map((name) => [name, (o) => pw.plots[name](ofBothTwins, twinOnly, o)])),
      "intervals, of a bootstrap": (o) => pw.plots.intervals(twinBoot, twinOnly, o),
      "screening, of all panels": (o) => pw.plots.screening(twinScreen, twinOnly, { panels: "all", ...o }),
    })) {
      await told(`plots.${what}: Co of a model of both, from data of CO alone`, () => draw({ response: "Co" }), /^RESPONSE_MISMATCH: The predictions are of Co, and the reference values of .* of CO\. The data have no reference values of it/);
      is("... CO is drawn, named or not", JSON.stringify((await draw({ response: "CO" })).tables), JSON.stringify((await draw({})).tables));
    }
    // Data of one response that has no name: nothing can be compared, so the figure says what it shows.
    const nameless = new pw.Dataset({ ...twinOnly, responseName: "" });
    const said = /The reference values have no name, and the predictions are those of "CO": see that they are of the same response\./g;
    for (const [what, draw] of Object.entries({
      ...Object.fromEntries(["residuals", "blandAltman", "qq", "residualDistribution"].map((name) => [name, (data) => pw.plots[name](ofBothTwins, data, { response: "CO" })])),
      "intervals, of a bootstrap": (data) => pw.plots.intervals(twinBoot, data, { response: "CO" }),
    })) is(`plots.${what}: a note of reference values without a name, said once, and none where they have one`, await Promise.all([nameless, twinOnly, twins].map(async (data) => ((await draw(data)).note ?? "").match(said)?.length ?? 0)), [1, 0, 0]);
  }
  await told("plots.intervals() of data of several asks which", () => pw.plots.intervals(Array.from(water), both, { lower: water, upper: water }), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
  {
    const band = (sign) => Float64Array.from(second(fittedValues), (v) => v + sign);
    const given = (await pw.plots.intervals(model, both, { lower: band(-1), upper: band(1), response: "Water" })).tables;
    is("... draws the one that is named, also from data of it alone", JSON.stringify(given), JSON.stringify((await pw.plots.intervals(model, one, { lower: band(-1), upper: band(1) })).tables));
    const conformal = await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })), { coverage: 0.8 }).fit(both);
    const of = await conformal.predictInterval(both);
    const figure = await pw.plots.intervals(conformal, both, { response: "Water" });
    sound("the intervals of one of several responses", figure);
    const place = figure.tables[0].columns[0].values.map((one) => both.ids.indexOf(one));
    is("... of splitConformal() its own ends", ["Predicted", "Lower", "Upper"].map((name) => Array.from(column(figure.tables[0], name))), ["values", "lower", "upper"].map((field) => place.map((i) => of[field][2 * i + 1])));
    is("... and of what predictInterval() gave", JSON.stringify((await pw.plots.intervals(of, both, { response: "Water" })).tables), JSON.stringify(figure.tables));
    await told("... without a name it asks", () => pw.plots.intervals(conformal, both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
  }
  {
    // What a bootstrap and the noise of the spectra say of new samples
    const [lower, upper] = [["lower", "intervalLower"], ["upper", "intervalUpper"]];
    const drawn = (figure) => ["Predicted", "Lower", "Upper"].map((name) => Array.from(column(figure.tables[0], name)));
    const place = (figure) => figure.tables[0].columns[0].values.map((id) => both.ids.indexOf(id));
    const boot = await pw.bootstrapPLS(2, both, { numBootstraps: 50, queryX: both, confidence: 0.9 });
    const bands = await pw.plots.intervals(boot, both, { response: "Water" });
    sound("the prediction intervals of a bootstrap of several responses", bands);
    is("... are those of the one that is named, with its confidence", [drawn(bands), bands.info.nominalCoverage, bands.info.source], [["nominal", lower[0], upper[0]].map((field) => place(bands).map((i) => boot.queryPrediction[field][2 * i + 1])), 0.9, "bootstrap"]);
    is("... also of its queryPrediction alone, and of data of that response", new Set([bands, await pw.plots.intervals(boot.queryPrediction, both, { response: "Water" }), await pw.plots.intervals(boot, one)].map(({ tables }) => JSON.stringify(tables))).size, 1);
    const noisy = await pw.propagateSpectralUncertainty(model, both, { noiseSD: 0.01, numSimulations: 40 });
    const noise = await pw.plots.intervals(noisy, both, { response: "Water" });
    sound("the noise of the spectra in the predictions", noise);
    is("... has its own numbers", drawn(noise), ["nominalPrediction", lower[1], upper[1]].map((field) => place(noise).map((i) => noisy[field][i][1])));
    check("... and is not said to be a prediction interval, nor to have a coverage to reach", noise.title === "Predictions and the errors of the spectra" && noise.card[0].startsWith("Hold the reference value ") && Number.isNaN(noise.info.nominalCoverage) && /^These 95 % intervals are what the errors given for the spectra do to a prediction\./.test(noise.note), `${noise.title} | ${noise.card[0]} | ${noise.note}`);
    const single = await pw.propagateSpectralUncertainty(ofOne, one, { noiseSD: 0.01, numSimulations: 40 });
    is("... of a model of one too", drawn(await pw.plots.intervals(single, one))[1].slice().sort(), Array.from(single.intervalLower.map(Number)).sort());
    // (Of one response they say whose they are, and are not drawn beside another.)
    const oneBoot = await pw.bootstrapPLS(2, one, { numBootstraps: 50, queryX: both });
    for (const [what, given] of Object.entries({ "a bootstrap": oneBoot, "its queryPrediction": oneBoot.queryPrediction, "the noise of the spectra": single })) {
      is(`${what} of one response names it, and finds it among several`, [given.responseName, given.responseUnit, JSON.stringify((await pw.plots.intervals(given, both)).tables)], [one.responseName, one.responseUnit, JSON.stringify((await pw.plots.intervals(given, one)).tables)]);
      await told("... beside the reference values of another it is refused", () => pw.plots.intervals(given, both.response("Fat")), /^RESPONSE_MISMATCH: The predictions are of Water, .* of Fat\./);
      await told("... also when that is asked for", () => pw.plots.intervals(given, both, { response: "Fat" }), /^RESPONSE_MISMATCH: The predictions are of Water, .* of Fat\. .*\{ response: "Water" \}/);
    }
    await told("... neither says for which response", () => pw.plots.intervals(boot, both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
    await told("a coverage that was not asked for then", () => pw.plots.intervals(noisy, both, { response: "Water", coverage: 0.8 }), /^INVALID_OPTION: These intervals were made before.*takes a confidence/);
    await told("a bootstrap without new samples", async () => pw.plots.intervals(await pw.bootstrapPLS(2, one, { numBootstraps: 50 }), one), /^INVALID_OPTION: This bootstrap has predicted no new samples.*queryX/);
    const corrected = await pw.correctBias(model, both);
    for (const [what, given, wanted] of [["a bootstrap", boot, /got what bootstrapPLS\(\) gives.*plots\.intervals\(\)/], ["the noise of the spectra", noisy, /got what propagateSpectralUncertainty\(\) gives.*plots\.intervals\(\)/], ["a correction with its statistics", corrected, /got what correctBias\(\) gives: give its model/]]) for (const name of ["predicted", "residuals"]) await told(`${what} in plots.${name}() says what to give`, () => pw.plots[name](given, both, { response: "Water" }), wanted);
  }
  await told("plots.innerRelation() of a model of a response that is not among several", () => pw.plots.innerRelation(ofTests, both), /^SEVERAL_RESPONSES.*data\.response\(\.\.\.\)/);
  await same("the inner relation of a model of one, found by its name", async (d) => ({ ...(await pw.plots.innerRelation(ofOne, d)), subtitle: "" }));
  {
    const gap = new pw.Dataset({ ...both, Y: both.Y.map((v, k) => (k === 5 ? NaN : v)) });
    const figure = await pw.plots.innerRelation(model, gap, { components: [1, 2] });
    const { xScores, yScores } = await model.plsInnerRelations(gap.take(inOrder.filter((i) => i !== 2)), { components: [1, 2] });
    sound("the inner relations of a model of several", figure);
    is("... are those of all together, without the sample that lacks one", [["t1", "u1", "t2", "u2"].map((name) => Array.from(column(figure.tables[0], name))), figure.info.numLeftOut], [[[xScores, 0], [yScores, 0], [xScores, 1], [yScores, 1]].map(([rows, k]) => rows.map((row) => row[k])), 1]);
    await told("... of data that lack one of them", () => pw.plots.innerRelation(model, one), /^UNKNOWN_RESPONSE.*Give data with all of them/);
  }
  const ofBoth = await pw.pipeline(pw.pls({ components: 2 })).fit(one);
  const comparing = ["predicted", "residuals", "blandAltman", "qq", "residualDistribution"];
  for (const name of [...comparing, "innerRelation"]) {
    // (Of several predicted() draws the first unless told, and says how to tell it; the others find the one of the model.)
    const [draw, mine] = [pw.plots[name], name === "predicted" ? { response: "Water" } : {}];
    is(`plots.${name}() of a model of one, with the samples of both, is that of its response`, JSON.stringify((await draw(ofBoth, both, mine)).tables), JSON.stringify((await draw(ofBoth, both.response("Water"))).tables));
    await told(`plots.${name}() of a model of one response beside another`, () => draw(ofBoth, both.response("Fat")), /^RESPONSE_MISMATCH.* of Water, and .* of Fat\. .*\(patworks:plot:ResponseMismatch\)/);
  }
  await told("plots.predicted() of a model of the second response says how to choose it", () => pw.plots.predicted(ofBoth, both), /^RESPONSE_MISMATCH.*\{ response: "Water" \}/);
  is("the inner relation takes samples whose response has no name, as before", (await pw.plots.innerRelation(ofBoth, new pw.Dataset({ ...one, responseName: "" }))).figure, 1);
  // A classifier is refused for what it is, also where the samples have no reference values.
  const sorted3 = pw.datasets.withClasses(new pw.Dataset({ ...cal, y: cal.y.map(() => NaN) }), Array.from(fat, (v) => (v > 11 ? "high" : "low")), { name: "Level" });
  for (const [kind, step] of Object.entries({ "PLS-DA": pw.plsda({ components: 2 }), KNN: pw.knn({ neighbors: 3 }), SIMCA: pw.simca({ components: 2 }) })) {
    const fittedOne = await pw.pipeline(pw.snv(), step).fit(sorted3);
    const said = await Promise.all([...comparing, "trajectory"].map((name) => refusal(() => pw.plots[name](fittedOne, sorted3))));
    is(`${kind} predicts classes, which each figure of numbers says`, said.filter((text) => !new RegExp(`^UNSUPPORTED_MODEL.*; ${kind} predicts classes\\. plots\\.confusion\\(\\) shows`).test(text)), []);
    const labelled = await refusal(async () => pw.plots.qq(await fittedOne.predict(sorted3), sorted3));
    check("... and of what it predicted that these are classes", /^UNSUPPORTED_MODEL.*these predictions are classes/.test(labelled), labelled);
  }
  await same("the outlier map, which is of the spectra alone", (d) => pw.plots.outlierMap(ofBoth, d));
  check("... also of a model of several, whose limits it has", (await pw.plots.outlierMap(model, both)).info.qLimit === (await model.diagnostics(both)).limits.q);
  await same("the distances of the spectra", (d) => pw.plots.distances(ofBoth, d, { statistic: "q" }));
  // What a residual of the calibration has part in: Cook's distance, the influence and the triage. A model of one finds its own among several; one of several asks which.
  const flat = async (figure) => ({ ...(await figure), subtitle: "" });
  await same("Cook's distance of a model of one", (d) => flat(pw.plots.distances(ofOne, d, { statistic: "cooks" })));
  await same("the influence in a model of one", (d) => flat(pw.plots.regressionInfluence(ofOne, d)));
  await same("the triage of a model of one", (d) => flat(pw.plots.outlierTriage(ofOne, d)));
  for (const [what, by] of Object.entries({ "pls()": model, "pcr()": await pw.pipeline(pw.pcr({ components: 2 })).fit(both) })) {
    const each = [];
    const one2 = { response: "Water" };
    const [bars, leaning, sorted] = [await pw.plots.distances(by, both, { statistic: "cooks", ...one2 }), await pw.plots.regressionInfluence(by, both, one2), await pw.plots.outlierTriage(by, both, one2)];
    for (const figure of [bars, leaning, sorted]) sound(`${what} of several, ${figure.kind}`, figure), each.push([figure.info.response, figure.subtitle.split("  ·  ")[0]]);
    is(`... ${what}: each figure says of which`, each, Array(3).fill(["Water", "Water"]));
    const { rows } = (await by.cooksDistance(both)).perResponse[1];
    is("... and has the numbers of that one", [Array.from(column(bars.tables[0], "Cook's distance")), ...["Cook's distance", "Leverage", "Residual"].map((name) => Array.from(column(leaning.tables[0], name))), column(sorted.tables[0], "Class")], [rows.map((row) => row.cooksDistance), ...["cooksDistance", "leverage", "residual"].map((field) => rows.map((row) => row[field])), (await by.sampleDiagnostics(both, one2)).rows.map(({ archetype }) => archetype)]);
    for (const [name, draw] of [["distances", (d, o) => pw.plots.distances(by, d, { statistic: "cooks", ...o })], ["regressionInfluence", (d, o) => pw.plots.regressionInfluence(by, d, o)], ["outlierTriage", (d, o) => pw.plots.outlierTriage(by, d, o)]]) {
      await told(`plots.${name}() of ${what} of several asks which`, () => draw(both, {}), /^SEVERAL_RESPONSES.*this model has 2 \("Fat", "Water"\): say which, as in \{ response: "Fat" \}/);
      await told("... and needs the references of all", () => draw(one, one2), /^UNKNOWN_RESPONSE.*Give data with all of them/);
      await told("... every one of them", () => draw(new pw.Dataset({ ...both, Y: both.Y.map((v, k) => (k === 4 ? NaN : v)) }), one2), /C3|every/);
    }
  }
  {
    // The names of the data in capitals: the model's own functions want them as the model has them, the figures do not.
    const loud = new pw.Dataset({ ...both, responseNames: ["FAT", " water"] });
    const turned = loud.response([" water", "FAT"]);
    for (const [what, draw] of Object.entries({ regressionInfluence: (d, o) => pw.plots.regressionInfluence(model, d, o), outlierTriage: (d, o) => pw.plots.outlierTriage(model, d, o), "distances() by Cook's distance": (d, o) => pw.plots.distances(model, d, { statistic: "cooks", ...o }) })) {
      const drawn = await Promise.all([both, loud, turned].map(async (d) => JSON.stringify((await draw(d, { response: "fat" })).tables)));
      is(`${what}: data with the names in capitals, and in another order, give the same figure`, new Set(drawn).size, 1);
    }
    const ofTwins = await pw.pipeline(pw.pls({ components: 2 })).fit(new pw.Dataset({ ...both, responseNames: ["CO", "Co"] }));
    await told("... but not where a name could be either", () => pw.plots.regressionInfluence(ofTwins, new pw.Dataset({ ...both, responseNames: ["CO", "co"] }), { response: "CO" }), /^UNKNOWN_RESPONSE.*"CO", "Co"/);
  }
  {
    // Samples that pls({ missingY: "omit" }) left out are no samples that it learned from: the whole study can be given.
    for (const [what, gap, o] of [["one response", new pw.Dataset({ ...one, y: one.y.map((v, i) => ([3, 7].includes(i) ? NaN : v)) }), {}], ["several", new pw.Dataset({ ...both, Y: both.Y.map((v, k) => ([6, 15].includes(k) ? NaN : v)) }), { response: "Water" }]]) {
      const lean = await pw.pipeline(pw.pls({ components: 2, missingY: "omit" })).fit(gap);
      const complete = gap.whereReferences();
      const its = (figure) => figure.tables[0].columns.map(({ name, values: list }) => [name, Array.from(list)]).filter(([name]) => name !== "Row" && name !== "Sample number");
      for (const [name, draw] of Object.entries({ distances: (d) => pw.plots.distances(lean, d, { statistic: "cooks", ...o }), regressionInfluence: (d) => pw.plots.regressionInfluence(lean, d, o) })) {
        const whole = await draw(gap);
        is(`plots.${name}() of a model of ${what} that left two samples out: the others are drawn, as from them alone`, its(whole), its(await draw(complete)));
        check("... and it says so", whole.note.includes(`Only the ${complete.rows} samples that the model was fitted on have`), whole.note);
      }
      const [whole, few] = [await pw.plots.outlierTriage(lean, gap, o), await pw.plots.outlierTriage(lean, complete, o)];
      const kept = gap.ids.flatMap((id, i) => (complete.ids.includes(id) ? [i] : []));
      is(`plots.outlierTriage() of a model of ${what}: all samples, those it learned from as from them alone`, [whole.tables[0].columns[0].values.length, whole.tables[0].columns.map(({ values: list }) => kept.map((i) => list[i]))], [gap.rows, few.tables[0].columns.map(({ values: list }) => Array.from(list))]);
    }
  }
  await told("a response of T² and Q, which have none", () => pw.plots.distances(model, both, { statistic: "q", response: "Fat" }), /^INVALID_OPTION: response of plots\.distances\(\) is for Cook's distance/);
  {
    const { t2, q } = (({ rows }) => ({ t2: rows.map((row) => row.t2), q: rows.map((row) => row.q) }))(await model.diagnostics(both));
    for (const [name, figure] of Object.entries({ distances: await pw.plots.distances(model, both), latentDiagnostics: await pw.plots.latentDiagnostics(model, both), influence: await pw.plots.influence(model, both, { samples: 1 }) })) {
      sound(`plots.${name}() of a model of several`, figure);
      within("... T² is that of its diagnostics()", apart(Array.from(column(figure.tables[0], name === "distances" ? "Hotelling T² (2 LV)" : "T2")), t2) / Math.max(...t2), 1e-9);
      if (name !== "distances") within("... and Q", apart(Array.from(column(figure.tables[0], "Q")), q) / Math.max(...q), 1e-9);
    }
    const latent = await model.latentVariables();
    const load = await pw.plots.loadings(model, both);
    is("... the loadings and the shares of the variance are those of all together", [Array.from(load.tables[0].matrix?.values ?? []).slice(0, 5), Array.from((await pw.plots.scree(model)).info.explainedY, (v) => v / 100)], [Array.from({ length: 5 }, (_, j) => latent.xLoadings[2 * j]), latent.explainedYVarianceRatio].map((v) => Array.from(v)));
    for (const name of ["loadingsHeatmap", "biplot", "correlationLoadings"]) sound(`plots.${name}() of a model of several`, await pw.plots[name](model, both));
    is("... with each response among the correlation loadings", (await pw.plots.correlationLoadings(model, both)).info.responseNames, ["Fat", "Water"]);
  }
  {
    // An lssvm() of several has the coefficients of each by itself
    const linear = pw.pipeline(pw.lssvm({ kernel: "linear" }));
    const [several, single] = [await pw.plots.coefficients(await linear.fit(both), both, { response: "Water" }), await pw.plots.coefficients(await linear.fit(one), one)];
    is("the regression vector of an lssvm() of several is that of one", [several.info.intercept, Array.from(column(several.tables[0], "Coefficient"))], [single.info.intercept, Array.from(column(single.tables[0], "Coefficient"))]);
    await told("... with another kernel there is none", async () => pw.plots.coefficients(await pw.pipeline(pw.lssvm()).fit(both), both, { response: "Water" }), /^UNSUPPORTED_MODEL/);
  }
  {
    // Results of several responses: which one is drawn, or that a number is the mean over them
    const screen = await pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2], both, { folds: 4 });
    const cloud = await pw.plots.screening(screen, both);
    sound("a screen of several responses", cloud);
    is("... its errors are called means", [cloud.panels[0].x.label, /Mean RMSECV of 2 responses/.test(cloud.card.at(-1)), /mean RMSECV of 2 responses/.test(cloud.says), (await pw.plots.screening(screen)).panels[0].x.label, /Mean RMSECV of 2 responses/.test((await pw.plots.searchPath(screen)).card.join())], ["Mean RMSECV of 2 responses", true, true, "Mean RMSECV of 2 responses", true]);
    const all = await pw.plots.screening(screen, both, { panels: "all", response: "Water" });
    sound("... with the predictions of one", all);
    const held = screen.elitePool.outOfFoldPredictions[screen.elitePool.modelIds.indexOf(screen.bestModelId)];
    const { values: fits } = await screen.bestEstimator.predict(both);
    is("... which are those of that one", ["Measured", "Calibration", "Cross-validation"].map((name) => Array.from(column(all.tables[1], name))), [Array.from(water), second(fits), second(held)]);
    is("... also from data of it alone", JSON.stringify((await pw.plots.screening(screen, one, { panels: "all" })).tables), JSON.stringify(all.tables));
    const rms = (values) => Math.sqrt(second(values).reduce((total, v, i) => total + (v - water[i]) ** 2, 0) / water.length);
    is("... with its own errors in the legend, not the means", [fits, held].map((values, k) => Math.abs(Number(all.legend.map(({ label }) => new RegExp(`RMSEC${k ? "V" : ""} ([0-9.]+)`).exec(label)?.[1]).find(Boolean)) / rms(values) - 1) < 6e-3), [true, true]);
    await told("... without a name it asks", () => pw.plots.screening(screen, both, { panels: "all" }), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
    await told("... and the cloud has none", () => pw.plots.screening(screen, both, { response: "Fat" }), /^INVALID_OPTION: response of plots\.screening\(\) is for panels: "all"/);
    const interval = await pw.intervalPLSSearch(both, { width: Math.ceil(both.cols / 4), components: [1, 2], folds: 4 });
    check("the regions of an interval search of several: the score is called a mean", /Mean RMSECV of 2 responses \d/.test((await pw.plots.regions(interval, both)).card.join()));
    const boot = await pw.bootstrapPLS(2, both, { numBootstraps: 50 });
    const bands = [await pw.plots.bootstrap(boot, { quantity: "coefficients", column: [1, 2] }), await pw.plots.bootstrap(boot, { quantity: "coefficients", column: 2 }), await pw.plots.bootstrap(boot, { quantity: "loadings" })];
    is("a bootstrap of several: its columns have the names of the responses", [bands[0].panels.map(({ title }) => title.split(":")[0]), bands[0].tables.map(({ name }) => name), bands[1].subtitle.split("  ·  ").at(-1), bands[2].subtitle.split("  ·  ").at(-1)], [["Fat", "Water"], ["Regression coefficient Fat", "Regression coefficient Water"], "Water", "LV1"]);
    const challenged = await pw.plots.challenge(await pw.challengeModel(model, both, "offset", [0, 0.01], { limit: 1, response: "Water" }));
    is("a challenge of a model of several says which response was judged", [challenged.subtitle.split("  ·  ")[0], challenged.info.response, /of Water for/.test(challenged.says)], ["Water", "Water", true]);
  }
  await same("T² and Q with a number of components", (d) => pw.plots.latentDiagnostics(ofBoth, d, { components: 1 }));
  await same("where Q and T² come from", (d) => pw.plots.influence(ofBoth, d, { samples: 1 }));
  // (Classes need no reference value: with several responses they are drawn as with one.)
  const kindsOf = (d) => pw.datasets.withClasses(d, Array.from(fat, (v) => (v > 11 ? "high" : "low")), { name: "Level" });
  const classifier = await pw.pipeline(pw.plsda({ components: 2 })).fit(kindsOf(both));
  await same("the distances to two classes", (d) => pw.plots.classScores(classifier, kindsOf(d)));
  await same("a confusion matrix", (d) => pw.plots.confusion(classifier, kindsOf(d)));
  await told("a trajectory of a model of several asks which", () => pw.plots.trajectory(model, both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
  await told("... and of data of several and a list of values", () => pw.plots.trajectory(Array.from(water), both), /^SEVERAL_RESPONSES.*\{ response: "Fat" \}/);
  is("... and with its name it is that of the one", (await pw.plots.trajectory(model, both, { response: "Water" })).tables[0].columns.find(({ name }) => name === "Reference").values.join(), water.join());
  await same("two instruments, which are of the spectra alone", (d) => pw.plots.transfer(d, d, { view: "spectra" }));
  const registration = await pw.piecewiseSpectralRegistration({ anchorWindows: [[900, 1050], [1150, 1250]], maxShift: 20 }).fit(both);
  await same("a registration", (d) => pw.plots.spectralRegistration(registration, d, { row: 2 }));
}

// ------------------------------------------ rotated, sparse, robust and kernel models

console.log("\nThe components of rotated, sparse, robust and kernel models, alone and behind steps\n");
{
  const k = 3;
  const [p, n] = [cal.cols, cal.rows];
  const kinds = new pw.Dataset({ ...beer, classes: Array.from(beer.y, (v) => (v < 11 ? "light" : "strong")), className: "Kind" });
  const kindsCal = kinds.role("calibration");
  const before = [pw.snv(), pw.selectRange({ start: 1200, end: 1700 })];
  const base = { pls: await pw.pipeline(...before, pw.pls({ components: k })).fit(cal), pcr: await pw.pipeline(...before, pw.pcr({ components: k })).fit(cal), plsda: await pw.pipeline(...before, pw.plsda({ components: k })).fit(kindsCal) };
  const turned = Object.fromEntries(await Promise.all(Object.entries(base).map(async ([name, model]) => [name, (await pw.orthomax(model)).rotated])));
  const alone = Object.fromEntries(await Promise.all(["rotatedPca", "sparsePca", "robustPca", "kernelPca"].map(async (name) => [name, await pw[name]({ numComponents: k }).fit(cal)])));
  const robust = await pw.pipeline(...before, pw.robustPls({ numComponents: k })).fit(cal);
  const all = { ...alone, "robustPls()": robust, "a rotated pls()": turned.pls, "a rotated pcr()": turned.pcr, "a rotated plsda()": turned.plsda };

  // Scores: the model's own, with the limit by the closed form.
  const wrong = [];
  let far = 0;
  for (const [name, model] of Object.entries(all)) {
    const figure = await scores(model, kinds, { components: [3, 1], colorBy: "Kind" });
    sound(`scores of ${name}`, figure);
    const [{ columns }] = figure.tables;
    const own = matrixOf(model.scores ?? model.details.xScores.flat(), k);
    const given = matrixOf((await model.transform(kinds)).scores, k);
    const held = await scores(model, { components: [3, 1] });
    if (![[columns, given], [held.tables[0].columns, own]].every(([found, rows]) => [2, 0].every((c, j) => same(found[j + 1].values, rows.map((row) => row[c]))))) wrong.push(`${name}: other scores`);
    const F = figure.info.t2Limit;
    const { t2, S } = about(pick(own, 3, 1), pick(given, 3, 1));
    far = Math.max(far, Math.abs(F / (await pw.scoreEllipse({ X: Float64Array.from(own.flat()), rows: n, cols: k }, { components: [1, 2] })).limit - 1), apart(figure.info.covariance.flat(), S.flat()) / Math.max(...S.flat().map(Math.abs)));
    is(`scores of ${name}: outside is who is beyond the limit by hand`, column(figure.tables[0], "Outside limit"), t2.map((v) => v > F));
  }
  is(`the scores of ${Object.keys(all).length} models are their own, of the study and of the calibration, bit for bit`, wrong, []);
  within("... the limit is that of two components of so many samples, and the covariance that of the calibration", far, 1e-12);
  is("... each says what it is", await Promise.all(Object.values(all).map(async (model) => (await scores(model)).subtitle.split("  ·  calibration")[0])), ["RotatedPCA  ·  3 PC", "SparsePCA  ·  3 PC", "RobustPCA  ·  3 PC", "KernelPCA  ·  3 PC", "RobustPLS  ·  3 LV  ·  SNV + Range", "PLS  ·  3 LV  ·  SNV + Range  ·  rotated", "PCR  ·  3 PC  ·  SNV + Range  ·  rotated", "PLS-DA  ·  3 LV  ·  SNV + Range  ·  rotated"]);

  // Biplot and correlation loadings: the products and the correlations by hand.
  const pearson = (x, y) => { const [a, b] = [x, y].map((v) => { const mean = v.reduce((sum, w) => sum + w, 0) / v.length; return v.map((w) => w - mean); }); const dot = (u, v) => u.reduce((sum, w, i) => sum + w * v[i], 0); return dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)); };
  const prepared = pw.preprocess(cal, before);
  let [products, correlations] = [0, 0];
  for (const [name, model] of Object.entries(all)) {
    if (name === "kernelPca") continue;
    const seen = name in alone ? cal : prepared;
    const loadings = matrixOf(model.loadings ?? model.details.xLoadings.flat(), k);
    const own = matrixOf(model.scores ?? model.details.xScores.flat(), k);
    for (const scaling of ["symmetric", "scores", "loadings"]) {
      const figure = await pw.plots.biplot(model, kindsCal, { components: [2, 3], scaling });
      sound(`biplot of ${name}, ${scaling}`, figure);
      const [t, u] = figure.tables.map((table) => ["2", "3"].map((c) => table.columns.find(({ name: of }) => new RegExp(`^(PC|LV)${c}$`).test(of)).values));
      if (u[0].length !== seen.cols) wrong.push(`${name}: ${u[0].length} variables`);
      for (const [i, j] of [[0, 0], [7, 50], [39, seen.cols - 1]]) products = Math.max(products, Math.abs(t[0][i] * u[0][j] + t[1][i] * u[1][j] - own[i][1] * loadings[j][1] - own[i][2] * loadings[j][2]));
    }
    const figure = await pw.plots.correlationLoadings(model, kindsCal, { components: [1, 3] });
    sound(`correlation loadings of ${name}`, figure);
    const [table] = figure.tables;
    for (const j of [0, 60, seen.cols - 1]) for (const [c, label] of [[0, 1], [2, 3]]) correlations = Math.max(correlations, Math.abs(table.columns[label === 1 ? 1 : 2].values[j] - pearson(own.map((row) => row[c]), Array.from({ length: n }, (_, i) => seen.X[i * seen.cols + j]))));
    is(`... with the response of a PLS, the classes of a PLS-DA, and nothing else of ${name}`, figure.info.responseNames, name === "robustPls()" || name === "a rotated pls()" ? [cal.responseName] : name === "a rotated plsda()" ? ["Class light", "Class strong"] : []);
  }
  is("... over the variables that reach the model", wrong, []);
  within("a biplot: point times arrow is score times loading, with every scaling", products, 1e-10);
  within("correlation loadings: r of what reaches the model, by hand", correlations, 1e-9);

  // T² and Q with their limits: a rotation changes none of them.
  const pca = await pw.pca({ numComponents: k }).fit(cal);
  const same4 = async (one, other, options = {}) => {
    const [a, b] = await Promise.all([one, other].map((model) => outlierMap(model, kinds, { confidence: 0.9, ...options })));
    sound("a map of rotated components", a);
    const kindsOf = [a, b].map((figure) => column(figure.tables[0], "Quadrant"));
    return Math.max(...["t2Limit", "t2CalibrationLimit", "qLimit"].map((field) => Math.abs(a.info[field] / b.info[field] - 1)), ...["T2", "Q"].map((name) => relative(column(a.tables[0], name), column(b.tables[0], name))), JSON.stringify(kindsOf[0]) === JSON.stringify(kindsOf[1]) ? 0 : 1);
  };
  let rotation = 0;
  for (const [one, other] of [[alone.rotatedPca, pca], ...["pls", "pcr", "plsda"].map((name) => [turned[name], base[name]])]) {
    for (const options of [{}, { qLimitMethod: "chi-square" }, { qLimitMethod: "percentile" }, { calibration: kinds.role("test") }]) rotation = Math.max(rotation, await same4(one, other, options));
  }
  within("outlierMap() of a rotated PCA, pls(), pcr() and plsda(): T², Q, all limits and who is where are those of the model before", rotation, 1e-8);
  {
    const model = alone.sparsePca;
    const figure = await outlierMap(model, beer);
    sound("a sparse PCA", figure);
    const { limits, hotellingT2, qResiduals } = await model.diagnostics(beer);
    is("outlierMap() of a sparse PCA has its T² and Q with its limits", [figure.info.t2Limit, figure.info.qLimit, same(column(figure.tables[0], "T2"), hotellingT2), same(column(figure.tables[0], "Q"), qResiduals)], [limits.t2, limits.q, true, true]);
    const bars = await Promise.all(["t2", "q"].map((statistic) => pw.plots.distances(model, beer, { statistic })));
    is("... and distances() draws the same", bars.map(({ info: { limit }, tables: [{ columns }] }) => [limit, same(columns[2].values, limit === limits.t2 ? hotellingT2 : qResiduals)]), [[limits.t2, true], [limits.q, true]]);
    const whole = await pw.sparsePca({ numComponents: 2, center: false }).fit(cal);
    is("a word about DModX is not that of a figure without it", (await outlierMap(whole, beer, { numLabels: 0 })).note, undefined);
  }

  // What a rotated regression predicts, and that it is fitted.
  for (const name of ["pls", "pcr"]) {
    const lists = await Promise.all([turned[name], base[name]].map(async (model) => [await pw.plots.predicted(model, beer), await pw.plots.residuals(model, beer), await pw.plots.qq(model, cal), await pw.plots.blandAltman(model, cal), await pw.plots.residualDistribution(model, cal), await pw.plots.trajectory(model, cal), await pw.plots.correlation(model, cal), await pw.plots.coefficients(model, cal)].map(({ tables, subtitle }) => [JSON.stringify(tables), subtitle.includes("rotated")])));
    is(`eight figures of the predictions of a rotated ${name}() are those of the model before, and seven say that it is rotated`, [lists[0].map(([tables], j) => tables === lists[1][j][0]), lists[0].filter(([, said]) => said).length], [Array(8).fill(true), 7]);
  }
  {
    const drawn = await Promise.all([turned.pls, base.pls].map(async (model) => [await pw.plots.preprocessing(model, beer), await pw.plots.pipeline(model, cal)]));
    drawn[0].forEach((figure, j) => sound(`the ${j ? "steps" : "preprocessing"} of a rotated pls()`, figure));
    is("its steps are those of the model before, and the figure of them says that its components were turned", [...drawn[0].map(({ tables }, j) => JSON.stringify(tables) === JSON.stringify(drawn[1][j].tables)), drawn[0][1].subtitle, /turned after the fit/.test(drawn[0][1].note)], [true, true, "PLS  ·  3 LV  ·  SNV + Range  ·  rotated  ·  beer (calibration, n = 40)", true]);
  }
  is("the classes of a rotated plsda()", (await pw.plots.confusion(turned.plsda, kinds)).tables, (await pw.plots.confusion(base.plsda, kinds)).tables);
  {
    const one = { row: "C7", statistic: "t2" };
    const [a, b] = await Promise.all([turned.plsda, base.plsda].map((model) => pw.plots.contributions(model, kinds, one)));
    sound("contributions of a rotated plsda()", a);
    within("the T² contributions of a rotated plsda() are those of the model before", relative(column(a.tables[0], "Contribution"), column(b.tables[0], "Contribution")), 1e-6);
    const [c, d] = await Promise.all([turned.plsda, base.plsda].map((model) => pw.plots.influence(model, kinds, { samples: ["C7"] })));
    sound("influence of a rotated plsda()", c);
    within("... and its map of influence", Math.max(...["T2", "Q"].map((name) => relative(column(c.tables[0], name), column(d.tables[0], name)))), 1e-8);
  }

  // Kernel PCA: the share is of the variance that the kernel sees; a linear kernel is a PCA.
  {
    const figure = await pw.plots.scree(alone.kernelPca, { threshold: 0.5 });
    sound("scree of a kernel PCA", figure);
    within("scree() of a kernel PCA: its explainedVarianceRatio", apart(figure.info.explainedX, alone.kernelPca.explainedVarianceRatio.map((v) => 100 * v)), 0);
    check("... and says of which variance", /that the kernel sees, not of that of the spectra/.test(figure.note) && figure.says.endsWith("% of what the kernel sees."), `${figure.note} ${figure.says}`);
    const cards = await Promise.all([0.2, 0.9999].map(async (threshold) => (await pw.plots.scree(alone.kernelPca, { threshold })).card));
    check("... on its card too, whether the share is reached or not", /of what the kernel sees$/.test(cards[0][0]) && /of what the kernel sees is not reached/.test(cards[1][0]) && !/ of X/.test(cards.flat().join()), JSON.stringify(cards));
    const linear = await pw.kernelPca({ numComponents: k, kernel: "linear" }).fit(cal);
    const [a, b] = await Promise.all([linear, pca].map((model) => scores(model, beer)));
    within("... scores with a linear kernel are those of a PCA, but for the sign", Math.max(...["PC1", "PC2"].map((name) => apart(column(a.tables[0], name).map(Math.abs), column(b.tables[0], name).map(Math.abs)))), 1e-8);
    is("... and as many lie outside", a.info.numOutside, b.info.numOutside);
  }

  // Behind steps: the figure of the PCA of what the steps give, from the spectra before them.
  const off = [];
  for (const name of ["pca", "rotatedPca", "sparsePca", "robustPca", "kernelPca"]) {
    const chain = await pw.fitSteps([...before, pw[name]({ numComponents: k })], cal);
    const last = await pw[name]({ numComponents: k }).fit(prepared);
    const after = pw.preprocess(beer, before);
    const draws = {
      scores: (model, d) => scores(model, d, { colorBy: "role" }),
      "scores of the calibration": (model) => scores(model),
      loadings: (model, d) => pw.plots.loadings(model, d),
      biplot: (model, d) => pw.plots.biplot(model, d),
      correlationLoadings: (model, d) => pw.plots.correlationLoadings(model, d),
      scree: (model) => pw.plots.scree(model),
      outlierMap: (model, d) => outlierMap(model, d),
      "outlierMap of other limits": (model, d) => outlierMap(model, d, { calibration: d.role("test") }),
      distances: (model, d) => pw.plots.distances(model, d, { statistic: "q" }),
      latentDiagnostics: (model, d) => pw.plots.latentDiagnostics(model, d),
      contributions: (model, d) => pw.plots.contributions(model, d, { row: "C7" }),
    };
    for (const [what, draw] of Object.entries(draws)) {
      const found = [];
      for (const [model, d] of [[chain, beer], [last, after]]) {
        try {
          const { tables, subtitle } = await draw(model, d);
          if (model === chain && what !== "latentDiagnostics" && !subtitle.includes("SNV + Range")) off.push(`${what} of ${name}: ${subtitle}`);
          found.push(tables);
        } catch (error) {
          found.push(error.code);
        }
      }
      const [a, b] = found;
      const refused = typeof a === "string" || typeof b === "string";
      const rounding = !refused && name === "kernelPca" && what.endsWith("calibration") && ["PC1", "PC2"].every((of) => apart(column(a[0], of), column(b[0], of)) < 1e-12); // (its fit has them by another way)
      if (refused ? a !== b : !rounding && JSON.stringify(a) !== JSON.stringify(b)) off.push(`${what} of ${name}: ${refused ? `${a} and ${b}` : "other numbers"}`);
    }
    chain.dispose();
    if (!/^STALE_HANDLE/.test(await refusal(() => scores(chain, beer)))) off.push(`${name}: drawn after dispose()`);
  }
  is("steps of pw.fitSteps() that end in a PCA of any kind: 11 figures of each are those of the PCA alone on what the steps give, or refused as those are", off, []);
  {
    const chain = await pw.fitSteps([pw.snv(), pw.selectFeatures({ features: [3, 4, 5, 40, 41, 42] }), pw.pca({ numComponents: 2 })], cal);
    is("... and the variables stand at the places that the steps leave", Array.from((await pw.plots.loadings(chain, beer)).tables[0].matrix.columns), [3, 4, 5, 40, 41, 42].map((j) => cal.axis[j]));
  }

  // What has none, with the reason.
  const snv = await pw.fitSteps([pw.snv()], cal);
  const refusals = {
    "scores of steps without a PCA": [() => scores(snv, cal), /^UNSUPPORTED_MODEL: .*steps that end in SNV have none/],
    "loadings of a kernel PCA": [() => pw.plots.loadings(alone.kernelPca), /^UNSUPPORTED_MODEL: .*kernelPca\(\) has none\. \(patworks:plot:NoLoadings\)/],
    "a biplot of a kernel PCA": [() => pw.plots.biplot(alone.kernelPca), /kernelPca\(\) has none\. \(patworks:plot:NoLoadings\)/],
    "scree of a robust PCA": [() => pw.plots.scree(alone.robustPca), /or a rotated, sparse or kernel one, .*; RobustPCA does not say how much/],
    "scree of robustPls()": [() => pw.plots.scree(robust), /pls\(\), pcr\(\) and plsda\(\), rotated or not, .*; RobustPLS does not say how much/],
    "a map of a robust PCA": [() => outlierMap(alone.robustPca, cal), /robustPca\(\) has robust distances with limits of their own in model\.diagnostics\(data\), and plots\.latentDiagnostics\(\) draws/],
    "distances of robustPls()": [() => pw.plots.distances(robust, cal), /RobustPLS has robust distances/],
    "a map of a kernel PCA": [() => outlierMap(alone.kernelPca, cal), /kernelPca\(\) has none/],
    "Cook's distance of a rotated pls()": [() => pw.plots.distances(turned.pls, cal, { statistic: "cooks" }), /^UNSUPPORTED_MODEL: .*a rotated pls\(\) has none: give the model as it was before the rotation, model\.base/],
    "the influence on a rotated pcr()": [() => pw.plots.regressionInfluence(turned.pcr, cal), /a rotated pcr\(\) has none: give .*model\.base/],
    "a triage of a rotated plsda()": [() => pw.plots.outlierTriage(turned.plsda, kinds), /a rotated plsda\(\) has none\. /],
    "the inner relation of a rotated pls()": [() => pw.plots.innerRelation(turned.pls, cal), /a rotated pls\(\) has none: give .*model\.base/],
    "the path of a rotated pls()": [() => pw.plots.latentDiagnostics(turned.pls, cal), /have no such order.*diagnostics\(\).*latentDiagnostics\(\) of the model before the rotation \(model\.base\)/],
    "the path of a rotated plsda()": [() => pw.plots.latentDiagnostics(turned.plsda, kinds), /have no such order\. Take diagnostics\(\), which is of the whole model\. \(/],
    "class distances of a rotated plsda()": [() => pw.plots.classScores(turned.plsda, kinds), /model\.base/],
    "predicted numbers of a rotated plsda()": [() => pw.plots.predicted(turned.plsda, kinds), /a rotated plsda\(\) predicts classes/],
    "a rotated PCA that is not fitted": [() => scores(pw.rotatedPca({ numComponents: 2 }), cal), /^NOT_FITTED/],
  };
  const missed = [];
  for (const [what, [call, told]] of Object.entries(refusals)) if (!told.test(await refusal(call))) missed.push(`${what}: ${await refusal(call)}`);
  is(`${Object.keys(refusals).length} calls are refused, each with its reason`, missed, []);
  check("no refusal calls a fitted model unfitted", !(await Promise.all(Object.values(refusals).slice(0, -1).map(([call]) => refusal(call)))).some((said) => said.startsWith("NOT_FITTED")));
}

console.log("\ncolorMode\n");
{
  // A designed study: six levels are whole numbers.
  const levels = cal.ids.map((_, i) => 5 * (i % 6));
  const model = await pw.pipeline(pw.pls({ components: 2 })).fit(cal);
  const pca = await pw.pca({ numComponents: 2 }).fit(cal);
  const draws = {
    spectra: (o) => spectra(cal, o), scores: (o) => scores(model, cal, o), predicted: (o) => pw.plots.predicted(model, cal, o), residuals: (o) => pw.plots.residuals(model, cal, o),
    blandAltman: (o) => pw.plots.blandAltman(model, cal, o), innerRelation: (o) => pw.plots.innerRelation(model, cal, o), outlierMap: (o) => outlierMap(model, cal, o), distances: (o) => pw.plots.distances(model, cal, o),
    biplot: (o) => pw.plots.biplot(pca, cal, o), preprocessing: (o) => pw.plots.preprocessing(model, cal, o), embedding: (o) => pw.plots.embedding({ X: pca.scores, rows: cal.rows, cols: 2, ids: cal.ids }, cal, o),
  };
  const wrong = [];
  for (const [name, draw] of Object.entries(draws)) {
    const [auto, scale, groups] = [await draw({ colorBy: levels }), await draw({ colorBy: levels, colorMode: "continuous" }), await draw({ colorBy: cal.y, colorMode: "categorical" })];
    for (const [what, figure] of Object.entries({ auto, scale, groups })) sound(`${name}, ${what}`, figure);
    if (labels(auto).filter((label) => /^\d+( \(|$)/.test(label)).length !== 6 || auto.panels.some((panel) => panel.scale)) wrong.push(`${name}: six levels are no groups`);
    const domain = scale.panels.find((panel) => panel.scale)?.scale.domain;
    if (JSON.stringify(domain) !== "[0,25]" || labels(scale).some((label) => /^\d+( \(|$)/.test(label))) wrong.push(`${name}: no scale: ${JSON.stringify(domain)}`);
    if (groups.panels.some((panel) => panel.scale) || !labels(groups).some((label) => /^Other \(\d+ groups\)/.test(label))) wrong.push(`${name}: the reference values are no groups`);
    for (const [options, told] of [[{ colorBy: "role", colorMode: "continuous" }, /^INVALID_OPTION: colorMode: "continuous" .*Role is text\. \(patworks:plotting:InvalidColors\)/], [{ colorMode: "groups" }, /^INVALID_OPTION: colorMode .*"categorical" \(groups\); got "groups"/]]) if (!told.test(await refusal(() => draw(options)))) wrong.push(`${name}: ${await refusal(() => draw(options))}`);
  }
  is(`${Object.keys(draws).length} figures: whole numbers of six levels are groups, with colorMode "continuous" a scale; with "categorical" any number is a group; text has no scale`, wrong, []);
  is("values that are true or false have no scale either, and are not called text", (await refusal(() => scores(model, cal, { colorBy: Array.from(cal.y, (v) => v > 11), colorMode: "continuous" }))).split(", and ")[1], "what colorBy gives is true or false. (patworks:plotting:InvalidColors)");
  const timed = cal.withSamples([{ name: "Taken", values: cal.ids.map((_, i) => new Date(Date.UTC(2026, 0, 3 - (i % 3)))), type: "time" }]);
  is("times as groups, the first first", labels(await spectra(timed, { colorBy: "Taken", colorMode: "categorical" })).map((label) => label.slice(0, 10)), ["2026-01-01", "2026-01-02", "2026-01-03"]);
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
  is("behind other steps the samples of the map are known too", [piped.info.isTraining, /MC/.test(piped.subtitle), same(column(piped.tables[0], "UMAP 1"), at(chain.stepDetails.find(({ op }) => op === "UMAP").embedding, 0)), (await draw(chain)).info.isTraining], [true, true, true, true]);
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
const runs = await Promise.all([2, 4].map((components) => pw.crossValidate(pw.pipeline(pw.pls({ components })), cal, { folds: 5 })));
const compared = await pw.pairedModelComparison(cal, ...runs);
const shuffled = await pw.permutationTest(pw.pipeline(pw.pls({ components: 2 })), cal, { numPermutations: 19 });
await called("plots.classScores(): the arguments of a call", (d) => pw.plots.classScores(kindsOfBeer, d, { truth: Array.from(cal.y, (v) => (v > 11 ? "high" : "low")) }), { data: cal });
await called("plots.confusion(): the arguments of a call", (d) => pw.plots.confusion(kindsOfBeer, d, { truth: thirds(cal).classes.slice() }), { data: cal });
const detected = await pw.detectionPerformance(Array.from(cal.y, (v) => v > 11), cal.y, { cohort: cal.ids.map((_, i) => ["calibration", "test"][i % 2]) });
await called("plots.trajectory(): the arguments of a call", (d) => pw.plots.trajectory(ofBeer, d, { chart: "ewma", chartReference: cal.ids.slice(0, 20) }), { data: cal });
const charted = pw.residualControlChart().fit(Array.from(cal.y).slice(0, 9)).update(Array.from(cal.y));
await called("plots.transfer(): the arguments of a call", (d) => pw.plots.transfer(d, d.take([...d.ids.keys()].reverse())), { data: cal });
const anchored = await pw.piecewiseSpectralRegistration({ anchorWindows: [[900, 1050], [1150, 1250]], maxShift: 20 }).fit(cal);
await called("plots.spectralRegistration(): the arguments of a call", (d) => pw.plots.spectralRegistration(anchored, d, { row: "C3" }), { data: cal });
const factorsOf = pw.doe.factorSchema(["a", "b"], { bounds: [[0, 1], [0, 1]] });
const planned = await pw.doe.design(factorsOf, { family: "full-factorial", replicates: 2 });
const surfaced = await pw.doe.fitResponseSurface(factorsOf, planned.physicalRuns, planned.physicalRuns.map(({ a, b }, i) => a + b + 0.1 * Math.sin(i)));
const chances = await pw.doe.designSpaceMC(surfaced, [0.5, null], { gridSize: 7, numSimulations: 100 });
const surface2 = { X: Float64Array.from({ length: 30 }, (_, i) => Math.sin(i)), rows: 5, cols: 6 };
const challenged = await pw.challengeModel(ofBeer, beer.role("test"), "tilt", [-0.01, 0.01], { limit: 0.1, calibration: cal });
const repeated = await pw.assessSpectralPrecision(Array.from({ length: 16 }, (_, i) => [Math.sin(i), Math.cos(3 * i)]), { Material: Array(16).fill("m"), Preparation: Array.from({ length: 16 }, (_, i) => `p${i >> 1}`), Condition: Array.from({ length: 16 }, (_, i) => ["x", "y"][i >> 3]) }, { numSimulations: 20 });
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
    "comparison(result)": () => pw.plots.comparison(compared),
    "comparison(result, { view })": () => pw.plots.comparison(compared, { view: "groups" }),
    "permutation(result)": () => pw.plots.permutation(shuffled),
    "classScores(pls-da, data)": () => pw.plots.classScores(kindsOfBeer, thirds(cal)),
    "classScores(simca, data)": () => pw.plots.classScores(ofKinds.simca, threeKinds()),
    "confusion(simca, data)": () => pw.plots.confusion(ofKinds.simca, threeKinds()),
    "detectionPerformance(result)": () => pw.plots.detectionPerformance(detected),
    "trajectory(model, data)": () => pw.plots.trajectory(ofBeer, beer, { groupBy: "role", chart: "shewhart" }),
    "residualControlChart(result)": () => pw.plots.residualControlChart(charted),
    "transfer(a, b, c)": () => pw.plots.transfer(cal, cal, cal),
    "transfer(a, b, { view })": () => pw.plots.transfer(cal, cal, { view: "spectra" }),
    "spectralRegistration(fitted, data)": () => pw.plots.spectralRegistration(anchored, cal, { row: 1 }),
    "designSpace(plan, surface)": () => pw.plots.designSpace(planned, surfaced),
    "designSpace(result)": () => pw.plots.designSpace(chances, { designRuns: planned.physicalRuns }),
    "landscape(Z)": () => pw.plots.landscape(surface2, { contours: 2, mask: { X: Uint8Array.from(surface2.X, (v) => v > 0.5), rows: 5, cols: 6 } }),
    "challenge(result)": () => pw.plots.challenge(challenged),
    "spectralPrecision(result)": () => pw.plots.spectralPrecision(repeated),
  };
  const held = () => JSON.stringify([cal, beer, ofBeer.trainIds, pca.trainIds, pca.scores, cv.predictions, ofBeer.keptColumns, ofBeer.outputAxis, ofBeer.calibration.ids, kindsOfBeer.scores, kindsOfBeer.outputAxis, chosen, search.supportMask, search.intervals, resampled, ofBeer.coef, pca.axis, pca.components, pca.explainedVarianceRatio, carlo, compared, shuffled, kindsOfBeer.centroids, kindsOfBeer.classes, ofKinds.simca.classes, detected, charted, anchored.referenceSpectrum, anchored.outputAxis, anchored.anchorNames, anchored.referencePositions, planned, surfaced, chances, surface2, challenged, repeated, divided, searched.results, searched.candidates, screened.models, screened.elitePool, parts, effect, mapped.embedding, mapped.trainIds, cube.factors, cube.modeSizes, onTarget, assessed]);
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
  // The errors that the example of plots.trajectory() draws: alone, without the laboratory values among them. Its rows say of no option that it needs "shewhart" that works with other charts.
  const entry = text("docs/library/plots.md").split("\n## ").find((part) => part.startsWith("trajectory\n"));
  const { figures: [drawn], error } = await run(pw, /```js\n([^]*?)```/.exec(entry)[1], { cal, template: pw.pipeline(pw.pls({ components: 3 })), folds: { folds: 5 } });
  is("the example of plots.trajectory() draws the errors, and no reference values", [error, labels(drawn).slice(0, 2), marksOf(drawn, "points").some(({ x }) => x.length === cal.rows && x !== marksOf(drawn, "points")[0].x), drawn.panels[0].y.domain[1] < 11], [null, ["Value", "Target"], false, true]);
  const values = Array.from(cal.y);
  const plainOf = async (more) => JSON.stringify((await pw.plots.trajectory(values, { chart: "ewma", ...more })).info);
  is("... whose options for every chart are not said to be of one", [/only with chart: "shewhart"/.test(entry), await plainOf({ chartReference: [1, 2, 3] }) !== await plainOf(), await plainOf({ target: 1 }) !== await plainOf(), await plainOf({ limitMultiplier: 1 }) !== await plainOf()], [false, true, true, true]);
}
// ------------------------------------------- what the reviews of both halves left

console.log("\nSmall data, new samples, and results of every search\n");
{
  const { plots } = pw;
  const test = beer.role("test");
  const model = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);

  // New samples, without reference values, of a response that has another name, or of two.
  const fresh = new pw.Dataset({ ...test, y: new Float64Array(20).fill(NaN), responseName: "protein" });
  const pair = (({ y: _, responseName: __, responseUnit: ___, ...rest }) => new pw.Dataset({ ...rest, Y: new Float64Array(40).fill(NaN), responseNames: ["fat", "protein"] }))(test);
  const drawn = await Promise.all([fresh, pair].map((d) => plots.pipeline(model, d)));
  is("pipeline() with new samples, whatever their response is called: no errors, no note of them, no refusal", drawn.map((figure) => [faultOf(figure), figure.info.metrics, figure.note, figure.card]), Array(2).fill([null, null, undefined, []]));
  check("... and with reference values of another response it is refused as before", /^RESPONSE_MISMATCH/.test(await refusal(() => plots.pipeline(model, new pw.Dataset({ ...test, responseName: "protein" })))));

  // Why the scores of two components correlate.
  const through = await pw.pipeline(pw.pcr({ components: 2, fitIntercept: false })).fit(cal);
  const noteOf = async (one, d) => (await plots.correlationLoadings(one, d)).note ?? "";
  const said = [await noteOf(through, cal), await noteOf(model, test)];
  is("correlationLoadings() of a model without an intercept does not say that its own samples are others", [/The model was fitted without taking off the means: the scores on the two components correlate \(r = /, /not just the samples/].flatMap((text) => said.map((one) => text.test(one))), [true, false, false, true]);

  // A map with a part of its samples.
  const map = await pw.umap({ numNeighbors: 5, maxIterations: 20, transformEpochs: 10 }).fit(cal);
  const part = await plots.embedding(map, cal.take([0, 1, 2]));
  is("a part of the samples of a map is called that, and not 0 new ones", [part.subtitle.split("  ·  ").at(-1), part.info.numNew], ["3 of the 40 of the map: beer (calibration, n = 3)", 0]);

  // Two datasets that both lack the reference values of a part.
  const lacking = (roles, known) => new pw.Dataset({ ...cal, roles: cal.ids.map((_, i) => roles[i % 2]), y: cal.y.map((v, i) => (known(i) ? v : NaN)) });
  const [first, second] = [lacking(["calibration", "test"], (i) => i % 2 === 0), lacking(["calibration", "test"], (i) => i % 2 === 0)];
  const short = second.take(Array.from({ length: 10 }, (_, i) => i));
  const notes = await Promise.all([[first, second], [first, short], [first, cal.take([1, 3])], [first, new pw.Dataset({ ...cal.take([1, 3]), roles: ["test", "test"] })]].map(async ([a, b]) => (await plots.predicted(model, a, b)).note));
  is("samples without reference values are counted over both datasets, also where another shows that part of the study", notes, ["The 40 test samples have no reference values or no predictions, and are not shown.", "The 25 test samples have no reference values or no predictions, and are not shown.", "The 20 test samples have no reference values or no predictions, and are not shown.", "20 test samples have no reference values or no predictions, and are not shown."]);

  // A dataset of ids, axis and spectra alone, as a script makes it.
  const bare = new pw.Dataset({ ids: cal.ids, axis: Array.from(cal.axis), X: Array.from(cal.X), y: Array.from(cal.y) });
  const ofBare = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(bare);
  const failed = [];
  for (const [call, options] of Object.entries({ spectra: { colorBy: "role" }, scores: { colorBy: "role" }, loadings: {}, contributions: { row: 2 }, predicted: {}, residuals: {}, qq: {}, innerRelation: {}, outlierMap: {}, distances: {}, latentDiagnostics: {}, regressionInfluence: {}, outlierTriage: {}, influence: { samples: [1] }, pipeline: {}, preprocessing: {}, trajectory: {} })) {
    const said = await (call === "spectra" ? plots.spectra(bare, options) : plots[call](ofBare, bare, options)).then(faultOf, (error) => `${error.code}: ${error.message}`);
    if (said) failed.push(`${call}: ${said}`);
  }
  is("17 figures of a dataset made without roles and source rows", failed, []);

  // Every kind of split and search, on real results.
  const studied = new pw.Dataset({ ...cal.window(1200, 1400), classes: Array.from(cal.y, (v) => (v > 12 ? "high" : v > 10.5 ? "middle" : "low")), className: "strength" });
  const repeats = await pw.makeSplits(studied, { method: "random", numFolds: 3, numRepeats: 2 });
  const holdOuts = await pw.makeSplits(studied, { method: "holdout", numRepeats: 3 });
  const oneHoldOut = await pw.makeSplits(studied, { method: "holdout" });
  const forest = pw.pipeline(pw.randomForestClassifier({ numTrees: 5 }));
  const grown = (data, plan) => pw.gridSearch(({ numTrees, minLeafSize }) => pw.pipeline(pw.randomForestClassifier({ numTrees, minLeafSize })), { numTrees: [2, 5], minLeafSize: [1, 4] }, data, plan);
  const nested = await pw.nestedValidate((train, inner) => grown(train, inner), studied, { splits: holdOuts, innerSplits: (train) => pw.makeSplits(train, { method: "random", numFolds: 3, numRepeats: 2 }) });
  const inner = await plots.splits(nested, studied, { innerOf: 2 });
  const { trainIds, innerSplits } = nested.outerFolds[1];
  const { rows: K, cols: n, values: codes } = inner.info.roleCodes;
  const idsWith = (k, role) => studied.ids.filter((_, i) => codes[k * n + i] === role).sort();
  is("the inner splits of a nested validation of forests, by the samples they are of", [K, n, Array.from({ length: K }, (_, k) => [idsWith(k, 1), idsWith(k, 2)])], [6, 40, innerSplits.map((split) => [split.trainIndices, split.testIndices].map((rows) => Array.from(rows, (i) => trainIds[i]).sort()))]);
  check("... and those of the outer test set are in none", nested.outerFolds[1].testIds.every((one) => Array.from({ length: K }, (_, k) => codes[k * n + studied.ids.indexOf(one)]).every((code) => code === 0)));

  const search = await grown(studied, { splits: repeats });
  const [settings, path, lines] = [await plots.tuning(search, studied), await plots.searchPath(search), await plots.candidates(search, studied, { componentParameter: "numTrees" })];
  is("a search of forests over repeated folds is drawn", [settings, path, lines].map(faultOf), [null, null, null]);
  check("... its card names the settings of the chosen one, and the spread is that of the splits", path.card[0].startsWith(`numTrees ${search.bestParameters.numTrees}  ·  minLeafSize ${search.bestParameters.minLeafSize}: `) && settings.card[1].endsWith("between the splits"), `${path.card[0]} | ${settings.card[1]}`);
  const kinds = { forest, "plsda()": pw.pipeline(pw.plsda({ components: 2 })), "boosted trees": pw.pipeline(pw.gradientBoostingClassifier({ numTrees: 5 })) };
  const counted = [];
  for (const [what, template] of Object.entries(kinds)) {
    const folds = await plots.confusion(await pw.crossValidate(template, studied, { folds: 3 }), studied);
    const several = await pw.crossValidate(template, studied, { splits: repeats });
    const own = await plots.confusion(several.splitPredictions[1], studied.take(repeats.splits[1].testIndices));
    counted.push([what, faultOf(folds) ?? faultOf(own), folds.info.n ?? folds.subtitle.includes("n = 40"), /give one of its splitPredictions/.test(await refusal(() => plots.confusion(several, studied)))]);
  }
  is("classifiers over folds, and one split of repeated ones, are counted; all of these together are refused, with what to give", counted.map(([what, fault, all, told]) => [what, fault, Boolean(all), told]), Object.keys(kinds).map((what) => [what, null, true, true]));
  const boosted = pw.pipeline(pw.gradientBoostingRegressor({ numTrees: 5 }));
  const once = await pw.crossValidate(boosted, studied, { splits: oneHoldOut });
  const left = [];
  for (const call of ["predicted", "residuals", "blandAltman", "qq", "residualDistribution", "trajectory"]) {
    const figure = await plots[call](once, studied);
    if (faultOf(figure) || !/cross-validation/.test(figure.subtitle)) left.push(`${call}: ${faultOf(figure)} ${figure.subtitle}`);
  }
  is("one hold-out of boosted trees in six figures, each of which says that it is a cross-validation", left, []);
  check("a search over folds of the classes: the shuffles are of classes", (await plots.permutation(await pw.permutationTest(forest, studied, { numPermutations: 5, cv: { splits: holdOuts } }))).legend[0].label === "Shuffled classes");
  const trees = await forest.fit(studied);
  check("influence() of a classifier: the refusal is its own", /^UNSUPPORTED_MODEL: plots\.influence\(\)/.test(await refusal(() => plots.influence(trees, studied, { samples: [1] }))), await refusal(() => plots.influence(trees, studied, { samples: [1] })));
}
{
  // What runs the examples of the Library sees the figures that the script cell would draw.
  const { figures, error } = await run(pw, "const f = await pw.plots.spectra(cal); plot(f, f); plot([f]);", { cal });
  is("plot(a, b) shows both figures to the check of the examples, as in the script cell", [figures.length, error, (await run(pw, "plot();", {})).error?.name], [3, null, "TypeError"]);
}

finish("plots.js and the form of its figures passed.");

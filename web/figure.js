// Draws a figure of pw.plots with the page's canvas chart (plot.js), its
// numbers under it, and saves both. Loads with the first figure a script shows
// (script-cell.js); plots.js makes the figures, and never draws.
//
// A figure is plain data:
//
//   { figure: 1,                  the number of this form
//     kind,                       "spectra", "scores": also the name of its files
//     title, subtitle,
//     panels: [panel, ...],       1 to 12
//     aligned: true,              panels with one x axis: all begin at one place
//     legend: [{ label, colour, shape: "line", "dash", "area", "band" or that of a point, hollow }, ...],
//     card: [line, ...],          at most 4
//     note,                       what the drawing leaves out or cannot show
//     says,                       one sentence for who cannot see it
//     tables: [table, ...],       the numbers that were drawn
//     info }                      what else was computed
//   panel  { title, x: { label, domain: [from, to] }, y: the same,
//            scale: { map: "sequential" or "diverging", domain: [low, high], label },
//                                 diverging: blue below the middle, red above it
//            height,              in px, 290 if not said; long names of many
//                                 categories under it are given up to 150 more
//            aspect: "equal",     a unit is as long on both axes; the panel is
//                                 made smaller for it, its domains stay
//            bare: true,          no axes and no numbers: boxes and lines alone
//            marks: [mark, ...] }
//            (x may be `whole`: an axis that counts, with whole numbers alone;
//            either may have `categories`: names in place of numbers, the first
//            at 1, the second at 2, ...; `scale: "log"`: 1, 10 and 100 at
//            even steps, its domain above zero, for all but bars and spans;
//            what is written along it: `at`, a list of numbers in place of
//            round ones, or `ticks: [{ at, text }, ...]`, both as far as there
//            is room; `names`: what a tap calls the places 1, 2, ...)
//   table  { name, columns: [{ name, values, quiet }, ...],   quiet: a tap does not say it
//            matrix: { columns, values } }   a wide part, flat by row; an array
//                                 that a mark has too is sent only once
//
// A domain whose first number is the higher one is a reversed axis. Marks, in
// the order they are drawn:
//
//   span   { from, to }           regions of the x axis, two lists
//   cells  { x, y, values }       a map: where its columns and its rows stand
//                                 (rising or falling), each cell reaching
//                                 half-way to the next, and values row by row,
//                                 coloured by the scale; one that is not finite
//                                 is left open. In place of values: `colour`, a
//                                 list, or `codes`, a number for each that says
//                                 which of `kinds: [{ label, colour }, ...]` it
//                                 is (`what`: what a tap calls that). `text`, a
//                                 list: what is written in each cell, in lines,
//                                 as far as all of them have room; the cells
//                                 then stand apart. `framed`: places in that
//                                 list of cells with a dark frame, those that
//                                 were chosen. Of cells smaller than a pixel the
//                                 one farthest from the middle of the scale is
//                                 seen (sequential: the highest; of codes too);
//                                 with `mixed` a pixel has the mixed colour of
//                                 its cells, and the x axis says how many
//   band   { x, low, high }       between two lines
//   bars   { at, to, from (0), thick (0.8), direction: "v" or "h", touching }
//                                 thick: of the axis they stand on, one for all
//                                 or a list, drawn at most 24 px wide unless
//                                 they are `touching`: then 2 px apart, or not
//                                 at all where they are narrow
//   rule   { axis, at } or { slope, intercept }, dash. `room`: a part of its
//                                 axis, one that takes less than 8 px is drawn
//                                 without its rules
//   errors { x, y, low, high, axis }    from low to high along `axis` ("y")
//   lines  { x, y, count, dash, thin, strong, over }  y: count lines of x.length
//                                 values, flat; a value that is not finite breaks
//                                 its line, one alone is a dot. `thin`: 1.25 px,
//                                 however few; `strong`: 3.5 px. `over`: on the
//                                 points, not under them. There, and over cells,
//                                 whose colours it may have, each has the ground
//                                 of the page on both sides
//   boxes  { x0, x1, y0, y1, text, strong, open }   text: a list with the lines
//                                 of each, the first in bold, wrapped to its
//                                 width; `strong`, a list: which have a dark
//                                 frame; `open`: text alone, without boxes;
//                                 `light`: none of it in bold; `beside`: it
//                                 begins at the left of its box
//   arrows { x, y, x0, y0 }       to (x, y), from (x0, y0): lists, or one place
//                                 for all, (0, 0) if not said
//   points { x, y, shape, area, thin, hollow, ring }  circle, square, triangle or
//                                 diamond, one for all or a list. `area`, a list:
//                                 how many times as large as the others each is,
//                                 1 to 9. `thin`: small and without the edge that
//                                 sets one off from the next, for many that lie
//                                 side by side. `hollow`: their outlines alone.
//                                 Where points crowd they have no edge either
//                                 way: it would hide those beside them. `ring`:
//                                 an open circle around what stands there, the
//                                 one that was chosen
//
// and for each: `colour`, one of the seven series (1 to 7) or "ink", "muted"
// (what stands behind the others), "missing" (no value to colour it by),
// "limit" (dashed, as a rule or a line), "reference" (what the others are
// compared with, 1:1) or "zero" (an axis within the panel), never a colour
// itself, so that a figure is right in both themes. Of cells, bars, errors, lines,
// arrows, boxes and points also a list of colours, one each; `names`, what a tap calls each;
// `rows`, the row of `table` (0) that belongs to each, if not its own number;
// `quiet`, not to be tapped. They may have `values` for a colour in its
// place, one number each on the panel's scale, and lines, arrows and points `labels`: what is written beside
// each, "" for nothing; upright bars too, over their ends. Where a tap reaches a point and a line, it is the
// point's.
//
// faultOf(figure) says what is wrong with one, in Node too. figurePNG(figure,
// { width, theme }) is its picture, with nothing of it on the page, in a worker
// too. A mark that a new function needs is one entry of MARKS.

import { Chart, formatTick, marker, niceTicks, rampColor, rampGradient, readTheme } from "./plot.js";

export const FORM = 1;
/** What one figure may hold; plots.js keeps to the same. */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Rows of a table in the page: of one with a wide part fewer, and so many of its columns. The file has all. */
const SHOWN = { rows: 500, wideRows: 50, wideColumns: 12 };

// ---------------------------------------------------------------- colours

/** Series 4 to 7 (1 to 3 are the page's, style.css); the seven in this order were tried for contrast and colour-blind sight on both surfaces. */
export const MORE = { light: ["#f2a600", "#ee7fac", "#008a17", "#6a4ce2"], dark: ["#d28e05", "#e24d8b", "#0aac23", "#9887ef"] };
/** The page's colours (style.css), for a picture that is not made from what is on screen; check_plots.mjs holds them to that file. */
export const THEMES = {
  light: { "--surface": "#ffffff", "--ink": "#191919", "--ink-2": "#666666", "--grid": "#e7e7e7", "--axis": "#c2c2c2", "--series-1": "#257de0", "--series-2": "#f47230", "--series-3": "#00b894" },
  dark: { "--surface": "#191919", "--ink": "#efefef", "--ink-2": "#9c9c9c", "--grid": "#303030", "--axis": "#474747", "--series-1": "#338ced", "--series-2": "#e76624", "--series-3": "#00a888" },
};
const ROLES = { ink: "--ink", muted: "--ink-2", missing: "--axis", limit: "--ink-2", reference: "--ink-2", zero: "--axis" };
/** Below and above the middle of a diverging scale, from the middle on: both sides are equally light at each step, and stay apart for colour-blind sight. */
const DIVERGING = {
  light: { middle: "#efefef", below: ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0f4a96"], above: ["#ffd5d0", "#f8aea7", "#ef837b", "#e5514e", "#c43737", "#a32125", "#8d191d"] },
  dark: { middle: "#383838", below: ["#0e3d7e", "#0f4a96", "#1b64be", "#257de0", "#519ced", "#84b9f3", "#b6d5f8"], above: ["#771417", "#8d191d", "#b52c2e", "#d7403f", "#e96d66", "#f39890", "#fac2bc"] },
};
const divergingSteps = (dark) => (({ middle, below, above }) => [...below.slice().reverse(), middle, ...above])(DIVERGING[dark ? "dark" : "light"]);
const rgbOf = (colour) => (colour.startsWith("#") ? [1, 3, 5].map((k) => parseInt(colour.slice(k, k + 2), 16)) : colour.match(/[\d.]+/g).slice(0, 3).map(Number));
/** The colour of a share (0 to 1) of a diverging scale, 0.5 its middle. */
export function divergingColor(share, dark) {
  const steps = divergingSteps(dark);
  const place = Math.min(1, Math.max(0, share)) * (steps.length - 1);
  const k = Math.min(steps.length - 2, Math.floor(place));
  const [a, b] = [rgbOf(steps[k]), rgbOf(steps[k + 1])];
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * (place - k))).join(",")})`;
}
const divergingGradient = (dark) => `linear-gradient(to right, ${divergingSteps(dark).join(",")})`;
/** The colour of a share of a scale, by its map. */
const MAPS = { sequential: rampColor, diverging: divergingColor };
const isColour = (colour) => Object.hasOwn(ROLES, colour) || (Number.isInteger(colour) && colour >= 1 && colour <= 7);
/** The custom property that holds a colour: it follows the theme by itself. */
const variable = (colour) => ROLES[colour] ?? `--series-${colour}`;
/** Every colour a mark may name, as `read` gives the value of a custom property. */
const coloursBy = (read) => Object.fromEntries([...Object.keys(ROLES), 1, 2, 3, 4, 5, 6, 7].map((colour) => [colour, read(variable(colour)).trim()]));
const coloursOf = (element) => {
  const css = getComputedStyle(element);
  return coloursBy((name) => css.getPropertyValue(name));
};
/** What a picture is drawn with: { theme (as readTheme), colours }. */
function lookOf(name) {
  const css = { ...THEMES[name], ...Object.fromEntries(MORE[name].map((hex, k) => [`--series-${k + 4}`, hex])) };
  const font = typeof document === "undefined" ? 'system-ui, -apple-system, "Segoe UI", sans-serif' : getComputedStyle(document.body).fontFamily;
  return { theme: { dark: name === "dark", surface: css["--surface"], ink: css["--ink"], ink2: css["--ink-2"], grid: css["--grid"], axis: css["--axis"], font }, colours: coloursBy((property) => css[property]) };
}
const one = (value, i) => (Array.isArray(value) ? value[i] : value);
/** The colour of the i-th of a mark: by its value on the panel's scale, or as it is given. */
function colourOf(panel, mark, i) {
  if (!mark.values) return panel.colours[one(mark.colour ?? 1, i)];
  const { map, domain: [low, high] } = panel.panel.scale;
  const value = mark.values[i];
  // (Values that are all the same take the lowest colour, not that of a missing one.)
  return Number.isFinite(value) ? MAPS[map](high > low ? (value - low) / (high - low) : 0, panel.theme.dark) : panel.colours.missing;
}

const STYLE = `
.figure { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; ${MORE.light.map((hex, k) => `--series-${k + 4}: ${hex};`).join(" ")} --ramp: ${rampGradient(false)}; --ramp-diverging: ${divergingGradient(false)}; }
.figure p { margin: 0; overflow-wrap: anywhere; max-width: 90ch; }
.figure .panels { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(446px, 50% - 4px)), 1fr)); }
.figure .panels canvas { min-width: 0; }
.figure .plot-legend span { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.figure .key.area { opacity: 0.35; }
.figure .key.band { position: relative; background: none !important; border: solid; border-width: 1.5px 0; border-radius: 0; box-sizing: border-box; }
.figure .key.band::before { content: ""; position: absolute; inset: 0; background: currentColor; opacity: 0.2; }
.figure .key.circle { border-radius: 50%; }
.figure .key.hollow { background: none !important; border: 1.75px solid currentColor; box-sizing: border-box; }
.figure .key.square { border-radius: 0; width: 9px; height: 9px; }
.figure .key.ring { background: none !important; border: 2px solid; border-radius: 50%; width: 12px; height: 12px; box-sizing: border-box; }
.figure .key.frame { background: none !important; border: 2px solid; border-radius: 0; width: 14px; height: 10px; box-sizing: border-box; }
.figure .key.triangle { border-radius: 0; width: 12px; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.figure .plot-legend .scale { flex-wrap: wrap; }
.figure .ramp { width: 120px; height: 10px; border-radius: 2px; background: var(--ramp); flex: none; }
.figure .ramp.diverging { background: var(--ramp-diverging); }
.figure .tooltip { position: absolute; }
.figure :is(.plot-legend, .tip-row) .number { flex: none; white-space: nowrap; }
.figure .tooltip :is(.tip-title, .tip-row) { overflow-wrap: anywhere; }
.figure summary { line-height: 44px; }
.figure details { padding: 0 12px; }
.figure details[open] { padding-bottom: 12px; }
.figure details > button { margin: 0 8px 8px 0; }
`;
const DARK = `{ ${MORE.dark.map((hex, k) => `--series-${k + 4}: ${hex};`).join(" ")} --ramp: ${rampGradient(true)}; --ramp-diverging: ${divergingGradient(true)}; }`;
/** The styles, once in the document: here and not in style.css, which every start of the page reads. */
function styled() {
  if (document.getElementById("figure-style")) return;
  const style = document.createElement("style");
  style.id = "figure-style";
  style.textContent = `${STYLE}@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .figure ${DARK} }\n:root[data-theme="dark"] .figure ${DARK}`;
  document.head.append(style);
}

// ------------------------------------------------------------------ marks

const isList = (value) => Array.isArray(value) || ArrayBuffer.isView(value);
const lists = (mark, names, length) => names.map((name) => (!isList(mark[name]) ? `has no list ${name}` : mark[name].length !== length ? `has ${mark[name].length} values in ${name}, not ${length}` : null)).find(Boolean);
const finite = (list, name) => (Array.prototype.every.call(list, Number.isFinite) ? null : `has a ${name} that is no number`);
/** Under so many lines each is 2 px wide; above that thinner, and above the second number they let what is under them through. */
const FEW = [12, 60];
const linesIn = (panel) => panel.marks.reduce((sum, mark) => sum + (mark.mark === "lines" ? mark.count : 0), 0);

/** The share of the way along an axis at which a value stands, as a function. */
function alongOf({ scale }, [from, to]) {
  if (scale !== "log") return (v) => (v - from) / (to - from);
  const [first, last] = [from, to].map(Math.log10);
  return (v) => (Math.log10(v) - first) / (last - first);
}
/** Where values of the axes stand on a panel, as functions: what a panel asks a million times. */
function placesOf({ panel, plot: { x, y, w, h }, x: across, y: up }) {
  const [right, high] = [alongOf(panel.x, across), alongOf(panel.y, up)];
  return { sx: (v) => x + right(v) * w, sy: (v) => y + h - high(v) * h };
}

/** So many heights of its panel a line may go up and down in one stroke: a browser takes far longer over one long stroke that crosses itself, as noise does, than over its parts. A line of a spectrum stays within it. */
const STROKE = 8;

/**
 * Draw one line, in the stroke style that is set: the values of y from `at`
 * on, over x. Where a line has more values than two for each column of pixels,
 * the lowest and the highest of each column are drawn: no peak is lost.
 */
function trace(c, chart, x, y, at) {
  const n = x.length;
  const { sx, sy } = placesOf(chart);
  const thin = n > 2 * chart.plot.w * chart.scale;
  const there = (j) => j >= 0 && j < n && Number.isFinite(y[at + j]);
  const column = (j) => Math.floor(sx(x[j]) * chart.scale);
  const most = STROKE * chart.plot.h;
  const dots = [];
  let [way, before] = [0, NaN];
  c.beginPath();
  const to = (j) => {
    const [px, py] = [sx(x[j]), sy(y[at + j])];
    way += Math.abs(py - before) || 0;
    before = py;
    c.lineTo(px, py);
    if (way <= most) return;
    c.stroke();
    c.beginPath();
    c.moveTo(px, py);
    way = 0;
  };
  for (let j = 0; j < n; j++) {
    if (!there(j)) continue;
    const starts = !there(j - 1);
    let [low, high] = [j, j];
    if (thin) {
      for (const here = column(j); there(j + 1) && column(j + 1) === here; ) {
        j++;
        if (y[at + j] < y[at + low]) low = j;
        if (y[at + j] > y[at + high]) high = j;
      }
    }
    const [first, last] = [Math.min(low, high), Math.max(low, high)];
    if (starts && last === first && !there(j + 1)) {
      dots.push(first);
      continue;
    }
    if (starts) c.moveTo(sx(x[first]), (before = sy(y[at + first])));
    else to(first);
    if (last !== first) to(last);
  }
  c.stroke();
  // A value between two gaps has no line: a dot, large enough to be seen.
  c.fillStyle = c.strokeStyle;
  for (const j of dots) {
    c.beginPath();
    c.arc(sx(x[j]), sy(y[at + j]), 2.5, 0, 2 * Math.PI);
    c.fill();
  }
}

const DASH = [6, 4];
/** Shapes of a point, all as large as a circle of the radius r: what each traces around (x, y). */
const SHAPES = {
  circle: (c, x, y, r) => c.arc(x, y, r, 0, 2 * Math.PI),
  square: (c, x, y, r) => c.rect(x - 0.886 * r, y - 0.886 * r, 1.772 * r, 1.772 * r),
  triangle: (c, x, y, r) => polygon(c, [[x, y - 1.5 * r], [x + 1.3 * r, y + 0.8 * r], [x - 1.3 * r, y + 0.8 * r]]),
  diamond: (c, x, y, r) => polygon(c, [[x, y - 1.3 * r], [x + 1.3 * r, y], [x, y + 1.3 * r], [x - 1.3 * r, y]]),
};
function polygon(c, corners) {
  corners.forEach(([x, y], k) => (k ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
}
function shapeAt(c, shape, x, y, r) {
  c.beginPath();
  SHAPES[shape](c, x, y, r);
}
/** The radius of the ring around what was chosen. */
const RING = 9;
/** The radius of a point among so many. */
const radiusOf = ({ x: { length: count }, thin }) => (thin || count > 2000 ? 2.5 : count > 500 ? 3.5 : 4.5);
/** How many times as wide as the others the i-th point is. */
const widerBy = ({ area }, i) => (area ? Math.sqrt(area[i]) : 1);

/** Which points stand so close that a ring around each would hide the others: those with more than four within the nine squares, each as wide as the radius `r`, around them. `xs`, `ys`: their places in px. */
function crowdOf(xs, ys, r) {
  const squares = new Map();
  const at = (x, y) => Math.floor(x / r) * 65536 + Math.floor(y / r);
  const own = Array.from(xs, (x, i) => at(x, ys[i]));
  for (const key of own) squares.set(key, (squares.get(key) ?? 0) + 1);
  return own.map((key) => [-65536, 0, 65536].reduce((sum, across) => sum + [-1, 0, 1].reduce((some, down) => some + (squares.get(key + across + down) ?? 0), 0), 0) > 4);
}

/** What is wrong with the lists of a mark that has one value for each of `count`: colours, names, rows and its `own`. */
function eachFault(m, count, panel, figure, ...own) {
  const each = [...(Array.isArray(m.colour) ? ["colour"] : []), ...["values", "names", "rows", "labels", ...own].filter((name) => m[name] !== undefined)];
  const wrong = lists(m, each, count);
  if (wrong) return wrong;
  if (m.values && !panel.scale) return "is coloured by values, and its panel has no scale";
  const table = figure.tables?.[m.table ?? 0];
  if ((m.rows || m.table !== undefined) && !table) return "names rows of a table that is not there";
  if (m.rows && !Array.prototype.every.call(m.rows, (row) => Number.isInteger(row) && row >= 0 && row < rowsOf(table))) return "names a row that its table does not have";
  return null;
}

/** How far a place is from the straight piece between two others. */
function distanceTo([x0, y0], [x1, y1], px, py) {
  const length = (x1 - x0) ** 2 + (y1 - y0) ** 2;
  const part = length ? Math.min(1, Math.max(0, ((px - x0) * (x1 - x0) + (py - y0) * (y1 - y0)) / length)) : 0;
  return Math.hypot(x0 + part * (x1 - x0) - px, y0 + part * (y1 - y0) - py);
}

/** What `draw` draws, within the axes alone. */
function within(c, { x, y, w, h }, draw) {
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  draw();
  c.restore();
}

/** Where a bar stands on a panel, or null: at most 24 px thick, or 2 px from the next where they touch. */
function barOf(chart, m, i) {
  const [from, to] = [one(m.from ?? 0, i), m.to[i]];
  if (![from, to, m.at[i]].every(Number.isFinite)) return null;
  const flat = m.direction === "h";
  const [across, along] = flat ? [(v) => chart.sy(v), (v) => chart.sx(v)] : [(v) => chart.sx(v), (v) => chart.sy(v)];
  const half = one(m.thick ?? 0.8, i) / 2;
  const room = Math.abs(across(m.at[i] + half) - across(m.at[i] - half));
  const [low, high] = [along(from), along(to)].sort((a, b) => a - b);
  let thick = Math.max(1, m.touching ? room - 2 : Math.min(24, room));
  let side = across(m.at[i]) - thick / 2;
  if (m.touching && room < 6) {
    // (Of narrow ones a gap would be most of what is seen. They begin and end at whole pixels, or there would be a line between them.)
    const [first, last] = [-half, half].map((part) => Math.round(across(m.at[i] + part) * chart.scale) / chart.scale).sort((a, b) => a - b);
    [side, thick] = [first, Math.max(1 / chart.scale, last - first)];
  }
  return flat ? { x: low, y: side, w: high - low, h: thick } : { x: side, y: low, w: thick, h: high - low };
}

/** The order in which lines and points are drawn: the grey ones first, under the others; and those of several colours in turns, each group spread over the whole order and the last of the smallest on top, so that none covers the rest. */
function turns({ count, colour, values }) {
  const kinds = Array.from({ length: count }, (_, i) => (values ? (Number.isFinite(values[i]) ? 1 : "missing") : one(colour ?? 1, i)));
  const size = new Map();
  const turn = kinds.map((kind) => (size.set(kind, (size.get(kind) ?? 0) + 1), size.get(kind)));
  const place = kinds.map((kind, i) => ({ missing: 0, muted: 1 }[kind] ?? 2) + turn[i] / size.get(kind) / 2);
  return kinds.map((_, i) => i).sort((a, b) => place[a] - place[b] || size.get(kinds[b]) - size.get(kinds[a]) || a - b);
}

/** Where cells begin and end that stand at these places: half-way to the next, as far as the axis shows it, and as far on the outer sides. */
function edgesOf(places, { scale } = {}) {
  const n = places.length;
  if (scale === "log") return edgesOf(Array.from(places, Math.log)).map(Math.exp);
  if (n === 1) return [places[0] - 0.5, places[0] + 0.5];
  const half = Array.from({ length: n - 1 }, (_, k) => (places[k] + places[k + 1]) / 2);
  return [places[0] - (places[1] - places[0]) / 2, ...half, places[n - 1] + (places[n - 1] - places[n - 2]) / 2];
}

/** The first and the last of the cells between `edges` (in pixels) that each of `size` pixels shows, -1 for none: the one at its middle, and those that lie within it. */
function cellsAt(edges, size) {
  const [first, last] = [new Int32Array(size).fill(-1), new Int32Array(size).fill(-1)];
  for (let k = 0; k < edges.length - 1; k++) {
    const [a, b] = edges[k] < edges[k + 1] ? [edges[k], edges[k + 1]] : [edges[k + 1], edges[k]];
    let [from, to] = [Math.ceil(a - 0.5), Math.ceil(b - 0.5)];
    if (from === to) [from, to] = [Math.floor((a + b) / 2), Math.floor((a + b) / 2) + 1];
    for (let i = Math.max(0, from); i < Math.min(size, to); i++) {
      if (first[i] < 0) first[i] = k;
      last[i] = k;
    }
  }
  return { first, last };
}

/** The box of a cell on a panel. */
function boxOf(chart, m, i) {
  const [row, column] = [Math.floor(i / m.x.length), i % m.x.length];
  const side = (edges, k, at) => [at(edges[k]), at(edges[k + 1])].sort((a, b) => a - b);
  const [left, right] = side(edgesOf(m.x, chart.panel.x), column, (v) => chart.sx(v));
  const [top, bottom] = side(edgesOf(m.y, chart.panel.y), row, (v) => chart.sy(v));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** How light a colour is, from 0 to 1 (the relative luminance of WCAG). */
const lightnessOf = (colour) => rgbOf(colour).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, k) => sum + v * [0.2126, 0.7152, 0.0722][k], 0);
/** Black or white, whichever is easier to read on a colour. */
const readOn = (colour) => (lightnessOf(colour) > 0.179 ? "#000000" : "#ffffff");

/** What is written in the cells of a map, in black or white, whichever is easier to read on each. All cells alike: every line, or where one has no room for that the first line, or that in small letters, or nothing: a map with some of its numbers would say that the others are missing. */
function writeCells(c, chart, m) {
  Object.assign(c, { textAlign: "center", textBaseline: "middle", strokeStyle: chart.theme.surface, lineWidth: 2 });
  const boxes = m.text.map((_, i) => boxOf(chart, m, i));
  const all = m.text.map((text) => text.split("\n"));
  const font = (k, size) => (c.font = `${k ? "12px" : `600 ${size}px`} ${chart.theme.font}`);
  const fits = ([count, size]) => all.every((lines, i) => lines.slice(0, count).length * 17 <= boxes[i].h - 2 && lines.slice(0, count).every((line, k) => (font(k, size), c.measureText(line).width <= boxes[i].w - 4)));
  const [count, size] = [[Infinity, 14], [1, 14], [1, 11]].find(fits) ?? [0, 0];
  all.forEach((texts, i) => {
    const { x, y, w, h } = boxes[i];
    c.strokeRect(x, y, w, h);
    const colour = m.codes ? chart.colours[m.kinds[m.codes[i]].colour] : m.values && !Number.isFinite(m.values[i]) ? null : colourOf(chart, m, i);
    c.fillStyle = colour ? readOn(colour) : chart.theme.ink; // (an open one has the ground of the page)
    const lines = texts.slice(0, count);
    lines.forEach((line, k) => (font(k, size), c.fillText(line, x + w / 2, y + h / 2 + 17 * (k - (lines.length - 1) / 2))));
  });
}

const steady = (list, name) => (list.length && Array.prototype.every.call(list, (v, k) => k === 0 || (v - list[k - 1]) * (list[list.length - 1] - list[0]) > 0) ? null : `has places in ${name} that neither rise nor fall`);

/** The room of a box on a panel, in px. */
function roomOf(chart, m, i) {
  const side = (from, to, at) => [at(from), at(to)].sort((a, b) => a - b);
  const [left, right] = side(m.x0[i], m.x1[i], (v) => chart.sx(v));
  const [top, bottom] = side(m.y0[i], m.y1[i], (v) => chart.sy(v));
  return { x: left, y: top, w: right - left, h: bottom - top };
}
/** How far apart the lines in a box stand, and what stays free beside them, in px. */
const LINE_BOX = 15;
const BESIDE = 8;
/** The texts of boxes that are so wide, in lines: { size (of the letters, 11 where a word has no room in 12; one that has none then either goes on in the next line), texts: for each box [{ text, bold }] }. */
function textsIn(c, m, widths, font) {
  const at = (size, divided) => ({
    size,
    texts: m.text.map((lines, i) => lines.flatMap((line, k) => {
      const bold = !k && !m.light;
      c.font = `${bold ? "600 " : ""}${size}px ${font}`;
      return wrapped(c, line, widths[i] - BESIDE, divided).map((text) => ({ text, bold }));
    })),
  });
  const isCut = ({ texts }) => texts.some((lines, i) => lines.filter(({ text }) => text.endsWith("…")).length > m.text[i].filter((line) => line.endsWith("…")).length);
  const usual = at(12, false);
  if (!isCut(usual)) return usual;
  const small = at(11, false);
  return isCut(small) ? at(11, true) : small;
}
/** How much higher a panel of boxes must be for all of their texts, at a width where these take more lines: 1, or up to 2.5. */
function taller({ x, y, marks, height = 290 }, wide) {
  const c = ruler();
  const { font } = lookOf("light").theme;
  const [across, up] = [(wide - 6) / lengthOf(x), (height - 6) / lengthOf(y)];
  const needs = marks.filter(({ mark }) => mark === "boxes").flatMap((m) => textsIn(c, m, m.text.map((_, i) => Math.abs(m.x1[i] - m.x0[i]) * across), font).texts.map((lines, i) => (LINE_BOX * lines.length + 5) / (Math.abs(m.y1[i] - m.y0[i]) * up)));
  return Math.min(2.5, needs.reduce((most, need) => Math.max(most, need), 1));
}
/** The way around a box, with round corners where the browser has them. */
function around(c, { x, y, w, h }) {
  c.beginPath();
  if (c.roundRect) c.roundRect(x, y, w, h, Math.min(6, w / 4, h / 4));
  else c.rect(x, y, w, h);
}

const MARKS = {
  cells: {
    size: (m) => m.x.length * m.y.length,
    fault: (m, panel, figure) =>
      lists(m, ["x"], m.x?.length) ?? lists(m, ["y"], m.y?.length) ?? finite(m.x, "x") ?? finite(m.y, "y") ?? steady(m.x, "x") ?? steady(m.y, "y") ?? (m.codes ? lists(m, ["codes"], m.x.length * m.y.length) ?? (Array.isArray(m.kinds) && m.kinds.every(({ label, colour }) => typeof label === "string" && (colour === null || isColour(colour))) && Array.prototype.every.call(m.codes, (code) => m.kinds[code]) ? null : "has codes that are none of its kinds, or a kind without a label and a colour") : m.values || Array.isArray(m.colour) ? null : "has neither values nor codes nor a list of colours") ?? eachFault(m, m.x.length * m.y.length, panel, figure, "text") ?? ((m.framed ?? []).every((i) => Number.isInteger(i) && i >= 0 && i < m.x.length * m.y.length) ? null : "has a frame around a cell that is not there"),
    /** Through an image as fine as the screen: as fast for a million cells as for ten. */
    draw(c, chart, m) {
      const { x, y, w, h } = chart.plot;
      const [wide, high] = [w, h].map((size) => Math.max(1, Math.round(size * chart.scale)));
      const across = cellsAt(edgesOf(m.x, chart.panel.x).map((v) => ((chart.sx(v) - x) * wide) / w), wide);
      const down = cellsAt(edgesOf(m.y, chart.panel.y).map((v) => ((chart.sy(v) - y) * high) / h), high);
      const packed = (colour) => (([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0)(rgbOf(colour));
      let shade;
      let above = () => false; // (of several cells in one pixel: whether the second is to be seen)
      if (m.values) {
        const { map, domain: [low, top] } = chart.panel.scale;
        const steps = Uint32Array.from({ length: 256 }, (_, k) => packed(MAPS[map](k / 255, chart.theme.dark)));
        const middle = (low + top) / 2;
        shade = (i) => (Number.isFinite(m.values[i]) ? steps[top > low ? Math.min(255, Math.max(0, Math.round((255 * (m.values[i] - low)) / (top - low)))) : 0] : 0);
        above = map === "diverging" ? (i, j) => !Number.isFinite(m.values[i]) || Math.abs(m.values[j] - middle) > Math.abs(m.values[i] - middle) : (i, j) => !Number.isFinite(m.values[i]) || m.values[j] > m.values[i];
      } else {
        const known = Object.fromEntries(Object.entries(chart.colours).map(([name, colour]) => [name, packed(colour)]));
        shade = m.codes ? (i) => known[m.kinds[m.codes[i]].colour] ?? 0 : (i) => known[m.colour[i]];
        if (m.codes) above = (i, j) => m.codes[j] > m.codes[i];
      }
      const canvas = newCanvas(wide, high);
      const own = canvas.getContext("2d");
      const image = own.createImageData(wide, high);
      const pixels = new Uint32Array(image.data.buffer);
      const n = m.x.length;
      // (The highest code would hide the others: a map of folds would be all test samples.)
      const mixed = (j, i) => {
        let [r, g, b, count] = [0, 0, 0, 0];
        for (let row = down.first[j]; row <= down.last[j]; row++) {
          for (let k = across.first[i]; k <= across.last[i]; k++) {
            const own = shade(row * n + k);
            if (own) (r += own & 255), (g += (own >>> 8) & 255), (b += (own >>> 16) & 255), count++; // (not of an open one)
          }
        }
        return count && ((255 << 24) | (Math.round(b / count) << 16) | (Math.round(g / count) << 8) | Math.round(r / count)) >>> 0;
      };
      for (let j = 0; j < high; j++) {
        if (down.first[j] < 0) continue;
        if (j && down.first[j] === down.first[j - 1] && down.last[j] === down.last[j - 1]) {
          pixels.copyWithin(j * wide, (j - 1) * wide, j * wide);
          continue;
        }
        for (let i = 0; i < wide; i++) {
          if (across.first[i] < 0) continue;
          if (m.mixed && (across.last[i] > across.first[i] || down.last[j] > down.first[j])) {
            pixels[j * wide + i] = mixed(j, i);
            continue;
          }
          let best = down.first[j] * n + across.first[i];
          for (let row = down.first[j]; row <= down.last[j]; row++) for (let k = across.first[i]; k <= across.last[i]; k++) if (above(best, row * n + k)) best = row * n + k;
          pixels[j * wide + i] = shade(best);
        }
      }
      own.putImageData(image, 0, 0);
      c.imageSmoothingEnabled = false;
      c.drawImage(canvas, x, y, w, h);
      canvas.width = canvas.height = 0; // (Safari counts every bitmap of a page)
      if (m.text) writeCells(c, chart, m);
      for (const i of m.framed ?? []) MARKS.cells.show(c, chart, { mark: m, i });
    },
    /** The cell that a place is in. */
    find(chart, m, px, py) {
      const { x, y, w, h } = chart.plot;
      if (px < x || px > x + w || py < y || py > y + h) return null;
      const at = (edges, place, to) => edges.findIndex((v, k) => k < edges.length - 1 && (to(v) - place) * (to(edges[k + 1]) - place) <= 0);
      const [column, row] = [at(edgesOf(m.x, chart.panel.x), px, (v) => chart.sx(v)), at(edgesOf(m.y, chart.panel.y), py, (v) => chart.sy(v))];
      const i = row * m.x.length + column;
      return column < 0 || row < 0 || (m.values && !m.text && !Number.isFinite(m.values[i])) ? null : { near: 0, i, x: m.x[column], y: m.y[row] };
    },
    show(c, chart, { mark: m, i }) {
      const { x, y, w, h } = boxOf(chart, m, i);
      const wide = Math.max(6, w); // (a column of a spectrum is thinner than its frame)
      within(c, chart.plot, () => {
        for (const [colour, line] of [[chart.theme.surface, 5], [chart.colours.ink, 2]]) {
          Object.assign(c, { strokeStyle: colour, lineWidth: line });
          c.strokeRect(x - (wide - w) / 2, y + 1, wide, h - 2);
        }
      });
    },
    tip: (hit, chart, told) => (told ? [] : [...placed(hit, chart), ...(hit.mark.values ? [[chart.panel.scale.label.trim() || "Value", words(hit.mark.values[hit.i])]] : []), ...(hit.mark.codes ? [[hit.mark.what ?? "This is", hit.mark.kinds[hit.mark.codes[hit.i]].label, false]] : [])]),
  },
  span: {
    size: () => 0,
    fault: (m) => lists(m, ["from", "to"], m.from?.length) ?? finite(m.from, "from") ?? finite(m.to, "to"),
    draw(c, chart, m) {
      const { y, h } = chart.plot;
      c.fillStyle = chart.colours[m.colour ?? "muted"];
      c.globalAlpha = 0.16;
      Array.from(m.from).forEach((from, i) => {
        const [a, b] = [chart.sx(from), chart.sx(m.to[i])];
        const wide = Math.max(3, Math.abs(b - a)); // (one variable of many is to be seen too)
        // (From one whole pixel to another: a pixel shaded in part is a blurred edge, and one of hardly any shade none.)
        const whole = (v) => Math.round(v * chart.scale) / chart.scale;
        const left = whole((a + b - wide) / 2);
        c.fillRect(left, y, wide > 3 ? whole((a + b + wide) / 2) - left : whole(wide), h); // (so that two that touch have one edge)
      });
    },
  },
  band: {
    size: (m) => 2 * m.x.length,
    fault: (m) => lists(m, ["x", "low", "high"], m.x?.length) ?? finite(m.x, "x"),
    draw(c, chart, m) {
      const there = (j) => j < m.x.length && Number.isFinite(m.low[j]) && Number.isFinite(m.high[j]);
      const { sx, sy } = placesOf(chart);
      c.fillStyle = chart.colours[m.colour ?? 1];
      c.globalAlpha = 0.18;
      for (let j = 0; j < m.x.length; j++) {
        if (!there(j)) continue;
        const from = j;
        c.beginPath();
        for (; there(j); j++) c.lineTo(sx(m.x[j]), sy(m.high[j]));
        for (let k = j - 1; k >= from; k--) c.lineTo(sx(m.x[k]), sy(m.low[k]));
        c.fill();
      }
    },
  },
  bars: {
    size: (m) => m.to.length,
    fault: (m, panel, figure) =>
      lists(m, ["at", "to"], m.at?.length) ?? finite(m.at, "at") ?? lists(m, ["from", "thick"].filter((name) => isList(m[name])), m.at.length) ?? ([undefined, "v", "h"].includes(m.direction) ? null : 'has a direction that is neither "v" nor "h"') ?? eachFault(m, m.at.length, panel, figure),
    draw(c, chart, m) {
      for (let i = 0; i < m.to.length; i++) {
        const box = barOf(chart, m, i);
        if (!box) continue;
        c.fillStyle = colourOf(chart, m, i);
        c.fillRect(box.x, box.y, box.w, box.h);
      }
    },
    /** The bar in whose lane a place is, however short it is. */
    find(chart, m, px, py, reach) {
      let best = null;
      for (let i = 0; i < m.to.length; i++) {
        const box = barOf(chart, m, i);
        if (!box) continue;
        const near = m.direction === "h" ? Math.max(0, box.y - py, py - box.y - box.h) : Math.max(0, box.x - px, px - box.x - box.w);
        if (near <= reach && (!best || near < best.near)) best = { near, i, ...(m.direction === "h" ? { x: m.to[i], y: m.at[i] } : { x: m.at[i], y: m.to[i] }) };
      }
      return best;
    },
    show(c, chart, { mark: m, i }) {
      const { x, y, w, h } = barOf(chart, m, i);
      c.strokeStyle = chart.colours.ink;
      c.lineWidth = 2;
      within(c, chart.plot, () => c.strokeRect(x, y, w, h));
    },
    tip: placed,
  },
  rule: {
    size: () => 1,
    fault: (m) => ((m.slope === undefined ? ["x", "y"].includes(m.axis) && Number.isFinite(m.at) : Number.isFinite(m.slope) && Number.isFinite(m.intercept)) ? (m.room === undefined || m.room > 0 ? null : "has a room that is no length") : "needs an axis (x or y) and a number at, or a slope and an intercept"),
    draw(c, chart, m) {
      const { x, y, w, h } = chart.plot;
      if (m.room && Math.abs(m.axis === "x" ? chart.sx(m.at + m.room) - chart.sx(m.at) : chart.sy(m.at + m.room) - chart.sy(m.at)) < 8) return;
      c.strokeStyle = chart.colours[m.colour ?? (m.slope === undefined ? "zero" : "reference")];
      c.lineWidth = m.dash ? 1.5 : 1;
      c.beginPath();
      if (m.slope !== undefined) for (const end of chart.x) c.lineTo(chart.sx(end), chart.sy(m.intercept + m.slope * end));
      else if (m.axis === "x") for (const end of [y + h, y]) c.lineTo(chart.sx(m.at), end);
      else for (const end of [x, x + w]) c.lineTo(end, chart.sy(m.at));
      if (m.dash && chart.panel.marks.some(({ mark }) => mark === "bars")) {
        // (On a bar the grey of a limit is hard to see: there it has the ground of the page on both sides.)
        c.save();
        Object.assign(c, { strokeStyle: chart.theme.surface, lineWidth: 5 });
        c.stroke();
        c.restore();
      }
      if (m.dash) c.setLineDash(DASH);
      c.stroke();
    },
  },
  errors: {
    size: (m) => 2 * m.x.length,
    fault: (m, panel, figure) => lists(m, ["x", "y", "low", "high"], m.x?.length) ?? ([undefined, "x", "y"].includes(m.axis) ? null : "has an axis that is neither x nor y") ?? eachFault(m, m.x.length, panel, figure),
    /** The two ends of one, or null. */
    ends: (chart, m, i) => {
      const ends = m.axis === "x" ? [m.low[i], m.high[i]].map((v) => [chart.sx(v), chart.sy(m.y[i])]) : [m.low[i], m.high[i]].map((v) => [chart.sx(m.x[i]), chart.sy(v)]);
      return ends.flat().every(Number.isFinite) ? ends : null;
    },
    draw(c, chart, m) {
      c.lineWidth = 1.5;
      for (let i = 0; i < m.x.length; i++) {
        const ends = MARKS.errors.ends(chart, m, i);
        if (!ends) continue;
        c.strokeStyle = colourOf(chart, m, i);
        c.beginPath();
        for (const [x, y] of ends) c.lineTo(x, y);
        c.stroke();
      }
    },
    find(chart, m, px, py, reach) {
      let best = null;
      for (let i = 0; i < m.x.length; i++) {
        const ends = MARKS.errors.ends(chart, m, i);
        const near = ends ? distanceTo(...ends, px, py) : Infinity;
        if (near <= reach && (!best || near < best.near)) best = { near, i, x: m.x[i], y: m.y[i] };
      }
      return best;
    },
    show(c, chart, { mark: m, i }) {
      c.strokeStyle = chart.colours.ink;
      c.lineWidth = 3;
      within(c, chart.plot, () => {
        c.beginPath();
        for (const [x, y] of MARKS.errors.ends(chart, m, i)) c.lineTo(x, y);
        c.stroke();
      });
    },
    tip: placed,
  },
  lines: {
    size: (m) => m.y.length,
    fault(m, panel, figure) {
      if (!Number.isInteger(m.count) || m.count < 1) return "says no number of lines (count)";
      return lists(m, ["x"], m.x?.length) ?? finite(m.x, "x") ?? lists(m, ["y"], m.count * m.x.length) ?? eachFault(m, m.count, panel, figure);
    },
    draw(c, chart, m) {
      const all = linesIn(chart.panel);
      if (m.dash) c.setLineDash(DASH);
      c.lineJoin = c.lineCap = "round";
      c.lineWidth = m.strong ? 3.5 : m.dash ? 1.5 : m.thin || (all > FEW[0] && m.count > 1) ? 1.25 : 2;
      c.globalAlpha = all > FEW[1] && m.count > 1 && !m.thin && !m.strong ? 0.6 : 1;
      const apart = m.over || chart.panel.marks.some(({ mark }) => mark === "cells");
      for (const i of turns(m)) {
        if (apart) {
          c.save();
          Object.assign(c, { strokeStyle: chart.theme.surface, lineWidth: c.lineWidth + 2, globalAlpha: 0.75 });
          c.setLineDash([]);
          trace(c, chart, m.x, m.y, i * m.x.length);
          c.restore();
        }
        c.strokeStyle = colourOf(chart, m, i);
        trace(c, chart, m.x, m.y, i * m.x.length);
      }
    },
    /** The line nearest to a place, and its value nearest to that place along the axis. */
    find(chart, m, px, py, reach) {
      const n = m.x.length;
      let [first, last] = [n, -1];
      const { sx, sy } = placesOf(chart);
      const xs = Float64Array.from(m.x, sx);
      // The pieces of a line that come within reach, and one more on each side.
      for (let j = 0; j < n; j++) if (Math.abs(xs[j] - px) <= reach || (j > 0 && (xs[j - 1] - px) * (xs[j] - px) <= 0)) [first, last] = [Math.min(first, Math.max(0, j - 1)), Math.min(n - 1, j + 1)];
      let best = null;
      for (let i = 0; i < m.count; i++) {
        let [near, at] = [Infinity, -1];
        for (let j = first; j <= last; j++) {
          const y = sy(m.y[i * n + j]);
          if (!Number.isFinite(y)) continue;
          if (at < 0 || Math.abs(xs[j] - px) < Math.abs(xs[at] - px)) at = j;
          const before = j > first ? sy(m.y[i * n + j - 1]) : NaN;
          near = Math.min(near, distanceTo(Number.isFinite(before) ? [xs[j - 1], before] : [xs[j], y], [xs[j], y], px, py));
        }
        if (near <= reach && (!best || near < best.near)) best = { near, i, j: at, x: m.x[at], y: m.y[i * n + at] };
      }
      return best;
    },
    show(c, chart, { mark: m, i, x, y }) {
      c.lineJoin = c.lineCap = "round";
      c.lineWidth = 2.5;
      c.strokeStyle = chart.colours.ink;
      within(c, chart.plot, () => trace(c, chart, m.x, m.y, i * m.x.length));
      marker(c, "circle", chart.sx(x), chart.sy(y), 5, chart.colours.ink, chart.theme.surface);
    },
    // (Its row of the table is one of a whole spectrum: where along it the finger was, only the mark knows.)
    tip: (hit, chart) => placed(hit, chart, false),
  },
  boxes: {
    size: (m) => 4 * m.x0.length,
    fault: (m, panel, figure) =>
      lists(m, ["x0", "x1", "y0", "y1", "text"], m.x0?.length) ?? ["x0", "x1", "y0", "y1"].map((name) => finite(m[name], name)).find(Boolean) ?? (m.text.every((lines) => Array.isArray(lines) && lines.every((line) => typeof line === "string")) ? null : "has a text that is no list of lines") ?? eachFault(m, m.x0.length, panel, figure, ...(m.strong ? ["strong"] : [])),
    draw(c, chart, m) {
      const { theme, colours } = chart;
      const boxes = m.text.map((_, i) => roomOf(chart, m, i));
      const { size, texts } = textsIn(c, m, boxes.map(({ w }) => w), theme.font);
      for (const [i, box] of boxes.entries()) {
        const colour = colourOf(chart, m, i);
        const full = m.values && Number.isFinite(m.values[i]);
        if (!m.open) {
          around(c, box);
          c.fillStyle = theme.surface; // (what runs behind a box ends at it)
          c.fill();
          c.fillStyle = colour;
          c.globalAlpha = full ? 1 : 0.14;
          c.fill();
          c.globalAlpha = 1;
          Object.assign(c, { strokeStyle: m.strong?.[i] ? colours.ink : colour, lineWidth: m.strong?.[i] ? 2.5 : 1.25 });
          c.stroke();
        }
        // The lines that fit, the first of them in bold.
        const most = Math.max(1, Math.floor((box.h - 4) / LINE_BOX));
        const lines = texts[i];
        if (lines.length > most) {
          const last = lines[most - 1];
          c.font = `${last.bold ? "600 " : ""}${size}px ${theme.font}`;
          last.text = shorten(c, `${last.text} …`, box.w - BESIDE);
        }
        const some = lines.slice(0, most);
        Object.assign(c, { textAlign: m.beside ? "left" : "center", textBaseline: "middle" });
        some.forEach(({ text, bold }, k) => {
          c.font = `${bold ? "600 " : ""}${size}px ${theme.font}`;
          c.fillStyle = full ? readOn(colour) : bold ? theme.ink : theme.ink2;
          c.fillText(text, m.beside ? box.x + 5 : box.x + box.w / 2, box.y + box.h / 2 + (k - (some.length - 1) / 2) * LINE_BOX);
        });
      }
    },
    /** The box that a place is in, or that is nearest within reach. */
    find(chart, m, px, py, reach) {
      let best = null;
      for (let i = 0; i < m.x0.length; i++) {
        const { x, y, w, h } = roomOf(chart, m, i);
        const near = Math.hypot(Math.max(x - px, 0, px - x - w), Math.max(y - py, 0, py - y - h));
        if (near <= Math.min(8, reach) && (!best || near < best.near)) best = { near, i, x: Math.max(m.x0[i], m.x1[i]), y: Math.max(m.y0[i], m.y1[i]) };
      }
      return best;
    },
    show(c, chart, { mark: m, i }) {
      around(c, roomOf(chart, m, i));
      Object.assign(c, { strokeStyle: chart.colours.ink, lineWidth: 3 });
      c.stroke();
    },
    tip: (hit, chart, told) => (told || !hit.mark.values ? [] : [[chart.panel.scale.label.trim() || "Value", words(hit.mark.values[hit.i])]]),
  },
  arrows: {
    size: (m) => 2 * m.x.length,
    fault: (m, panel, figure) => lists(m, ["x", "y", ...["x0", "y0"].filter((name) => isList(m[name]))], m.x?.length) ?? eachFault(m, m.x.length, panel, figure),
    /** Its two ends on the panel, or null. */
    ends: (chart, m, i) => {
      const ends = [[chart.sx(one(m.x0 ?? 0, i)), chart.sy(one(m.y0 ?? 0, i))], [chart.sx(m.x[i]), chart.sy(m.y[i])]];
      return ends.flat().every(Number.isFinite) ? ends : null;
    },
    /** One arrow in the colour that is set, its head no longer than half of it. */
    trace(c, [[x0, y0], [x1, y1]]) {
      const head = Math.min(8, Math.hypot(x1 - x0, y1 - y0) / 2);
      const way = Math.atan2(y1 - y0, x1 - x0);
      const side = (turn) => [x1 - head * Math.cos(way + turn), y1 - head * Math.sin(way + turn)];
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1 - 0.7 * head * Math.cos(way), y1 - 0.7 * head * Math.sin(way));
      c.stroke();
      c.beginPath();
      polygon(c, [[x1, y1], side(0.4), side(-0.4)]);
      c.fill();
    },
    draw(c, chart, m) {
      c.lineWidth = 1.25;
      for (let i = 0; i < m.x.length; i++) {
        const ends = MARKS.arrows.ends(chart, m, i);
        c.strokeStyle = c.fillStyle = colourOf(chart, m, i);
        if (ends) MARKS.arrows.trace(c, ends);
      }
    },
    /** The nearest one; of several that begin together, near their beginning, the one that points there. */
    find(chart, m, px, py, reach) {
      let best = null;
      for (let i = 0; i < m.x.length; i++) {
        const ends = MARKS.arrows.ends(chart, m, i);
        const near = ends ? distanceTo(...ends, px, py) : Infinity;
        if (near <= reach && (!best || near < best.near)) best = { near, i, x: m.x[i], y: m.y[i] };
      }
      return best;
    },
    show(c, chart, { mark: m, i }) {
      c.strokeStyle = c.fillStyle = chart.colours.ink;
      c.lineWidth = 2.5;
      within(c, chart.plot, () => MARKS.arrows.trace(c, MARKS.arrows.ends(chart, m, i)));
    },
    tip: placed,
  },
  points: {
    size: (m) => 2 * m.x.length,
    fault: (m, panel, figure) => lists(m, ["x", "y"], m.x?.length) ?? eachFault(m, m.x.length, panel, figure, ...(Array.isArray(m.shape) ? ["shape"] : []), "area") ?? (m.area && !m.area.every((v) => v >= 1 && v <= 9) ? "has an area that is not from 1 to 9" : null) ?? ([m.shape ?? "circle"].flat().every((shape) => Object.hasOwn(SHAPES, shape)) ? null : `has a shape that is none (${Object.keys(SHAPES).join(", ")})`),
    draw(c, chart, m) {
      const n = m.x.length;
      const { sx, sy } = placesOf(chart);
      if (m.ring) {
        // On a map, and on a line, it has the ground of the page on both sides.
        for (const [colour, line] of [[chart.theme.surface, 5], [chart.colours.ink, 2]]) {
          Object.assign(c, { strokeStyle: colour, lineWidth: line });
          for (let i = 0; i < n; i++) if (Number.isFinite(sx(m.x[i])) && Number.isFinite(sy(m.y[i]))) shapeAt(c, "circle", sx(m.x[i]), sy(m.y[i]), RING), c.stroke();
        }
        return;
      }
      const [r, many] = [radiusOf(m), m.thin || n > 2000];
      c.globalAlpha = many ? 0.6 : 1;
      c.lineWidth = 1.5;
      c.strokeStyle = chart.theme.surface;
      const [xs, ys] = [Float64Array.from(m.x, sx), Float64Array.from(m.y, sy)];
      const crowded = many || m.hollow ? null : crowdOf(xs, ys, r);
      for (const i of turns({ ...m, count: n })) {
        const [x, y] = [xs[i], ys[i]];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        shapeAt(c, one(m.shape ?? "circle", i), x, y, r * widerBy(m, i));
        if (m.hollow) {
          c.strokeStyle = colourOf(chart, m, i);
          c.stroke();
          continue;
        }
        c.fillStyle = colourOf(chart, m, i);
        c.fill();
        if (!many && !crowded[i]) c.stroke();
      }
    },
    find(chart, m, px, py, reach) {
      const { sx, sy } = placesOf(chart);
      let best = null;
      for (let i = 0; i < m.x.length; i++) {
        const near = Math.hypot(sx(m.x[i]) - px, sy(m.y[i]) - py);
        if (near <= reach && (!best || near < best.near)) best = { near, i, x: m.x[i], y: m.y[i] };
      }
      return best;
    },
    show(c, chart, { mark: m, i, x, y }) {
      shapeAt(c, one(m.shape ?? "circle", i), chart.sx(x), chart.sy(y), radiusOf(m) * widerBy(m, i) + 2.5);
      c.lineWidth = 2;
      c.strokeStyle = chart.colours.ink;
      c.stroke();
    },
    tip: placed,
  },
};
/** Where a mark stands, for its tip: nothing when its row of the table has said it (`told`). */
function placed({ x, y }, { panel }, told) {
  const at = ({ categories, names }, value) => categories?.[value - 1] ?? names?.[value - 1] ?? words(value);
  return told ? [] : [[panel.x.label, at(panel.x, x)], [panel.y.label, at(panel.y, y)]];
}
const ORDER = Object.keys(MARKS);
/** What an entry of the legend may look like. */
const KEYS = ["line", "dash", "area", "band", "ring", "frame", ...Object.keys(SHAPES)];

// ------------------------------------------------------------------- form

const rowsOf = (table) => table.columns[0]?.values.length ?? 0;
const isText = (value) => value === undefined || typeof value === "string";
const isDomain = (domain) => Array.isArray(domain) && domain.length === 2 && domain.every(Number.isFinite);

/** What a mark cannot be where an axis is logarithmic: what begins at 0 has no place there, a cell only half-way to the next one, and a line by its slope is straight only through both ends of two such axes. */
function logFault({ mark, slope, intercept, ...m }, { x, y }) {
  if (!x.scale && !y.scale) return null;
  if (["bars", "span"].includes(mark)) return "does not go with a logarithmic axis";
  if (mark === "cells" && [[x, m.x], [y, m.y]].some(([{ scale }, places]) => scale && isList(places) && (places.length < 2 || !Array.prototype.every.call(places, (v) => v > 0)))) return "has one place alone on a logarithmic axis, or one that is not above zero";
  return slope !== undefined && !(x.scale && y.scale && slope > 0 && intercept === 0) ? "has a slope, which with a logarithmic axis needs two of them and an intercept of 0" : null;
}

/** What is wrong with a figure, in one sentence, or null. */
export function faultOf(figure) {
  if (figure === null || typeof figure !== "object") return "this is no figure";
  if (figure.figure !== FORM) return `this page draws figures of form ${FORM}, not ${figure.figure}`;
  const { panels, legend = [], card = [], tables = [] } = figure;
  if (typeof figure.kind !== "string" || !/^[A-Za-z][\w-]*$/.test(figure.kind)) return "a figure needs its kind, one word";
  for (const name of ["title", "subtitle", "note"]) if (!isText(figure[name])) return `the ${name} of a figure is text`;
  if (typeof figure.says !== "string" || !figure.says) return "a figure says in one sentence what it shows (says)";
  if (!Array.isArray(panels) || !panels.length || panels.length > LIMITS.panels) return `a figure has 1 to ${LIMITS.panels} panels`;
  if (!Array.isArray(card) || card.length > LIMITS.card || !card.every((line) => typeof line === "string")) return `the card of a figure has at most ${LIMITS.card} lines of text`;
  if (!Array.isArray(tables)) return "tables is a list";
  if (![undefined, true, false].includes(figure.aligned)) return "aligned is true, or left out";
  for (const { name, columns, matrix } of tables) {
    if (typeof name !== "string" || !Array.isArray(columns) || !columns.length) return "a table has a name and columns";
    const rows = rowsOf({ columns });
    for (const column of columns) if (typeof column.name !== "string" || column.values?.length !== rows) return `the columns of the table ${name} have different lengths, or no name`;
    if (matrix && matrix.values?.length !== rows * matrix.columns?.length) return `the wide part of the table ${name} does not have its ${rows} rows`;
  }
  let size = 0;
  for (const [k, panel] of panels.entries()) {
    const where = `panel ${k + 1}`;
    for (const axis of ["x", "y"]) {
      if (typeof panel[axis]?.label !== "string") return `the ${axis} axis of ${where} has no label`;
      const { categories, names, ticks, scale } = panel[axis];
      if (![undefined, "log"].includes(scale)) return `the scale of the ${axis} axis of ${where} is "log" or left out`;
      if (names !== undefined && !Array.isArray(names)) return `the names of the ${axis} axis of ${where} are a list`;
      if (ticks !== undefined && !(Array.isArray(ticks) && ticks.every((tick) => Number.isFinite(tick?.at) && typeof tick.text === "string"))) return `the ticks of the ${axis} axis of ${where} are a list of { at, text }`;
      if (categories !== undefined && !(Array.isArray(categories) && categories.length && categories.every((name) => typeof name === "string"))) return `the categories of the ${axis} axis of ${where} are a list of names`;
      if (!isDomain(panel[axis].domain) || panel[axis].domain[0] === panel[axis].domain[1]) return `the ${axis} axis of ${where} needs a domain of two different numbers`;
      if (panel[axis].at !== undefined && !(Array.isArray(panel[axis].at) && panel[axis].at.length && panel[axis].at.every(Number.isFinite))) return `at of the ${axis} axis of ${where} is a list of numbers`;
      if (scale && (categories || !panel[axis].domain.every((end) => end > 0))) return `the ${axis} axis of ${where} has a log scale, which needs a domain above zero and no categories`;
    }
    if (!isText(panel.title)) return `the title of ${where} is text`;
    if (panel.height !== undefined && !(panel.height >= 120 && panel.height <= 1200)) return `the height of ${where} is a number of px from 120 to 1200`;
    if (![undefined, "equal"].includes(panel.aspect)) return `the aspect of ${where} is "equal" or left out`;
    if (panel.scale && (!Object.hasOwn(MAPS, panel.scale.map) || !isDomain(panel.scale.domain) || typeof panel.scale.label !== "string")) return `the scale of ${where} needs a map ("sequential" or "diverging"), a domain and a label`;
    if (!Array.isArray(panel.marks) || !panel.marks.length) return `${where} has no marks`;
    for (const mark of panel.marks) {
      if (!Object.hasOwn(MARKS, mark?.mark)) return `there is no mark "${mark?.mark}" (${ORDER.join(", ")})`;
      const wrong = logFault(mark, panel) ?? MARKS[mark.mark].fault(mark, panel, figure) ?? ([mark.colour ?? 1].flat().every(isColour) ? null : `has a colour that is none (1 to 7, ${Object.keys(ROLES).join(", ")})`);
      if (wrong) return `a mark "${mark.mark}" of ${where} ${wrong}`;
      size += MARKS[mark.mark].size(mark);
    }
  }
  if (!Array.isArray(legend) || !legend.every((entry) => typeof entry?.label === "string" && isColour(entry.colour) && KEYS.includes(entry.shape))) return `each entry of the legend has a label, a colour and a shape (${KEYS.join(", ")})`;
  if (legend.some(({ hollow, shape }) => hollow && !["circle", "square", "diamond"].includes(shape))) return "a hollow entry of the legend is a circle, a square or a diamond";
  return size > LIMITS.values ? `${size} values are too many to draw (at most ${LIMITS.values})` : null;
}

// ----------------------------------------------------------------- a panel

function shorten(c, text, room) {
  if (c.measureText(text).width <= room) return text;
  const all = [...text];
  let keep = all.length;
  while (keep > 1 && c.measureText(`${all.slice(0, keep).join("")}…`).width > room) keep--;
  return `${all.slice(0, wholeTo(all, keep) || keep).join("")}…`;
}
/** The kind of a letter: a piece of a name begins with its word, or its number. */
const kindOf = (letter) => (/\p{L}/u.test(letter) ? "letter" : /\p{N}/u.test(letter) ? "number" : "other");
/** Whether a cut before this letter leaves half a number, which would be another one. */
const halves = (letters, at) => at > 0 && at < letters.length && kindOf(letters[at - 1]) === "number" && kindOf(letters[at]) === "number";
/** The nearest place before this one, or with `step` 1 behind it, that halves no number. */
function wholeTo(letters, at, step = -1) {
  while (halves(letters, at)) at += step;
  return at;
}

/** Names written in one panel, and the room for each in px. */
const LABELS = 80;
const NAME_ROOM = 160;
/** A name in the room there is, without its middle: the names of samples differ at their ends. */
function middle(c, text, room) {
  const all = [...text];
  const wide = c.measureText(text).width;
  if (wide <= room) return text;
  const without = (keep) => `${all.slice(0, Math.floor(0.4 * keep)).join("")}…${all.slice(all.length - Math.ceil(0.6 * keep)).join("")}`;
  let keep = Math.min(all.length - 1, Math.ceil((all.length * room) / wide) + 2);
  while (keep > 2 && c.measureText(without(keep)).width > room) keep--;
  const [head, tail] = [wholeTo(all, Math.floor(0.4 * keep)), wholeTo(all, all.length - Math.ceil(0.6 * keep), 1)];
  return head || tail < all.length ? `${all.slice(0, head).join("")}…${all.slice(tail).join("")}` : without(keep);
}
/** How many letters two names begin with alike. */
function alike(one, other) {
  let same = 0;
  while (same < one.length && one[same] === other[same]) same++;
  return same;
}
const tellApart = (short, names) => new Set(short).size === new Set(names).size;
/** Whether what is left of a name, "2026…week 3", is also of `other`; with `whole`, whether it is of this one without half a number of it at a cut. */
function isLeftOf(short, other, whole = false) {
  const parts = short.split("…");
  let at = 0;
  for (const [k, part] of parts.entries()) {
    const from = k === 0 ? (other.startsWith(part) ? 0 : -1) : k === parts.length - 1 ? (other.endsWith(part) && other.length - part.length >= at ? other.length - part.length : -1) : other.indexOf(part, at);
    if (from < 0) return false;
    if (whole && part && ((k > 0 && halves(other, from)) || (k < parts.length - 1 && halves(other, from + part.length)))) return false;
    at = from + part.length;
  }
  return true;
}
/** Whether every name that was cut still says which one it is: no number is halved, and what is left is of no other name. Of very many names only that no two are alike. */
function areTold(short, names) {
  if (!tellApart(short, names)) return false;
  if (new Set(names).size < 2) return true;
  const cut = names.flatMap((name, i) => (short[i] === name ? [] : [i]));
  if (!cut.every((i) => isLeftOf(short[i], names[i], true))) return false;
  const all = [...new Set(names)];
  return cut.length * all.length > 1e6 || cut.every((i) => !all.some((other) => other !== names[i] && isLeftOf(short[i], other)));
}
/** Names of as many words without the words that all of them have in the same place: "…Alpha…2025". Others as they are. */
function ownWords(names) {
  const words = names.map((name) => name.split(/\s+/));
  const shared = words[0].map((word, k) => words.every((own) => own.length === words[0].length && own[k] === word));
  return names.map((name, i) => (shared.includes(true) ? words[i].map((word, k) => (shared[k] ? "…" : word)).join(" ").replace(/[,;:]?(?: ?… ?)+/g, "…") : name));
}
/**
 * Names of which only the pieces are left that tell them apart: "…tereph…recycl…A…". A piece begins at each place
 * where another name goes on differently, or with the word there, and is as long as the room allows. The shortest
 * pieces always differ: two names are the same up to the place where they part, and each has its own letter there.
 */
function tellingPieces(c, names, rooms) {
  const letters = new Map(names.map((name) => [name, [...name]]));
  const next = new Map(); // what follows each beginning, "" where a name ends there
  for (const name of letters.values()) for (let k = 0, begun = ""; k <= name.length; begun += name[k++]) (next.get(begun) ?? next.set(begun, new Set()).get(begun)).add(name[k] ?? "");
  const pieces = (name, long, whole) => {
    const kept = new Array(name.length).fill(false);
    for (let k = 0, begun = ""; k < name.length; begun += name[k++]) {
      if (next.get(begun).size < 2) continue;
      let [from, to] = [k, k];
      while (whole && from > 0 && kindOf(name[k]) !== "other" && kindOf(name[from - 1]) === kindOf(name[k])) from--;
      while (to < name.length - 1 && !name[to].trim()) to++; // (a space alone is not seen)
      let end = to + long;
      while (whole && end < name.length && kindOf(name[end - 1]) === "number" && kindOf(name[end]) === "number") end++; // (half a number would be another one)
      kept.fill(true, from, end);
    }
    return name.map((letter, k) => (kept[k] || (kept[k - 1] && kept[k + 1]) ? letter : k && !kept[k - 1] ? "" : "…")).join("");
  };
  const least = (name) => pieces(letters.get(name), 1, false);
  const most = names.map((name, i) => {
    const room = one(rooms, i);
    if (c.measureText(name).width <= room) return name;
    for (const whole of [true, false]) {
      for (let long = Math.min(24, letters.get(name).length); long > (whole ? 2 : 0); long--) {
        const text = pieces(letters.get(name), long, whole).replace(/\s*…\s*/g, "…");
        if (c.measureText(text).width <= room) return text;
      }
    }
    return least(name);
  });
  return tellApart(most, names) ? most : names.map((name, i) => (c.measureText(name).width <= one(rooms, i) ? name : least(name)));
}
/** The names as they are written, each in its room (one for all, or a list), and never two alike: without their middle; or without what all the long ones begin with; or without the words that all of them have, the first of these where each still says which one it is (areTold()) and no word that tells them apart is cut. Else only what tells them apart is left; of names without a word in common, the first that says which one it is. */
function shortNames(c, names, rooms = NAME_ROOM) {
  const cut = (list) => list.map((name, i) => middle(c, name, one(rooms, i)));
  const plain = cut(names);
  if (plain.every((text, i) => text === names[i])) return plain;
  const own = ownWords(names);
  const isAlike = own.some((text, i) => text !== names[i]);
  const letters = names.map((name) => [...name]);
  const long = letters.filter((_, i) => plain[i] !== names[i]);
  const same = long.reduce((least, name) => Math.min(least, alike(name, long[0])), Infinity);
  const short = same >= 8 ? names.map((name, i) => (plain[i] === name ? name : middle(c, `…${letters[i].slice(same - 4).join("")}`, one(rooms, i)))) : plain;
  const told = [plain, short, cut(own)].filter((list) => areTold(list, names));
  const holds = (text, i) => own[i].split("…").every((word) => text.includes(word.trim()));
  return told.find((list) => list.every(holds)) ?? (isAlike ? null : told[0]) ?? (new Set(names).size > 1 ? tellingPieces(c, names, rooms) : plain);
}
/** Names along an axis, in the room that each has: without their ends as long as each still says which one it is, else as shortNames() does. */
function inRoom(c, names, rooms) {
  const cut = names.map((name, i) => shorten(c, name, one(rooms, i)));
  return areTold(cut, names) ? cut : shortNames(c, names, rooms);
}
const isNumber = (text) => text.trim() !== "" && Number.isFinite(Number(text.replace("−", "-")));
/** How wide a name that is given for a place of an axis may be where its neighbours are too near for all of them; those that then have no room are left out. */
const TICK_ROOM = 90;
/** From this room on a name has that to its neighbours, and is cut to it. */
const NEAR = 52;

/** Whether the straight piece between two places runs through a box. */
function crosses([[x0, y0], [x1, y1]], { left, right, top, bottom }) {
  let [from, to] = [0, 1];
  for (const [start, way, low, high] of [[x0, x1 - x0, left, right], [y0, y1 - y0, top, bottom]]) {
    if (!way) {
      if (start < low || start > high) return false;
      continue;
    }
    const [a, b] = [(low - start) / way, (high - start) / way].sort((u, v) => u - v);
    [from, to] = [Math.max(from, a), Math.min(to, b)];
  }
  return from <= to;
}

/** Where a name so wide may stand, as [left, middle], the best place first: beside a point, over a bar, beyond the head of an arrow, or at the ends of a line to the right, above, to the left and below. */
function placesFor(m, i, wide, { sx, sy, plot }) {
  const { mark, x, y, x0 = 0, y0 = 0 } = m;
  if (mark === "bars") {
    const [px, py] = [sx(m.at[i]), sy(m.to[i]) - 9];
    return [px - wide / 2, px - 4, px + 4 - wide].map((left) => [left, py]);
  }
  if (mark === "points" || mark === "arrows") {
    const [px, py] = [sx(x[i]), sy(y[i])];
    if (mark === "points") {
      const more = 4.5 * (widerBy(m, i) - 1);
      return [[px + 9 + more, py], [px - 9 - more - wide, py], [px - wide / 2, py - 14 - more], [px - wide / 2, py + 14 + more]];
    }
    const [ax, ay] = [px - sx(one(x0, i)), py - sy(one(y0, i))];
    const [across, down] = [ax, ay].map((part) => part / (Math.hypot(ax, ay) || 1));
    // (As far out along the arrow as its own half width or height asks for.)
    const beyond = 4 + Math.min(wide / 2 / Math.abs(across), 7 / Math.abs(down));
    // Over the head where the end of the panel is too near; where that place is taken, to the side of the end, above it or below it.
    const left = px + beyond * across - wide / 2;
    const inside = Math.min(plot.x + plot.w - wide, Math.max(plot.x, left));
    return [[inside, py + beyond * down - (inside === left ? 0 : 14)], [across < 0 ? px - 4 - wide : px + 4, py + beyond * down], [inside, py - 15], [inside, py + 15]];
  }
  const n = x.length;
  const of = (j) => [sx(x[j]), sy(y[i * n + j])];
  const there = Array.from({ length: n }, (_, j) => j).filter((j) => of(j).every(Number.isFinite));
  if (!there.length) return [];
  const outermost = (share) => of(there.reduce((best, j) => (share(of(j)) > share(of(best)) ? j : best)));
  const [right, above, left, below] = [([a]) => a, ([, b]) => -b, ([a]) => -a, ([, b]) => b].map(outermost);
  return [[right[0] + 8, right[1]], [above[0] - wide / 2, above[1] - 11], [left[0] - 8 - wide, left[1]], [below[0] - wide / 2, below[1] + 11]];
}

/** Whether names stand upright: side by side they have no room for what tells them apart, or lose much of themselves that they keep upright. `places`: of names that are given for places of an axis, those in px; these stand also where one would be left out for its neighbour, or cut. */
function stand(c, names, lane, places = null) {
  const wide = (name) => c.measureText(name).width;
  if (places) {
    const apart = (k) => Math.min(Math.abs((places[k - 1] ?? -Infinity) - places[k]), Math.abs((places[k + 1] ?? Infinity) - places[k])) - 8;
    const room = (k) => Math.min(wide(names[k]), apart(k) >= NEAR ? apart(k) : TICK_ROOM);
    if (names.some((_, k) => k && Math.abs(places[k] - places[k - 1]) >= LINE && (room(k) + room(k - 1)) / 2 + 4 > Math.abs(places[k] - places[k - 1]))) return true;
  }
  const lying = shortNames(c, names, lane);
  if (lying.some((name) => wide(name) > lane)) return true;
  return names.some((name) => wide(name) > (places ? 1 : 1.6) * lane) && inRoom(c, names, NAME_ROOM).join("").length > lying.join("").length;
}
/** The height of a panel, in px; `wide`: what it is of one that is so wide. With more of it where long names under it stand upright (`upright`, or as far as `wide` says), so that these take nothing from the drawing. */
const heightOf = (panel, wide = Infinity, upright = standsIn(panel, wide)) => (panel.aspect ? Math.max(LOWEST, Math.min(panel.height ?? 290, wide / ratioOf(panel))) : panel.bare && Number.isFinite(wide) ? Math.round((panel.height ?? 290) * taller(panel, wide)) : (panel.height ?? 290) + (upright ? roomUnder(panel.x) : 0));
/** Whether the names under a panel so wide will stand upright, as settle() finds once it is drawn; numbers beside it take about what they do there. */
function standsIn({ x, y, bare }, wide) {
  const names = namesUnder(x);
  if (!names.length || bare) return false;
  const c = ruler();
  const left = y.categories ? Math.min(0.44 * wide, y.categories.reduce((most, name) => Math.max(most, c.measureText(name).width), 0) + (y.label ? 32 : 14)) : 58;
  const apart = (wide - left - 16) / Math.abs(x.domain[1] - x.domain[0]);
  if (!x.categories) return ((places) => stand(c, names, laneOf(places), places))(x.ticks.map(({ at }) => at * apart));
  const every = Math.max(1, Math.ceil(24 / apart));
  return stand(c, names.filter((_, k) => k % every === 0), every * apart - 6);
}
/** The names that stand under a panel, its categories or those of its places; none where these are numbers. */
const namesUnder = ({ categories, ticks = [] }) => categories ?? (ticks.some(({ text }) => !isNumber(text)) ? ticks.map(({ text }) => text) : []);
/** The room of the names of places in px, side by side: that of the two nearest, as far as both could be written. */
const laneOf = (places) => places.slice(1).map((place, k) => Math.abs(place - places[k])).filter((gap) => gap >= LINE).reduce((least, gap) => Math.min(least, gap), Infinity) - 8;
/** How near two lines of names stand. */
const LINE = 14;
/** The height that names under a panel take as they are written upright. */
const roomUnder = (x, c = ruler()) => Math.min(150, Math.ceil(inRoom(c, namesUnder(x), NAME_ROOM).reduce((most, name) => Math.max(most, c.measureText(name).width), 0)));
/** What measures the letters of a figure that is not drawn yet. */
const ruler = () => Object.assign(newCanvas(1, 1).getContext("2d"), { font: `12px ${lookOf("light").theme.font}` });
const LOWEST = 120;
/** How many times wider than high the domains of a panel are. */
const ratioOf = ({ x, y }) => lengthOf(x) / lengthOf(y);
/** How long an axis is in its own units; of a logarithmic one, in powers of ten. */
const lengthOf = ({ domain: [from, to], scale }) => Math.abs(scale === "log" ? Math.log10(to / from) : to - from);

/** A number at a logarithmic axis: 1000, 10⁷, 2·10⁻⁵. */
function powerText(value) {
  const [figure, power] = value.toExponential().split("e").map(Number);
  if (Math.abs(power) < 5) return words(value);
  return `${figure === 1 ? "" : `${figure}·`}10${[...String(power)].map((c) => "⁻⁰¹²³⁴⁵⁶⁷⁸⁹"["-0123456789".indexOf(c)]).join("")}`;
}

/** Numbers along a logarithmic axis from low to high: powers of ten, and some between them where these leave room, or are too few to read a value by. */
function logTicks(low, high, room, across) {
  const [decades, least] = [Math.log10(high / low), across ? 40 : 18];
  const first = Math.floor(Math.log10(low));
  const at = (parts, every = 1) => Array.from({ length: Math.ceil(decades) + 2 }, (_, k) => first + k).filter((power) => power % every === 0).flatMap((power) => parts.map((part) => Number(`${part}e${power}`))).filter((v) => v >= low * (1 - 1e-9) && v <= high * (1 + 1e-9));
  // (The narrowest step of 1, 2, 5, 10 is 0.3 of a power of ten, that of 1, 2, 3, 5, 7, 10 is 0.146.)
  const tens = at([1], Math.ceil((least * decades) / room));
  const some = (0.3 * room) / decades > least || tens.length < 2 ? at(decades < 1.5 && (0.146 * room) / decades > least ? [1, 2, 3, 5, 7] : [1, 2, 5]) : tens;
  // (On less than half a power of ten there may be none, or one: there even steps are as good.)
  const steps = some.length > 1 ? some : niceTicks(low, high, Math.max(3, Math.floor(room / (across ? 90 : 48)))).ticks.filter((v) => v >= low && v <= high);
  return steps.map((v) => ({ at: v, text: powerText(v) }));
}

/** One panel: drawn when it is near what one sees (approach), and what a finger finds on it. */
class Panel extends Chart {
  constructor(canvas, panel, tell) {
    super(canvas, {});
    Object.assign(this, { panel, tell, near: false, chosen: null, kept: false, scale: 1 });
    this.empty();
    this.setDomain(panel.x.domain, panel.y.domain);
    Object.assign(this.options, {
      draw: (c) => this.marks(c),
      overlay: (c) => this.mark(c),
      onMove: (at) => !this.kept && this.choose(this.nearest(at.px, at.py)),
      onClick: (at) => this.choose(this.nearest(at.px, at.py), true),
      onLeave: () => !this.kept && this.choose(null),
    });
  }

  /** A finger that moves scrolls the page; it chooses when it comes up. */
  pointerMove(event) {
    if (event.pointerType !== "touch") super.pointerMove(event);
  }

  /** Near what one sees, or no longer: then it gives its two bitmaps back, of which Safari allows a page only so many. */
  approach(near) {
    if (near === this.near) return;
    this.near = near;
    if (near) this.render();
    else this.empty();
  }

  empty() {
    for (const canvas of [this.canvas, this.base]) canvas.width = canvas.height = 0;
    this.width = 0;
  }

  render(rect) {
    if (!this.near) return;
    super.render(rect);
    // (Its height was set for a width that was not measured, or it is another one now, on a tablet that was turned. In the next frame: a size that changes while sizes are told is an error of the page.)
    if (this.width && this.width !== this.fitted && (this.panel.bare || namesUnder(this.panel.x).length) && !this.panel.aspect) {
      this.fitted = this.width;
      const height = `${heightOf(this.panel, this.width, this.upright)}px`;
      if (this.canvas.style.height !== height) requestAnimationFrame(() => (this.canvas.style.height = height));
    }
    if (this.chosen) this.tell(this, this.chosen); // (its tip, where the mark is now)
  }

  /** (There is nothing to paint on while it is far.) */
  paint() {
    if (this.near) super.paint();
  }

  drawBase(scale) {
    this.scale = scale;
    this.colours = coloursOf(this.canvas);
    this.settle(this.base.getContext("2d"));
    super.drawBase(scale);
  }

  sx(value) {
    return this.panel.x.scale ? placesOf(this).sx(value) : super.sx(value);
  }

  sy(value) {
    return this.panel.y.scale ? placesOf(this).sy(value) : super.sy(value);
  }

  /** The room that the numbers and the names of the axes take, and these cut to their room. */
  settle(c) {
    c.font = `12px ${this.theme.font}`;
    const { title, x, y, aspect, bare } = this.panel;
    this.upright = false;
    if (bare) return void Object.assign(this.options, { margin: { left: 3, right: 3, top: title ? 28 : 3, bottom: 3 }, xLabel: "", yLabel: "" });
    const margin = (panel) => ({ left: 58, right: 16, top: panel.title ? 28 : 12, bottom: panel.x.label ? 42 : 24 });
    this.options.margin = margin(this.panel);
    let start = this.leftOf(c);
    // (Of aligned panels each leaves the room that the one with the longest names asks for.)
    for (const panel of this.fellows ?? []) start = Math.max(start, Object.assign(Object.create(Panel.prototype), { panel, x: panel.x.domain, y: panel.y.domain, width: this.width, height: heightOf(panel, this.width), options: { margin: margin(panel) } }).leftOf(c));
    this.options.margin.left = start;
    if (namesUnder(x).length) {
      // Names side by side that have no room for what tells them apart, or would lose much of themselves, stand upright.
      const names = this.ticks("x").map(({ text }) => text);
      const places = x.categories ? null : this.ticks("x").map(({ at }) => this.sx(at));
      this.upright = stand(c, names, places ? laneOf(places) : this.lane(), places);
      // (As much room as they take when they are cut; upright more of many have a place.)
      if (this.upright) this.options.margin.bottom = 12 + Math.max(...inRoom(c, this.ticks("x").map(({ text }) => text), this.nameRoom()).map((name) => c.measureText(name).width)) + (x.label ? 22 : 2);
    }
    // The last number of the x axis stands around its place, which may be the end of the panel.
    for (let turn = 0; turn < 2; turn++) {
      const { x: left, w } = this.plot;
      if (x.categories || this.upright) break; // (these are cut to their room, or stand in one line)
      const over = this.ticks("x").map(({ at, text }) => [this.sx(at) - left - w, text]).map(([past, text]) => (past <= 1 ? past + (x.ticks && !isNumber(text) ? Math.min(TICK_ROOM, c.measureText(text).width) : c.measureText(text).width) / 2 : 0));
      this.options.margin.right = Math.min(0.2 * this.width, Math.max(16, 2 + Math.max(...over)));
    }
    if (aspect === "equal") {
      const { w, h } = this.plot;
      const [wide, high] = [x, y].map(lengthOf);
      const unit = Math.min(w / wide, h / high);
      this.options.margin.right += w - unit * wide;
      this.options.margin.top += h - unit * high;
    }
    // (A label stands around the middle of its axis: that of a short one may be longer than it.)
    const { x: left, y: top, w, h } = this.plot;
    const around = (middle, size) => 2 * Math.min(middle, size - middle) - 8;
    const room = Math.max(w, around(left + w / 2, this.width));
    const shared = this.panel.marks.reduce((most, m) => (m.mixed ? Math.max(most, Math.ceil(m.x.length / (w * this.scale)) * Math.ceil(m.y.length / (h * this.scale))) : most), 1);
    const wide = (text) => c.measureText(text).width;
    const unwritten = !x.categories && namesUnder(x).length ? this.along(c).left : 0;
    const without = unwritten ? `  ·  ${unwritten} ${unwritten === 1 ? "name has" : "names have"} no room` : "";
    const mixed = shared > 1 ? [`  ·  up to ${shared} in a pixel, colours mixed`, `  ·  ${shared} per pixel, mixed`].find((text, k) => k || wide(x.label + text + without) <= room) : "";
    this.options.xLabel = shorten(c, x.label, room - wide(mixed + without)) + mixed + without;
    this.options.yLabel = shorten(c, y.label, Math.max(Math.min(h + 20, this.height), around(top + h / 2, this.height)));
  }

  /** The room that the numbers or names of the y axis and its label ask for. */
  leftOf(c) {
    const { panel: { y, bare }, width } = this;
    if (bare) return 3;
    const widest = Math.max(0, ...this.ticks("y").map(({ text }) => c.measureText(text).width));
    return Math.min((y.categories ? 0.44 : 0.4) * width, widest + (y.label ? 32 : 14)); // (names need more than numbers)
  }

  /** The room of one of the names along the x axis, side by side. */
  lane() {
    const xs = this.ticks("x");
    return xs.length > 1 ? Math.abs(this.sx(xs[1].at) - this.sx(xs[0].at)) - 6 : this.plot.w;
  }

  /** The most that a name takes of the height, where they stand upright. */
  nameRoom() {
    return Math.min(NAME_ROOM, 0.4 * this.height);
  }

  /** What stands along an axis: [{ at, text }], numbers at even steps, or the names of its categories, of many every second, third, ... */
  ticks(which) {
    const { categories, whole, ticks: given, scale } = this.panel[which];
    const [low, high] = this[which].slice().sort((a, b) => a - b);
    const across = which === "x";
    const room = across ? this.plot.w : this.plot.h;
    if (this.panel[which].at) {
      // Those that have room, from the first on.
      const place = across ? (v) => this.sx(v) : (v) => this.sy(v);
      let last = NaN;
      return this.panel[which].at.filter((v) => v >= low && v <= high && !(Math.abs(place(v) - last) < (across ? 32 : 16)) && ((last = place(v)), true)).map((v) => ({ at: v, text: words(v) }));
    }
    if (categories) {
      const every = Math.ceil((across && !this.upright ? 24 : 14) / (room / (high - low)));
      return categories.map((text, k) => ({ at: k + 1, text })).filter(({ at }, k) => k % every === 0 && at >= low && at <= high);
    }
    if (given) return given.filter(({ at }) => at >= low && at <= high);
    if (scale === "log") return logTicks(low, high, room, across);
    let { ticks, step } = niceTicks(low, high, Math.max(3, Math.floor(room / (across ? 90 : 48))));
    if (whole) {
      // Steps of whole numbers that have room for each (a digit is 7 px wide), on a longer axis at least its own; the last number alone where there is no room for two.
      const need = across ? 7 * String(Math.floor(high)).length + 8 : 14;
      const least = high - low > 24 ? step : high - low > 12 ? 2 : 1;
      const fits = [1, 2, 5].flatMap((part) => Array.from({ length: 9 }, (_, k) => part * 10 ** k)).sort((a, b) => a - b).find((v) => v >= least && v * (room / (high - low)) >= need) ?? 1e9;
      if (fits !== step || high - low <= 24) {
        step = fits;
        const [first, last] = [Math.ceil(low), Math.floor(high)];
        ticks = Array.from({ length: Math.floor(last / step) - Math.ceil(first / step) + 1 }, (_, k) => (Math.ceil(first / step) + k) * step);
        if (!ticks.length && last >= first) ticks = [last];
      }
    }
    const extent = Math.max(0, ...ticks.map(Math.abs));
    return ticks.map((at) => ({ at, text: formatTick(at, step, extent) }));
  }

  /** What is written along the x axis: { written: [{ place, text }], left }, how many of what is given for its places have no room there. */
  along(c) {
    const { panel: { x }, plot: p } = this;
    const lane = this.lane();
    const inside = this.ticks("x").sort((a, b) => this.sx(a.at) - this.sx(b.at)).map(({ at, text }) => ({ place: this.sx(at), text })).filter(({ place }) => place >= p.x - 1 && place <= p.x + p.w + 1);
    // A name that is given has the room to its neighbours and to the ends of the canvas; a number is never cut.
    const rooms = inside.map(({ place, text }, k) => {
      if (this.upright) return this.nameRoom();
      if (x.categories) return lane;
      if (!x.ticks || isNumber(text)) return Infinity;
      const apart = Math.min(place - (inside[k - 1]?.place ?? -Infinity), (inside[k + 1]?.place ?? Infinity) - place) - 8;
      return Math.min(apart >= NEAR ? apart : TICK_ROOM, 2 * (Math.min(place, this.width - place) - 2));
    });
    const shown = inRoom(c, inside.map(({ text }) => text), rooms);
    const written = [];
    let left = 0;
    // Of ticks that are given those that would run into the one before them, or off the canvas, are left out.
    let end = -Infinity;
    for (const [k, { place }] of inside.entries()) {
      const half = !x.ticks ? 0 : this.upright ? LINE / 2 - 2 : c.measureText(shown[k]).width / 2;
      if (half && (place - half < 0 || place + half > this.width || place - half - 4 < end - 0.5)) {
        left++;
        continue;
      }
      end = place + half + 4;
      written.push({ place, text: shown[k] });
    }
    return { written, left };
  }

  /** As Chart draws its frame, with names for numbers where the axis has categories; across from these no line is drawn. */
  frame(c) {
    const { theme: t, plot: p, options: { xLabel, yLabel } } = this;
    const { y: up } = this.panel;
    if (this.panel.bare) return this.heading(c);
    const ys = this.ticks("y");
    const line = (colour, ways) => {
      c.strokeStyle = colour;
      c.beginPath();
      for (const y of ways) c.moveTo(p.x, Math.round(y) + 0.5), c.lineTo(p.x + p.w, Math.round(y) + 0.5);
      c.stroke();
    };
    c.font = `12px ${t.font}`;
    c.lineWidth = 1;
    if (!up.categories && !this.panel.marks.some(({ mark }) => mark === "cells")) line(t.grid, ys.map(({ at }) => this.sy(at)));
    line(t.axis, [p.y + p.h]);
    c.fillStyle = t.ink2;
    const { written } = this.along(c);
    Object.assign(c, this.upright ? { textAlign: "right", textBaseline: "middle" } : { textAlign: "center", textBaseline: "top" });
    for (const { place, text } of written) {
      c.save();
      c.translate(place, p.y + p.h + 7);
      if (this.upright) c.rotate(-Math.PI / 2);
      c.fillText(text, 0, 0);
      c.restore();
    }
    c.textAlign = "right";
    c.textBaseline = "middle";
    let last = Infinity;
    const beside = p.x - (up.label ? 30 : 12);
    const names = up.ticks || up.categories ? inRoom(c, ys.map(({ text }) => text), beside) : ys.map(({ text }) => text);
    // Before a name that ends in brackets, "random (4 splits, 5 shared)", is cut, these stand in a line of their own, where the rows are high enough.
    const whole = up.categories && names.some((name, k) => name !== ys[k].text) && ys.every(({ text }) => text.includes(" (")) ? ys.map(({ text }) => text.split(/ (?=\()/).flatMap((part) => wrapped(c, part, beside))) : [];
    const high = Math.abs(this.sy(2) - this.sy(1));
    const inLines = whole.length && whole.every((lines, k) => lines.length * LINE_BOX <= high - 4 && lines.join("").replace(/ /g, "") === ys[k].text.replace(/ /g, ""));
    for (const { at, text } of ys.map(({ at }, k) => ({ at, text: names[k] })).sort((a, b) => this.sy(b.at) - this.sy(a.at))) {
      const place = this.sy(at);
      if (place < p.y - 1 || place > p.y + p.h + 1 || (up.ticks && place > last - 14)) continue;
      last = place;
      if (inLines) whole[ys.findIndex((one) => one.at === at)].forEach((line, k, { length }) => c.fillText(line, p.x - 8, place + (k - (length - 1) / 2) * LINE_BOX));
      else c.fillText(text, p.x - 8, place);
    }
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    if (xLabel) c.fillText(xLabel, p.x + p.w / 2, this.height - 6);
    if (yLabel) {
      c.save();
      c.translate(13, p.y + p.h / 2);
      c.rotate(-Math.PI / 2);
      c.fillText(yLabel, 0, 0);
      c.restore();
    }
    this.heading(c);
  }

  heading(c) {
    if (!this.panel.title) return;
    c.font = `600 12px ${this.theme.font}`;
    c.textAlign = "left";
    c.fillStyle = this.theme.ink;
    c.fillText(shorten(c, this.panel.title, this.width - this.plot.x - 16), this.plot.x, this.plot.y - 12);
  }

  marks(c) {
    const turn = ({ mark, over }) => (over ? ORDER.length : ORDER.indexOf(mark));
    for (const mark of [...this.panel.marks].sort((a, b) => turn(a) - turn(b))) {
      c.save();
      MARKS[mark.mark].draw(c, this, mark);
      c.restore();
    }
    this.write(c);
  }

  /** The names beside points and arrows, and at the outermost places of a line: the first ones first, none over another, over a point or a line with a name only where there is no other room, over an arrow never, and at most LABELS; a tap names the others. */
  write(c) {
    const { x, y, w, h } = this.plot;
    const { sx, sy } = placesOf(this);
    const named = this.panel.marks.filter(({ mark, labels }) => ["points", "lines", "arrows", "bars"].includes(mark) && labels);
    if (!named.length) return;
    const taken = [];
    // What a name had better not cover.
    const under = this.panel.marks.filter(({ mark, x: xs, labels }) => (mark === "points" || mark === "arrows" ? xs.length <= 500 : mark === "lines" && labels)).flatMap((m) => Array.from(m.y, (v, i) => [sx(m.x[i % m.x.length]), sy(v)]));
    const shafts = this.panel.marks.filter(({ mark }) => mark === "arrows").flatMap((m) => Array.from(m.x, (_, i) => MARKS.arrows.ends(this, m, i)).filter(Boolean));
    // (The upper end of a bar that is higher than the one that is named.)
    for (const { labels, at, to } of named) if (at) for (let i = 0; i < Math.min(500, at.length); i++) if (labels.some(Boolean)) under.push([sx(at[i]), sy(to[i])]);
    c.save();
    c.font = `12px ${this.theme.font}`;
    Object.assign(c, { textAlign: "left", textBaseline: "middle", lineJoin: "round", lineWidth: 3, strokeStyle: this.theme.surface, fillStyle: this.theme.ink2 });
    for (const m of named) {
      const some = Array.from({ length: m.labels.length }, (_, i) => i).filter((i) => m.labels[i]);
      const names = shortNames(c, some.map((i) => String(m.labels[i])));
      for (const [k, i] of some.entries()) {
        if (taken.length >= LABELS) break;
        const wide = c.measureText(names[k]).width;
        const free = placesFor(m, i, wide, { sx, sy, plot: this.plot })
          .map(([left, middle]) => ({ left, right: left + wide, top: middle - 7, bottom: middle + 7 }))
          .filter((box) => box.left >= x && box.right <= x + w && box.top >= y && box.bottom <= y + h && !taken.some((other) => other.left < box.right + 3 && other.right > box.left - 3 && other.top < box.bottom && other.bottom > box.top) && !shafts.some((ends) => crosses(ends, box)));
        const box = free.find((place) => !under.some(([a, b]) => a > place.left - 4 && a < place.right + 4 && b > place.top - 2 && b < place.bottom + 2)) ?? free[0];
        if (!box) continue;
        taken.push(box);
        c.strokeText(names[k], box.left, box.top + 7);
        c.fillText(names[k], box.left, box.top + 7);
      }
    }
    c.restore();
  }

  /** A panel in a picture, at (x, y) of its canvas: `look` is { width, height, scale, theme, colours }. */
  static into(c, panel, look, x, y) { // (with `fellows` in the look: the panels it begins at one place with)
    const still = Object.assign(Object.create(Panel.prototype), { panel, x: panel.x.domain, y: panel.y.domain, options: {}, ...look });
    c.save();
    c.translate(x, y);
    still.settle(c);
    still.frame(c);
    within(c, still.plot, () => still.marks(c));
    c.restore();
  }

  /** What lies within 22 px of a place: { mark, i, x, y, ... }, or null. A target is 44 px wide then. A point is it before a line that is nearer: a line has other places where it can be tapped. */
  nearest(px, py) {
    let best = null;
    for (const mark of this.panel.marks) {
      const hit = mark.quiet ? null : MARKS[mark.mark].find?.(this, mark, px, py, 22);
      const point = mark.mark === "points";
      if (hit && (!best || (point === best.point ? hit.near < best.near : point))) best = { ...hit, mark, point };
    }
    return best;
  }

  /** `keep`: it was tapped, and stays until the next tap. */
  choose(hit, keep = false) {
    if (!hit && !this.chosen) return;
    this.kept = keep && Boolean(hit);
    this.chosen = hit;
    this.paint();
    this.tell(this, hit);
  }

  mark(c) {
    if (!this.chosen) return;
    c.save();
    MARKS[this.chosen.mark.mark].show(c, this, this.chosen);
    c.restore();
  }
}

// ---------------------------------------------------------------- numbers

/** A value for reading: 6 figures of a number, with a true minus sign. */
export function words(value) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "number") return String(value ?? "");
  if (!Number.isFinite(value)) return "–";
  const size = Math.abs(value);
  return (size !== 0 && (size < 1e-4 || size >= 1e9) ? value.toExponential(4) : String(+value.toPrecision(6))).replace(/-/g, "−");
}

/** A text cell of a CSV file, by the rule of the page's other files (csvCell of app.js, which no file can import; check_plots.mjs holds the two alike). */
export const csvCell = (value) => {
  const raw = String(value);
  const plainNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(raw);
  const text = (/^[=+\-@\t\r]/.test(raw) && !plainNumber) || raw.startsWith("'") ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const field = (value) => (typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : csvCell(typeof value === "boolean" ? words(value) : value ?? ""));

/** A table as the lines of a CSV file, all of its rows and columns, at full precision. */
export function csvOf({ columns, matrix }) {
  const wide = matrix?.columns.length ?? 0;
  const lines = [[...columns.map(({ name }) => csvCell(name)), ...Array.from(matrix?.columns ?? [], field)].join(",")];
  for (let i = 0; i < rowsOf({ columns }); i++) lines.push([...columns.map(({ values }) => field(values[i])), ...Array.from({ length: wide }, (_, j) => field(matrix.values[i * wide + j]))].join(","));
  return lines.map((line) => `${line}\n`);
}

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A table to look at: its first rows, and of a wide part some columns from end to end. */
function tableOf({ name, columns, matrix }, named) {
  const wide = matrix?.columns.length ?? 0;
  const some = wide > SHOWN.wideColumns ? Array.from({ length: SHOWN.wideColumns }, (_, k) => Math.round((k * (wide - 1)) / (SHOWN.wideColumns - 1))) : Array.from({ length: wide }, (_, k) => k);
  const all = rowsOf({ columns });
  const rows = Math.min(all, matrix ? SHOWN.wideRows : SHOWN.rows);
  const table = element("table");
  if (named) table.append(element("caption", "", name));
  const head = table.createTHead().insertRow();
  for (const text of [...columns.map((column) => column.name), ...some.map((j) => words(matrix.columns[j]))]) head.append(element("th", "", text));
  const body = table.createTBody();
  for (let i = 0; i < rows; i++) {
    const row = body.insertRow();
    for (const { values } of columns) row.insertCell().textContent = words(values[i]);
    for (const j of some) row.insertCell().textContent = words(matrix.values[i * wide + j]);
  }
  const box = element("div", "table-scroll");
  box.append(table);
  const parts = [...(rows < all ? [`the first ${rows} of ${all} rows`] : []), ...(some.length < wide ? [`${some.length} of ${wide} columns`] : [])];
  if (parts.length) box.append(element("p", "hint", `Here are ${parts.join(" and ")}; the CSV file has all.`));
  return box;
}

// --------------------------------------------------------------- a picture

/** Text in lines no wider than `room`: a line ends at a space (not before "%"), or in a word that is wider than that behind a dash, a comma, a slash or a bracket, so that "5700–6100" keeps both of its numbers. What has no room then is cut, or with `divided` a word goes on in the next line: "vari-", "ables". */
function wrapped(c, text, room, divided = false) {
  const lines = [""];
  const parts = text.split(/ (?!%)/).flatMap((word) => (c.measureText(word).width <= room ? [[word, " "]] : word.match(/.+?(?:[–/,;(]|[^\dEe]-| |$)/g).map((part, k) => [part, k ? "" : " "]))).flatMap(([word, before]) => {
    if (!divided || c.measureText(word).width <= room || !/^\p{L}{6,}[.,;:)]*$/u.test(word)) return [[word, before]];
    const pieces = [];
    let rest = word;
    while (rest.length > 5 && c.measureText(rest).width > room) {
      let keep = rest.match(/^\p{L}*/u)[0].length - 2; // (no letter alone)
      while (keep > 3 && c.measureText(`${rest.slice(0, keep)}-`).width > room) keep--;
      pieces.push(`${rest.slice(0, keep)}-`);
      rest = rest.slice(keep);
    }
    return [...pieces, rest].map((piece, k) => [piece, k ? "" : before]);
  });
  for (const [word, before] of parts) {
    const longer = lines.at(-1) ? `${lines.at(-1)}${before}${word}` : word;
    if (c.measureText(longer).width <= room) lines[lines.length - 1] = longer;
    else if (lines.at(-1)) lines.push(shorten(c, word, room));
    else lines[lines.length - 1] = shorten(c, word, room);
  }
  return lines;
}

const EDGE = 16;
/** Safari draws nothing on a larger canvas. */
const MOST_PIXELS = 16777216;

const newCanvas = (width, height) => (typeof document === "undefined" ? new OffscreenCanvas(width, height) : Object.assign(element("canvas"), { width, height }));

/** The whole figure on one canvas, `width` px wide and twice as sharp: what a report needs beside the panels goes with them. */
function pictureOf(figure, width, { theme, colours }) {
  let canvas = newCanvas(1, 1);
  let c = canvas.getContext("2d");
  const room = width - 2 * EDGE;
  let scale = 2;
  // As the page puts them (STYLE): two in a row where there is room for that.
  const columns = figure.panels.length > 1 && room >= 900 ? 2 : 1;
  const wide = (room - 8 * (columns - 1)) / columns;
  const write = (draw) => {
    let y = EDGE;
    const text = (value, font, height, ink) => {
      if (!value) return;
      c.font = `${font} ${theme.font}`;
      c.textAlign = "left";
      c.textBaseline = "top";
      c.fillStyle = ink;
      for (const line of wrapped(c, value, room)) {
        if (draw) c.fillText(line, EDGE, y);
        y += height;
      }
    };
    text(figure.title, "600 15px", 20, theme.ink);
    text(figure.subtitle, "12px", 17, theme.ink2);
    // The legend and the scales, entry after entry.
    c.font = `12px ${theme.font}`;
    let x = EDGE;
    y += 4;
    // (`whole`: the room of what belongs together, in one line where that has it.)
    const place = (size, put, whole = size, gap = 14) => {
      if (x > EDGE && x + whole > width - EDGE) (x = EDGE), (y += 18);
      if (draw) put(x, y + 7);
      x += size + gap;
    };
    const say = (value, at, middle) => {
      c.textAlign = "left";
      c.textBaseline = "middle";
      c.fillStyle = theme.ink2;
      c.fillText(value, at, middle);
    };
    for (const { label, colour, shape, hollow } of figure.legend ?? []) {
      // (A label that is wider than the picture goes on below itself.)
      const [shown, ...more] = wrapped(c, label, room - 22);
      place(22 + c.measureText(shown).width, (at, middle) => {
        c.fillStyle = colours[colour];
        c.globalAlpha = shape === "area" ? 0.35 : 1;
        if (shape === "area") c.fillRect(at + 2, middle - 5, 10, 10);
        else if (shape === "band") {
          for (const edge of [-5, 3.5]) c.fillRect(at + 2, middle + edge, 10, 1.5);
          c.globalAlpha = 0.2;
          c.fillRect(at + 2, middle - 5, 10, 10);
        }
        else if (shape === "ring") Object.assign(c, { strokeStyle: colours[colour], lineWidth: 2 }), shapeAt(c, "circle", at + 7, middle, 5), c.stroke();
        else if (shape === "frame") Object.assign(c, { strokeStyle: colours[colour], lineWidth: 2 }), c.strokeRect(at + 1, middle - 4, 12, 8);
        else if (shape === "line") c.fillRect(at, middle - 1, 14, 2);
        else if (shape === "dash") for (const k of [0, 5, 10]) c.fillRect(at + k, middle - 1, 4, 2);
        else if (hollow) Object.assign(c, { strokeStyle: colours[colour], lineWidth: 1.75 }), shapeAt(c, shape, at + 7, middle, 4.5), c.stroke();
        else shapeAt(c, shape, at + 7, middle, 5), c.fill();
        c.globalAlpha = 1;
        say(shown, at + 20, middle);
      });
      for (const line of more) {
        y += 18;
        if (draw) say(line, EDGE + 20, y + 7);
        x = EDGE + 22 + c.measureText(line).width + 14;
      }
    }
    for (const { scale: s } of scalesOf(figure)) {
      const [label, low, high] = [shorten(c, s.label.trim(), room), ...s.domain.map(words)];
      const widths = [label, low, high].map((value) => c.measureText(value).width);
      const bar = widths[1] + 136 + widths[2];
      if (label) place(widths[0], (at, middle) => say(label, at, middle), widths[0] + 8 + bar, 8);
      place(bar, (at, middle) => {
        say(low, at, middle);
        for (let k = 0; k < 120; k++) {
          c.fillStyle = MAPS[s.map](k / 119, theme.dark);
          c.fillRect(at + widths[1] + 8 + k, middle - 5, 1.5, 10);
        }
        say(high, at + widths[1] + 136, middle);
      });
    }
    y += (x > EDGE ? 18 : 0) + 6;
    for (let k = 0; k < figure.panels.length; k += columns) {
      const row = figure.panels.slice(k, k + columns).map((panel) => ({ panel, height: heightOf(panel, wide) }));
      if (draw) row.forEach(({ panel, height }, j) => Panel.into(c, panel, { width: wide, height, scale, theme, colours, fellows: figure.aligned ? figure.panels : [] }, EDGE + j * (wide + 8), y));
      y += Math.max(...row.map(({ height }) => height)) + 8;
    }
    for (const line of figure.card ?? []) text(line, "12px", 17, theme.ink);
    text(figure.note, "12px", 17, theme.ink2);
    return y + EDGE - 4;
  };
  const height = Math.ceil(write(false));
  scale = Math.min(2, Math.sqrt(MOST_PIXELS / (width * height)));
  canvas = newCanvas(Math.floor(width * scale), Math.floor(height * scale));
  c = canvas.getContext("2d");
  c.scale(scale, scale);
  c.fillStyle = theme.surface;
  c.fillRect(0, 0, width, height);
  write(true);
  return canvas;
}

/**
 * The picture of a figure: a promise of a PNG (a Blob), with its title, legend,
 * panels, card and note. It needs nothing of the figure on the page, and works
 * in a worker too. `width`: that of the picture in px, 320 to 4000, of which
 * the file has twice as many each way (fewer of a picture that is very long);
 * `theme`: "light" or "dark".
 */
export async function figurePNG(figure, { width = 800, theme = "light" } = {}) {
  const fault = faultOf(figure);
  if (fault) throw new Error(`This figure cannot be drawn: ${fault}.`);
  if (!(width >= 320 && width <= 4000)) throw new Error(`The width of a picture is 320 to 4000 px, not ${width}.`);
  if (!Object.hasOwn(THEMES, theme)) throw new Error(`The theme of a picture is "light" or "dark", not ${theme}.`);
  const canvas = pictureOf(figure, Math.round(width), lookOf(theme));
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: "image/png" });
  return new Promise((done, fail) => canvas.toBlob((picture) => (picture ? done(picture) : fail(new Error("The browser made no picture: it may be short of memory."))), "image/png"));
}

/** The panels whose colour bars are shown: each scale once. */
const scalesOf = ({ panels }) => panels.filter(({ scale }, k) => scale && panels.findIndex((other) => JSON.stringify(other.scale) === JSON.stringify(scale)) === k);

// ---------------------------------------------------------------- a figure

/**
 * The figure as an element, or what is wrong with it. `charts`: the list its
 * panels join, to be drawn again in other colours; `save(name, data, type)`
 * gives the person a file; `width`: that of its place, in px. The panels are drawn as they come near what one
 * sees, and given back when they are far.
 */
export function drawFigure(figure, { charts = [], save, width = Infinity }) {
  const fault = faultOf(figure);
  if (fault) return element("pre", "error", `This figure cannot be drawn: ${fault}.`);
  styled();
  const wrap = element("div", "figure");
  if (figure.title) wrap.append(element("p", "plot-title", figure.title));
  if (figure.subtitle) wrap.append(element("p", "code-status", figure.subtitle));
  const legend = element("div", "plot-legend");
  for (const { label, colour, shape, hollow } of figure.legend ?? []) {
    const [entry, key] = [element("span"), element("i", `key ${shape}${hollow ? " hollow" : ""}`)];
    key.style.background = key.style.color = `var(${variable(colour)})`; // (of a band only the second)
    entry.append(key, label);
    legend.append(entry);
  }
  for (const { scale } of scalesOf(figure)) {
    // (A label that leaves no room for the ramp beside it stands over it.)
    const [entry, bar] = [element("span", "scale"), element("span", "number")];
    const [low, high] = scale.domain.map((value) => element("span", "number", words(value)));
    bar.append(low, element("i", `ramp ${scale.map}`), high);
    if (scale.label.trim()) entry.append(element("span", "", scale.label), " ");
    entry.append(bar);
    legend.append(entry);
  }
  if (legend.childElementCount) wrap.append(legend);

  const grid = element("div", "panels");
  const tip = element("div", "tooltip");
  tip.hidden = true;
  const aloud = element("p", "visually-hidden");
  aloud.setAttribute("aria-live", "polite");
  const tell = (panel, hit) => {
    for (const other of panels) if (other !== panel && other.chosen) Object.assign(other, { chosen: null, kept: false }), other.paint();
    tip.hidden = !hit;
    if (!hit) return void (aloud.textContent = "");
    const { mark, i } = hit;
    const name = String(mark.names?.[i] ?? "");
    const table = figure.tables?.[mark.table ?? 0];
    const row = mark.rows?.[i] ?? i;
    // Its row of the table, without what the name says already, and what the mark itself says.
    const known = Boolean(table?.columns.some(({ quiet }) => !quiet) && mark.names); // (one of quiet columns alone tells nothing)
    const told = [...(known ? table.columns.filter(({ values, quiet }) => !quiet && words(values[row]) !== name).map((column) => [column.name, words(column.values[row]), typeof column.values[row] !== "string"]) : []), ...MARKS[mark.mark].tip(hit, panel, known)];
    tip.replaceChildren(...(name ? [element("div", "tip-title", name)] : []), ...told.map(([label, value, whole = true]) => {
      const line = element("div", "tip-row");
      line.append(element("span", "", label), element("strong", whole ? "number" : "", value));
      return line;
    }));
    // (At its old place it may have been narrow, against the edge: it is measured where it has all the room.)
    tip.style.left = tip.style.top = "0px";
    const [x, y] = [panel.canvas.offsetLeft + panel.sx(hit.x), panel.canvas.offsetTop + panel.sy(hit.y)];
    const right = x + 14 + tip.offsetWidth <= wrap.clientWidth;
    tip.style.left = `${Math.max(0, right ? x + 14 : x - 14 - tip.offsetWidth)}px`;
    tip.style.top = `${Math.max(0, y - 14 - tip.offsetHeight)}px`;
    if (panel.kept) aloud.textContent = [name, ...told.map(([label, value]) => `${label} ${value}`)].filter(Boolean).join(", ");
  };
  const wide = figure.panels.length > 1 && width >= 900 ? (width - 8) / 2 : width;
  const panels = figure.panels.map((panel) => {
    const canvas = element("canvas", "chart");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", [panel.title, figure.says].filter(Boolean).join(". "));
    // (An equal one is as high as its domains are for its width: else it would have empty room above it on a narrow screen.)
    if (panel.aspect) Object.assign(canvas.style, { height: "auto", aspectRatio: String(ratioOf(panel)), minHeight: `${LOWEST}px`, maxHeight: `${heightOf(panel)}px` });
    else if (panel.height || namesUnder(panel.x).length) canvas.style.height = `${heightOf(panel, wide)}px`;
    grid.append(canvas);
    return Object.assign(new Panel(canvas, panel, tell), { fellows: figure.aligned ? figure.panels : [] });
  });
  charts.push(...panels);
  const seen = new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => panels.find(({ canvas }) => canvas === target).approach(isIntersecting)), { rootMargin: "100% 0px" });
  for (const { canvas } of panels) seen.observe(canvas);
  wrap.append(grid, tip, aloud);
  for (const line of figure.card ?? []) wrap.append(element("p", "code-status ok", line));
  if (figure.note) wrap.append(element("p", "code-status", figure.note));

  const { tables = [], kind } = figure;
  const more = element("details");
  more.append(element("summary", "", "Numbers and files"));
  const give = (text, press) => {
    const button = element("button", "", text);
    button.type = "button";
    button.addEventListener("click", press);
    more.append(button);
  };
  more.addEventListener("toggle", () => {
    if (more.childElementCount > 1) return;
    give("Save picture (PNG)", async () => save(`${kind}.png`, await figurePNG(figure, { width: Math.max(320, grid.clientWidth) + 2 * EDGE, theme: readTheme(grid).dark ? "dark" : "light" }), "image/png"));
    for (const table of tables) {
      const several = tables.length > 1;
      give(`Save numbers${several ? `: ${table.name}` : ""} (CSV)`, () => save(`${kind}${several ? `-${table.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : ""}.csv`, new Blob(csvOf(table)), "text/csv"));
    }
    more.append(...tables.map((table) => tableOf(table, tables.length > 1)));
  });
  wrap.append(more);
  return wrap;
}

// Draws a figure of pw.plots with the page's canvas chart (plot.js), its
// numbers under it, and saves both. Loads with the first figure a script shows
// (script-cell.js); plots.js makes the figures, and never draws.
//
// A figure is plain data:
//
//   { figure: 1,                  the number of this form
//     kind,                       "spectra": also the name of its files
//     title, subtitle,
//     panels: [panel, ...],       1 to 12
//     legend: [{ label, colour, shape: "line" or "area" }, ...],
//     card: [line, ...],          at most 4
//     note,                       what the drawing leaves out or cannot show
//     says,                       one sentence for who cannot see it
//     tables: [table, ...],       the numbers that were drawn
//     info }                      what else was computed
//   panel  { title, x: { label, domain: [from, to] }, y: the same,
//            scale: { map: "sequential", domain: [low, high], label },
//            marks: [mark, ...] }
//   table  { name, columns: [{ name, values }, ...],
//            matrix: { columns, values } }   a wide part, flat by row; an array
//                                 that a mark has too is sent only once
//
// A domain whose first number is the higher one is a reversed axis. Marks, in
// the order they are drawn:
//
//   span   { from, to }           regions of the x axis, two lists
//   band   { x, low, high }       between two lines
//   lines  { x, y, count }        y: count lines of x.length values, flat; a
//                                 value that is not finite breaks its line
//
// and for each: `colour`, one of the seven series (1 to 7) or "ink", "muted"
// (what stands behind the others), "missing" (no value to colour it by), never
// a colour itself, so that a figure is right in both themes. Of lines also a
// list of colours, one each, or `values`, one number each on the panel's
// scale; `names`, what a tap calls each; `rows`, the row of `table` (0) that
// belongs to each, if not its own number; `quiet`, not to be tapped.
//
// faultOf(figure) says what is wrong with one, in Node too. A mark that a new
// function needs is one entry of MARKS.

import { Chart, formatTick, marker, niceTicks, rampColor, rampGradient, readTheme } from "./plot.js";

export const FORM = 1;
/** What one figure may hold; plots.js keeps to the same. */
export const LIMITS = { panels: 12, values: 2500000, card: 4 };
/** Rows of a table in the page: of one with a wide part fewer, and so many of its columns. The file has all. */
const SHOWN = { rows: 500, wideRows: 50, wideColumns: 12 };

// ---------------------------------------------------------------- colours

/** Series 4 to 7 (1 to 3 are the page's, style.css); the seven in this order were tried for contrast and colour-blind sight on both surfaces. */
export const MORE = { light: ["#f2a600", "#ee7fac", "#008a17", "#6a4ce2"], dark: ["#d28e05", "#e24d8b", "#0aac23", "#9887ef"] };
const ROLES = { ink: "--ink", muted: "--ink-2", missing: "--axis" };
const isColour = (colour) => Object.hasOwn(ROLES, colour) || (Number.isInteger(colour) && colour >= 1 && colour <= 7);
/** The custom property that holds a colour: it follows the theme by itself. */
const variable = (colour) => ROLES[colour] ?? `--series-${colour}`;
const coloursOf = (element) => {
  const css = getComputedStyle(element);
  return Object.fromEntries([...Object.keys(ROLES), 1, 2, 3, 4, 5, 6, 7].map((colour) => [colour, css.getPropertyValue(variable(colour)).trim()]));
};
const one = (value, i) => (Array.isArray(value) ? value[i] : value);
/** The colour of the i-th of a mark: by its value on the panel's scale, or as it is given. */
function colourOf(panel, mark, i) {
  if (!mark.values) return panel.colours[one(mark.colour ?? 1, i)];
  const [low, high] = panel.panel.scale.domain;
  const value = mark.values[i];
  // (Values that are all the same take the lowest colour, not that of a missing one.)
  return Number.isFinite(value) ? rampColor(high > low ? (value - low) / (high - low) : 0, panel.theme.dark) : panel.colours.missing;
}

const STYLE = `
.figure { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; ${MORE.light.map((hex, k) => `--series-${k + 4}: ${hex};`).join(" ")} --ramp: ${rampGradient(false)}; }
.figure p { margin: 0; overflow-wrap: anywhere; max-width: 90ch; }
.figure .panels { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(100%, max(446px, 50% - 4px)), 1fr)); }
.figure .panels canvas { min-width: 0; }
.figure .plot-legend span { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.figure .key.area { opacity: 0.35; }
.figure .ramp { width: 120px; height: 10px; border-radius: 2px; background: var(--ramp); flex: none; }
.figure .tooltip { position: absolute; }
.figure .tooltip :is(.tip-title, .tip-row) { overflow-wrap: anywhere; }
.figure summary { line-height: 44px; }
.figure details { padding: 0 12px; }
.figure details[open] { padding-bottom: 12px; }
.figure details > button { margin: 0 8px 8px 0; }
`;
const DARK = `{ ${MORE.dark.map((hex, k) => `--series-${k + 4}: ${hex};`).join(" ")} --ramp: ${rampGradient(true)}; }`;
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

/** Where values of the axes stand on a panel, as functions: what a panel asks a million times. */
const placesOf = ({ plot: { x, y, w, h }, x: [x0, x1], y: [y0, y1] }) => ({ sx: (v) => x + ((v - x0) / (x1 - x0)) * w, sy: (v) => y + h - ((v - y0) / (y1 - y0)) * h });

/** Trace one line: the values of y from `at` on, over x. Where a line has more values than two for each column of pixels, the lowest and the highest of each column are drawn: no peak is lost. */
function trace(c, chart, x, y, at) {
  const n = x.length;
  const { sx, sy } = placesOf(chart);
  const thin = n > 2 * chart.plot.w * chart.scale;
  const there = (j) => j >= 0 && j < n && Number.isFinite(y[at + j]);
  const column = (j) => Math.floor(sx(x[j]) * chart.scale);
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
    if (starts) c.moveTo(sx(x[first]), sy(y[at + first]));
    else c.lineTo(sx(x[first]), sy(y[at + first]));
    if (last !== first) c.lineTo(sx(x[last]), sy(y[at + last]));
    else if (starts && !there(j + 1)) c.lineTo(sx(x[first]) + 0.01, sy(y[at + first])); // (a value between two gaps is a dot)
  }
}

/** The order in which lines are drawn: the grey ones first, under the others; and those of several colours in turns, each group spread over the whole order and the last of the smallest on top, so that none covers the rest. */
function turns({ count, colour, values }) {
  const kinds = Array.from({ length: count }, (_, i) => (values ? (Number.isFinite(values[i]) ? 1 : "missing") : one(colour ?? 1, i)));
  const size = new Map();
  const turn = kinds.map((kind) => (size.set(kind, (size.get(kind) ?? 0) + 1), size.get(kind)));
  const place = kinds.map((kind, i) => ({ missing: 0, muted: 1 }[kind] ?? 2) + turn[i] / size.get(kind) / 2);
  return kinds.map((_, i) => i).sort((a, b) => place[a] - place[b] || size.get(kinds[b]) - size.get(kinds[a]) || a - b);
}

const MARKS = {
  span: {
    size: () => 0,
    fault: (m) => lists(m, ["from", "to"], m.from?.length) ?? finite(m.from, "from") ?? finite(m.to, "to"),
    draw(c, chart, m) {
      const { y, h } = chart.plot;
      c.fillStyle = chart.colours[m.colour ?? "muted"];
      c.globalAlpha = 0.16;
      Array.from(m.from).forEach((from, i) => {
        const [a, b] = [chart.sx(from), chart.sx(m.to[i])];
        c.fillRect(Math.min(a, b), y, Math.max(1, Math.abs(b - a)), h);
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
  lines: {
    size: (m) => m.y.length,
    fault(m, panel, figure) {
      if (!Number.isInteger(m.count) || m.count < 1) return "says no number of lines (count)";
      const each = [...(Array.isArray(m.colour) ? ["colour"] : []), ...["values", "names", "rows"].filter((name) => m[name] !== undefined)];
      const wrong = lists(m, ["x"], m.x?.length) ?? finite(m.x, "x") ?? lists(m, ["y"], m.count * m.x.length) ?? lists(m, each, m.count);
      if (wrong) return wrong;
      if (m.values && !panel.scale) return "is coloured by values, and its panel has no scale";
      const table = figure.tables?.[m.table ?? 0];
      if ((m.rows || m.table !== undefined) && !table) return "names rows of a table that is not there";
      if (m.rows && !Array.prototype.every.call(m.rows, (row) => Number.isInteger(row) && row >= 0 && row < rowsOf(table))) return "names a row that its table does not have";
      return null;
    },
    draw(c, chart, m) {
      const all = linesIn(chart.panel);
      c.lineJoin = c.lineCap = "round";
      c.lineWidth = all > FEW[0] && m.count > 1 ? 1.25 : 2;
      c.globalAlpha = all > FEW[1] && m.count > 1 ? 0.6 : 1;
      for (const i of turns(m)) {
        c.strokeStyle = colourOf(chart, m, i);
        c.beginPath();
        trace(c, chart, m.x, m.y, i * m.x.length);
        c.stroke();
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
          const [x0, y0] = Number.isFinite(before) ? [xs[j - 1], before] : [xs[j], y];
          const length = (xs[j] - x0) ** 2 + (y - y0) ** 2;
          const part = length ? Math.min(1, Math.max(0, ((px - x0) * (xs[j] - x0) + (py - y0) * (y - y0)) / length)) : 0;
          near = Math.min(near, Math.hypot(x0 + part * (xs[j] - x0) - px, y0 + part * (y - y0) - py));
        }
        if (near <= reach && (!best || near < best.near)) best = { near, i, j: at, x: m.x[at], y: m.y[i * n + at] };
      }
      return best;
    },
    show(c, chart, { mark: m, i }) {
      c.lineJoin = c.lineCap = "round";
      c.lineWidth = 2.5;
      c.strokeStyle = chart.colours.ink;
      c.beginPath();
      trace(c, chart, m.x, m.y, i * m.x.length);
      c.stroke();
    },
    tip: ({ x, y }, { panel }) => [[panel.x.label, words(x)], [panel.y.label, words(y)]],
  },
};
const ORDER = Object.keys(MARKS);

// ------------------------------------------------------------------- form

const rowsOf = (table) => table.columns[0]?.values.length ?? 0;
const isText = (value) => value === undefined || typeof value === "string";
const isDomain = (domain) => Array.isArray(domain) && domain.length === 2 && domain.every(Number.isFinite);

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
      if (!isDomain(panel[axis].domain) || panel[axis].domain[0] === panel[axis].domain[1]) return `the ${axis} axis of ${where} needs a domain of two different numbers`;
    }
    if (!isText(panel.title)) return `the title of ${where} is text`;
    if (panel.scale && (panel.scale.map !== "sequential" || !isDomain(panel.scale.domain) || typeof panel.scale.label !== "string")) return `the scale of ${where} needs map "sequential", a domain and a label`;
    if (!Array.isArray(panel.marks) || !panel.marks.length) return `${where} has no marks`;
    for (const mark of panel.marks) {
      if (!Object.hasOwn(MARKS, mark?.mark)) return `there is no mark "${mark?.mark}" (${ORDER.join(", ")})`;
      const wrong = MARKS[mark.mark].fault(mark, panel, figure) ?? ([mark.colour ?? 1].flat().every(isColour) ? null : `has a colour that is none (1 to 7, ${Object.keys(ROLES).join(", ")})`);
      if (wrong) return `a mark "${mark.mark}" of ${where} ${wrong}`;
      size += MARKS[mark.mark].size(mark);
    }
  }
  if (!Array.isArray(legend) || !legend.every((entry) => typeof entry?.label === "string" && isColour(entry.colour) && ["line", "area"].includes(entry.shape))) return "each entry of the legend has a label, a colour and a shape (line or area)";
  return size > LIMITS.values ? `${size} values are too many to draw (at most ${LIMITS.values})` : null;
}

// ----------------------------------------------------------------- a panel

function shorten(c, text, room) {
  if (c.measureText(text).width <= room) return text;
  let cut = [...text];
  while (cut.length > 1 && c.measureText(`${cut.join("")}…`).width > room) cut = cut.slice(0, -1);
  return `${cut.join("")}…`;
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

  /** The room that the numbers and the names of the axes take, and these cut to their room. */
  settle(c) {
    c.font = `12px ${this.theme.font}`;
    const { title, x, y } = this.panel;
    this.options.margin = { left: 58, right: 16, top: title ? 28 : 12, bottom: x.label ? 42 : 24 };
    const { ticks, step } = niceTicks(...this.y, Math.max(3, Math.floor(this.plot.h / 48)));
    const extent = Math.max(0, ...ticks.map(Math.abs));
    const widest = Math.max(0, ...ticks.map((v) => c.measureText(formatTick(v, step, extent)).width));
    this.options.margin.left = Math.min(0.4 * this.width, widest + (y.label ? 32 : 14));
    this.options.xLabel = shorten(c, x.label, this.plot.w);
    this.options.yLabel = shorten(c, y.label, this.plot.h + 20);
  }

  frame(c) {
    super.frame(c);
    if (!this.panel.title) return;
    c.font = `600 12px ${this.theme.font}`;
    c.textAlign = "left";
    c.fillStyle = this.theme.ink;
    c.fillText(shorten(c, this.panel.title, this.plot.w), this.plot.x, 16);
  }

  marks(c) {
    for (const mark of [...this.panel.marks].sort((a, b) => ORDER.indexOf(a.mark) - ORDER.indexOf(b.mark))) {
      c.save();
      MARKS[mark.mark].draw(c, this, mark);
      c.restore();
    }
  }

  /** The same panel at (x, y) of another canvas, for a picture: also one that is far now, or was never near. */
  into(c, { scale, theme, colours }, x, y, width, height) {
    const copy = Object.assign(Object.create(this), { width, height, scale, theme, colours, options: { ...this.options } });
    c.save();
    c.translate(x, y);
    copy.settle(c);
    copy.frame(c);
    const p = copy.plot;
    c.beginPath();
    c.rect(p.x, p.y, p.w, p.h);
    c.clip();
    copy.marks(c);
    c.restore();
  }

  /** What lies within 22 px of a place: { mark, i, x, y, ... }, or null. A target is 44 px wide then. */
  nearest(px, py) {
    let best = null;
    for (const mark of this.panel.marks) {
      const hit = mark.quiet ? null : MARKS[mark.mark].find?.(this, mark, px, py, 22);
      if (hit && (!best || hit.near < best.near)) best = { ...hit, mark };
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
    const { mark, x, y } = this.chosen;
    const p = this.plot;
    c.save();
    c.beginPath();
    c.rect(p.x, p.y, p.w, p.h);
    c.clip();
    MARKS[mark.mark].show(c, this, this.chosen);
    c.restore();
    marker(c, "circle", this.sx(x), this.sy(y), 5, this.colours.ink, this.theme.surface);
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

/** Text in lines no wider than `room`. */
function wrapped(c, text, room) {
  const lines = [""];
  for (const word of text.split(" ")) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (c.measureText(longer).width <= room) lines[lines.length - 1] = longer;
    else if (lines.at(-1)) lines.push(shorten(c, word, room));
    else lines[lines.length - 1] = shorten(c, word, room);
  }
  return lines;
}

const EDGE = 16;
/** Safari draws nothing on a larger canvas. */
const MOST_PIXELS = 16777216;

/** The whole figure on one canvas, twice as large as on screen: what a report needs beside the panels goes with them. */
function pictureOf(figure, panels, grid) {
  const canvas = element("canvas");
  const c = canvas.getContext("2d");
  const [theme, colours] = [readTheme(grid), coloursOf(grid)];
  const from = grid.getBoundingClientRect();
  const width = Math.max(from.width, 320) + 2 * EDGE;
  const room = width - 2 * EDGE;
  let scale = 2;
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
    const place = (size, put) => {
      if (x > EDGE && x + size > width - EDGE) (x = EDGE), (y += 18);
      if (draw) put(x, y + 7);
      x += size + 14;
    };
    const say = (value, at, middle) => {
      c.textAlign = "left";
      c.textBaseline = "middle";
      c.fillStyle = theme.ink2;
      c.fillText(value, at, middle);
    };
    for (const { label, colour, shape } of figure.legend ?? []) {
      const shown = shorten(c, label, room - 22);
      place(22 + c.measureText(shown).width, (at, middle) => {
        c.fillStyle = colours[colour];
        c.globalAlpha = shape === "area" ? 0.35 : 1;
        if (shape === "area") c.fillRect(at + 2, middle - 5, 10, 10);
        else c.fillRect(at, middle - 1, 14, 2);
        c.globalAlpha = 1;
        say(shown, at + 20, middle);
      });
    }
    for (const { scale: s } of scalesOf(figure)) {
      const [low, high] = s.domain.map(words);
      const named = shorten(c, `${s.label}  ${low}`.trim(), room - 200);
      const widths = [named, high].map((value) => c.measureText(value).width);
      place(widths[0] + widths[1] + 136, (at, middle) => {
        say(named, at, middle);
        for (let k = 0; k < 120; k++) {
          c.fillStyle = rampColor(k / 119, theme.dark);
          c.fillRect(at + widths[0] + 8 + k, middle - 5, 1.5, 10);
        }
        say(high, at + widths[0] + 136, middle);
      });
    }
    y += (x > EDGE ? 18 : 0) + 6;
    for (const panel of panels) {
      const box = panel.canvas.getBoundingClientRect();
      if (draw) panel.into(c, { scale, theme, colours }, EDGE + box.left - from.left, y + box.top - from.top, box.width, box.height);
    }
    y += from.height + 8;
    for (const line of figure.card ?? []) text(line, "12px", 17, theme.ink);
    text(figure.note, "12px", 17, theme.ink2);
    return y + EDGE - 4;
  };
  const height = Math.ceil(write(false));
  scale = Math.min(2, Math.sqrt(MOST_PIXELS / (width * height)));
  canvas.width = Math.floor(width * scale);
  canvas.height = Math.floor(height * scale);
  c.scale(scale, scale);
  c.fillStyle = theme.surface;
  c.fillRect(0, 0, width, height);
  write(true);
  return canvas;
}

/** The panels whose colour bars are shown: each scale once. */
const scalesOf = ({ panels }) => panels.filter(({ scale }, k) => scale && panels.findIndex((other) => JSON.stringify(other.scale) === JSON.stringify(scale)) === k);

// ---------------------------------------------------------------- a figure

/**
 * The figure as an element, or what is wrong with it. `charts`: the list its
 * panels join, to be drawn again in other colours; `save(name, data, type)`
 * gives the person a file. The panels are drawn as they come near what one
 * sees, and given back when they are far.
 */
export function drawFigure(figure, { charts = [], save }) {
  const fault = faultOf(figure);
  if (fault) return element("pre", "error", `This figure cannot be drawn: ${fault}.`);
  styled();
  const wrap = element("div", "figure");
  if (figure.title) wrap.append(element("p", "plot-title", figure.title));
  if (figure.subtitle) wrap.append(element("p", "code-status", figure.subtitle));
  const legend = element("div", "plot-legend");
  for (const { label, colour, shape } of figure.legend ?? []) {
    const [entry, key] = [element("span"), element("i", `key ${shape}`)];
    key.style.background = `var(${variable(colour)})`;
    entry.append(key, label);
    legend.append(entry);
  }
  for (const { scale } of scalesOf(figure)) {
    const entry = element("span");
    entry.append(`${scale.label} ${words(scale.domain[0])}`.trim(), element("i", "ramp"), words(scale.domain[1]));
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
    const told = [...(table && mark.names ? table.columns.filter(({ values }) => typeof values[row] !== "boolean" && words(values[row]) !== name).map((column) => [column.name, words(column.values[row])]) : []), ...MARKS[mark.mark].tip(hit, panel)];
    tip.replaceChildren(...(name ? [element("div", "tip-title", name)] : []), ...told.map(([label, value]) => {
      const line = element("div", "tip-row");
      line.append(element("span", "", label), element("strong", "", value));
      return line;
    }));
    const [x, y] = [panel.canvas.offsetLeft + panel.sx(hit.x), panel.canvas.offsetTop + panel.sy(hit.y)];
    const right = x + 14 + tip.offsetWidth <= wrap.clientWidth;
    tip.style.left = `${Math.max(0, right ? x + 14 : x - 14 - tip.offsetWidth)}px`;
    tip.style.top = `${Math.max(0, y - 14 - tip.offsetHeight)}px`;
    if (panel.kept) aloud.textContent = [name, ...told.map((pair) => pair.join(" "))].filter(Boolean).join(", ");
  };
  const panels = figure.panels.map((panel) => {
    const canvas = element("canvas", "chart");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", [panel.title, figure.says].filter(Boolean).join(". "));
    grid.append(canvas);
    return new Panel(canvas, panel, tell);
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
    give("Save picture (PNG)", () => pictureOf(figure, panels, grid).toBlob((picture) => picture && save(`${kind}.png`, picture, "image/png"), "image/png"));
    for (const table of tables) {
      const several = tables.length > 1;
      give(`Save numbers${several ? `: ${table.name}` : ""} (CSV)`, () => save(`${kind}${several ? `-${table.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : ""}.csv`, new Blob(csvOf(table)), "text/csv"));
    }
    more.append(...tables.map((table) => tableOf(table, tables.length > 1)));
  });
  wrap.append(more);
  return wrap;
}

#!/usr/bin/env node
// Figures (pw.plots, plot(figure)) in the Script cell of the page, by touch, at
// 768x1024 in light and 1024x768 in dark colours:
//   - what is drawn: the lines have the colours of their groups or of the
//     scale, break at a gap, keep a peak of one channel among 20,000, and lie
//     in the direction of the axis;
//   - points have the colour and the shape of their group; a limit is dashed,
//     and what lies outside has its name beside it; bars, intervals and the
//     line of equal values stand where their numbers say; predicted against
//     reference has equal axes, and the errors of each set under it;
//   - a map has the colours of its values at their places, is open where there is
//     none, names its rows, tells a tapped cell, and takes under 200 ms for
//     786 x 1000 cells; one selected variable of many is seen; an arrow ends where its numbers say, with its name there;
//     a logarithmic axis has its powers of ten at even steps; what is written in cells is seen on each;
//     a hollow point lets through what is behind it; a line over a map stands out from its colours;
//   - a tap 15 px beside a line or a point names its sample and its value, also
//     for who listens; the picture has a name, and the numbers stand in a table;
//   - the picture (PNG, with title, legend and note) and the numbers (CSV) that
//     are saved; the same picture without the figure on the page, in the other
//     colours, and made in a worker;
//   - among 300 lines the mean and its band are seen, in the picture too; an
//     ellipse has the name of its group; long names keep their ends, a number is
//     never broken or cut, on a narrow screen neither; a line of noise is drawn
//     in parts, which a browser does faster;
//   - the bands of an explanation are as wide as they are on the axis, the
//     pixels of a detection stand in their rows and columns;
//   - outputs keep their order; a run that is stopped keeps its figures, and
//     one whose output is cleared leaves none, also while figure.js still
//     loads; without it the figure is a sentence and its numbers;
//   - of 40 figures only those near what one sees hold a bitmap (Safari allows
//     a page only so many); in other colours all are drawn again;
//   - of several samples in one pixel the colours are mixed, and the axis says so;
//     a name that was cut says which one it is; figures give their memory back;
//   - what plot() refuses, and how; an example of the Library with figures.
//
//   NODE_PATH=$(npm root -g) node tools/check_figures_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// The numbers of a figure are checked in tools/check_plots.mjs. Exits non-zero
// on any failure.

import { readFileSync } from "node:fs";
import { MORE, csvOf, divergingColor } from "../web/figure.js";
import { rampColor } from "../web/plot.js";
import { loadEngine } from "./library_engine.mjs";
import { launchBrowser, servePage } from "./page_browser.mjs";
import { onScreen } from "./page_stages.mjs";
import { idle } from "./saved_analyses.mjs";

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "";
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
const read = (path) => readFileSync(new URL(`../web/${path}`, import.meta.url), "utf8");
const pw = await loadEngine();
const beer = pw.Dataset.fromStudy(JSON.parse(read("data/beer.json")));
const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];
const sections = [];
const section = (name, run) => sections.push([name, run]);
const SIZES = [{ viewport: { width: 768, height: 1024 }, colorScheme: "light" }, { viewport: { width: 1024, height: 768 }, colorScheme: "dark" }];

/** The colours of a scheme, by name: those of style.css and of figure.js. */
const COLOURS = Object.fromEntries(["light", "dark"].map((scheme, k) => {
  const css = read("style.css");
  const block = k ? css.slice(css.indexOf('[data-theme="dark"]')) : css;
  const of = (name) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(block)[1];
  return [scheme, { 1: of("series-1"), 2: of("series-2"), 3: of("series-3"), ...Object.fromEntries(MORE[scheme].map((hex, i) => [i + 4, hex])), missing: of("axis"), zero: of("axis"), limit: of("ink-2"), ink: of("ink"), surface: of("surface") }];
}));

/** A page at rest; `expected`: errors it may log. */
const go = async (options = SIZES[1], { expected = null, prepare = null } = {}) => {
  const context = await browser.newContext({ hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true, serviceWorkers: "block", ...options });
  const page = await context.newPage();
  const note = (text) => !expected?.test(text) && errors.push(text);
  page.on("pageerror", (error) => note(error.message));
  page.on("console", (message) => message.type() === "error" && note(message.text()));
  await prepare?.(page);
  await page.goto(origin);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  return page;
};
const END = /Done|Stopped with/;
const status = (page) => page.textContent("#script-status");
const start = async (page, code) => {
  await onScreen(page, "#script");
  await page.fill("#script", code);
  await page.locator("#script-run").tap();
};
/** What scripts here begin with: made-up spectra of flat lines, `at` their heights, on an axis from 0 to 100. */
const MADE = `const pw = await import("./patworks.js");
await pw.load();
const flat = (at, { cols = 101, axis = Float64Array.from({ length: cols }, (_, j) => (100 * j) / (cols - 1)), value = (i) => at[i], roles = at.map(() => "calibration") } = {}) =>
  new pw.Dataset({ name: "flat", axis, axisName: "place", axisUnit: "mm", X: Float64Array.from({ length: at.length * cols }, (_, k) => value(Math.floor(k / cols), k % cols)), y: Float64Array.from(at), ids: at.map((_, i) => \`F\${i + 1}\`), roles, sourceRows: at.map((_, i) => i), responseName: "height" });
`;
/** Run a script to its end and until its figures stand. */
const run = async (page, code) => {
  await start(page, MADE + code);
  await page.waitForFunction((end) => new RegExp(end).test(document.getElementById("script-status").textContent), END.source, { timeout: 60000 });
  await page.waitForFunction(() => [...document.querySelectorAll("#script-output > div")].every((box) => box.childElementCount), null, { timeout: 30000 });
  await page.waitForTimeout(100); // (they are drawn as they come near)
};
/** A figure brought on screen: its n-th canvas. */
const canvasOf = async (page, n = 0) => {
  const canvas = page.locator("#script-output .figure canvas").nth(n);
  await canvas.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.waitForFunction((k) => document.querySelectorAll("#script-output .figure canvas")[k].width > 0, n, { timeout: 10000 });
  await page.waitForTimeout(50);
  return canvas;
};
/** How many pixels of a canvas have each of these colours, exactly. */
const pixels = (canvas, colours) =>
  canvas.evaluate((element, wanted) => {
    const { data } = element.getContext("2d").getImageData(0, 0, element.width, element.height);
    const counts = Object.fromEntries(Object.keys(wanted).map((name) => [name, 0]));
    const of = new Map(Object.entries(wanted).map(([name, hex]) => [parseInt(hex.slice(1), 16), name]));
    for (let k = 0; k < data.length; k += 4) {
      const name = of.get((data[k] << 16) | (data[k + 1] << 8) | data[k + 2]);
      if (name) counts[name]++;
    }
    return counts;
  }, colours);
/** Where a colour stands in the column at the share `at` of the width: the CSS px from the top of each run of it. */
const heights = (canvas, hex, at) =>
  canvas.evaluate((element, [wanted, share]) => {
    const scale = element.width / element.clientWidth;
    const { data } = element.getContext("2d").getImageData(Math.floor(element.width * share), 0, 1, element.height);
    const found = [];
    for (let y = 0; y < element.height; y++) {
      if (((data[4 * y] << 16) | (data[4 * y + 1] << 8) | data[4 * y + 2]) !== parseInt(wanted.slice(1), 16)) continue;
      if (found.at(-1)?.[1] === y - 1) found.at(-1)[1] = y;
      else found.push([y, y]);
    }
    return found.map(([a, b]) => (a + b) / 2 / scale);
  }, [hex, at]);
/** The patches of a colour on a canvas, from left to right: where each stands in CSS px, and which shape it has, by how much of its box is filled and where. */
/** `near`: how far each channel may be from the colour, for a thin line that lies between two pixels. */
const patches = (canvas, hex, least = 40, near = 0) =>
  canvas.evaluate((element, [wanted, smallest, off]) => {
    const { width: w, height: h } = element;
    const { data } = element.getContext("2d").getImageData(0, 0, w, h);
    const colour = parseInt(wanted.slice(1), 16);
    const there = Uint8Array.from({ length: w * h }, (_, k) => data[4 * k + 3] > 0 && [16, 8, 0].every((shift, c) => Math.abs(data[4 * k + c] - ((colour >> shift) & 255)) <= off));
    const scale = w / element.clientWidth;
    const found = [];
    for (let start = 0; start < w * h; start++) {
      if (!there[start]) continue;
      const patch = [];
      const open = [start];
      there[start] = 0;
      while (open.length) {
        const k = open.pop();
        patch.push([k % w, Math.floor(k / w)]);
        for (const next of [k - 1, k + 1, k - w, k + w]) if (there[next]) (there[next] = 0), open.push(next);
      }
      if (patch.length < smallest) continue;
      // (A wide bar has more pixels than a call takes arguments.)
      const [left, right, top, bottom] = patch.reduce(([l, r, t, b], [x, y]) => [Math.min(l, x), Math.max(r, x), Math.min(t, y), Math.max(b, y)], [Infinity, -Infinity, Infinity, -Infinity]);
      const filled = patch.length / ((right - left + 1) * (bottom - top + 1));
      const upper = patch.filter(([, y]) => y < (top + bottom) / 2).length / patch.length;
      found.push({ x: (left + right + 1) / 2 / scale, y: (top + bottom + 1) / 2 / scale, w: (right - left + 1) / scale, h: (bottom - top + 1) / scale, shape: filled > 0.9 ? "square" : filled > 0.7 ? "circle" : upper < 0.4 ? "triangle" : "diamond" });
    }
    return found.sort((a, b) => a.x - b.x);
  }, [hex, least, near]);
/** A saved picture as pixels: its size in CSS px, its corner, and how many of each colour it has. */
const inPicture = (page, png, colours) =>
  page.evaluate(async ([data, wanted]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d");
    c.drawImage(bitmap, 0, 0);
    const { data: pixels } = c.getImageData(0, 0, bitmap.width, bitmap.height);
    const hex = (k) => `#${[0, 1, 2].map((part) => pixels[k + part].toString(16).padStart(2, "0")).join("")}`;
    const counts = {};
    for (let k = 0; k < pixels.length; k += 4) counts[hex(k)] = (counts[hex(k)] ?? 0) + 1;
    return { size: [bitmap.width / 2, bitmap.height / 2], corner: hex(0), counts: Object.fromEntries(Object.entries(wanted).map(([name, value]) => [name, counts[value] ?? 0])) };
  }, [png, colours]);
/** How many lines of a colour cross more than half of a saved picture. */
const linesInPicture = (page, png, hex) =>
  page.evaluate(async ([data, wanted]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d");
    c.drawImage(bitmap, 0, 0);
    let [lines, before] = [0, false];
    for (let y = 0; y < bitmap.height; y++) {
      const { data: row } = c.getImageData(0, y, bitmap.width, 1);
      let own = 0;
      for (let k = 0; k < row.length; k += 4) own += ((row[k] << 16) | (row[k + 1] << 8) | row[k + 2]) === parseInt(wanted.slice(1), 16);
      const crosses = own > bitmap.width / 2;
      lines += crosses && !before;
      before = crosses;
    }
    return lines;
  }, [png, hex]);
/** The share (in %) of the columns of pixels from one share of the width to another in which something has one of these colours, or lies within `near` of it. */
const columnsWith = (canvas, hex, from, to, near = 0) =>
  canvas.evaluate((element, [wanted, first, last, off]) => {
    const colour = [1, 3, 5].map((k) => parseInt(wanted.slice(k, k + 2), 16));
    const [x, w] = [Math.round(element.width * first), Math.round(element.width * (last - first))];
    // (Without the axis under it, and what is written there.)
    const h = element.height - Math.round((60 * element.width) / element.clientWidth);
    const { data } = element.getContext("2d").getImageData(x, 0, w, h);
    let columns = 0;
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) if (data[4 * (j * w + i) + 3] > 200 && colour.every((v, c) => Math.abs(data[4 * (j * w + i) + c] - v) <= off)) { columns++; break; }
    return Math.round((100 * columns) / w);
  }, [hex, from, to, near]);
/** Note what is written on canvases from now on ({ text, canvas width and right end in CSS px }), and how far each stroke goes up and down (in px of its canvas). */
const listen = (page) =>
  page.evaluate(() => {
    const own = CanvasRenderingContext2D.prototype;
    const { fillText, beginPath, moveTo, lineTo, stroke } = own;
    globalThis.canvasNotes = { texts: [], upright: [], strokes: [] };
    own.fillText = function (text, x, ...rest) {
      const { a, b, e } = this.getTransform();
      const wide = this.measureText(text).width;
      if (b) globalThis.canvasNotes.upright.push(text);
      else globalThis.canvasNotes.texts.push({ text, right: (x + (this.textAlign === "center" ? wide / 2 : this.textAlign === "right" ? 0 : wide)) + e / a, room: this.canvas.width / a });
      return fillText.call(this, text, x, ...rest);
    };
    own.beginPath = function () { this.way = 0; return beginPath.call(this); };
    own.moveTo = function (x, y) { this.last = y; return moveTo.call(this, x, y); };
    own.lineTo = function (x, y) { this.way += Math.abs(y - (this.last ?? y)); this.last = y; return lineTo.call(this, x, y); };
    own.stroke = function (...given) { if (this.way) globalThis.canvasNotes.strokes.push(this.way); return stroke.apply(this, given); };
  });
/** What was noted, and nothing from here on. */
const noted = (page) => page.evaluate(() => Object.fromEntries(Object.entries(globalThis.canvasNotes).map(([name, list]) => [name, list.splice(0)])));
/** Texts of the page that stand in more lines than one, among those that a selector finds. */
const broken = (page, selector) =>
  page.$$eval(selector, (list) => list.filter((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1;
  }).map((element) => element.textContent));
const tapAt = async (page, canvas, share, y) => {
  const box = await canvas.boundingBox();
  await page.touchscreen.tap(box.x + share * box.width, box.y + y);
  await page.waitForTimeout(60);
};
const tipOf = (page) => page.evaluate(() => [...document.querySelectorAll("#script-output .figure .tooltip")].filter((tip) => !tip.hidden).map((tip) => [...tip.querySelectorAll(".tip-title, .tip-row > *")].map((part) => part.textContent)));
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const errorTexts = (page) => page.$$eval("#script-output pre.error", (list) => list.map((pre) => pre.textContent));

// ----------------------------------------------------------- what is drawn
section("what is drawn", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `const beer = await pw.datasets.load("beer");
print("before");
const byRole = await pw.plots.spectra(beer, { colorBy: "role" });
plot(byRole);
print("between");
plot(await pw.plots.spectra(beer, { colorBy: "response" }));
print("after", byRole.says);`);
    check(`${at}: two figures and what is printed keep their order`, await page.$$eval("#script-output > *", (list) => list.map((child) => child.querySelector(".figure canvas") ? "figure" : child.textContent.split(" ")[0])), ["before", "figure", "between", "figure", "after"]);
    const canvas = await canvasOf(page);
    const seen = await pixels(canvas, colours);
    check(`${at}: the lines of the calibration and of the test set have the colours the page gives them, and no other series`, [seen[1] > 500, seen[3] > 500, seen[2], seen[4], seen[5], seen[6], seen[7]], [true, true, 0, 0, 0, 0, 0]);
    const says = await page.$eval("#script-output > :last-child", (line) => line.textContent.slice("after ".length));
    check(`${at}: the picture has a role and a name, the sentence that says what it shows`, await canvas.evaluate((element) => [element.getAttribute("role"), element.getAttribute("aria-label")]), ["img", says]);
    const words = await page.$$eval("#script-output .figure", (list) => list.map((figure) => [...figure.querySelectorAll(":scope > p:not(.visually-hidden)")].map((p) => p.textContent)));
    check(`${at}: title and what the data are stand over it`, words, [["Spectra", "beer (n = 60)"], ["Spectra", "beer (n = 60)"]]);
    check(`${at}: the legend names the groups, or the scale with its ends`, await page.$$eval("#script-output .figure .plot-legend", (list) => list.map((legend) => legend.textContent)), ["calibrationtest", `Original extract (% Plato) ${[Math.min(...beer.y), Math.max(...beer.y)].map((v) => +v.toPrecision(6)).join("")}`]);
    const second = await canvasOf(page, 1);
    const [low, high] = [Math.min(...beer.y), Math.max(...beer.y)];
    const dark = size.colorScheme === "dark";
    const hex = (color) => (color.startsWith("#") ? color : `#${color.match(/\d+/g).slice(0, 3).map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`);
    const scale = await pixels(second, Object.fromEntries(Array.from(beer.y, (v, i) => [beer.ids[i], hex(rampColor((v - low) / (high - low), dark))])));
    check(`${at}: on a scale each line has the colour of its value (${Object.values(scale).filter(Boolean).length} of 60 seen, the others are covered)`, Object.values(scale).filter(Boolean).length > 25);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    // All seven series and what is beyond them.
    await run(page, `plot(await pw.plots.spectra(flat([1, 2, 3, 4, 5, 6, 7, 8, 9, 0]), { colorBy: ["a", "b", "c", "d", "e", "f", "g", "h", "i", null] }));`);
    const ten = await canvasOf(page);
    const all = await pixels(ten, Object.fromEntries(Object.entries(colours).filter(([name]) => !["surface", "limit", "zero"].includes(name))));
    check(`${at}: seven groups have the seven series, those beyond and those without a value their greys`, Object.entries(all).filter(([name, count]) => name !== "ink" && count < 300), []);
    // (the x axis has that grey too: the line over it is the sample's)
    check(`${at}: ... the lowest line is the sample without one`, (await heights(ten, colours.missing, 0.5)).length, 2);
    check(`${at}: the legend says who is grey`, await page.$$eval("#script-output .plot-legend span", (list) => list.slice(-2).map((entry) => entry.textContent)), ["Other (2 groups)", "(missing)"]);
    await page.context().close();
  }
  const page = await go();
  const { 1: blue } = COLOURS.dark;
  await run(page, `plot(await pw.plots.spectra(flat([1], { value: (_, j) => (j > 40 && j < 60 ? NaN : 1) })));
const step = { cols: 2, axis: [100, 0], value: (_, j) => (j ? 0 : 1) };
plot(await pw.plots.spectra(flat([1], step)));
plot(await pw.plots.spectra(flat([1], { cols: 20000, value: (_, j) => (j === 7770 ? 1 : 0) })));`);
  const gap = await canvasOf(page, 0);
  check("a gap breaks its line", [(await heights(gap, blue, 0.3)).length, (await heights(gap, blue, 0.53)).length, (await heights(gap, blue, 0.8)).length], [1, 0, 1]);
  check("... and the note says so", await page.$$eval("#script-output .figure", (list) => list[0].querySelector(".panels ~ p.code-status").textContent), "1 spectrum has gaps, where its line breaks.");
  const falling = await canvasOf(page, 1);
  const [[left], [right]] = [await heights(falling, blue, 0.2), await heights(falling, blue, 0.9)];
  check("an axis that falls in the data falls on screen: its high end is on the left", left < right, true);
  const peak = await canvasOf(page, 2);
  const top = await peak.evaluate((element, hex) => {
    const { data } = element.getContext("2d").getImageData(0, 0, element.width, element.height);
    for (let k = 0; k < data.length; k += 4) if (((data[k] << 16) | (data[k + 1] << 8) | data[k + 2]) === parseInt(hex.slice(1), 16)) return [Math.floor(k / 4 / element.width) / element.height, ((k / 4) % element.width) / element.width];
    return null;
  }, blue);
  check("a peak of one channel among 20,000 is drawn, at its height and its place", [top?.[0] < 0.12, top?.[1] > 0.4 && top?.[1] < 0.46], [true, true]);
  await run(page, `plot(await pw.plots.spectra(flat([1], { value: (_, j) => (j === 50 ? 1 : NaN) })));`);
  const [dot] = await patches(await canvasOf(page), blue, 4);
  check("a value between two gaps is a dot that can be seen", [dot?.w >= 4, dot?.h >= 4, dot?.w <= 7], [true, true, true]);
  await listen(page);
  const ways = [];
  for (const height of ["Math.sin(j / 40)", "Math.sin(j * j)"]) {
    await run(page, `plot(await pw.plots.spectra(flat([1], { cols: 900, value: (_, j) => ${height} })));`);
    await canvasOf(page);
    ways.push(Math.max(...(await noted(page)).strokes) / (290 - 54)); // (in heights of the plot)
  }
  check("a smooth line is one stroke, one of noise several, none of them longer than nine times the plot", [ways[0] > 6, ways[1] > 6, ways[1] < 9], [true, true, true]);
  await page.context().close();
});

section("among many lines", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const { ink } = COLOURS[size.colorScheme];
    const page = await go(size);
    // 300 flat lines at 0, 1, ..., 299: their mean is 149.5, one standard deviation 86.7.
    await run(page, `const figure = await pw.plots.spectra(flat(Array.from({ length: 300 }, (_, i) => i)));
plot(figure);
print("domain", ...figure.panels[0].y.domain);`);
    const canvas = await canvasOf(page);
    const [low, high] = (await page.$eval("#script-output > :last-child", (line) => line.textContent)).split(" ").slice(1).map(Number);
    const sd = Math.sqrt((300 * 301) / 12);
    const rows = await heights(canvas, ink, 0.6);
    // (The plot is 12 px from the top and 42 px from the bottom of its canvas.)
    const plot = (await canvas.evaluate((element) => element.clientHeight)) - 54;
    const wanted = [149.5 + sd, 149.5, 149.5 - sd].map((v) => 12 + ((high - v) / (high - low)) * plot);
    check(`${at}: the mean of 300 lines and one standard deviation on either side are seen over them, where their numbers are`, [rows.length, rows.every((y, k) => Math.abs(y - wanted[k]) < 1)], [3, true]);
    check(`${at}: ... with a key each`, await page.$$eval("#script-output .plot-legend span", (list) => list.map((entry) => [entry.querySelector("i").className, entry.textContent])), [["key line", "Mean of all 300"], ["key band", "± 1 SD of all"]]);
    const png = await page.evaluate(async () => {
      const pw = await import("./patworks.js");
      await pw.load();
      const { figurePNG } = await import("./figure.js");
      const flat = new pw.Dataset({ name: "flat", axis: Float64Array.of(0, 1), axisName: "place", axisUnit: "mm", X: Float64Array.from({ length: 600 }, (_, k) => k >> 1), y: new Float64Array(300), ids: Array.from({ length: 300 }, (_, i) => `F${i}`), roles: Array(300).fill("calibration"), sourceRows: Array.from({ length: 300 }, (_, i) => i), responseName: "height" });
      const blob = await figurePNG(await pw.plots.spectra(flat), { theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" });
      return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(""));
    });
    check(`${at}: ... in the picture too`, await linesInPicture(page, png, ink), 3);
    await page.context().close();
  }
});

// ------------------------------------------------------ points and limits
/** For scripts: what scores() reads of a PCA, with scores of ours, and what one can make of the calibration. */
const SCORES = `const holding = (rows, more = {}) => ({ transformLatent: async () => ({ scores: Float64Array.from(rows.flat()) }), scores: Float64Array.from(rows.flat()), numComponentsFitted: rows[0].length, trainIds: rows.map((_, i) => \`P\${i + 1}\`), ...more });
const ring = Array.from({ length: 24 }, (_, i) => [Math.cos((2 * Math.PI * i) / 24), Math.sin((2 * Math.PI * i) / 24)]);
`;
section("points and limits", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `${SCORES}const nine = Array.from({ length: 9 }, (_, k) => [k, 0]);
plot(await pw.plots.scores(holding(nine), { ellipse: false, colorBy: nine.map(([k]) => \`group \${k + 1}\`) }));
plot(await pw.plots.scores(holding([[0, 0], [1, 0], [2, 0], [3, 0]]), { ellipse: false, colorBy: ["calibration", "validation", "test", null] }));`);
    const nine = await canvasOf(page, 0);
    const found = [];
    for (const k of [1, 2, 3]) found.push(...(await patches(nine, colours[k])).map(({ x, y, shape }) => ({ x, y, look: `${k} ${shape}` })));
    found.sort((a, b) => a.x - b.x);
    check(`${at}: nine groups of points have three colours and four shapes, no two the same`, found.map(({ look }) => look), ["1 circle", "2 square", "3 triangle", "1 square", "2 triangle", "3 diamond", "1 triangle", "2 diamond", "3 circle"]);
    const steps = found.slice(1).map(({ x }, k) => x - found[k].x);
    check(`${at}: ... each where its scores say, in one row and evenly apart`, [Math.max(...steps) - Math.min(...steps) < 1, Math.max(...found.map(({ y }) => y)) - Math.min(...found.map(({ y }) => y)) < 2], [true, true]);
    check(`${at}: the legend has their shapes`, await page.$$eval("#script-output .figure .plot-legend", (list) => [...list[0].querySelectorAll("i")].map((key) => key.className.replace("key ", ""))), ["circle", "square", "triangle", "square", "triangle", "diamond", "triangle", "diamond", "circle"]);
    const parts = await canvasOf(page, 1);
    check(`${at}: calibration, validation and test have theirs, and the sample without one is grey`, await Promise.all([1, 2, 3].map(async (k) => (await patches(parts, colours[k])).map(({ shape }) => shape))), [["circle"], ["triangle"], ["diamond"]]);
    // 24 samples on a circle around two in the middle; one far away.
    await run(page, `${SCORES}const given = [...ring, [0.02, 0], [9, 0]];
const model = holding(ring);
const own = flat(given.map(() => 0), { cols: 2 });
const all = Float64Array.from(given.flat());
model.transformLatent = async () => ({ scores: all });
const figure = await pw.plots.scores(model, own);
plot(figure);
plot(await pw.plots.scores(holding([...ring, ...ring.map(([x, y]) => [x + 5, y])]), { ellipse: "group", colorBy: Array.from({ length: 48 }, (_, i) => (i < 24 ? "left" : "right")) }));
print("limit", figure.info.t2Limit, figure.info.ellipseRadii[0], ...figure.panels[0].x.domain);`);
    const limited = await canvasOf(page, 0);
    const [, radius, from, to] = (await page.$eval("#script-output > :last-child", (line) => line.textContent)).split(" ").slice(1).map(Number);
    const [far] = (await patches(limited, colours[1])).slice(-1);
    const middle = (await patches(limited, colours[1])).find(({ y, x }, _, list) => Math.abs(y - far.y) < 1.5 && x > list[0].x + 10 && x < far.x - 10);
    check(`${at}: the middle and the far sample stand in one row`, Boolean(middle));
    // (9 - 0.02 between the two in the data)
    const unit = (far.x - middle.x) / 8.98;
    const dashes = await patches(limited, colours.limit, 6);
    const edge = (await patches(limited, colours.limit, 6, 60)).filter(({ y }) => Math.abs(y - far.y) < 12).map(({ x }) => (x - middle.x) / unit + 0.02);
    check(`${at}: the limit crosses their row at its radius on either side, within a pixel`, [edge.some((v) => Math.abs(v - radius) < 1.5 / unit), edge.some((v) => Math.abs(v + radius) < 1.5 / unit), from < -radius && to > 9], [true, true, true]);
    check(`${at}: ... in dashes`, dashes.filter(({ x, w }) => Math.abs(x - middle.x) < 1.4 * radius * unit && w < 12).length > 10);
    const beside = (await patches(limited, colours.limit, 4)).filter(({ x, y }) => Math.abs(y - far.y) < 9 && Math.abs(x - far.x) < 36 && Math.abs(x - far.x) > 6);
    check(`${at}: the name of the sample outside stands beside it, and none at the others`, [beside.length > 0, await page.evaluate(() => document.querySelector("#script-output .figure canvas").getAttribute("aria-label").includes("1 is outside the 95 % limit: F26"))], [true, true]);
    await tapAt(page, limited, 0, 0);
    check(`${at}: no tip where nothing is near`, await tipOf(page), []);
    const box = await limited.boundingBox();
    await page.touchscreen.tap(box.x + far.x - 11, box.y + far.y + 11);
    await page.waitForTimeout(60);
    check(`${at}: 15 px beside a point its sample is named, with its scores and where it lies`, (await tipOf(page))[0], ["F26", "PC1", "9", "PC2", "0", "Outside limit", "yes"]);
    check(`${at}: ... and said to who listens`, await page.$eval("#script-output .figure [aria-live]", (line) => line.textContent), "F26, PC1 9, PC2 0, Outside limit yes");
    check(`${at}: ... with ink around the point`, (await patches(limited, colours.ink, 20)).some(({ x, y, w }) => Math.hypot(x - far.x, y - far.y) < 2 && w < 24));
    await page.touchscreen.tap(box.x + middle.x + radius * unit, box.y + far.y);
    await page.waitForTimeout(60);
    const near = await tipOf(page);
    check(`${at}: a tap on the limit names a sample within reach or none, never the limit`, !near.length || /^F\d+$/.test(near[0][0]));
    const grouped = await canvasOf(page, 1);
    const bands = await Promise.all([1, 2].map(async (k) => (await patches(grouped, colours[k], 6)).filter(({ w, h }) => Math.max(w, h) < 8.5 && Math.min(w, h) < 7).map(({ x }) => x)));
    check(`${at}: the ellipse of each group is dashed in its colour`, [bands.map((list) => list.length > 12), Math.max(...bands[0]) < Math.min(...bands[1])], [[true, true], true]);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    // One component: over the number of the sample.
    await run(page, `${SCORES}plot(await pw.plots.scores(holding(ring.map(([x]) => [x]))));`);
    const lone = await canvasOf(page);
    const lines = (await patches(lone, colours.limit, 6)).filter(({ w, h }) => w > 4 && w < 7.5 && h < 3).map(({ y }) => Math.round(y));
    const counts = [...new Set(lines)].map((y) => lines.filter((other) => Math.abs(other - y) <= 1).length).filter((count) => count > 20);
    check(`${at}: one component has its limit as a dashed line on either side`, [counts.length >= 2, Math.max(...lines) - Math.min(...lines) > 200], [true, true]);
    await page.context().close();
  }
});

/** The width of an iPad beside another app, where little room is left. */
const NARROW = { viewport: { width: 375, height: 812 }, colorScheme: "light" };
const CLASSES = `const holding = (rows, more = {}) => ({ transformLatent: async () => ({ scores: Float64Array.from(rows.flat()) }), scores: Float64Array.from(rows.flat()), numComponentsFitted: rows[0].length, trainIds: rows.map((_, i) => \`P\${i + 1}\`), ...more });
const around = (x, y, r) => Array.from({ length: 12 }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / 12), y + r * Math.sin((2 * Math.PI * i) / 12)]);
`;
section("ellipses with names", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const page = await go(size);
    await listen(page);
    // Five groups in three colours; around the last, a wide one, there is a sample at its ellipse.
    await run(page, `${CLASSES}const groups = ["oats", "rye", "maize", "wheat", "barley"];
const places = [[0, 0, 0.5], [4, 0, 0.5], [0, 4, 0.5], [4, 4, 0.5], [2, 2, 0.3]];
const figure = await pw.plots.scores(holding(places.flatMap((place) => around(...place))), { colorBy: Array.from({ length: 60 }, (_, i) => groups[Math.floor(i / 12)]), ellipse: "group" });
plot(figure);
const [{ x, y }] = figure.panels;
print("at", ...x.domain, ...y.domain, figure.info.ellipses[3].center[0], figure.info.ellipses[3].center[1], figure.info.ellipses[3].width / 2);`);
    const canvas = await canvasOf(page);
    const { texts } = await noted(page);
    check(`${at}: each of five ellipses in three colours has the name of its group`, ["oats", "rye", "maize", "wheat", "barley"].filter((name) => !texts.some(({ text }) => text === name)), []);
    const [x0, x1, y0, y1, cx, cy, radius] = (await page.$eval("#script-output > :last-child", (line) => line.textContent)).split(" ").slice(1).map(Number);
    // Where the plot stands: from its grid lines, whose left end is the y axis.
    const box = await canvas.boundingBox();
    const place = await page.evaluate(async () => {
      const { width, height } = document.querySelector("#script-output .figure canvas").getBoundingClientRect();
      return { width, height };
    });
    const { left, right } = await canvas.evaluate((element) => {
      const { data } = element.getContext("2d").getImageData(0, element.height - 2 * 42, element.width, 1);
      const scale = element.width / element.clientWidth;
      const drawn = Array.from({ length: element.width }, (_, x) => x).filter((x) => data[4 * x + 3] > 200 && data[4 * x] < 235);
      return { left: drawn[0] / scale, right: (drawn.at(-1) + 1) / scale };
    });
    const [sx, sy] = [(v) => box.x + left + ((v - x0) / (x1 - x0)) * (right - left), (v) => box.y + 12 + ((y1 - v) / (y1 - y0)) * (place.height - 54)];
    await page.touchscreen.tap(sx(cx - radius) - 14, sy(cy)); // (within 22 px of the ellipse, and not of the sample inside it, also where wide letters leave the plot less room)
    await page.waitForTimeout(60);
    const [tip] = await tipOf(page);
    check(`${at}: a tap on an ellipse, away from the samples, names it with the size of its group`, tip?.slice(0, 3), ["Ellipse of wheat", "N", "12"]);
    // Above its highest sample, P40: between that and the ellipse, nearer to this and within reach of both.
    const [sample, edge] = [sy(cy + 0.5), sy(cy + radius)];
    await page.touchscreen.tap(sx(cx), sample + 0.65 * (edge - sample));
    await page.waitForTimeout(60);
    check(`${at}: ... and where a sample is within reach too, the sample, though the ellipse is nearer`, [sample - edge > 15 && sample - edge < 33, (await tipOf(page))[0]?.[0]], [true, "P40"]);
    check(`${at}: the second table has the numbers of the ellipses`, await page.evaluate(async () => {
      document.querySelector("#script-output .figure summary").click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return [...document.querySelectorAll("#script-output .figure caption")].map((caption) => caption.textContent);
    }), ["Scores", "Ellipses"]);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

section("long names and numbers", async () => {
  const LONG = "Content of protein in the dried and milled grain by the reference method of the laboratory";
  for (const size of [NARROW, SIZES[0]]) {
    const at = `${size.viewport.width} px`;
    const page = await go(size);
    await listen(page);
    await run(page, `const name = ${JSON.stringify(LONG)};
const some = flat([10, 20, 30].map((v) => v + 1 / 3), { value: (i) => -1234.56 * (i + 1), axis: Float64Array.from({ length: 101 }, (_, j) => 10000 * j) });
plot(await pw.plots.spectra(new pw.Dataset({ ...some, responseName: name, axisName: name }), { colorBy: "response" }));`);
    const canvas = await canvasOf(page);
    check(`${at}: the numbers at the ends of a scale stand whole beside a long name`, [await broken(page, "#script-output .plot-legend .number .number"), await page.$$eval("#script-output .plot-legend .number .number", (list) => list.map((part) => part.textContent)), await sideways(page)], [[], ["10.3333", "30.3333"], 0]);
    check(`${at}: ... and leave the name the width of the figure`, await page.$eval("#script-output .plot-legend .scale", (entry) => entry.getBoundingClientRect().height) <= 90, true);
    // Between the last value and the end of the axis no number is cut: all that is written lies on the canvas.
    const cut = ({ texts }) => texts.filter(({ right, room }) => room > 200 && right > room + 0.5).map(({ text }) => text);
    const seen = await noted(page);
    check(`${at}: nothing that is written on the canvas is cut at its right end, the last number of the axis neither`, [cut(seen), seen.texts.some(({ text }) => text === "1000000")], [[], true]);
    await tapAt(page, canvas, 0.35, await canvas.evaluate((element) => element.clientHeight / 2));
    check(`${at}: a tip beside a long name writes its numbers whole`, [await broken(page, "#script-output .tooltip .number"), (await tipOf(page))[0]?.filter((_, k) => k === 2 || k === 6)], [[], ["20.3333", "−2469.12"]]);
    // Two lines, at the bottom and at the top: the tip of the upper is short and stands to the right, where that of the lower has too little room.
    await run(page, `plot(await pw.plots.spectra(new pw.Dataset({ ...flat([1, 3]), ids: ["Batch 7 of the north wing, second dryer", "a"] })));`);
    const two = await canvasOf(page);
    const high = await two.evaluate((element) => element.clientHeight - 54);
    const measured = [];
    for (const taps of [[[0.3, 0.95]], [[size === NARROW ? 0.5 : 0.75, 0.05], [0.3, 0.95]]]) {
      await tapAt(page, two, 0.5, 12 + high / 2); // (nothing is there: it goes)
      for (const [share, down] of taps) await tapAt(page, two, share, 12 + high * down);
      measured.push(await page.$eval("#script-output .figure .tooltip", (tip) => [tip.hidden, ...["left", "top", "width", "height"].map((side) => Math.round(tip.getBoundingClientRect()[side]))]));
    }
    check(`${at}: a tip has the place and the size that it has without the one before it`, [measured[0][0], measured[1]], [false, measured[0]]);
    // In a picture of the least width.
    await page.evaluate(async (name) => {
      const pw = await import("./patworks.js");
      await pw.load();
      const { figurePNG } = await import("./figure.js");
      const d = new pw.Dataset({ name: "d", axis: Float64Array.of(0, 1000000), axisName: "place", axisUnit: "", X: Float64Array.of(1, 2, 3, 4), y: Float64Array.of(0.123456, 7.65432), ids: ["a", "b"], roles: ["test", "test"], sourceRows: [0, 1], responseName: name });
      await figurePNG(await pw.plots.spectra(d, { colorBy: "response" }), { width: 320 });
    }, LONG);
    const picture = await noted(page);
    check(`${at}: a picture 320 px wide shortens the name of the scale, and writes both of its numbers`, [picture.texts.some(({ text }) => /^Content of protein .*…$/.test(text)), picture.texts.filter(({ text }) => ["0.123456", "7.65432"].includes(text)).length, cut(picture)], [true, 2, []]);
    check(`${at}: ... with the last number of its axis`, picture.texts.some(({ text }) => /^1.?000.?000$|^1e6$|^1000000$/.test(text)), true);
    // A label of the legend that is wider goes on in the next line, as the title does.
    await page.evaluate(async (name) => {
      const { figurePNG } = await import("./figure.js");
      await figurePNG({ figure: 1, kind: "k", says: "s", panels: [{ x: { label: "x", domain: [0, 1] }, y: { label: "y", domain: [0, 1] }, marks: [{ mark: "rule", axis: "y", at: 0.5 }] }], legend: [{ label: `Same; below it ${name} is better`, colour: "reference", shape: "line" }, { label: "Other", colour: 1, shape: "circle" }] }, { width: 320 });
    }, LONG);
    const legend = (await noted(page)).texts.map(({ text }) => text);
    check(`${at}: ... and all of a long label in the legend`, [legend.join(" ").includes(`Same; below it ${LONG} is better`), legend.includes("Other"), legend.some((text) => text.includes("…"))], [true, true, false]);
    // Samples outside whose long names differ at their ends, or in their middle.
    await run(page, `${SCORES}const names = { ends: (k) => \`2026-03-14 dryer 3 position A below the second window, repeat \${1001 + k}\`, middle: (k) => \`2026-03-14 dryer 3 position A, sample \${1001 + k} of the first campaign, below the second window\` };
for (const name of Object.values(names)) plot(await pw.plots.scores(holding(ring), new pw.Dataset({ ...flat([0, 0, 0], { cols: 2 }), ids: [0, 1, 2].map(name) }), { ellipse: true }).catch((error) => error));`.replace("holding(ring)", "holding(ring, { transformLatent: async () => ({ scores: Float64Array.of(9, 0, 9, 4, 9, -4) }) })"));
    for (const [k, what] of ["at their ends", "in their middle"].entries()) {
      await canvasOf(page, k);
      if (!k) await noted(page);
    }
    await page.evaluate(() => (document.documentElement.dataset.theme = "dark")); // (all are drawn again)
    await page.waitForTimeout(400);
    const { texts } = await noted(page);
    const written = [...new Set(texts.map(({ text }) => text).filter((text) => text.includes("…")))];
    const own = (found) => [1001, 1002, 1003].map((number) => written.filter(found(number)).length);
    check(`${at}: names that differ at their ends keep them`, own((number) => (text) => text.endsWith(`repeat ${number}`)), [1, 1, 1]);
    check(`${at}: ... and those that differ in their middle are told apart`, own((number) => (text) => text.includes(`${number} `)), [1, 1, 1]);
    await page.context().close();
  }
});

// ------------------------------------- bars, intervals and equal values
section("bars, intervals and equal values", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    // A figure by hand: no function makes these marks yet.
    await run(page, `const axis = (label, domain) => ({ label, domain });
plot({ figure: 1, kind: "example", title: "Bars", says: "Bars, intervals and the line of equal values.", panels: [
  { title: "Counts", x: axis("Value", [0, 5]), y: axis("Samples", [0, 10]), marks: [{ mark: "bars", at: [0.5, 1.5, 2.5, 3.5, 4.5], to: [2, 5, NaN, 8, 0.1], thick: 1, touching: true, names: ["one", "two", "three", "four", "five"] }] },
  { title: "Parts", x: axis("Share", [0, 10]), y: axis("Part", [0, 4]), marks: [{ mark: "bars", direction: "h", at: [1, 2, 3], to: [3, 6, 9], from: [0, 3, 6], colour: [1, 2, 3], names: ["a", "b", "c"] }] },
  { title: "Intervals", x: axis("Sample", [0, 4]), y: axis("Value", [0, 10]), marks: [{ mark: "rule", axis: "y", at: 5, colour: "limit", dash: true }, { mark: "errors", x: [1, 2, 3], y: [2, 5, 7], low: [1, 4, NaN], high: [3, 9, 8], colour: [1, 2, 3], names: ["S1", "S2", "S3"] }, { mark: "points", x: [1, 2, 3], y: [2, 5, 7], colour: [1, 2, 3], names: ["S1", "S2", "S3"] }] },
  { title: "Equal", x: axis("Reference", [0, 10]), y: axis("Predicted", [0, 5]), height: 420, aspect: "equal", marks: [{ mark: "rule", slope: 1, intercept: 0, colour: 1 }, { mark: "points", x: [1, 9, 1], y: [1, 1, 4], colour: 2 }] },
] });`);
    const counts = await canvasOf(page, 0);
    const bars = await patches(counts, colours[1]);
    const unit = bars[2]?.h / 8;
    check(`${at}: bars are as high as their numbers, and what has none has no bar`, [bars.length, bars.every(({ h }, k) => Math.abs(h - [2, 5, 8, 0.1][k] * unit) <= 1), Math.max(...bars.map(({ y, h }) => y + h / 2)) - Math.min(...bars.map(({ y, h }) => y + h / 2)) < 1.1], [4, true, true]);
    check(`${at}: bars that touch leave 2 px between them`, Math.abs(bars[1].x - bars[1].w / 2 - bars[0].x - bars[0].w / 2 - 2) <= 0.6);
    const box = await counts.boundingBox();
    await page.touchscreen.tap(box.x + bars[3].x, box.y + bars[3].y - 60);
    await page.waitForTimeout(60);
    check(`${at}: a tap above a bar of a hair's height names it`, (await tipOf(page))[0], ["five", "Value", "4.5", "Samples", "0.1"]);
    const flat = await canvasOf(page, 1);
    const across = await Promise.all([1, 2, 3].map(async (k) => (await patches(flat, colours[k]))[0]));
    check(`${at}: bars that lie start where they should, and are at most 24 px thick`, [across.map(({ w }) => Math.abs(w - across[0].w) <= 1), across.map(({ h }) => h <= 24.5), Math.abs(across[1].x - across[1].w / 2 - across[0].x - across[0].w / 2) <= 1, across[0].y > across[2].y], [[true, true, true], [true, true, true], true, true]);
    const intervals = await canvasOf(page, 2);
    // (The ring of a point parts its interval: from the highest to the lowest pixel of the colour.)
    const [first, second, third] = await Promise.all([1, 2, 3].map(async (k) => {
      const found = await patches(intervals, colours[k], 1);
      const [top, bottom] = [Math.min(...found.map(({ y, h }) => y - h / 2)), Math.max(...found.map(({ y, h }) => y + h / 2))];
      return { x: found[0].x + found[0].w / 2, y: (top + bottom) / 2, h: bottom - top };
    }));
    check(`${at}: an interval goes from its low to its high end; one without an end is not drawn, its point is`, [Math.abs(second.h / 5 - first.h / 2) < 1.5, third.h < 12], [true, true]);
    const spot = await intervals.boundingBox();
    await page.touchscreen.tap(spot.x + second.x + 12, spot.y + second.y - second.h / 2 + 4);
    await page.waitForTimeout(60);
    check(`${at}: a tap beside the end of an interval names its sample`, (await tipOf(page))[0], ["S2", "Sample", "2", "Value", "5"]);
    const equal = await canvasOf(page, 3);
    const dots = (await patches(equal, colours[2])).map(({ x, y }) => [x, y]).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const [low, high] = [dots.filter(([, y]) => Math.abs(y - dots[0][1]) < 2).sort((a, b) => a[0] - b[0]), dots.at(-1)];
    check(`${at}: with equal axes a unit is as long on both`, Math.abs((low[1][0] - low[0][0]) / 8 - (low[0][1] - high[1]) / 3) < 0.5);
    const line = await patches(equal, colours[1], 1);
    check(`${at}: ... and the line of equal values goes through the point (1, 1), up at 45 degrees`, [line.reduce((sum, { w }) => sum + w, 0) > 100, line.every(({ x, y, w, h }) => Math.abs(x - low[0][0] + (y - low[0][1])) < 2 && Math.abs(w - h) < 2)], [true, true]);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

/** The colour of a canvas at a place in CSS px, "#rrggbb". */
const colourAt = (canvas, x, y) =>
  canvas.evaluate((element, [left, top]) => {
    const scale = element.width / element.clientWidth;
    const [r, g, b] = element.getContext("2d").getImageData(Math.round(left * scale), Math.round(top * scale), 1, 1).data;
    return `rgb(${r},${g},${b})`;
  }, [x, y]);
/** How far the channels of two colours are apart. */
const apart = (a, b) => Math.max(...[a, b].map((colour) => colour.match(/\d+/g).map(Number)).reduce((one, other) => one.map((v, k) => Math.abs(v - other[k]))));
section("maps and arrows", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const dark = size.colorScheme === "dark";
    const page = await go(size);
    await listen(page);
    // Two rows of four cells, the first row at the top; one without a value. The axis falls, and its places are uneven.
    await run(page, `const map = { figure: 1, kind: "map", says: "A map.", title: "Map", panels: [{ height: 200, x: { label: "place", domain: [11, 0] }, y: { label: "row", domain: [2.5, 0.5], categories: ["upper", "lower"] }, scale: { map: "diverging", domain: [-2, 2], label: "value" }, marks: [{ mark: "cells", x: [9, 5, 3, 1], y: [1, 2], values: [-2, -1, 0, NaN, 2, 1, 0.5, -0.5] }] }], tables: [] };
plot(map);
const model = { transformLatent: () => null, numComponentsFitted: 2, axis: [1, 2, 3], scores: Float64Array.of(-10, -10, 10, 10), trainIds: ["low", "high"], loadings: Float64Array.of(1, 0, 0, -1, -0.5, 0.5), explainedVarianceRatio: [0.6, 0.4] };
const figure = await pw.plots.biplot(model, { variableLabels: ["across", "down", "aside"] });
plot(figure);
const [arrows] = figure.panels[0].marks.filter(({ mark }) => mark === "arrows");
print("at", ...figure.panels[0].x.domain, ...figure.panels[0].y.domain, ...arrows.x, ...arrows.y);`);
    const map = await canvasOf(page);
    const { texts } = await noted(page);
    check(`${at}: the rows have their names`, ["upper", "lower"].filter((name) => !texts.some(({ text }) => text === name)), []);
    const height = await map.evaluate((element) => element.clientHeight);
    // Where the map stands on its canvas: from the first to the last pixel near its lower end, where every cell has a value and nothing is written beside it.
    const [left, right] = await map.evaluate((element, surface) => {
      const { data } = element.getContext("2d").getImageData(0, Math.round((element.clientHeight - 50) * (element.width / element.clientWidth)), element.width, 1);
      const own = Array.from({ length: element.width }, (_, x) => x).filter((x) => data[4 * x + 3] > 0 && `#${[0, 1, 2].map((k) => data[4 * x + k].toString(16).padStart(2, "0")).join("")}` !== surface);
      return [own[0], own.at(-1) + 1].map((x) => x / (element.width / element.clientWidth));
    }, COLOURS[size.colorScheme].surface);
    const [top, bottom] = [12, height - 42];
    const place = (x) => right - (x / 11) * (right - left);
    const values = [[-2, -1, 0, NaN], [2, 1, 0.5, -0.5]];
    const wrong = [];
    for (const [row, list] of values.entries()) {
      for (const [k, value] of list.entries()) {
        const seen = await colourAt(map, place([9, 5, 3, 1][k]), top + ((row + 0.5) * (bottom - top)) / 2);
        const wanted = Number.isNaN(value) ? `rgb(${[1, 3, 5].map((i) => parseInt(COLOURS[size.colorScheme].surface.slice(i, i + 2), 16)).join(",")})` : divergingColor((value + 2) / 4, dark);
        if (Number.isNaN(value) && seen === "rgb(0,0,0)") continue; // (nothing is drawn there)
        if (apart(seen, wanted) > 3) wrong.push(`${value}: ${seen}, not ${wanted}`);
      }
    }
    check(`${at}: each cell has the colour of its value, at its place on a falling axis, and one without a value is open`, wrong, []);
    const box = await map.boundingBox();
    // (The cell at 9 reaches from 11 to 7: half-way to its neighbour at 5.)
    await page.touchscreen.tap(box.x + place(7.4), box.y + bottom - 20);
    await page.waitForTimeout(60);
    check(`${at}: a tap says the place, the row and the value of a cell`, (await tipOf(page))[0], ["place", "9", "row", "lower", "value", "2"]);
    await page.touchscreen.tap(box.x + place(1), box.y + top + 20);
    await page.waitForTimeout(60);
    check(`${at}: ... and nothing of one without a value`, await tipOf(page), []);
    const biplot = await canvasOf(page, 1);
    const [x0, x1, y0, y1, ...ends] = (await page.$eval("#script-output > :last-child", (line) => line.textContent)).split(" ").slice(1).map(Number);
    const written = (await noted(page)).texts.concat(texts);
    check(`${at}: each arrow has its name`, ["across", "down", "aside"].filter((name) => !written.some(({ text }) => text === name)), []);
    // The two samples stand at the ends of a line through the origin: from them the place of everything.
    const samples = await patches(biplot, COLOURS[size.colorScheme][1]);
    const unit = (samples.at(-1).x - samples[0].x) / (2 * (10 / Math.sqrt(Math.sqrt(200))));
    const [cx, cy] = ["x", "y"].map((key) => (samples[0][key] + samples.at(-1)[key]) / 2);
    const there = await biplot.boundingBox();
    const [ex, ey] = [ends[0], ends[3]];
    await page.touchscreen.tap(there.x + cx + 0.6 * ex * unit, there.y + cy - 0.6 * ey * unit - 6);
    await page.waitForTimeout(60);
    check(`${at}: a tap beside an arrow names its variable, with its numbers`, (await tipOf(page))[0]?.slice(0, 2), ["across", "PC1"]);
    const heads = await patches(biplot, COLOURS[size.colorScheme].ink, 8);
    check(`${at}: ... which ends where its number says, and is marked to its end`, heads.some(({ x, w }) => Math.abs(x + w / 2 - (cx + ex * unit)) < 3), true);
    check(`${at}: the panel is neither a slit nor wider than the screen`, [Math.abs(x1 - x0) / Math.abs(y1 - y0) <= 1.81, (await biplot.evaluate((element) => element.clientHeight)) > 120, await sideways(page)], [true, true, 0]);
    check(`${at}: what is written is not cut`, written.filter(({ right: end, room }) => room > 200 && end > room + 0.5).map(({ text }) => text), []);
    await page.context().close();
  }
  const page = await go();
  const ms = await page.evaluate(async () => {
    const [rows, cols] = [786, 1000];
    const values = Float64Array.from({ length: rows * cols }, (_, k) => Math.sin(k / 37) * Math.cos(k / 1009));
    const figure = { figure: 1, kind: "map", says: "A map.", panels: [{ x: { label: "x", domain: [0.5, cols + 0.5] }, y: { label: "y", domain: [rows + 0.5, 0.5] }, scale: { map: "diverging", domain: [-1, 1], label: "z" }, marks: [{ mark: "cells", x: Float64Array.from({ length: cols }, (_, k) => k + 1), y: Float64Array.from({ length: rows }, (_, k) => k + 1), values }] }], tables: [] };
    const { drawFigure } = await import("./figure.js");
    const own = CanvasRenderingContext2D.prototype.putImageData;
    const card = drawFigure(figure, { save() {} });
    document.querySelector("#script-output").append(card);
    card.scrollIntoView();
    // From the first number of the axis to the last of its cells.
    return new Promise((resolve) => {
      const { save } = CanvasRenderingContext2D.prototype;
      let from = null;
      CanvasRenderingContext2D.prototype.save = function (...given) { from ??= performance.now(); return save.apply(this, given); };
      CanvasRenderingContext2D.prototype.putImageData = function (...given) {
        own.apply(this, given);
        this.getImageData(0, 0, 1, 1);
        Object.assign(CanvasRenderingContext2D.prototype, { save, putImageData: own });
        resolve(performance.now() - from);
      };
    });
  });
  check(`a map of 786 x 1000 cells is drawn in less than 200 ms (${ms.toFixed(0)} ms)`, ms < 200);
  await page.context().close();
});

// ----------------------------------------------------- what a model uses
section("what a model uses", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colour = COLOURS[size.colorScheme];
    const page = await go(size);
    // One variable of 501 selected at the middle of the axis; a model of four variables; a bootstrap of five.
    await run(page, `const d = flat([1, 2], { cols: 501 });
plot(await pw.plots.regions(Array.from(d.axis, (_, j) => j === 250), d));
const four = flat([1, 2, 4, 3], { cols: 4, axis: Float64Array.of(10, 20, 30, 40), value: (i, j) => [[1, 2, 0, 3], [2, 1, 5, 3], [4, 4, 1, 0], [3, 0, 2, 2]][i][j] });
const pca = await pw.pca({ numComponents: 1 }).fit(four);
const figure = await pw.plots.contributions(pca, four, { row: "F2" });
plot(figure);
plot(await pw.plots.stability([0.2, 0.6, 1, 0.4], four, { threshold: 0.5, meanSpectrum: false }));
const list = (...values) => ({ rows: 5, cols: 1, values: Float64Array.from(values) });
plot(await pw.plots.bootstrap({ type: "PLS", numComponents: 1, confidence: 0.95, method: "percentile", numValid: 60, keptColumns: [0, 1, 2, 3, 4], featureAxis: [1, 2, 3, 4, 5], axisName: "place", axisUnit: "mm", regressionCoefficients: { original: list(1, 2.5, 0, -2, -1), lower: list(-1, 1, -1, -3, -2), upper: list(2, 3, 1, -1, 1), simultaneousLower: list(-2, -1, -2, -4, -3), simultaneousUpper: list(3, 4, 2, 0.5, 2) } }));
print("at", figure.info.total, ...figure.tables[0].columns[1].values);`);
    const regions = await canvasOf(page);
    // The shade: what is no ground, no line and no writing at the height where the mean spectrum is not.
    const shade = await regions.evaluate((element, surface) => {
      const scale = devicePixelRatio; // (clientWidth is rounded: not exactly the scale of the drawing)
      const { data } = element.getContext("2d").getImageData(0, Math.round(16 * scale), element.width, 1);
      const own = Array.from({ length: element.width }, (_, x) => x).filter((x) => data[4 * x + 3] > 0 && `#${[0, 1, 2].map((k) => data[4 * x + k].toString(16).padStart(2, "0")).join("")}` !== surface);
      return { width: own.length / scale, of: own.length ? (own.at(-1) - own[0] + 1) / scale : 0 };
    }, colour.surface);
    check(`${at}: one variable of 501 is seen, as a line of 3 px`, [shade.width, shade.of], [3, 3]);
    const [total, ...parts] = (await page.$eval("#script-output > :last-child", (line) => line.textContent)).split(" ").slice(1).map(Number);
    const contributions = await canvasOf(page, 1);
    const point = (await patches(contributions, colour[1])).find(({ shape }) => shape === "circle");
    await tapAt(page, contributions, point.x / (await contributions.evaluate((element) => element.clientWidth)), point.y);
    const [tip] = await tipOf(page);
    const largest = parts.indexOf(Math.max(...parts));
    check(`${at}: a tap on the largest part of a Q says where it is and how large`, [tip?.[0], tip?.includes("Contribution"), Math.abs(Number(tip?.[tip.indexOf("Contribution") + 1]) / parts[largest] - 1) < 1e-3, total > 0], [`Largest: ${[10, 20, 30, 40][largest]}`, true, true, true]);
    const stability = await canvasOf(page, 2);
    const width = await stability.evaluate((element) => element.clientWidth);
    const bars = (await patches(stability, colour[1], 400)).filter(({ w }) => w > width / 12);
    // (The two that reach the line are parted by it.)
    check(`${at}: a bar for each variable, those that reach the threshold cut by its line`, [new Set(bars.map(({ x }) => Math.round(x))).size, bars.length], [4, 6]);
    const boot = await canvasOf(page, 3);
    const marked = (await patches(boot, colour[2])).filter(({ shape }) => shape === "circle");
    check(`${at}: the two coefficients whose own interval leaves out zero are marked`, marked.length, 2);
    await tapAt(page, boot, marked[0].x / width, marked[0].y);
    check(`${at}: ... and a tap says the interval of one`, (await tipOf(page)).at(-1)?.slice(0, 7), ["2", "Estimate", "2.5", "Lower", "1", "Upper", "3"]);
    check(`${at}: nothing is wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

// --------------------------------------------------- plans and searches
section("plans and searches", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colour = COLOURS[size.colorScheme];
    const page = await go(size);
    await listen(page);
    // Four samples in two folds; a grid over decades with one failure; a search of six; a fitted pipeline.
    await run(page, `const d = flat([1, 2, 4, 3], { cols: 4, value: (i, j) => [[1, 2, 0, 3], [2, 1, 5, 3], [4, 4, 1, 0], [3, 0, 2, 2]][i][j] });
plot(await pw.plots.splits([{ trainIndices: [0, 1], testIndices: [2], gapIndices: [3] }, { trainIndices: [2, 3], testIndices: [0] }], d));
const search = (settings, score) => ({ results: settings.map((parameters, k) => ({ parameters, score: score[k], status: Number.isFinite(score[k]) ? "passed" : "failed" })), bestIndex: score.indexOf(Math.min(...score.filter(Number.isFinite))), scoring: "rmse", direction: "minimize" });
const decades = [0.1, 1, 10, 100];
plot(await pw.plots.tuning(search(["a", "b"].flatMap((kind) => decades.map((lambda) => ({ lambda, kind }))), [0.9, 0.7, 0.5, 0.8, 0.6, 0.3, 0.4, NaN]), { logScale: "lambda" }));
plot(await pw.plots.searchPath(search([1, 2, 3].flatMap((components) => ["snv", "msc"].map((scatter) => ({ scatter, components }))), [3, 4, 1, 2, 5, 6])));
plot(await pw.plots.candidates(search([1, 2, 3].flatMap((components) => ["snv", "msc"].map((scatter) => ({ scatter, components }))), [3, 4, 1, 2, 5, 6])));
plot(await pw.plots.pipeline(await pw.pipeline(pw.meanCenter(), pw.selectFeatures({ features: [0, 2, 3] }), pw.pls({ components: 1 })).fit(d), d));`);
    const wide = async (canvas) => canvas.evaluate((element) => element.clientWidth);
    const map = await canvasOf(page);
    const blocks = async (canvas, name) => (await patches(canvas, colour[name], 400)).filter(({ shape }) => shape === "square");
    const [trained, tested, gap] = [await blocks(map, 1), await blocks(map, 3), await blocks(map, 7)];
    const cell = tested[0].w;
    check(`${at}: a map of two splits: training, test and gap in their places`, [trained.map(({ w }) => Math.round(w / cell)), tested.map(({ w }) => Math.round(w / cell)), gap.length, tested[0].x < tested[1].x && tested[0].y > tested[1].y, Math.abs(gap[0].x - tested[1].x - cell) < 2], [[2, 2], [1, 1], 1, true, true]);
    await tapAt(page, map, tested[1].x / (await wide(map)), tested[1].y);
    check(`${at}: ... a tap says which sample it is, in which split, and what it is there`, (await tipOf(page)).at(-1), ["Sample, in the order of the data", "F3", "Split", "Split 1", "The sample is", "Test"]);
    // (A canvas is drawn again when it comes near: what was written on it is among the texts by now.)
    const grid = await canvasOf(page, 2);
    const { texts } = await noted(page);
    const written = new Set(texts.map(({ text }) => text));
    check(`${at}: a log axis has the values that were tried, the cells their scores, and one that failed says so`, ["0.1", "1", "10", "100", "a", "b", "0.9", "0.3", "failed"].filter((text) => !written.has(text)), []);
    const box = await grid.evaluate((element, [ink, open]) => {
      const { data } = element.getContext("2d").getImageData(0, 0, element.width, element.height);
      const of = (x, y) => (data[4 * (y * element.width + x)] << 16) | (data[4 * (y * element.width + x) + 1] << 8) | data[4 * (y * element.width + x) + 2];
      // Rows of the dark frame: long runs of the colour of writing.
      const wanted = parseInt(ink.slice(1), 16);
      const lines = [];
      for (let y = 0; y < element.height; y++) {
        let [run, best, end] = [0, 0, 0];
        for (let x = 0; x < element.width; x++) (run = of(x, y) === wanted ? run + 1 : 0), run > best && ([best, end] = [run, x]);
        if (best > element.width / 8) lines.push([end - best + 1, end].map((x) => x / element.width));
      }
      return { lines: lines.length, from: lines[0]?.[0], to: lines[0]?.[1], open };
    }, [colour.ink, colour.surface]);
    check(`${at}: ... the chosen cell, the second of four decades, has a frame`, [box.lines >= 4, box.from > 0.2 && box.from < 0.42, box.to > 0.4 && box.to < 0.62], [true, true, true]);
    await tapAt(page, grid, 0.4, 60);
    check(`${at}: ... and a tap says its settings and its score`, (await tipOf(page)).at(-1)?.slice(0, 7), ["lambda 1, kind b", "lambda", "1", "kind", "b", "RMSECV", "0.3"]);
    const trail = await canvasOf(page, 3);
    const width = await wide(trail);
    const height = await trail.evaluate((element) => element.clientHeight);
    // Two columns of boxes: the third row of the second one is 3 LV.
    await tapAt(page, trail, 0.75, ((3.5 - 0.1 + 0.5) / 4) * height);
    check(`${at}: a box of a search says its option and the best score with it`, (await tipOf(page)).at(-1)?.slice(0, 7), ["Latent variables: 3 LV", "Stage", "Latent variables", "Option", "3 LV", "Best RMSECV", "5"]);
    check(`${at}: ... no axis is drawn around boxes`, (await pixels(trail, { grid: size.colorScheme === "light" ? "#e7e7e7" : "#303030" })).grid < 40, true);
    const lines = await canvasOf(page, 4);
    const ring = (await patches(lines, colour.ink, 30)).filter(({ w, h }) => Math.abs(w - h) < 3 && w > 15 && w < 24);
    check(`${at}: the chosen number of components has a ring`, ring.length, 1);
    const flow = await canvasOf(page, 5);
    const said = new Set((await noted(page)).texts.map(({ text }) => text).concat([...written]));
    const all = [...said].join(" ");
    check(`${at}: the boxes of a pipeline say the step and what it kept`, ["MC", "PLS", "kept", "mean"].filter((text) => !all.includes(text)), []);
    const model = (await patches(flow, colour[1], 60, 6)).at(-1);
    await tapAt(page, flow, 0.92, 80);
    check(`${at}: ... and a tap on the last one its row of the table`, [(await tipOf(page)).at(-1)?.[0], Boolean(model)], ["PLS · 1 LV", true]);
    check(`${at}: nothing is wider than the screen, nor any text than its canvas`, [await sideways(page), texts.filter(({ right, room }) => right > room + 1).map(({ text }) => text)], [0, []]);
    await page.context().close();
  }
});

section("residuals, intervals and distributions", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `const at = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], e = [0.1, -0.1, 0.1, -0.1, 0.1, -0.1, 0.1, -0.1, 0.1, 3];
const d = flat(at, { cols: 2 });
plot(await pw.plots.residuals(at.map((v, i) => v + e[i]), d, { versus: "order", limits: true, addConfidenceBand: 0.5 }));
plot(await pw.plots.residualDistribution(at.map((v, i) => v + e[i]), d, { bins: [-1, 0, 1, 4], density: false }));
plot(await pw.plots.intervals(at, d, { lower: at.map((v, i) => v - (i === 9 ? -1 : 1)), upper: at.map((v) => v + 2) }));`);
    const canvas = await canvasOf(page);
    const points = await patches(canvas, colours[1]);
    const step = (points[9].x - points[0].x) / 9;
    check(`${at}: residuals stand in the order of the samples, as high as they are`, [points.length, points.every(({ x }, k) => Math.abs(x - points[0].x - k * step) < 1), Math.abs((points[1].y - points[9].y) / (points[1].y - points[0].y) - 15.5) < 1.2], [10, true, true]);
    const box = await canvas.boundingBox();
    await page.touchscreen.tap(box.x + points[9].x - 8, box.y + points[9].y + 8);
    await page.waitForTimeout(60);
    check(`${at}: a tap beside the one outside says its row of the table`, (await tipOf(page))[0], ["F10", "Reference", "10", "Predicted", "13", "Residual", "3", "Outside limit", "yes"]);
    const bars = await patches(await canvasOf(page, 1), colours[1]);
    // (the line at 0 stands between the first two)
    check(`${at}: bars of different widths are as wide as their bins, and as high as their counts`, [bars.length, Math.abs((bars[2].w + 2) / (bars[0].w + 2) - 3) < 0.05, Math.abs(bars[1].h / bars[2].h - 5) < 0.3], [3, true, true]);
    const intervals = await canvasOf(page, 2);
    const [held, missed] = [await patches(intervals, colours[1]), await patches(intervals, colours[2])];
    check(`${at}: an interval that misses has its own colour, and its point a square`, [held.length > 0, missed.some(({ shape }) => shape === "square"), missed.every(({ x }) => x > Math.max(...held.map((one) => one.x)))], [true, true, true]);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

// ----------------------------------------- results of the later families
section("explanations, maps and detections", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colour = COLOURS[size.colorScheme];
    const page = await go(size);
    await listen(page);
    // Two bands of one and of three tenths of the axis, of one sample; an image of two by three pixels; a map; a study.
    await run(page, `const sum = ({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => X.subarray(i * cols, (i + 1) * cols).reduce((a, v, j) => a + (j < 25 ? v : -v), 0));
const parts = await pw.permutationShapley(sum, flat([2, 4]), flat([1]), { variableGroups: [Array.from({ length: 25 }, (_, j) => j), Array.from({ length: 76 }, (_, j) => 25 + j)], variableGroupNames: ["left", "right"], numPermutations: 2 });
plot(await pw.plots.shapley(parts, { view: "sample", sample: "F2" }));
plot(await pw.plots.shapley(parts, { view: "sample", sample: "F2", layout: "bars" }));
plot(await pw.plots.targetDetection({ scores: { X: Float64Array.of(1, 2, 9, 4, 3, 0), rows: 6, cols: 1 }, classifications: ["clutter", "clutter", "detected", "possible", "no-call", "excluded"].map((call) => [call]), targetNames: ["polymer"], qResiduals: Float64Array.of(1, 1, 2, 3, 9, 0), qLimit: 5, imageSize: [2, 3] }));
plot(await pw.plots.embedding([[0, 0], [1, 1], [10, 10], [11, 11]], { colorBy: ["a", "a", "b", "b"], neighbors: 1 }));
plot(await pw.plots.methodPerformance(await pw.assessMethodPerformance({ Reference: [1, 1, 1, 2, 2, 2], Result: [1.1, 0.9, 1, 2, 2.2, 2.1] }, { independentUnit: "ScanID", units: "mg", errorLimit: 1 })));
const curve = (await pw.partialDependence(({ X, rows, cols }) => Array.from({ length: rows }, (_, i) => X[i * cols] ** 2), flat([1, 2, 3, 4]), { feature: 0, numGridPoints: 4 }));
plot(await pw.plots.effects(curve, flat([1, 2, 3, 4])));`);
    const bars = await canvasOf(page);
    const [up, down] = [(await patches(bars, colour[1], 400))[0], (await patches(bars, colour[2], 400))[0]];
    check(`${at}: a band raises, above zero and in blue, another lowers, in orange; each is as wide as its part of the axis`, [up.y < down.y, up.x < down.x, Math.abs(down.w / up.w - 76 / 24.5) < 0.15], [true, true, true]);
    const high = await bars.evaluate((element) => [element.clientWidth, element.clientHeight]);
    await tapAt(page, bars, down.x / high[0], down.y);
    check(`${at}: ... a tap says which band it is, and its part`, (await tipOf(page)).at(-1)?.slice(0, 1).concat((await tipOf(page)).at(-1)?.includes("-228") || (await tipOf(page)).at(-1)?.includes("−228")), ["right", true]);
    const rows = await canvasOf(page, 1);
    const [first, second] = [(await patches(rows, colour[2], 400))[0], (await patches(rows, colour[1], 400))[0]];
    check(`${at}: one below the other, the largest is on top`, [first.y < second.y, first.w > 2 * second.w, first.x < second.x], [true, true, true]);
    const calls = await canvasOf(page, 3);
    const cell = async (name) => (await patches(calls, colour[name], 400)).filter(({ shape }) => shape === "square");
    const [found, possible, other] = [(await cell(1))[0], (await cell(3))[0], (await cell(2))[0]];
    check(`${at}: pixels stand down the columns of the image, and are square`, [Math.abs(found.x - possible.x) < 2, found.y < possible.y, other.x > found.x, Math.abs(found.y - other.y) < 2, Math.abs(found.w - found.h) < 2], [true, true, true, true, true]);
    await tapAt(page, calls, found.x / (await calls.evaluate((element) => element.clientWidth)), found.y);
    const tipOfLast = (await tipOf(page)).at(-1) ?? [];
    check(`${at}: ... a tap says the pixel, its score and its decision`, [(await tipOf(page)).at(-1)?.[0], ["Score", "9", "Decision", "detected"].every((text) => tipOfLast.includes(text))], ["Row 1, column 2", true]);
    const map = await canvasOf(page, 5);
    check(`${at}: a map of four samples in two groups`, [(await patches(map, colour[1])).length, (await patches(map, colour[2])).length], [2, 2]);
    await canvasOf(page, 7);
    await canvasOf(page, 8);
    const { texts, upright } = await noted(page);
    const written = new Set([...texts.map(({ text }) => text), ...upright]); // (upright: names under an axis that have no room side by side)
    check(`${at}: what a study cannot tell stands as N/E over its name`, ["N/E", "Scan"].filter((text) => !written.has(text)), []);
    check(`${at}: nothing is wider than the screen, nor any text than its canvas`, [await sideways(page), texts.filter(({ right, room }) => right > room + 1).map(({ text }) => text)], [0, []]);
    await page.context().close();
  }
});

// ------------------------------------------- room for names and numbers
section("room for names and numbers", async () => {
  for (const size of [SIZES[0], SIZES[1], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colour = COLOURS[size.colorScheme];
    const page = await go(size);
    /** The texts of a figure where they stand in its canvases, and in its picture: { canvas, text, left, right, top, bottom, wide, high }. */
    await page.evaluate(() => {
      const own = CanvasRenderingContext2D.prototype;
      const { fillText } = own;
      const all = [];
      own.fillText = function (text, x, y, ...rest) {
        const [m, t] = [this.measureText(text), this.getTransform()];
        const scale = Math.hypot(t.a, t.b) || 1;
        const corners = [[x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent], [x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent]].map(([a, b]) => [(t.a * a + t.c * b + t.e) / scale, (t.b * a + t.d * b + t.f) / scale]);
        const sides = [0, 1].map((k) => corners.map((corner) => corner[k]).sort((a, b) => a - b));
        all.push({ of: this.canvas, text, left: sides[0][0], right: sides[0][1], top: sides[1][0], bottom: sides[1][1], wide: this.canvas.width / scale, high: this.canvas.height / scale });
        return fillText.call(this, text, x, y, ...rest);
      };
      globalThis.writtenIn = async (figure) => {
        const { drawFigure, figurePNG } = await import("./figure.js");
        const box = drawFigure(figure, { save() {} });
        document.getElementById("script-output").replaceChildren(box);
        const canvases = [...box.querySelectorAll("canvas")];
        for (const canvas of canvases) {
          canvas.scrollIntoView({ block: "center" });
          for (let k = 0; k < 100 && !canvas.width; k++) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        all.length = 0;
        for (const width of [Math.max(320, box.clientWidth), 800]) await figurePNG(figure, { width });
        const seen = all.filter(({ text, wide }) => text.trim() && wide > 1);
        const shapes = [...new Set(seen.map(({ of }) => of))];
        const list = seen.map(({ of, ...one }) => ({ ...one, picture: shapes.indexOf(of) }));
        const over = list.flatMap((a, i) => list.slice(i + 1).filter((b) => a.picture === b.picture && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1).map((b) => `${a.text} / ${b.text}`));
        const out = list.filter((a) => a.left < -0.5 || a.right > a.wide + 0.5 || a.top < -0.5 || a.bottom > a.high + 0.5).map((a) => a.text);
        return { texts: list.filter(({ picture }) => picture === 0).map(({ text, left }) => ({ text, left })), over, out };
      };
    });
    const written = (code) => page.evaluate(async (text) => {
      const pw = await import("./patworks.js");
      await pw.load();
      const figure = await new (async () => {}).constructor("pw", text)(pw);
      return globalThis.writtenIn(figure);
    }, code);
    // Groups with long names, and what stands under the map begins where it does.
    const batches = `Array.from({ length: 40 }, (_, i) => \`batch of the \${["first", "second", "third", "fourth"][(i >> 2) % 4]} week in the pilot plant \${i >> 2}\`)`;
    const plan = await written(`return pw.plots.splits(await pw.makeSplits(40, { method: "kfold", numFolds: 5, numRepeats: 2 }), 40, { groupBy: ${batches} });`);
    check(`${at}: long names of groups lie on the canvas and on the picture, and not over each other`, [plan.out, plan.over, plan.texts.filter(({ text }) => /(first|second|third|fourth).*\d$/.test(text)).length >= 2], [[], [], true]);
    const zero = await page.evaluate(() => [...document.querySelectorAll("#script-output canvas")].map((canvas) => {
      // Where the line under the panel begins: the lowest row that is half of its colour, and its first pixel after which it goes on.
      const { width, height } = canvas;
      const axis = parseInt(getComputedStyle(canvas).getPropertyValue("--axis").trim().slice(1), 16);
      const { data } = canvas.getContext("2d").getImageData(0, 0, width, height);
      const is = (x, y) => ((data[4 * (y * width + x)] << 16) | (data[4 * (y * width + x) + 1] << 8) | data[4 * (y * width + x) + 2]) === axis;
      for (let y = height - 1; y >= 0; y--) {
        const places = Array.from({ length: width }, (_, x) => x).filter((x) => is(x, y));
        if (places.length > width / 2) return places.find((x) => is(x + 20, y) && is(x + 10, y)) / devicePixelRatio;
      }
      return NaN;
    }));
    check(`${at}: the two panels of the splits begin at one place`, zero.length === 2 && Math.abs(zero[0] - zero[1]) < 1 ? true : zero, true);
    // An image of 8 x 120 pixels, and one of 120 x 8.
    const strip = (height, width) => `const n = ${height * width};
return pw.plots.targetDetection({ scores: { X: Float64Array.from({ length: n }, (_, i) => i), rows: n, cols: 1 }, classifications: Array.from({ length: n }, (_, i) => [i % 50 ? "clutter" : "detected"]), targetNames: ["polymer"], qResiduals: Float64Array.from({ length: n }, () => 1), qLimit: 5, imageSize: [${height}, ${width}] });`;
    for (const [height, width] of [[8, 120], [120, 8], [300, 30]]) {
      const { out, over, texts } = await written(strip(height, width));
      check(`${at}: an image of ${height} x ${width} pixels: its numbers have room, and its axes their names`, [out, over, ["Pixel column", "Pixel row"].filter((text) => !texts.some((one) => one.text === text))], [[], [], []]);
    }
    // Eight names that differ at their ends.
    const bars = await written(`const groups = Array.from({ length: 8 }, (_, k) => [k]);
return pw.plots.shapley({ groups, groupNames: groups.map((_, k) => \`OH stretching vibration of the water band in the first overtone no. \${k + 1}\`), meanImportance: Float64Array.from(groups, (_, k) => k + 1), standardDeviation: new Float64Array(8), metric: "rmse", baselineScore: 1 }, { layout: "bars" });`);
    check(`${at}: names that differ at their ends stay apart when they are cut`, [new Set(bars.texts.filter(({ text }) => /no\. \d$/.test(text)).map(({ text }) => text)).size, bars.out, bars.over], [8, [], []]);
    // 150 groups of 4: their lines would cover the map. Ten groups have them.
    const rules = async (count) => {
      await run(page, `plot(await pw.plots.splits(Array.from({ length: 600 }, (_, i) => i % 5), 600, { groupBy: Array.from({ length: 600 }, (_, i) => "g" + String(Math.floor((i * ${count}) / 600)).padStart(3, "0")) }));`);
      const canvas = await canvasOf(page);
      return canvas.evaluate((element, ink) => {
        const { data } = element.getContext("2d").getImageData(0, Math.round(element.height / 3), element.width, 1);
        return Array.from({ length: element.width }, (_, x) => `#${[0, 1, 2].map((k) => data[4 * x + k].toString(16).padStart(2, "0")).join("")}`).filter((value) => value === ink).length > 0;
      }, colour.ink);
    };
    check(`${at}: lines between groups are drawn where there is room for them`, [await rules(150), await rules(10)], [false, true]);
    // A tap on the score of a sample.
    await run(page, `const array = { data: Array.from({ length: 4 * 3 * 5 }, (_, k) => (1 + Math.floor(k / 15)) * (1 + Math.floor(k / 5) % 3) * (1 + (k % 5)) + Math.sin(k)), shape: [4, 3, 5] };
plot(await pw.plots.multiwayLoadings(await pw.parafac({ numComponents: 1 }).fit(array), { mode: 1 }));`);
    const scores = await canvasOf(page);
    const [point] = (await patches(scores, colour[1])).filter(({ shape }) => shape === "circle");
    await tapAt(page, scores, point.x / (await scores.evaluate((element) => element.clientWidth)), point.y);
    const [tip] = await tipOf(page);
    check(`${at}: a tap on the score of a sample says the score`, [tip?.[0].endsWith(", component 1"), Number.isFinite(Number(tip?.[tip.indexOf("Score of component 1") + 1]?.replace("−", "-")))], [true, true]);
    // No name of an arrow lies on an arrow; a pipeline says its counts in full.
    const crossed = await page.evaluate(async () => {
      const { figurePNG } = await import("./figure.js");
      const own = CanvasRenderingContext2D.prototype;
      const { moveTo, lineTo, strokeText } = own;
      const [shafts, names] = [[], []];
      let from = null;
      const seen = (c, x, y) => { const t = c.getTransform(); return [t.a * x + t.e, t.d * y + t.f].map((v) => v / t.a); };
      own.moveTo = function (x, y) { from = seen(this, x, y); return moveTo.call(this, x, y); };
      own.lineTo = function (x, y) { if (from && Math.abs(this.lineWidth - 1.25) < 1e-9) shafts.push([from, seen(this, x, y)]); return lineTo.call(this, x, y); };
      own.strokeText = function (text, x, y) { const [left, middle] = seen(this, x, y); names.push({ text, left, right: left + this.measureText(text).width, top: middle - 5, bottom: middle + 5 }); return strokeText.call(this, text, x, y); };
      const x = Array.from({ length: 24 }, (_, k) => (0.4 + 0.025 * k) * Math.cos(0.3 + (k % 5) / 40));
      const y = x.map((v, k) => v * Math.tan(0.3 + (k % 5) / 40));
      await figurePNG({ figure: 1, kind: "arrows", says: "Arrows.", tables: [], panels: [{ height: 480, x: { label: "x", domain: [-1, 1.1] }, y: { label: "y", domain: [-1, 1] }, marks: [{ mark: "arrows", x, y, colour: "muted", labels: x.map((_, k) => `variable ${k}`) }] }] });
      Object.assign(own, { moveTo, lineTo, strokeText });
      const on = names.filter(({ left, right, top, bottom }) => shafts.some(([[a, b], [c, d]]) => Array.from({ length: 200 }, (_, k) => [a + ((c - a) * k) / 199, b + ((d - b) * k) / 199]).some(([u, v]) => u > left && u < right && v > top && v < bottom)));
      return { arrows: shafts.length >= 24, names: names.length > 2, on: on.map(({ text }) => text) };
    });
    check(`${at}: no name of an arrow is written over an arrow`, crossed, { arrows: true, names: true, on: [] });
    const flow = await written(`const d = new pw.Dataset({ name: "d", axis: Float64Array.from({ length: 900 }, (_, j) => j), axisName: "place", axisUnit: "", X: Float64Array.from({ length: 5400 }, (_, k) => Math.sin(k * k)), y: Float64Array.of(1, 2, 3, 4, 5, 7), ids: ["a", "b", "c", "d", "e", "f"], roles: Array(6).fill("calibration"), sourceRows: [0, 1, 2, 3, 4, 5], responseName: "height" });
return pw.plots.pipeline(await pw.pipeline(pw.snv(), pw.selectFeatures({ features: Array.from({ length: 301 }, (_, j) => j) }), pw.meanCenter(), pw.pls({ components: 1 })).fit(d));`);
    check(`${at}: the counts between upright boxes are whole`, ["900 variables", "900 → 301 variables", "301 variables"].filter((text) => !flow.texts.some((one) => one.text === text)), []);
    check(`${at}: nothing is wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

section("unusual samples", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `plot({ figure: 1, kind: "example", title: "Areas", says: "Two points and two bars.", tables: [{ name: "Points", columns: [{ name: "Sample", values: ["A", "B"] }] }], panels: [
  { x: { label: "x", domain: [0, 3] }, y: { label: "y", domain: [0, 2] }, marks: [{ mark: "points", x: [1, 2], y: [1, 1], colour: [1, 2], area: [1, 4], names: ["A", "B"], labels: ["", "B"] }] },
  { x: { label: "x", domain: [0, 3] }, y: { label: "y", domain: [0, 10] }, marks: [{ mark: "bars", at: [1, 2], to: [3, 6], colour: 3, names: ["A", "B"], labels: ["", "B"] }] }] });
const beer = await pw.datasets.load("beer");
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(beer.role("calibration"));
plot(await pw.plots.outlierMap(model, beer, { colorBy: "role" }));
plot(await pw.plots.outlierTriage(model, beer));
plot(await pw.plots.influence(model, beer, { samples: ["C7"] }));`);
    const canvas = await canvasOf(page);
    const [small, large] = [(await patches(canvas, colours[1]))[0], (await patches(canvas, colours[2]))[0]];
    check(`${at}: a point of four times the area is twice as wide`, [Math.abs((large.w + 1.5) / (small.w + 1.5) - 2) < 0.2, large.shape], [true, "circle"]);
    const box = await canvas.boundingBox();
    await page.touchscreen.tap(box.x + large.x + 12, box.y + large.y + 8);
    await page.waitForTimeout(60);
    check(`${at}: ... and a tap beside it finds it`, (await tipOf(page))[0][0], "B");
    const bars = await patches(await canvasOf(page, 1), colours[3]);
    const above = await (await canvasOf(page, 1)).evaluate((node, bar) => {
      const scale = node.width / node.clientWidth;
      const ground = node.getContext("2d").getImageData(0, 0, 1, 1).data;
      const inked = (x, y, w, h) => { const { data } = node.getContext("2d").getImageData(x * scale, y * scale, w * scale, h * scale); let n = 0; for (let k = 0; k < data.length; k += 4) n += Math.abs(data[k] - ground[k % 4]) > 60; return n; };
      return bar.map(({ x, y, h }) => inked(x - 6, y - h / 2 - 15, 12, 11));
    }, bars);
    check(`${at}: the name of a bar stands over it, and only that one`, [bars.length, above[0], above[1] > 5], [2, 0, true]);
    const map = await patches(await canvasOf(page, 2), colours[1]);
    const far = map.at(-1);
    const place = await (await canvasOf(page, 2)).boundingBox();
    await page.touchscreen.tap(place.x + far.x - 6, place.y + far.y + 6);
    await page.waitForTimeout(60);
    check(`${at}: the farthest beer of the outlier map says who it is and its quadrant`, ((tip) => [tip[0], tip.includes("good leverage")])((await tipOf(page)).at(-1)), ["C7", true]);
    check(`${at}: the triage has a dark, a green and an orange class`, (await Promise.all([1, 2, 3].map(async (k) => (await patches(await canvasOf(page, 3), colours[k])).length > 0))), [true, true, true]);
    check(`${at}: the influence has four panels`, await page.$$eval("#script-output .figure", (all) => all.at(-1).querySelectorAll("canvas").length), 4);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

// ------------------------------------------------------------- predicted
section("comparisons and classes", async () => {
  for (const size of [...SIZES, { viewport: { width: 390, height: 800 }, colorScheme: "light" }]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `const axes = { x: { label: "x", domain: [0.1, 1000], scale: "log" }, y: { label: "y", domain: [0.1, 1000], scale: "log" } };
plot({ figure: 1, kind: "example", title: "Log", says: "Three points.", tables: [{ name: "Points", columns: [{ name: "Sample", values: ["A", "B", "C"] }] }], panels: [{ ...axes, aspect: "equal", height: 420, marks: [{ mark: "points", x: [1, 10, 100], y: [100, 10, 1], colour: [1, 2, 3], names: ["A", "B", "C"] }, { mark: "rule", slope: 1, intercept: 0 }] }] });
plot(await pw.plots.confusion({ classes: ["a", "b"], counts: [[90, 10], [0, 7]] }));
const names = Array.from({ length: 9 }, (_, i) => "Raw material " + (i + 1));
plot(await pw.plots.confusion({ classes: names, counts: names.map((_, i) => names.map((_, j) => (i === j ? 100 : 0))) }));
plot(await pw.plots.permutation({ observedStatistic: 1, nullStatistics: Array.from({ length: 99 }, (_, i) => 2 + i / 99), direction: "minimize", pValue: 0.01 }));
plot(await pw.plots.detectionPerformance(await pw.detectionPerformance([0, 0, 1, 1], [0, 2, 1, 3])));`);
    const log = await canvasOf(page);
    const [a, b, c] = await Promise.all([1, 2, 3].map(async (k) => (await patches(log, colours[k]))[0]));
    check(`${at}: 1, 10 and 100 stand at even steps on both axes`, [Math.abs(b.x - a.x - (c.x - b.x)) < 1.5, Math.abs(b.y - a.y - (c.y - b.y)) < 1.5, Math.abs(b.x - a.x - (b.y - a.y)) < 1.5, b.x > a.x + 40], [true, true, true, true]);
    const box = await log.boundingBox();
    await page.touchscreen.tap(box.x + b.x + 8, box.y + b.y + 8);
    await page.waitForTimeout(60);
    check(`${at}: ... and a tap finds the point there`, (await tipOf(page))[0][0], "B");
    const matrix = await canvasOf(page, 1);
    // What is in the middle of a cell of the first column: its ground, and whether something is written on it. (An open one lets the page through.)
    const [across, rowsAt] = [45 + ((await matrix.evaluate((node) => node.clientWidth)) - 61) / 4, [56, 144]];
    const cell = (canvas, row) => canvas.evaluate((node, [x, y, surface]) => {
      const scale = node.width / node.clientWidth;
      const { data } = node.getContext("2d").getImageData((x - 20) * scale, (y - 22) * scale, 40 * scale, 44 * scale);
      for (let k = 0; k < data.length; k++) if (k % 4 < 3) data[k] = data[k] * (data[k - (k % 4) + 3] / 255) + surface * (1 - data[k - (k % 4) + 3] / 255);
      const ground = Array.from(data.slice(0, 3));
      let inked = 0;
      for (let k = 0; k < data.length; k += 4) inked += Math.abs(data[k] - ground[0]) + Math.abs(data[k + 1] - ground[1]) + Math.abs(data[k + 2] - ground[2]) > 200;
      return { ground: `rgb(${ground.join(",")})`, inked: inked > 20 };
    }, [across, rowsAt[row], size.colorScheme === "dark" ? 25 : 255]);
    const [most, none] = [await cell(matrix, 0), await cell(matrix, 1)];
    const near = (one, two) => one.match(/\d+/g).every((v, k) => Math.abs(v - two.match(/\d+/g)[k]) <= 3);
    check(`${at}: a cell has the colour of its share and its count in it; one without a sample is open, and says 0`, [near(most.ground, rampColor(0.9, size.colorScheme === "dark")), most.inked, near(none.ground, size.colorScheme === "dark" ? "rgb(25,25,25)" : "rgb(255,255,255)"), none.inked], [true, true, true, true]);
    await matrix.scrollIntoViewIfNeeded();
    const place = await matrix.boundingBox();
    await page.touchscreen.tap(place.x + across, place.y + rowsAt[1]);
    await page.waitForTimeout(60);
    check(`${at}: a tap on the open cell says which it is`, (await tipOf(page)).at(-1), ["b, predicted a", "Count", "0", "Share of true class (%)", "0"]);
    const observed = (await patches(await canvasOf(page, 3), size.colorScheme === "dark" ? "#efefef" : "#191919", 200)).filter(({ w }) => w < 4);
    check(`${at}: the observed score is one line from the axis to the top`, [observed.length, observed[0]?.h > 200], [1, true]);
    check(`${at}: a detection has three panels, each with a point at the threshold or for a row`, await page.$$eval("#script-output .figure", (all) => all.at(-1).querySelectorAll("canvas").length), 3);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

section("crowds of points, and long names of classes", async () => {
  for (const size of [...SIZES, { viewport: { width: 390, height: 800 }, colorScheme: "light" }]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await listen(page);
    await run(page, `const some = (n) => Array.from({ length: n }, (_, i) => Math.tan(1.4 * ((2 * ((i * 0.6180339887) % 1)) - 1)));
for (const n of [100, 200, 400, 1500]) plot(await pw.plots.qq(some(n)));
const wave = Array.from({ length: 800 }, (_, i) => Math.sin(i / 40) + 0.6 * Math.sin(97 * i * i));
plot(await pw.plots.trajectory(wave, new pw.Dataset({ ...flat(wave, { cols: 2 }), y: Float64Array.from(wave, (v, i) => v + 0.4 * Math.sin(i * i)) }), { chart: "ewma", limitMultiplier: 50 }));
plot(await pw.plots.residualDistribution(Array.from({ length: 3000 }, (_, i) => i / 3000), { bins: 300 }));`);
    const drawn = [];
    for (const k of [0, 1, 2, 3]) drawn.push(await columnsWith(await canvasOf(page, k), colours[1], 0.42, 0.64, 4));
    check(`${at}: 100 to 1500 residuals of a Q-Q plot are seen in its middle too (${drawn.join(", ")} % of it)`, drawn.map((share) => share > 80), [true, true, true, true]);
    const ewma = await columnsWith(await canvasOf(page, 4), colours.ink, 0.25, 0.9, 40);
    check(`${at}: the EWMA of 800 samples with reference values is a line all along (${ewma} %)`, ewma > 97);
    const bars = await columnsWith(await canvasOf(page, 5), colours[1], 0.35, 0.7, 4);
    check(`${at}: narrow bars of a histogram have no gaps between them (${bars} %)`, bars > 97);

    await noted(page);
    await run(page, `const wheat = ["Alpha", "Beta", "Gamma", "Delta"].map((name) => "Wheat variety " + name + ", harvest 2025");
const classes = [...wheat, ...wheat.slice(0, 2).map((name) => name.replace("2025", "2024"))];
plot(await pw.plots.confusion({ classes, counts: classes.map((_, i) => classes.map((_, j) => (i === j ? 9 : 0))) }));`);
    await canvasOf(page);
    const { texts, upright } = await noted(page);
    const own = (list) => [...new Set(list.filter((text) => /(Alpha|Beta|Gamma|Delta).*202[45]$/.test(text)))];
    // (In wide letters those under it lie, where they would say no more upright: then the last twelve that were written are both axes, six and six.)
    const lying = texts.map(({ text }) => text).filter((text) => own([text]).length).slice(-12);
    const onAxes = own(upright).length ? [own(texts.map(({ text }) => text)), own(upright)] : [lying.slice(0, 6), lying.slice(6)].map(own);
    check(`${at}: six classes with long names have six different ones on both axes`, onAxes.map((names) => names.length), [6, 6]);
    await run(page, `const many = Array.from({ length: 30 }, (_, i) => "Raw material of supplier number " + (101 + i) + " in the warehouse, last season");
plot(await pw.plots.confusion({ classes: many, counts: many.map((_, i) => many.map((_, j) => (i === j ? 9 : 0))) }));`);
    await canvasOf(page);
    const numbered = await noted(page);
    const numbers = (list) => new Set(list.flatMap((text) => /1[0-3]\d/.exec(text)?.[0] ?? [])).size;
    // (Of so many under a narrow map every second, or third, is written.)
    check(`${at}: ... and of 30 the number is there that tells them apart`, [numbers(numbered.texts.map(({ text }) => text)), numbers(numbered.upright) >= (size.viewport.width > 700 ? 15 : 8), numbered.upright.filter((text) => /season/.test(text) && !/1[0-3]\d/.test(text)).length], [30, true, 0]);
    // Families of names that are long and differ in several places: on the page, and in the saved picture.
    const families = {
      bottles: ["terephthalate recycled grade A", "terephthalate recycled grade B", "terephthalate virgin grade A", "high density recycled grade A", "high density virgin grade A"].map((kind) => `Polyethylene ${kind} clear bottle`),
      bacteria: ["Escherichia coli O157:H7 strain EDL933 heat", "Escherichia coli O157:H7 strain Sakai heat", "Escherichia coli K-12 strain MG1655 heat", "Escherichia coli K-12 strain MG1655 not", "Salmonella enterica strain LT2 heat", "Salmonella enterica strain LT2 not"].map((kind) => `${kind} treated`),
    };
    for (const [family, classes] of Object.entries(families)) {
      const written = ({ texts, upright }) => [texts.map(({ text }) => text), upright].map((list) => new Set(list.filter((text) => text.includes("…") || classes.includes(text))).size);
      await noted(page);
      await run(page, `plot(await pw.plots.confusion({ classes: ${JSON.stringify(classes)}, counts: ${JSON.stringify(classes.map((_, i) => classes.map((_, j) => (i === j ? 9 : 0))))} }));`);
      await canvasOf(page);
      const seen = written(await noted(page));
      await page.locator("#script-output .figure summary").last().tap();
      await Promise.all([page.waitForEvent("download"), page.locator("#script-output .figure details button").first().tap()]);
      check(`${at}: ${classes.length} ${family} of several families have as many names on each axis, in the picture too`, [seen, written(await noted(page))], [[classes.length, classes.length], [classes.length, classes.length]]);
    }
    await run(page, `const measures = ["Moisture content", "Crude protein", "Crude fat", "Ash", "Starch", "Neutral detergent fibre", "Acid detergent fibre", "Calcium", "Phosphorus", "Metabolisable energy"];
for (const featureNames of [undefined, measures]) plot(await pw.plots.stability(measures.map((_, i) => (i + 1) / 10), new pw.Dataset({ ...flat([1, 2, 3], { cols: 10 }), ...(featureNames && { source: { featureNames } }) })));`);
    const high = [];
    for (const k of [0, 1]) high.push(Math.max(...(await patches(await canvasOf(page, k), colours[1])).map(({ h }) => h)));
    check(`${at}: long names under a figure take little of its height (the highest bar: ${high.map(Math.round).join(" and ")} px)`, high[1] > 0.8 * high[0]);
    check(`${at}: nothing makes the page wider than the screen`, [await errorTexts(page), await sideways(page)], [[], 0]);
    await page.context().close();
  }
});

section("processes and maps with lines", async () => {
  for (const size of [...SIZES, { viewport: { width: 390, height: 800 }, colorScheme: "light" }]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const dark = size.colorScheme === "dark";
    const colours = COLOURS[size.colorScheme];
    const [ink, surface] = [dark ? "rgb(239,239,239)" : "rgb(25,25,25)", dark ? "rgb(25,25,25)" : "rgb(255,255,255)"];
    const page = await go(size);
    await listen(page);
    await run(page, `const axes = (more) => ({ height: 260, x: { label: "x", domain: [0, 10] }, y: { label: "y", domain: [0, 10] }, ...more });
const figure = (kind, panel) => plot({ figure: 1, kind, title: kind, says: "Made up.", tables: [], legend: [{ label: "hollow", colour: 3, shape: "circle", hollow: true }], panels: [panel] });
figure("hollow", axes({ marks: [{ mark: "points", x: [2, 8], y: [2, 8], colour: [1, 2] }, { mark: "points", x: [5], y: [5], colour: 3, area: [4], hollow: true }] }));
figure("line", axes({ scale: { map: "sequential", domain: [0, 1], label: "z" }, marks: [{ mark: "cells", x: [2.5, 7.5], y: [2.5, 7.5], values: [0.5, 0.5, 0.5, 0.5] }, { mark: "points", x: [2, 8], y: [2, 8], colour: [2, 3] }, { mark: "lines", x: [0, 10], y: [5, 5], count: 1, colour: "ink", quiet: true }] }));
figure("places", axes({ x: { label: "scans", domain: [0.8, 10], scale: "log", at: [1, 2, 4, 8] }, y: { label: "row", domain: [0, 3], categories: ["a", "b"] }, marks: [{ mark: "points", x: [1, 8], y: [1, 2] }] }));
plot(await pw.plots.trajectory([0, 1, 0, 1, 0, 1, 0, 5], { chart: "shewhart", chartReference: [1, 2, 3, 4, 5, 6] }));
const place = Array.from({ length: 41 }, (_, k) => k / 10 - 2);
plot(await pw.plots.landscape(place.map((y) => place.map((x) => Math.hypot(x, y))), { contours: [1], mask: place.map((y) => place.map((x) => x > 1.5 && y > 1.5)) }));
const plan = await pw.doe.design(pw.doe.factorSchema(["a", "b"], { bounds: [[0, 1], [0, 1]] }), { family: "full-factorial", centerPoints: 2 });
plot(await pw.plots.designSpace(plan, await pw.doe.fitResponseSurface(plan.schema, plan.physicalRuns, plan.physicalRuns.map(({ a, b }) => a + b))));`);
    const hollow = await canvasOf(page);
    const [[one], [two]] = await Promise.all([1, 2].map((k) => patches(hollow, colours[k])));
    const [middleX, middleY] = [(one.x + two.x) / 2, (one.y + two.y) / 2];
    const seen = async (canvas, x, y) => { const colour = await colourAt(canvas, x, y); return colour === "rgb(0,0,0)" ? surface : colour; }; // (nothing is drawn there: the page shows through)
    const [ring] = await patches(hollow, colours[3], 20);
    check(`${at}: a hollow point is a ring around its place, twice as wide as the others, and open`, [Math.abs(ring.x - middleX) < 1, Math.abs(ring.y - middleY) < 1, ring.w > 1.6 * one.w, apart(await seen(hollow, middleX, middleY), surface) < 40], [true, true, true, true]);
    check(`${at}: ... and hollow in the legend`, await page.$eval("#script-output .key.hollow", (key) => [getComputedStyle(key).backgroundColor, getComputedStyle(key).borderTopStyle]), ["rgba(0, 0, 0, 0)", "solid"]);
    const map = await canvasOf(page, 1);
    const [[low], [high]] = await Promise.all([2, 3].map((k) => patches(map, colours[k])));
    const [lineX, lineY] = [(low.x + high.x) / 2, (low.y + high.y) / 2];
    const cell = rampColor(0.5, dark);
    const column = await Promise.all([0, 1.5, 12].map((down) => colourAt(map, lineX, lineY + down)));
    check(`${at}: a line over a map is ink, has the ground of the page beside it, and the map is as it was farther off`, [apart(column[0], ink) < 60, apart(column[1], surface) < apart(column[1], cell), apart(column[2], cell) < 4], [true, true, true]);
    await canvasOf(page, 2);
    const written = (await noted(page)).texts.map(({ text }) => text).join("|");
    check(`${at}: an axis has the numbers it asks for, and no others`, /\|1\|2\|4\|8\|a\|b\|/.test(`|${written}|`));
    const chart = await canvasOf(page, 3);
    const points = await patches(chart, colours[1], 30);
    const box = await chart.boundingBox();
    const last = points.at(-1);
    await page.touchscreen.tap(box.x + last.x, box.y + last.y + 6);
    await page.waitForTimeout(60);
    const told = (await tipOf(page)).at(-1);
    check(`${at}: a tap on a sample outside the limits says that it raised an alarm`, [told[0], told[told.indexOf("Predicted") + 1], told[told.indexOf("Alarm") + 1]], ["8", "5", "yes"]);
    const rings = await canvasOf(page, 4);
    const inked = (await patches(rings, dark ? "#efefef" : "#191919", 60, 60)).sort((a, b) => b.w - a.w);
    const side = await rings.evaluate((element) => Math.min(element.clientWidth, element.clientHeight));
    check(`${at}: the line of equal value around a cone is a circle, half as wide as the map, and the marked corner a small shape`, [Math.abs(inked[0].w - inked[0].h) < 4, inked[0].w > 0.35 * side && inked[0].w < 0.55 * side, inked[1].w < 0.2 * side], [true, true, true]);
    check(`${at}: all six figures are drawn, and the page is no wider than the screen`, [await page.$$eval("#script-output .figure canvas", (all) => all.length), await errorTexts(page), await sideways(page)], [6, [], 0]);
    await page.context().close();
  }
});

section("predicted against reference", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `const heights = [1, 3, 5, 9];
plot(await pw.plots.predicted({ calibration: heights, "cross-validation": [2, 2, 9, 5] }, flat(heights, { cols: 2 })));`);
    const canvas = await canvasOf(page);
    const [own, left] = [await patches(canvas, colours[1]), await patches(canvas, colours[2])];
    check(`${at}: a circle for each sample of the calibration, a square for each left out`, [own.map(({ shape }) => shape), left.map(({ shape }) => shape)], [Array(4).fill("circle"), Array(4).fill("square")]);
    // (y counts down the screen: 1 to 9 is as far to the right as it is up)
    const [first, last] = [own[0], own.at(-1)];
    const unit = (last.x - first.x) / 8;
    check(`${at}: a unit is as long on both axes, and what is predicted right lies on one straight line`, [Math.abs(first.y - last.y - 8 * unit) < 1, own.every(({ x, y }) => Math.abs(x - first.x + y - first.y) < 1)], [true, true]);
    check(`${at}: each sample left out stands where its numbers say`, left.every(({ x, y }, k) => Math.hypot(x - first.x - unit * ([1, 3, 5, 9][k] - 1), first.y - y - unit * ([2, 2, 9, 5][k] - 1)) < 1));
    check(`${at}: the errors of both stand under it`, await page.$$eval("#script-output .figure > p", (list) => list.map((line) => line.textContent).filter((text) => /^(RMSE|R²)/.test(text))), ["RMSEC 0  ·  SEP 0  ·  Bias 0", "R² 1  ·  Slope 1  ·  Syx 0  ·  RPDC (SD/RMSE) ∞", "RMSECV 2.92  ·  SEP 3.37  ·  Bias 0", "R² 0.0286  ·  Slope 0.486  ·  Syx 3.52  ·  RPDCV (SD/RMSE) 1.17"]);
    // The colour of text, not of an axis: it is what the samples are compared with.
    check(`${at}: the line of equal values is seen`, (await patches(canvas, colours.limit, 1)).filter(({ x, y, w, h }) => Math.abs(w - h) < 2 && Math.abs(x - first.x + y - first.y) < 1.5).reduce((sum, { w }) => sum + w, 0) > 100);
    const box = await canvas.boundingBox();
    await page.touchscreen.tap(box.x + left[2].x - 10, box.y + left[2].y + 10);
    await page.waitForTimeout(60);
    check(`${at}: a tap beside one says its set, its sample, both values and what lies between them`, (await tipOf(page))[0], ["F3", "Set", "cross-validation", "Reference", "5", "Predicted", "9", "Residual", "4"]);
    check(`${at}: nothing makes the page wider than the screen`, await sideways(page), 0);
    await page.context().close();
  }
});

section("equal axes on a narrow screen", async () => {
  const page = await go(NARROW);
  await run(page, `const heights = [1, 3, 5, 9];
plot(await pw.plots.predicted(heights, flat(heights, { cols: 2 })));`);
  const canvas = await canvasOf(page);
  const { width, height } = await canvas.boundingBox();
  check("equal axes are as high as they are wide, and leave no empty room over them", [Math.abs(height - width) < 1.5, await sideways(page)], [true, 0]);
  const png = await page.evaluate(async () => {
    const pw = await import("./patworks.js");
    await pw.load();
    const { figurePNG } = await import("./figure.js");
    const d = new pw.Dataset({ name: "d", axis: Float64Array.of(0, 1), axisName: "place", axisUnit: "", X: Float64Array.of(1, 2, 3, 4), y: Float64Array.of(1, 9), ids: ["a", "b"], roles: ["test", "test"], sourceRows: [0, 1], responseName: "height" });
    const figure = await pw.plots.predicted([1, 9], d);
    // Twice as wide as high: half as high as the picture is wide.
    figure.panels[0].y.domain = [0, 5];
    figure.panels[0].x.domain = [0, 10];
    const size = async (change) => (await createImageBitmap(await figurePNG({ ...figure, panels: [{ ...figure.panels[0], ...change }] }, { width: 432 }))).height / 2;
    return (await size({})) - (await size({ aspect: undefined, height: 200 }));
  });
  check("... in a picture too, by the lengths of both axes", png, 0);
  await page.context().close();
});

// ------------------------------------------------------------------- a tap
section("a tap names a sample", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `plot(await pw.plots.spectra(flat([10, 20, 30]), { colorBy: ["low", "middle", "high"] }));`);
    const canvas = await canvasOf(page);
    const [middle] = await heights(canvas, colours[2], 0.5);
    check(`${at}: no tip before a tap`, await tipOf(page), []);
    await tapAt(page, canvas, 0.5, middle - 15);
    const [tip] = await tipOf(page);
    check(`${at}: 15 px above a line its sample is named, with its group and its value`, [tip?.slice(0, 3), tip?.[3], tip?.slice(5)], [["F2", "Colour", "middle"], "Place (mm)", ["Signal", "20"]]);
    check(`${at}: ... and said to who listens`, await page.$eval("#script-output .figure [aria-live]", (line) => /^F2, Colour middle, Place \(mm\) \d+, Signal 20$/.test(line.textContent)));
    check(`${at}: ... the line is drawn in ink`, (await heights(canvas, colours.ink, 0.25)).some((y) => Math.abs(y - middle) < 2));
    check(`${at}: the tip lies within the figure`, await page.$eval("#script-output .figure", (figure) => {
      const [outer, inner] = [figure, figure.querySelector(".tooltip")].map((element) => element.getBoundingClientRect());
      return inner.left >= outer.left && inner.right <= outer.right && inner.width > 60;
    }));
    await tapAt(page, canvas, 0.97, middle + 10);
    const inside = await page.$eval("#script-output .figure", (figure) => figure.querySelector(".tooltip").getBoundingClientRect().right <= figure.getBoundingClientRect().right);
    check(`${at}: ... also at the right edge, and no page grows wider`, [(await tipOf(page))[0]?.[0], inside, await sideways(page)], ["F2", true, 0]);
    await tapAt(page, canvas, 0.5, middle + 32);
    check(`${at}: a tap where no line is within 22 px takes it away`, [await tipOf(page), await page.$eval("#script-output .figure [aria-live]", (line) => line.textContent)], [[], ""]);
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + 0.4 * box.width, box.y + middle + 5);
    const over = (await tipOf(page))[0]?.[0];
    await page.mouse.move(box.x + 0.4 * box.width, box.y - 40);
    check(`${at}: a mouse names it as it passes, and is not read out`, [over, await tipOf(page), await page.$eval("#script-output .figure [aria-live]", (line) => line.textContent)], ["F2", [], ""]);
    // Four panels: one tip for all of them, and one to a line where there is no room for two.
    await run(page, `const figure = await pw.plots.spectra(flat([10, 20, 30]), { colorBy: ["low", "middle", "high"] });
const [panel] = figure.panels;
figure.panels = [1, 2, 3, 4].map((k) => ({ ...panel, title: \`Panel \${k}\` }));
plot(figure);`);
    const four = [await canvasOf(page, 0), await canvasOf(page, 3), await canvasOf(page, 1)];
    await tapAt(page, four[2], 0.5, middle + 16);
    const [one] = await tipOf(page);
    await canvasOf(page, 3);
    await tapAt(page, four[1], 0.5, middle + 16);
    const tips = await tipOf(page);
    check(`${at}: in a figure of four panels one tip, where the last tap was`, [one?.[0], tips.length, tips[0]?.[0], await page.$eval("#script-output .figure", (figure) => {
      const [tip, last] = [figure.querySelector(".tooltip"), figure.querySelectorAll("canvas")[3]].map((element) => element.getBoundingClientRect());
      return tip.bottom > last.top - 60 && tip.top < last.bottom;
    }), await sideways(page)], ["F2", 1, "F2", true, 0]);
    const places = await page.$$eval("#script-output .figure canvas", (list) => new Set(list.map((element) => Math.round(element.getBoundingClientRect().left))).size);
    check(`${at}: the panels stand ${size.viewport.width > 900 ? "two to a line" : "one under the other"}`, places, size.viewport.width > 900 ? 2 : 1);
    await page.context().close();
  }
});

// ------------------------------------------------------- numbers and files
section("numbers and files", async () => {
  for (const size of SIZES) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await run(page, `const beer = await pw.datasets.load("beer");
plot(await pw.plots.spectra(beer, { colorBy: "role", title: "=Two sets" }));`);
    await canvasOf(page);
    const summary = page.locator("#script-output .figure summary");
    check(`${at}: the numbers are closed at first, under "Numbers and files"`, [await summary.textContent(), await page.isVisible("#script-output .figure table")], ["Numbers and files", false]);
    await summary.tap();
    await page.waitForSelector("#script-output .figure table");
    const table = await page.$eval("#script-output .figure table", (element) => [[...element.rows[0].cells].slice(0, 5).map((cell) => cell.textContent), [...element.rows[1].cells].slice(0, 4).map((cell) => cell.textContent), element.rows.length, element.rows[0].cells.length]);
    check(`${at}: the table has the samples, their group and some of the wavelengths, end to end`, table, [["Sample", "Role", "Missing", "400", "568"], ["C1", "calibration", "no", String(+beer.X[0].toPrecision(6))], 51, 15]);
    check(`${at}: ... and says what is not in it`, await page.$eval("#script-output .figure .table-scroll .hint", (line) => line.textContent), "Here are the first 50 of 60 rows and 12 of 926 columns; the CSV file has all.");
    const buttons = page.locator("#script-output .figure details button");
    check(`${at}: the buttons and the line that opens them are large enough for a finger, and nothing is wider than the screen`, [await buttons.allTextContents(), (await page.$$eval("#script-output .figure summary, #script-output .figure details button", (list) => list.map((element) => element.getBoundingClientRect().height))).filter((height) => height < 44), await sideways(page)], [["Save picture (PNG)", "Save numbers (CSV)"], [], 0]);
    const saved = async (n) => {
      const [download] = await Promise.all([page.waitForEvent("download"), buttons.nth(n).tap()]);
      return [download.suggestedFilename(), readFileSync(await download.path())];
    };
    const [csvName, csv] = await saved(1);
    const figure = await pw.plots.spectra(beer, { colorBy: "role" });
    check(`${at}: the CSV file has every row and every wavelength, at full precision`, [csvName, csv.toString() === csvOf(figure.tables[0]).join(""), csv.toString().split("\n").length], ["spectra.csv", true, 62]);
    const [pngName, png] = await saved(0);
    /** The picture as pixels: its size, and in which rows each colour stands. */
    const seen = await page.evaluate(async ([data, wanted]) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
      const c = canvas.getContext("2d");
      c.drawImage(bitmap, 0, 0);
      const pixels = c.getImageData(0, 0, canvas.width, canvas.height).data;
      const rows = Object.fromEntries(Object.keys(wanted).map((name) => [name, []]));
      const of = new Map(Object.entries(wanted).map(([name, hex]) => [parseInt(hex.slice(1), 16), name]));
      for (let k = 0; k < pixels.length; k += 4) {
        const name = of.get((pixels[k] << 16) | (pixels[k + 1] << 8) | pixels[k + 2]);
        if (name) rows[name].push(Math.floor(k / 4 / canvas.width / 2));
      }
      const box = document.querySelector("#script-output .figure .panels").getBoundingClientRect();
      const between = (list, a, b) => list.filter((y) => y >= a && y < b).length;
      return { size: [canvas.width, canvas.height], corner: [...pixels.slice(0, 4)], legend: [1, 3].map((k) => between(rows[k], 53, 75)), panel: [1, 3].map((k) => between(rows[k], 85, 85 + box.height)), title: between(rows.ink, 14, 34), box: [box.width, box.height] };
    }, [png.toString("base64"), colours]);
    // (A picture is a whole number of CSS px wide, where the figure on the page can end within one.)
    check(`${at}: the picture is twice the size of the figure, on the page's own ground`, [pngName, seen.size[0], seen.size[1] > 2 * seen.box[1] + 120, seen.corner], ["spectra.png", 2 * (Math.round(seen.box[0]) + 32), true, [...colours.surface.match(/\w\w/g).map((v) => parseInt(v, 16)), 255]]);
    check(`${at}: ... with the title, both colours in the legend and in the panel`, [seen.title > 100, seen.legend.map((count) => count >= 28), seen.panel.map((count) => count > 500)], [true, [true, true], [true, true]]);
    check(`${at}: the page says where files go`, await status(page), "spectra.png offered. On an iPad, Safari asks before saving it (by default to Downloads in Files).");
    // A figure with two tables: a file each.
    await run(page, `plot(await pw.plots.spectra(await pw.datasets.load("beer"), { colorBy: "role", summary: "mean" }));`);
    await page.locator("#script-output .figure summary").tap();
    await page.waitForSelector("#script-output .figure table"); // (they are made as it opens)
    check(`${at}: of two tables each has its name and its file`, [await buttons.allTextContents(), await page.$$eval("#script-output .figure caption", (list) => list.map((caption) => caption.textContent)), (await saved(2))[0]], [["Save picture (PNG)", "Save numbers: Mean (CSV)", "Save numbers: SD (CSV)"], ["Mean", "SD"], "spectra-sd.csv"]);
    await page.context().close();
  }
});

// ---------------------------------------- a picture without the figure
section("a picture without the figure", async () => {
  const page = await go(SIZES[0]);
  const beerFigure = `const pw = await import("./patworks.js");
await pw.load();
const beer = await pw.datasets.load("beer");
const model = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(beer.role("calibration"));
const figure = await pw.plots.scores(model, beer, { colorBy: "role" });
`;
  const text = "const text = async (blob) => btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(\"\"));\n";
  const seen = await page.evaluate(async (code) => (await (0, eval)(`(async () => { ${code} })()`)), `${beerFigure}${text}const { figurePNG } = await import("./figure.js");
    const refused = await Promise.all([[figure, { theme: "blue" }], [figure, { width: 100 }], [{ ...figure, says: "" }]].map((given) => figurePNG(...given).then(() => "", (error) => error.message)));
    const [light, dark, wide] = await Promise.all([figurePNG(figure), figurePNG(figure, { theme: "dark" }), figurePNG(figure, { width: 1600 })]);
    return { type: light.type, pictures: [await text(light), await text(dark), await text(wide)], cards: document.querySelectorAll(".figure").length, refused };`);
  const [light, dark, wide] = [await inPicture(page, seen.pictures[0], COLOURS.light), await inPicture(page, seen.pictures[1], COLOURS.dark), await inPicture(page, seen.pictures[2], COLOURS.light)];
  check("the picture of a figure is made with nothing of it on the page", [seen.type, seen.cards, light.size[0], light.size[1] > 460 && light.size[1] < 560, wide.size[0]], ["image/png", 0, 800, true, 1600]);
  check("... in light colours, with both groups, the limit and the words", [light.corner, light.counts[1] > 2000, light.counts[3] > 1000, light.counts.limit > 500, light.counts.ink > 100], [COLOURS.light.surface, true, true, true, true]);
  check("... and in dark ones on a page that is light", [dark.corner, dark.counts[1] > 2000, dark.counts[3] > 1000, dark.counts.ink > 100], [COLOURS.dark.surface, true, true, true]);
  check("another theme, a width that is none and a figure with a fault are refused in words", seen.refused, ['The theme of a picture is "light" or "dark", not blue.', "The width of a picture is 320 to 4000 px, not 100.", "This figure cannot be drawn: a figure says in one sentence what it shows (says)."]);
  const inWorker = await page.evaluate((code) => new Promise((done, fail) => {
    const url = URL.createObjectURL(new Blob([code.replaceAll('import("./', `import("${location.origin}/`)], { type: "text/javascript" }));
    const worker = new Worker(url, { type: "module" });
    worker.onmessage = ({ data }) => (worker.terminate(), done(data));
    worker.onerror = ({ message }) => (worker.terminate(), fail(new Error(message)));
  }), `${beerFigure}${text}const { figurePNG } = await import("./figure.js");
postMessage(typeof document === "undefined" ? await text(await figurePNG(figure)) : "");`);
  const there = await inPicture(page, inWorker, COLOURS.light);
  check("a worker makes the same picture, but for its letters", [there.size[0], Math.abs(there.size[1] - light.size[1]) < 40, there.corner, Math.abs(there.counts[1] / light.counts[1] - 1) < 0.1, Math.abs(there.counts[3] / light.counts[3] - 1) < 0.1], [800, true, COLOURS.light.surface, true, true]);
  await page.context().close();
});

// ------------------------------------------------------------ many figures
section("many figures", async () => {
  const page = await go(SIZES[0]);
  const { 1: light } = COLOURS.light;
  await run(page, `plot(await Promise.all(Array.from({ length: 40 }, (_, k) => pw.plots.spectra(flat([1, 2 + k])))));`);
  const held = () => page.$$eval("#script-output .figure canvas", (list) => [list.length, list.flatMap((canvas, k) => (canvas.width ? [k] : []))]);
  await canvasOf(page, 0);
  const [count, first] = await held();
  check("40 figures: those near the first hold a bitmap, the others none", [count, first[0], first.length < 12], [40, 0, true]);
  await canvasOf(page, 39);
  await page.waitForTimeout(100);
  const [, last] = await held();
  check("... at the last one they are others, and the first has given its own back", [last.at(-1), last.length < 12, last.includes(0)], [39, true, false]);
  check("... which is drawn again when one comes back", (await pixels(await canvasOf(page, 0), { light })).light > 500);
  // Other colours.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(200);
  const both = { light, dark: COLOURS.dark[1] };
  const seen = await pixels(await canvasOf(page, 0), both);
  check("in dark colours what is on screen is drawn again in them", [seen.light, seen.dark > 500], [0, true]);
  const far = await pixels(await canvasOf(page, 39), both);
  check("... and what comes on screen later too", [far.light, far.dark > 500], [0, true]);
  await page.evaluate(() => (globalThis.gone = [...document.querySelectorAll("#script-output .figure canvas")]));
  await run(page, "print(1);");
  check("the next run takes them away, and none keeps its bitmap", await page.evaluate(() => [globalThis.gone.length, globalThis.gone.filter((canvas) => canvas.isConnected || canvas.width).length]), [40, 0]);
  await page.context().close();
});

// --------------------------------------------------- stopped, cleared, late
section("stopped, cleared, or without its file", async () => {
  const figures = (page) => page.$$eval("#script-output > *", (list) => list.map((child) => [child.localName, child.querySelectorAll("canvas").length]));
  const slow = async (page) => page.route("**/figure.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  const code = `${MADE}plot(await pw.plots.spectra(flat([1, 2])));\nprint("sent");\nfor (;;) await new Promise((resolve) => setTimeout(resolve, 50));`;
  const sent = (page) => page.waitForFunction(() => document.getElementById("script-output").textContent.includes("sent"), null, { timeout: 30000 });

  const page = await go();
  await start(page, code);
  await sent(page);
  await page.waitForSelector("#script-output .figure canvas");
  await page.locator("#script-stop").tap();
  check("a run that is stopped keeps its figure", [await figures(page), (await pixels(await canvasOf(page), { 1: COLOURS.dark[1] }))[1] > 500], [[["div", 1], ["pre", 0]], true]);
  await page.context().close();

  const late = await go(SIZES[1], { prepare: slow });
  await start(late, code);
  await sent(late);
  check("while figure.js loads its place is held, over what follows", [await figures(late), await late.$eval("#script-output > div", (box) => box.getBoundingClientRect().height)], [[["div", 0], ["pre", 0]], 290]);
  await late.locator("#script-stop").tap();
  await late.waitForSelector("#script-output .figure canvas", { timeout: 10000 });
  check("... and stopped then, the figure still comes: no empty place stays", [await figures(late), await late.$eval("#script-output > div", (box) => box.style.minHeight)], [[["div", 1], ["pre", 0]], ""]);
  await late.context().close();

  const cleared = await go(SIZES[1], { prepare: slow });
  await start(cleared, code);
  await sent(cleared);
  await onScreen(cleared, "#blind");
  await cleared.locator("#blind").tap(); // (blind mode clears what a script gave: it can hold test results)
  await cleared.waitForFunction(() => !document.getElementById("script-output").childElementCount, null, { timeout: 10000 });
  await cleared.waitForTimeout(2000);
  check("an output that is cleared meanwhile stays empty", await figures(cleared), []);
  await cleared.context().close();

  const without = await go(SIZES[1], { expected: /figure\.js|Failed to load resource/, prepare: (page) => page.route("**/figure.js", (route) => route.abort()) });
  await run(without, `plot(await pw.plots.spectra(flat([1.5, 2.5]), { colorBy: "response" }));\nprint("goes on");`);
  const [said] = await errorTexts(without);
  check("without figure.js the figure is a sentence that says so, and its first numbers", [/^This figure cannot be drawn: figure\.js did not load; is the device offline\? \(.*\) Its first numbers:$/.test(said), await without.$eval("#script-output table", (table) => [...table.rows].map((row) => [...row.cells].slice(0, 5).map((cell) => cell.textContent))), await without.$eval("#script-output > :last-child", (line) => line.textContent)], [true, [["", "Sample", "height", "Missing", "0"], ["0", "F1", "1.5", "false", "1.5"], ["1", "F2", "2.5", "false", "2.5"]], "goes on"]);
  await without.context().close();
});

// ------------------------------- many samples in a pixel, names that tell, memory
section("many samples in a pixel, names of groups, and memory", async () => {
  for (const size of [SIZES[0], NARROW]) {
    const at = `${size.viewport.width} px, ${size.colorScheme}`;
    const colours = COLOURS[size.colorScheme];
    const page = await go(size);
    await listen(page);
    const labelOf = async () => (await noted(page)).texts.map(({ text }) => text).findLast((text) => /^Sample/.test(text));
    const maps = [];
    for (const n of [12000, 30]) {
      await noted(page);
      await run(page, `plot(await pw.plots.splits(Array.from({ length: ${n} }, (_, i) => i % 5), ${n}));`);
      const { 1: training, 3: tested } = await pixels(await canvasOf(page), { 1: colours[1], 3: colours[3] });
      maps.push([training > 1000, tested > 1000, /(in a|per) pixel.*mixed$/.test(await labelOf())]);
    }
    check(`${at}: of 12000 samples a pixel has the mixed colour of those in it, not that of a test sample alone, and the axis says so; of 30 none is mixed`, maps, [[false, false, true], [true, true, false]]);

    // Four groups of which the last is narrow, and eight with long names.
    const groups = { narrow: [20, 20, 20, 3].flatMap((count, k) => Array(count).fill(`plant ${k + 1}`)), long: Array.from({ length: 80 }, (_, i) => `batch ${["fast", "slow"][Math.floor(i / 10) % 2]} week ${Math.floor(i / 20)}`) };
    for (const [what, groupBy] of Object.entries(groups)) {
      await noted(page);
      await run(page, `plot(await pw.plots.splits(Array.from({ length: ${groupBy.length} }, (_, i) => i % 5), ${groupBy.length}, { groupBy: ${JSON.stringify(groupBy)} }));`);
      await canvasOf(page);
      const { texts, upright } = await noted(page);
      const written = [...new Set([...texts.map(({ text }) => text), ...upright])].filter((text) => (what === "long" ? /\d$/.test(text) && /fast|slow/.test(text) : /^pl|^…/.test(text)));
      const all = [...new Set(groupBy)];
      if (what === "narrow") check(`${at}: the name of a narrow group is written so that it says which one it is, or not at all (${written.join(", ")})`, written.every((text) => all.includes(text) || /\d$/.test(text)) && written.length >= 3);
      else check(`${at}: eight groups with long names have eight names (${written[0]})`, written.length, 8);
    }

    // Groups of one width have a name each, whole, however many there are; one that has no room at all is told.
    const written = async (code) => {
      await noted(page);
      await run(page, code);
      await canvasOf(page);
      const { texts, upright } = await noted(page);
      return { all: [...texts.map(({ text }) => text), ...upright] };
    };
    const lost = [];
    for (const count of [2, 3, 4, 5, 6, 8]) {
      const names = Array.from({ length: count }, (_, k) => `batch ${k + 1}`);
      const { all } = await written(`plot(await pw.plots.splits(Array.from({ length: 40 }, (_, i) => i % 5), 40, { groupBy: Array.from({ length: 40 }, (_, i) => "batch " + (Math.floor((i * ${count}) / 40) + 1)) }));`);
      lost.push(...names.filter((name) => !all.includes(name)).map((name) => `${name} of ${count}`), ...all.filter((text) => /no room/.test(text)));
    }
    check(`${at}: 2 to 8 groups of one width have all their names`, lost, []);
    const { all: beside } = await written(`plot(await pw.plots.splits(Array.from({ length: 200 }, (_, i) => i % 5), 200, { groupBy: Array.from({ length: 200 }, (_, i) => (i < 99 ? "plant 1" : i < 198 ? "plant 2" : i < 199 ? "plant 3" : "plant 4")) }));`);
    check(`${at}: a group too narrow for its name is told beside the axis`, [["plant 1", "plant 2"].every((name) => beside.includes(name)), beside.some((text) => /^Sample, by group.*1 name has no room/.test(text))], [true, true]);
    const { all: designs } = await written(`plot(await pw.plots.cvSchemes(40, ["venetian", "contiguous", "random"], { numFolds: 4, groupBy: Array.from({ length: 40 }, (_, i) => Math.floor(i / 5)) }));`);
    check(`${at}: the names of designs are whole, in two lines where they have no room in one`, ["venetian", "contiguous", "random"].filter((name) => !designs.some((text) => text === name || new RegExp(`^${name} \\(4 splits, \\d shared\\)$`).test(text))), []);

    // No number of a range, and no setting, is lost in a box.
    const { all: boxes } = await written(`const d = flat(Array.from({ length: 12 }, (_, i) => i), { cols: 300, value: (i, j) => Math.sin((i + 1) * (j + 1)) + i / 9 });
plot(await pw.plots.pipeline(await pw.pipeline(pw.snv(), pw.selectRange({ start: d.axis[40], end: d.axis[210] }), pw.pls({ components: 2 })).fit(d), d));`);
    const { all: options } = await written(`const regions = ["5700–6100 cm-1", "5100–6200 cm-1", "SavGol(W=15,P=2,D=1)"];
plot(await pw.plots.searchPath({ results: regions.flatMap((region) => ["snv", "msc"].flatMap((scatter) => [1, 2].map((components) => ({ parameters: { region, scatter, components }, score: components + region.length, status: "passed" })))), bestIndex: 0, scoring: "rmse", direction: "minimize" }));`);
    const whole = options.join(" ").replace(/\s/g, "");
    check(`${at}: boxes keep both ends of a range and every setting`, [boxes.concat(options).filter((text) => text.includes("…")), ["5700–6100cm-1", "5100–6200cm-1", "SavGol(W=15,P=2,D=1)"].filter((text) => !whole.includes(text))], [[], []]);

    // Names that lie flat ask for no more height, and those that stand for theirs, also on a tablet that was turned.
    const flatly = (names) => `const names = ${JSON.stringify(names)}; plot(await pw.plots.confusion({ classes: names, counts: names.map((_, i) => names.map((_, j) => (i === j ? 9 : 1))) }));`;
    const height = async () => (await canvasOf(page)).evaluate((canvas) => canvas.clientHeight);
    await run(page, flatly(["A", "B", "C"]));
    const plain = await height();
    await run(page, flatly(["wheat variety Alpha", "wheat variety Beta", "wheat variety Gamma"]));
    const long = await height();
    check(`${at}: long names add height where they stand upright, and none where they lie (${plain} and ${long} px)`, size.viewport.width > 700 ? long === plain : long > plain + 80);
    const turned = size.viewport.width > 700 ? NARROW.viewport : SIZES[0].viewport;
    await page.setViewportSize(turned);
    await page.waitForTimeout(300);
    const after = await height();
    check(`${at}: ... and on a screen of ${turned.width} px what that one asks for (${after} px)`, turned.width > 700 ? after === plain : after > plain + 80);
    await page.context().close();
  }

  if (browser.browserType().name() !== "chromium") return; // (the other browsers do not say what they hold)
  const page = await go();
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const held = async () => {
    for (let k = 0; k < 3; k++) await session.send("HeapProfiler.collectGarbage");
    return (await session.send("Performance.getMetrics")).metrics.find(({ name }) => name === "JSHeapUsedSize").value / 1e6;
  };
  const before = await held();
  const large = "const at = Array.from({ length: 60000 }, (_, i) => Math.sin(i)); const data = flat(at, { cols: 2 }); for (let k = 0; k < 4; k++) plot(await pw.plots.predicted({ ids: data.ids, values: data.y.map((v) => v + k) }, data));";
  const runs = [];
  for (let k = 0; k < 4; k++) {
    await run(page, large);
    await canvasOf(page);
    runs.push(await held());
  }
  await run(page, "print(1);");
  const end = await held();
  const own = runs[0] - before;
  check(`the memory of figures is given back when the next run replaces them (${[before, ...runs, end].map((v) => v.toFixed(0)).join(", ")} MB)`, own > 5 && runs[3] - runs[0] < 0.3 * own && end - before < 0.3 * own);
  await page.context().close();
});

// --------------------------------------------------------- what is refused
/** Safari's engine does not always say in which line of a script an error arose (lineOf in web/script-worker.js): the sentence then goes without. */
const NO_LINE = process.argv.includes("--browser=webkit");
section("what plot() takes", async () => {
  const page = await go();
  await run(page, `const figure = pw.plots.spectra(flat([1, 2]));\nplot(figure);\nprint("not reached");`);
  check("a figure that is still being made: the script stops at that line, and says what to write", [await errorTexts(page), await status(page)].flat().map((text) => (NO_LINE ? /with await\.(?: \(line 6\))?$|^Stopped with an error after [\d.]+ ms(?:, at line 6)?\.$/ : /with await\. \(line 6\)$|^Stopped with an error after .*, at line 6\.$/).test(text)), [true, true]);
  await run(page, `plot({ x: [1, 2], y: [3, 4] });`);
  check("... lists of one's own: what draws them", (await errorTexts(page)).map((text) => /takes a figure that pw\.plots makes.*plot\.line\(\{ x, ys \}\).*plot\.scatter/.test(text)), [true]);
  await run(page, `plot([]);\nplot.line({ x: [1, 2], ys: [[1, 2]] });\nplot.scatter({ x: [1, 2], y: [2, 1] });\nprint("done");`);
  check("no figures draw nothing; plot.line and plot.scatter draw as before", await page.$$eval("#script-output > *", (list) => list.map((child) => child.querySelectorAll("canvas").length)), [1, 1, 0]);
  await run(page, `const figure = await pw.plots.spectra(flat([1, 2]));
figure.panels[0].y.label = "Absorbance";
figure.panels[0].marks[0].colour = "#ff0000";
plot(figure);
print("goes on");`);
  check("a figure that a script changed into none is a sentence, and the script goes on", [await errorTexts(page), await page.$eval("#script-output > :last-child", (line) => line.textContent)], [['This figure cannot be drawn: a mark "lines" of panel 1 has a colour that is none (1 to 7, ink, muted, missing, limit, reference, zero).'], "goes on"]);
  await run(page, `const figure = await pw.plots.spectra(flat([1, 2]));
plot(figure, await pw.plots.spectra(flat([1, 2, 3]), { title: "Second" }), [figure]);`);
  check("figures given one after the other are drawn one after the other", await page.$$eval("#script-output .figure .plot-title", (list) => list.map((title) => title.textContent)), ["Spectra", "Second", "Spectra"]);
  const refused = [];
  for (const change of ["figure.info.model = { predict: () => 1 }", "figure.tables[0].columns[0].values[1] = Symbol(\"x\")", "figure.note = pw.plots.spectra(flat([1]))"]) {
    await run(page, `const figure = await pw.plots.spectra(flat([1, 2]));\n${change};\nplot(figure);`);
    refused.push((await errorTexts(page)).map((text) => (NO_LINE ? /, and (.*)\.(?: \(line 7\))?$/ : /, and (.*)\. \(line 7\)$/).exec(text)?.[1] ?? text).join());
  }
  check("what no figure can hold is named with its place", refused, ["figure.info.model.predict is a function", "figure.tables.0.columns.0.values.1 is a symbol", "figure.note is still being made: write await in front of it"]);
  await run(page, `const large = async (title) => Object.assign(await pw.plots.spectra(flat([1, 2]), { title }), { more: new Float64Array(8e6) });
plot(await large("One"));
plot(await large("Two"));
print("goes on");`);
  check("more numbers than a run may show (120 MB): the figure is named and left out, and the script goes on", await page.$$eval("#script-output > *", (list) => list.map((child) => child.querySelector("canvas") ? "figure" : child.textContent)), ["figure", "The figure Two is not shown: the figures of a run hold at most 120 MB of numbers together. Draw fewer spectra or variables, or run the script in parts.", "goes on"]);
  await page.context().close();
});

section("an example of the Library", async () => {
  const name = "spectra+SpectraPlot";
  const entry = { ...JSON.parse(read("library-list.json")).e.find(({ n }) => n === name), ...JSON.parse(read("library-data.json")).e[name] };
  const page = await go(SIZES[0]);
  const { code } = await page.evaluate(async (given) => {
    const made = await globalThis.patworksPage.exampleSetup(given);
    return typeof made === "string" ? { code: made } : { code: made.code ?? made.script ?? made.text };
  }, entry);
  await start(page, code);
  await page.waitForFunction((end) => new RegExp(end).test(document.getElementById("script-status").textContent), END.source, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll("#script-output .figure canvas").length === 2, null, { timeout: 30000 });
  check("its two figures stand each over what it prints of them", await page.$$eval("#script-output > *", (list) => list.map((child) => child.querySelector(".plot-title")?.textContent ?? child.textContent)), ["Spectra as measured", "as measured: C7 lies farthest from the mean, 6.3 times as far as usual", "Spectra after SNV", "after SNV: C7 lies farthest from the mean, 6.3 times as far as usual"]);
  check("... on a screen held upright, no wider than it", await sideways(page), 0);
  await page.context().close();
});

for (const [name, runIt] of sections.filter(([name]) => name.includes(only))) {
  console.log(`\n${name}`);
  await runIt();
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
console.log(failures ? `\n${failures} check(s) FAILED.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);

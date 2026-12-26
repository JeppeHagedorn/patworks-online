#!/usr/bin/env node
// Figures (pw.plots, plot(figure)) in the Script cell of the page, by touch, at
// 768x1024 in light and 1024x768 in dark colours:
//   - what is drawn: the lines have the colours of their groups or of the
//     scale, break at a gap, keep a peak of one channel among 20,000, and lie
//     in the direction of the axis;
//   - a tap 15 px beside a line names its sample and its value, also for who
//     listens; the picture has a name, and the numbers stand in a table;
//   - the picture (PNG, with title, legend and note) and the numbers (CSV) that
//     are saved;
//   - outputs keep their order; a run that is stopped keeps its figures, and
//     one whose output is cleared leaves none, also while figure.js still
//     loads; without it the figure is a sentence and its numbers;
//   - of 40 figures only those near what one sees hold a bitmap (Safari allows
//     a page only so many); in other colours all are drawn again;
//   - what plot() refuses, and how; an example of the Library with figures.
//
//   NODE_PATH=$(npm root -g) node tools/check_figures_page.mjs [--browser=webkit] [--only=<words of a section>]
//
// The numbers of a figure are checked in tools/check_plots.mjs. Exits non-zero
// on any failure.

import { readFileSync } from "node:fs";
import { MORE, csvOf } from "../web/figure.js";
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
  return [scheme, { 1: of("series-1"), 2: of("series-2"), 3: of("series-3"), ...Object.fromEntries(MORE[scheme].map((hex, i) => [i + 4, hex])), missing: of("axis"), ink: of("ink"), surface: of("surface") }];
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
    const all = await pixels(ten, Object.fromEntries(Object.entries(colours).filter(([name]) => name !== "surface")));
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
    check(`${at}: the picture is twice the size of the figure, on the page's own ground`, [pngName, seen.size[0], seen.size[1] > 2 * seen.box[1] + 120, seen.corner], ["spectra.png", Math.floor(2 * (seen.box[0] + 32)), true, [...colours.surface.match(/\w\w/g).map((v) => parseInt(v, 16)), 255]]);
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

// --------------------------------------------------------- what is refused
section("what plot() takes", async () => {
  const page = await go();
  await run(page, `const figure = pw.plots.spectra(flat([1, 2]));\nplot(figure);\nprint("not reached");`);
  check("a figure that is still being made: the script stops at that line, and says what to write", [await errorTexts(page), await status(page)].flat().map((text) => /with await\. \(line 6\)$|^Stopped with an error after .*, at line 6\.$/.test(text)), [true, true]);
  await run(page, `plot({ x: [1, 2], y: [3, 4] });`);
  check("... lists of one's own: what draws them", (await errorTexts(page)).map((text) => /takes a figure that pw\.plots makes.*plot\.line\(\{ x, ys \}\).*plot\.scatter/.test(text)), [true]);
  await run(page, `plot([]);\nplot.line({ x: [1, 2], ys: [[1, 2]] });\nplot.scatter({ x: [1, 2], y: [2, 1] });\nprint("done");`);
  check("no figures draw nothing; plot.line and plot.scatter draw as before", await page.$$eval("#script-output > *", (list) => list.map((child) => child.querySelectorAll("canvas").length)), [1, 1, 0]);
  await run(page, `const figure = await pw.plots.spectra(flat([1, 2]));
figure.panels[0].y.label = "Absorbance";
figure.panels[0].marks[0].colour = "#ff0000";
plot(figure);
print("goes on");`);
  check("a figure that a script changed into none is a sentence, and the script goes on", [await errorTexts(page), await page.$eval("#script-output > :last-child", (line) => line.textContent)], [['This figure cannot be drawn: a mark "lines" of panel 1 has a colour that is none (1 to 7, ink, muted, missing).'], "goes on"]);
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

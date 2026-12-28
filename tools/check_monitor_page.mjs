#!/usr/bin/env node
// The monitoring view (web/monitor.html) in headless Chromium: its numbers
// equal the patworks.js API on the same data (moving-block SD and its
// stream, the residual control chart, T² and Q of new spectra, the batch
// monitor), the stream and batch end points agree, the alarms come at the
// expected checks, a saved analysis made by the workbench in this run is a
// calibration, Stop ends a run, the exports and the code panels agree with
// the screen, the view works offline after one visit, the layout fits an
// iPad in both orientations with 44 px targets, and nothing but the page's
// own files is requested. Every sequence is made here from the repository's
// beer study. Needs Playwright with Chromium (not a project dependency;
// --browser=webkit is accepted but has not been tried, see page_browser.mjs):
//
//   NODE_PATH=$(npm root -g) node tools/check_monitor_page.mjs

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { splitCsv } from "../web/csv.js";
import { browserName, launchBrowser } from "./page_browser.mjs";

const require = createRequire(import.meta.url);
const { devices } = require("playwright");

const root = fileURLToPath(new URL("..", import.meta.url));
const web = join(root, "web");
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};
const server = createServer(async (request, response) => {
  let path = normalize(decodeURIComponent(new URL(request.url, "http://x").pathname));
  if (path.startsWith("/patworks-online/")) path = path.slice("/patworks-online".length);
  else if (path === "/patworks-online") path = "/";
  try {
    const body = await readFile(join(web, path === "/" ? "index.html" : path));
    response.writeHead(200, { "content-type": types[extname(path)] ?? types[".html"] }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
const check = (what, actual, wanted) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  // Long arrays are cut short when they agree.
  const shown = (value) => {
    const text = JSON.stringify(value);
    return ok && text.length > 200 ? `${text.slice(0, 200)}…` : text;
  };
  console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${shown(actual)}${ok ? "" : ` (expected ${shown(wanted)})`}`);
};

// ------------------------------------------------------------- test data (beer only)

const LATER_CHAIN = "snv>whittaker(gcv)"; // a chain of version 4 (SNV and a Whittaker smoother)

await pw.load({ module: readFileSync(join(web, "pkg/patworks_wasm_bg.wasm")), extra: readFileSync(join(web, "pkg/patworks_extra_bg.wasm")) });
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8")));
const cal = beer.role("calibration");
const test = beer.role("test");

// A blend converging as in the recipe: X_i = m + (x_i - m) exp(-i/6), over the calibration beers.
const n = cal.rows;
const p = cal.cols;
const mean = new Float64Array(p);
for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) mean[j] += cal.X[i * p + j] / n;
const blendX = new Float64Array(n * p);
for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) blendX[i * p + j] = mean[j] + (cal.X[i * p + j] - mean[j]) * Math.exp(-i / 6);
const blendSet = new pw.Dataset({ ...cal, name: "blend", X: blendX, y: new Float64Array(n).fill(NaN), responseName: "", responseUnit: "", ids: cal.ids.map((_, i) => `S${i + 1}`), roles: cal.ids.map(() => "calibration") });
const blendCsv = pw.datasets.toCSV(blendSet);

// The same blend as JCAMP-DX files on every 10th wavelength, 5 s apart with a
// 120 s gap before scan 26, named in the REVERSE of their acquisition order.
const sparse = [...Array(p).keys()].filter((j) => j % 10 === 0);
const stamp = (seconds) => {
  const d = new Date(Date.UTC(2026, 0, 1, 10, 0, 0) + seconds * 1000);
  const two = (v) => String(v).padStart(2, "0");
  return `${d.getUTCFullYear()}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
};
const scanTimes = [...Array(n).keys()].map((i) => 5 * i + (i >= 25 ? 120 : 0));
const jcampFiles = [...Array(n).keys()].map((i) => {
  const x = sparse.map((j) => cal.axis[j]);
  const y = sparse.map((j) => blendX[i * p + j]);
  const text = [
    `##TITLE=blend scan ${i + 1}`,
    "##JCAMP-DX=4.24",
    "##DATA TYPE=NEAR INFRARED SPECTRUM",
    "##XUNITS=NANOMETERS",
    "##YUNITS=ABSORBANCE",
    `##LONGDATE=${stamp(scanTimes[i])}`,
    `##NPOINTS=${x.length}`,
    `##FIRSTX=${x[0]}`,
    `##LASTX=${x[x.length - 1]}`,
    "##XFACTOR=1",
    "##YFACTOR=1",
    "##XYPOINTS=(XY..XY)",
    ...x.map((v, k) => `${v}, ${y[k]}`),
    "##END=",
  ].join("\n");
  return { name: `run-${n - i}.jdx`, mimeType: "chemical/x-jcamp-dx", buffer: Buffer.from(text + "\n") };
});

// A monitoring sequence: the test beers, then the same spectra with references 1.5 % Plato lower.
const twice = (fn) => [...test.ids.map((id) => fn(id, 0)), ...test.ids.map((id) => fn(id, 1))];
const seqX = new Float64Array(2 * test.X.length);
seqX.set(test.X, 0);
seqX.set(test.X, test.X.length);
const driftSet = new pw.Dataset({
  ...test,
  name: "drift",
  X: seqX,
  y: Float64Array.from([...test.y, ...Array.from(test.y, (v) => v - 1.5)]),
  ids: twice((id, k) => (k ? `${id}b` : id)),
  roles: twice(() => "test"),
  sourceRows: twice(() => 0).map((_, i) => i),
});
const driftCsv = pw.datasets.toCSV(driftSet);
const beerCsv = pw.datasets.toCSV(beer);
const calCsv = pw.datasets.toCSV(cal);
const testCsv = pw.datasets.toCSV(test);
const csvFile = (name, text) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
const scratch = mkdtempSync(join(tmpdir(), "patworks-monitor-"));

// ------------------------------------------------------------- browser

const browser = await launchBrowser();
/** How many chart results with residuals a page still holds anywhere, after a garbage collection; null where the browser cannot say (Chromium's debugger can). */
async function chartResultsHeld(tab) {
  if (browserName !== "chromium") return null;
  const cdp = await tab.context().newCDPSession(tab);
  try {
    const { result: proto } = await cdp.send("Runtime.evaluate", { expression: "Object.prototype" });
    const { objects } = await cdp.send("Runtime.queryObjects", { prototypeObjectId: proto.objectId });
    const { result } = await cdp.send("Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration: "function () { return this.filter((o) => Object.hasOwn(o, 'studies') && Object.hasOwn(o, 'residuals') && o.residuals?.length > 0).length; }",
      returnByValue: true,
    });
    return result.value;
  } finally {
    await cdp.detach();
  }
}
const errors = [];
const foreign = [];
const watch = (page, label) => {
  page.on("console", (message) => message.type() === "error" && errors.push(`${label}: ${message.text()}`));
  page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
  page.on("request", (request) => request.url().startsWith(origin) || request.url().startsWith("blob:") || request.url().startsWith("data:") || foreign.push(request.url()));
};
const idle = (page) => page.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 120000 });
const ready = (page) => page.waitForFunction(() => /ready/.test(document.getElementById("engine").textContent), null, { timeout: 60000 });
const act = async (page, fn) => {
  await fn();
  await page.waitForTimeout(50);
  await idle(page);
};
const nulls = (values) => Array.from(values, (v) => (Number.isFinite(v) ? v : null));
const firstTrue = (flags) => flags.findIndex(Boolean) + 1;

// ------------------------------------------------- 1. the workbench saves an analysis; its link

const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const bench = await context.newPage();
watch(bench, "workbench");
await bench.goto(`${origin}/?lv=4`);
await bench.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
check("workbench: the masthead links to the monitoring view", await bench.getAttribute("#monitor-link", "href"), "monitor.html");
check("workbench: the link is at least 44 px tall", (await bench.locator("#monitor-link").boundingBox()).height >= 44, true);
{
  // The way back to wouh.me, in the upper right corner: 44 px to a finger, in the window, and neither lies on another control.
  const wrong = [];
  const visit = await context.newPage();
  for (const [view, path] of [["one page", "?view=page"], ["stages", "?view=stages"], ["monitoring", "monitor.html"]]) {
    await visit.goto(`${origin}/${path}`);
    await visit.waitForSelector(path === "?view=stages" ? "#stage-nav" : ".home-link");
    for (const width of [375, 600, 768, 820, 1024, 1366]) {
      const tall = view === "stages" && width <= 805 ? 35 : 44; // (there it stands over the buttons, in the line of the name)
      await visit.setViewportSize({ width, height: 900 });
      const found = await visit.evaluate((least) => {
        const link = document.querySelector(".home-link");
        const { left, top, right, bottom, width: wide, height } = link.getBoundingClientRect();
        return [link.href, link.getAttribute("aria-label"), wide >= 44 && height >= least && top >= 0, [[left + 2, top + 2], [right - 2, top + 2], [left + 2, bottom - 2], [right - 2, bottom - 2]].every(([x, y]) => document.elementFromPoint(x, y) === link)];
      }, tall);
      if (JSON.stringify(found) !== JSON.stringify(["https://www.wouh.me/", "wouh.me", true, true])) wrong.push([view, width, ...found]);
      const sideways = await visit.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (sideways > 0) wrong.push([view, width, `${sideways} px sideways`]);
    }
  }
  check("the link to wouh.me can be pressed (44 px, over the buttons 35) in both views and in the monitoring view, and none of them scrolls sideways", wrong, []);
  await visit.close();
}
const [savedDownload] = await Promise.all([bench.waitForEvent("download"), bench.click("#analysis-save")]);
const savedPath = await savedDownload.path();
const saved = JSON.parse(readFileSync(savedPath, "utf8"));
check("workbench: the saved analysis is SNV, PLS 4 LV, venetian 5", [saved.settings.preprocess, saved.settings.numComponents, saved.settings.cvMethod, saved.settings.folds], ["snv", 4, "venetian", 5]);
// The same with spectra opened from a CSV file (the beer study as CSV): its analysis names the file's SHA-256.
await bench.setInputFiles("#spectra-open", csvFile("beer-study.csv", beerCsv));
await bench.waitForFunction(() => /beer-study\.csv/.test(document.getElementById("file-status").textContent) && document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
await bench.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
await bench.selectOption("#lv", "3");
await bench.waitForFunction(() => document.getElementById("tile-lv").textContent.trim().startsWith("3"), null, { timeout: 60000 }).catch(() => {});
await bench.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
const [csvDownload] = await Promise.all([bench.waitForEvent("download"), bench.click("#analysis-save")]);
const csvAnalysisPath = await csvDownload.path();
const csvAnalysis = JSON.parse(readFileSync(csvAnalysisPath, "utf8"));
check("workbench: an analysis of the CSV study names the file and 3 LV", [csvAnalysis.study.name, csvAnalysis.settings.numComponents], ["beer-study.csv", 3]);

// ------------------------------------------------- 2. the monitoring view

const page = await context.newPage();
watch(page, "monitor");
await page.goto(`${origin}/monitor.html`);
await ready(page);
check("view: the back link goes to the workbench", await page.getAttribute("#back-link", "href"), "./");
check("view: it says what blind mode hides here", /blind in the workbench: their references stay hidden here/.test(await page.textContent("#blind-note")), true);

// The API in the page (same module, same engine).
const api = (fn, arg) => page.evaluate(async ([source, a]) => {
  const pw = await import("./patworks.js");
  await pw.load();
  return new Function("pw", "a", `return (async () => { ${source} })();`)(pw, a);
}, [fn, arg]);

// Run a generated code panel in the page, with `files`, `print` and a `plot` stub, as the script cell does.
const runCode = (codeId, files) =>
  page.evaluate(async ([id, files]) => {
    const printed = [];
    const code = document.getElementById(id).textContent;
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("files", "print", "plot", "table", code)(files, (...a) => printed.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
    return printed;
  }, [codeId, files]);

// ---- 2a. blend end point from a CSV file
await act(page, () => page.setInputFiles("#blend-files", csvFile("blend.csv", blendCsv)));
check("blend: the CSV opens as 40 scans of 926 points, in file order", /40 spectra of 926 points.*In file order/.test(await page.textContent("#blend-source")), true);
await act(page, () => page.click("#blend-run"));
const blendRun = await page.evaluate(() => window.patworksMonitor.blend);
const blendApi = await api(
  `const d = pw.datasets.fromCSV(a); const r = await pw.movingBlockSD(d.window(400, 2250), { blockSize: 5, statistic: "mean", relative: false, threshold: 0.002, consecutive: 3 });
   return { value: Array.from(r.value, (v) => (Number.isFinite(v) ? v : null)), below: r.blocks.map((b) => b.below), end: r.endPoint };`,
  blendCsv,
);
check("blend: every block value equals pw.movingBlockSD (exactly)", blendRun.blocks.map((b) => b.value), blendApi.value);
check("blend: below-threshold flags equal the API's", blendRun.blocks.map((b) => b.below), blendApi.below);
check("blend: the end point is scan 21 (block 17), as the recipe says and the API gives", [blendRun.endPoint.scan, blendRun.endPoint.block, blendApi.end.scan], [20, 16, 20]);
check("blend: the page names it", /End point: scan 21/.test(await page.textContent("#blend-text")), true);
await page.selectOption("#blend-pace", "0");
await act(page, () => page.click("#blend-replay"));
const replayRun = await page.evaluate(() => window.patworksMonitor.blend);
check(
  "blend: the replay through movingBlockStream gives the same blocks and end point as the batch call",
  [replayRun.kind, replayRun.agreement, replayRun.endPoint.scan, replayRun.blocks.map((b) => b.value).every((v, k) => v === blendApi.value[k])],
  ["replay", { sameBlocks: true, maxDifference: 0, sameEndPoint: true }, 20, true],
);
check("blend: the page says the stream and the batch agree", /the same 36 blocks and end point/.test(await page.textContent("#blend-text")), true);
// Preprocessing (SNV, then a 1st derivative), pooled statistic, relative off.
await page.selectOption("#blend-pre", "snv>sg(15,2,1)");
await page.selectOption("#blend-stat", "pooled");
await page.fill("#blend-threshold", "0.0005");
await act(page, () => page.click("#blend-replay"));
const prepRun = await page.evaluate(() => window.patworksMonitor.blend);
const prepApi = await api(
  `const d = pw.datasets.fromCSV(a).window(400, 2250); const x = pw.preprocess(d, [pw.snv(), pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })]);
   const r = await pw.movingBlockSD(x, { blockSize: 5, statistic: "pooled", relative: false, threshold: 0.0005, consecutive: 3 });
   return { value: Array.from(r.value), end: r.endPoint?.scan ?? null };`,
  blendCsv,
);
check("blend: with SNV + 1st derivative and the pooled statistic, the values equal pw.preprocess + pw.movingBlockSD", prepRun.batch.blocks.map((b) => b.value), prepApi.value);
check("blend: ... and the stream (each scan preprocessed alone) agrees with the batch, end point included", [prepRun.agreement.sameBlocks, prepRun.agreement.sameEndPoint, prepRun.endPoint?.scan ?? null], [true, true, prepApi.end]);
// The code panel makes the same calls.
const blendPrinted = await runCode("blend-code", { "blend.csv": blendCsv });
check(
  "blend: the code panel, run with the file attached, prints the page's end point (batch and stream)",
  blendPrinted.filter((l) => /end point/.test(l)).map((l) => /scan (\d+)/.exec(l)?.[1] ?? "none"),
  [String((prepApi.end ?? -1) + 1), String((prepApi.end ?? -1) + 1)].map((s) => (s === "0" ? "none" : s)),
);
// Export.
await page.selectOption("#blend-pre", "none");
await page.selectOption("#blend-stat", "mean");
await page.fill("#blend-threshold", "0.002");
await act(page, () => page.click("#blend-run"));
const [blendDownload] = await Promise.all([page.waitForEvent("download"), page.click("#blend-download")]);
const blendLines = readFileSync(await blendDownload.path(), "utf8").trim().split("\n");
const endRow = blendLines.slice(1).map((l) => l.split(",")).find((cells) => cells[9] === "1");
check("blend: the CSV has a header, one row per block, the values at full precision, and marks the end point", [blendLines[0], blendLines.length - 1, endRow?.[2], Number(blendLines[1].split(",")[6]) === blendApi.value[0]], ["block,first_scan,last_scan,first_id,last_id,time_s,value,below_threshold,invalid_gap,end_point", 36, "21", true]);
// Stop: a slow replay ends at once, and the next run works.
await page.selectOption("#blend-pace", "250");
await page.click("#blend-replay");
await page.waitForFunction(() => /Replay: scan [3-9]/.test(document.getElementById("blend-progress").textContent), null, { timeout: 30000 });
await page.click("#blend-stop");
await idle(page);
check("blend: Stop ends a replay at once", [await page.textContent("#blend-status"), await page.evaluate(() => window.patworksMonitor.runners.blend.running), await page.isDisabled("#blend-stop")], ["Stopped.", false, true]);
await page.selectOption("#blend-pace", "0");
await act(page, () => page.click("#blend-run"));
check("blend: after Stop the next run works (a new worker)", (await page.evaluate(() => window.patworksMonitor.blend)).endPoint.scan, 20);

// ---- 2b. instrument files: order by acquisition time, times, gap rule
await act(page, () => page.setInputFiles("#blend-files", jcampFiles));
check("blend: JCAMP-DX files with time stamps open in acquisition order", /In order by acquisition time: first blend scan 1, blend scan 2 and blend scan 3, last blend scan 40/.test(await page.textContent("#blend-source")), true);
check("blend: ordered by time by default", await page.inputValue("#blend-order"), "time");
await page.selectOption("#blend-time", "files");
await page.fill("#blend-gap", "30");
await page.fill("#blend-block", "4");
await page.fill("#blend-consecutive", "2");
await page.fill("#blend-threshold", "0.003");
await act(page, () => page.click("#blend-run"));
const timedRun = await page.evaluate(() => window.patworksMonitor.blend);
const timedApi = await api(
  `const read = pw.datasets.fromJCAMP(a.map((f) => ({ name: f.name, text: f.text })));
   const t = read.ids.map((_, i) => Date.parse(read.source.spectra[read.sourceRows[i]].timestamp + "Z"));
   const order = [...t.keys()].sort((x, y) => t[x] - t[y]);
   const d = read.take(order); const time = order.map((k) => (t[k] - t[order[0]]) / 1000);
   const r = await pw.movingBlockSD(d, { blockSize: 4, statistic: "mean", relative: false, threshold: 0.003, consecutive: 2, time, maxGap: 30 });
   return { ids: d.ids, value: Array.from(r.value, (v) => (Number.isFinite(v) ? v : null)), gap: r.blocks.map((b) => b.gap), end: r.endPoint };`,
  jcampFiles.map((f) => ({ name: f.name, text: f.buffer.toString() })),
);
check("blend: in time order the scans are blend scan 1, 2, …", timedRun.ids.slice(0, 3), ["blend scan 1", "blend scan 2", "blend scan 3"]);
check("blend: times in seconds from the first scan, with the 120 s gap", [timedRun.times[1], timedRun.times[24], timedRun.times[25]], [5, 120, 245]);
check("blend: values and gap flags equal the API on the same order and times", [timedRun.blocks.map((b) => b.value), timedRun.blocks.map((b) => b.gap)], [timedApi.value, timedApi.gap]);
check("blend: the three blocks across the gap are invalid", timedRun.blocks.filter((b) => b.gap).map((b) => b.last + 1), [26, 27, 28]);
check("blend: the end point equals the API's", timedRun.endPoint, timedApi.end);
const timedPrinted = await runCode("blend-code", Object.fromEntries(jcampFiles.map((f) => [f.name, f.buffer.toString()])));
check("blend: the code in time order, with the files' times and the gap rule, prints the page's end point", timedPrinted[0], `end point: scan ${timedRun.endPoint.scan + 1} (${timedRun.endPoint.id}), block ${timedRun.endPoint.block + 1}`);
await page.selectOption("#blend-pace", "0");
await act(page, () => page.click("#blend-replay"));
const timedReplay = await page.evaluate(() => window.patworksMonitor.blend);
check("blend: with times and a gap, the stream agrees with the batch", [timedReplay.agreement.sameBlocks, timedReplay.agreement.sameEndPoint], [true, true]);
await page.selectOption("#blend-order", "name");
await page.selectOption("#blend-time", "none");
await act(page, () => page.click("#blend-run"));
const byName = await page.evaluate(() => window.patworksMonitor.blend);
check("blend: by file name (numbers compared as numbers) the order is run-1, run-2, … (the reverse of acquisition)", byName.ids.slice(0, 2), ["blend scan 40", "blend scan 39"]);
const namePrinted = await runCode("blend-code", Object.fromEntries(jcampFiles.map((f) => [f.name, f.buffer.toString()])));
check("blend: the code for name order prints the page's end point", namePrinted[0], byName.endPoint ? `end point: scan ${byName.endPoint.scan + 1} (${byName.endPoint.id}), block ${byName.endPoint.block + 1}` : "no end point");

// ---- 2b'. a CSV whose value column holds the acquisition times (seconds)
{
  const timedCsv = pw.datasets.toCSV(new pw.Dataset({ ...blendSet, y: Float64Array.from(scanTimes), responseName: "time", responseUnit: "s" }));
  await act(page, () => page.setInputFiles("#blend-files", csvFile("timed-blend.csv", timedCsv)));
  await page.selectOption("#blend-time", "column");
  await page.fill("#blend-gap", "30");
  await act(page, () => page.click("#blend-run"));
  const run = await page.evaluate(() => window.patworksMonitor.blend);
  const ref = await api(
    `const d = pw.datasets.fromCSV(a); const r = await pw.movingBlockSD(d.window(400, 2250), { blockSize: 4, statistic: "mean", relative: false, threshold: 0.003, consecutive: 2, time: Array.from(d.y), maxGap: 30 });
     return { value: Array.from(r.value, (v) => (Number.isFinite(v) ? v : null)), end: r.endPoint };`,
    timedCsv,
  );
  check("blend: a CSV's time column (s) gives the times: values, gaps and end point equal the API", [run.blocks.map((b) => b.value), run.blocks.filter((b) => b.gap).map((b) => b.last + 1), run.endPoint], [ref.value, [26, 27, 28], ref.end]);
  await page.selectOption("#blend-time", "none");
}

// ---- 2c. control chart: calibration from the workbench's saved analysis
await page.selectOption("#cal-source", "analysis");
await act(page, () => page.setInputFiles("#cal-analysis", savedPath));
const fromAnalysis = await page.evaluate(() => window.patworksMonitor.calibration);
const calApi = await api(
  `const cal = (await pw.datasets.load("beer")).window(400, 2250).role("calibration");
   const t = pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false }));
   const cv = await pw.crossValidate(t, cal, { method: "venetian", folds: 5, blockSize: 1 });
   return { rmsecv: cv.rmse, residuals: Array.from(cv.predictions.values, (v, i) => v - cal.y[i]) };`,
);
check("chart: the saved analysis is fitted again: SNV, PLS 4 LV, RMSECV 1.1864142820 (= the API)", [fromAnalysis.settings.preprocess, fromAnalysis.settings.lv, fromAnalysis.rmsecv.toFixed(10), fromAnalysis.rmsecv === calApi.rmsecv], ["snv", 4, "1.1864142820", true]);
check("chart: every saved cross-validated prediction is reproduced", [fromAnalysis.reproduction.comparable, fromAnalysis.reproduction.maxDifference <= 1e-9, /Reproduces/.test(await page.textContent("#cal-text"))], [true, true, true]);
check("chart: the reference residuals are the cross-validated ones", fromAnalysis.cvResiduals, calApi.residuals);
// The drift sequence from a CSV file with references.
await act(page, () => page.setInputFiles("#seq-files", csvFile("sequence.csv", driftCsv)));
check("chart: the sequence opens with references", /40 spectra of 926 points.*40 with .*references/.test(await page.textContent("#seq-source")), true);
await act(page, () => page.click("#chart-run"));
const drift = await page.evaluate(() => window.patworksMonitor.chart);
const driftApi = await api(
  `const cal = (await pw.datasets.load("beer")).window(400, 2250).role("calibration");
   const t = pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false }));
   const cv = await pw.crossValidate(t, cal, { method: "venetian", folds: 5, blockSize: 1 });
   const fitted = await t.fit(cal);
   const ref = Array.from(cv.predictions.values, (v, i) => v - cal.y[i]);
   const chart = pw.residualControlChart({ lambda: 0.2 }).fit(ref, { target: 0 });
   const seq = pw.datasets.fromCSV(a).window(400, 2250);
   const pred = Array.from((await fitted.predict(seq)).values);
   const out = chart.update(pred.map((v, i) => v - seq.y[i]));
   const d = await fitted.diagnostics(seq, { confidence: 0.95 });
   const col = (g) => g.map((r) => r[0]);
   return { pred, ewma: col(out.ewma), upper: col(out.upperLimit), cp: col(out.cusumPositive), cn: col(out.cusumNegative), ea: col(out.ewmaAlarm), ca: col(out.cusumAlarm),
     t2: d.rows.map((r) => r.t2), q: d.rows.map((r) => r.q), t2Limit: d.limits.t2, qLimit: d.limits.q, scale: chart.referenceScale[0] };`,
  driftCsv,
);
check("chart: predictions equal fitted.predict", drift.predictions, driftApi.pred);
check("chart: EWMA, its limits and the CUSUMs equal pw.residualControlChart (exactly)", [drift.chart.ewma, drift.chart.upperLimit, drift.chart.cusumPositive, drift.chart.cusumNegative], [driftApi.ewma, driftApi.upper, driftApi.cp, driftApi.cn]);
check("chart: the alarms equal the API's", [drift.chart.ewmaAlarm, drift.chart.cusumAlarm], [driftApi.ea, driftApi.ca]);
const ewmaAt = firstTrue(drift.chart.ewmaAlarm);
const cusumAt = firstTrue(drift.chart.cusumAlarm);
check("chart: the unchanged checks 1-20 raise no EWMA or CUSUM alarm", [drift.chart.ewmaAlarm.slice(0, 20).filter(Boolean).length, drift.chart.cusumAlarm.slice(0, 20).filter(Boolean).length], [0, 0]);
check("chart: both charts alarm within 9 checks after the drift starts at check 21", [ewmaAt > 20 && ewmaAt <= 29, cusumAt > 20 && cusumAt <= 29], [true, true]);
console.log(`     (first EWMA alarm at check ${ewmaAt}, first CUSUM alarm at check ${cusumAt})`);
check("chart: the reference SD is the SD of the cross-validated residuals", drift.chart.referenceScale, driftApi.scale);
check("chart: T² and Q of the new spectra equal fitted.diagnostics, with its new-sample limits", [drift.diagnostics.t2, drift.diagnostics.q, drift.diagnostics.limits.t2, drift.diagnostics.limits.q], [driftApi.t2, driftApi.q, driftApi.t2Limit, driftApi.qLimit]);
check("chart: the streaming chart agrees check by check", drift.stream, { same: true, maxDifference: 0 });
const limitsText = await page.textContent("#chart-limits");
check(
  "chart: each limit names its reference distribution",
  [/cross-validated residuals of the calibration rows/, /limit for a new sample/, /Jackson & Mudholkar from the calibration's own \(in-sample\) residuals/, /expect more than 5 %/].map((re) => re.test(limitsText)),
  [true, true, true, true],
);
const [chartDownload] = await Promise.all([page.waitForEvent("download"), page.click("#chart-download")]);
const chartLines = readFileSync(await chartDownload.path(), "utf8").trim().split("\n");
const chartHeader = chartLines[0].split(",");
const col = (name) => chartLines.slice(1).map((l) => l.split(",")[chartHeader.indexOf(name)]);
check(
  "chart: the CSV holds every check, with the values and alarms on screen",
  [chartLines.length - 1, col("ewma").map(Number).every((v, i) => v === driftApi.ewma[i]), col("ewma_alarm").map((v) => v === "1"), col("t2_limit_new_sample")[0] === String(driftApi.t2Limit), col("calibration_reproduces_saved_analysis")[0]],
  [40, true, driftApi.ea, true, "1"],
);
const chartPrinted = await runCode("chart-code", { "sequence.csv": driftCsv });
check("chart: the code panel prints the page's first alarms", chartPrinted.find((l) => /first EWMA/.test(l)), `first EWMA alarm at check ${ewmaAt}, first CUSUM alarm at check ${cusumAt} (0 = none)`);

// ---- 2d. drift in X without references: the example with a band
await act(page, () => page.click("#seq-example-band"));
await act(page, () => page.click("#chart-run"));
const band = await page.evaluate(() => window.patworksMonitor.chart);
const bandApi = await api(
  `const b = await pw.datasets.load("beer"); const cal = b.window(400, 2250).role("calibration"); const test = b.role("test");
   const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
   const X = new Float64Array(2 * test.X.length); X.set(test.X, 0); X.set(test.X, test.X.length);
   for (let i = test.rows; i < 2 * test.rows; i++) for (let j = 0; j < test.cols; j++) X[i * test.cols + j] += 0.2 * Math.exp(-0.5 * ((test.axis[j] - 1200) / 20) ** 2);
   const ids = [...test.ids, ...test.ids.map((id) => id + "+band")];
   const seq = new pw.Dataset({ ...test, X, ids, roles: ids.map(() => "test"), sourceRows: ids.map((_, i) => i), y: new Float64Array(ids.length).fill(NaN) });
   const d = await fitted.diagnostics(seq, { confidence: 0.95 });
   const pred = Array.from((await fitted.predict(seq)).values);
   const chart = pw.residualControlChart({ lambda: 0.2 }).fit([-1, 0, 1], { target: 0 });
   const out = chart.update(pred.map((p) => (p - 13) / 2));
   return { q: d.rows.map((r) => r.qRatio), ewma: out.ewma.map((r) => r[0]), ea: out.ewmaAlarm.map((r) => r[0]), ca: out.cusumAlarm.map((r) => r[0]), scale: chart.referenceScale[0] };`,
);
check(
  "chart: without references and without a set point and process SD, no EWMA or CUSUM is charted (only T² and Q, and the predictions without limits)",
  [band.withReferences, band.mode, band.chart, await page.isHidden("#chart-ewma-cusum"), await page.isVisible("#chart-nochart"), await page.isVisible("#chart-tq")],
  [false, "none", null, true, true, true],
);
check("chart: Q ratios equal fitted.diagnostics on the same spectra", band.diagnostics.qRatio, bandApi.q);
check("chart: from check 21 (the band) every spectrum is beyond the Q limit", band.diagnostics.qRatio.slice(20).every((v) => v > 1), true);
const bandPrinted = await runCode("chart-code", {});
check("chart: the code for the band example names the same spectra beyond T² or Q, and charts no EWMA", [bandPrinted.find((l) => /beyond:/.test(l)).replace(/^.*beyond: /, "").split(", ").length, bandPrinted.some((l) => /EWMA/.test(l))], [band.ids.filter((_, i) => band.diagnostics.t2Ratio[i] > 1 || band.diagnostics.qRatio[i] > 1).length, false]);
// With the user's set point (13) and process SD (2): (prediction - 13) / 2 on a reference of SD exactly 1.
await page.fill("#chart-setpoint", "13");
await page.fill("#chart-sd", "2");
await act(page, () => page.click("#chart-run"));
const processRun = await page.evaluate(() => window.patworksMonitor.chart);
check("chart: with a set point and process SD, the EWMA and alarms equal the API on (prediction - set point) / SD, scale 1", [processRun.mode, processRun.chart.referenceScale, processRun.chart.ewma, processRun.chart.ewmaAlarm, processRun.chart.cusumAlarm], ["process", bandApi.scale, bandApi.ewma, bandApi.ea, bandApi.ca]);
check("chart: ... and the page says they are the user's", /your set point 13.*your process SD 2/.test(await page.textContent("#chart-text")) && !(await page.isHidden("#chart-ewma-cusum")), true);
const processPrinted = await runCode("chart-code", {});
check("chart: the code charts (prediction - set point) / SD and prints the page's first alarms", processPrinted.find((l) => /first EWMA/.test(l)), `first EWMA alarm at check ${firstTrue(processRun.chart.ewmaAlarm)}, first CUSUM alarm at check ${firstTrue(processRun.chart.cusumAlarm)} (0 = none)`);
await page.fill("#chart-setpoint", "");
await page.fill("#chart-sd", "");

// ---- 2e. calibration from spectra with references (simple settings), and from a saved analysis of a CSV study
await page.selectOption("#cal-source", "spectra");
await act(page, () => page.setInputFiles("#cal-files", csvFile("beer-study.csv", beerCsv)));
const fromSpectra = await page.evaluate(() => window.patworksMonitor.calibration);
check("chart: spectra with references, SNV PLS 4 LV, venetian 5: RMSECV 1.1864142820 on the 40 calibration rows", [fromSpectra.rows, fromSpectra.rmsecv.toFixed(10)], [40, "1.1864142820"]);
await page.selectOption("#cal-lv", "auto");
await act(page, () => page.click("#cal-fit"));
const auto = await page.evaluate(() => window.patworksMonitor.calibration);
const autoApi = await api(
  `const cal = pw.datasets.fromCSV(a).window(400, 2250).role("calibration");
   const cv = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 10, scale: false })), cal, { method: "venetian", folds: 5, blockSize: 1 });
   return cv.bestComponents;`,
  beerCsv,
);
check("chart: auto components = the lowest RMSECV of 1-10 (pw.crossValidate's best)", [auto.settings.lv, auto.settings.auto], [autoApi, true]);
await page.selectOption("#cal-lv", "4");
await page.selectOption("#cal-source", "analysis");
await act(page, () => page.setInputFiles("#cal-analysis", csvAnalysisPath));
check("chart: an analysis of a CSV study asks for its spectra", /pick that file as well/.test(await page.textContent("#cal-text")), true);
await act(page, () => page.setInputFiles("#cal-files", csvFile("other.csv", calCsv)));
check("chart: other spectra are refused (their SHA-256 differs)", /not the ones .* was made from/.test(await page.textContent("#cal-text")), true);
await act(page, () => page.setInputFiles("#cal-files", csvFile("beer-study.csv", beerCsv)));
const fromCsvAnalysis = await page.evaluate(() => window.patworksMonitor.calibration);
check("chart: with its CSV the analysis is fitted again (3 LV) and reproduces every saved prediction", [fromCsvAnalysis.settings.lv, fromCsvAnalysis.reproduction.comparable, fromCsvAnalysis.reproduction.maxDifference <= 1e-9], [3, true, true]);

// ---- 2f. batch monitor
await act(page, () => page.click("#batch-example"));
await act(page, () => page.click("#batch-run"));
const batchRun = await page.evaluate(() => window.patworksMonitor.batch);
const batchApi = await api(
  `const b = await pw.datasets.load("beer"); const m = await pw.batchMonitor({ numComponents: 3, confidence: 0.99, limitMethod: "crossvalidated", numBins: 10, psiThreshold: 0.2, meanShiftThreshold: 3, preprocessing: [] }).fit(b.role("calibration"));
   const r = await m.compare(b.role("test")); m.dispose();
   const f = (v) => Array.from(v, (x) => (Number.isFinite(x) ? x : null));
   return { q: f(r.q), t2: f(r.t2), psi: f(r.psi), shift: f(r.standardizedMeanShift), qLimit: r.qLimit, t2Limit: r.t2Limit, flags: [r.psiFlag, r.meanShiftFlag] };`,
);
check("batch: Q, T², PSI and mean shift equal pw.batchMonitor (exactly)", [batchRun.q, batchRun.t2, batchRun.psi, batchRun.standardizedMeanShift, batchRun.qLimit, batchRun.t2Limit, [batchRun.psiFlag, batchRun.meanShiftFlag]], [batchApi.q, batchApi.t2, batchApi.psi, batchApi.shift, batchApi.qLimit, batchApi.t2Limit, batchApi.flags]);
check("batch: the streaming monitor agrees", batchRun.stream, { same: true, maxDifference: 0 });
await act(page, () => page.setInputFiles("#batch-ref-files", csvFile("reference.csv", calCsv)));
await act(page, () => page.setInputFiles("#batch-new-files", csvFile("new-batch.csv", testCsv)));
await page.selectOption("#batch-pre", "snv");
await page.selectOption("#batch-limits", "resubstitution");
await act(page, () => page.click("#batch-run"));
const batchFiles = await page.evaluate(() => window.patworksMonitor.batch);
const batchFilesApi = await api(
  `const m = await pw.batchMonitor({ numComponents: 3, confidence: 0.99, limitMethod: "resubstitution", preprocessing: [pw.snv()] }).fit(pw.datasets.fromCSV(a[0]).window(400, 2250));
   const r = await m.compare(pw.datasets.fromCSV(a[1]).window(400, 2250)); m.dispose();
   return { q: Array.from(r.q), qExceeded: r.qExceeded };`,
  [calCsv, testCsv],
);
check("batch: from CSV files with SNV and resubstitution limits, Q and its flags equal the API", [batchFiles.q, batchFiles.qExceeded], [batchFilesApi.q, batchFilesApi.qExceeded]);
const batchPrinted = await runCode("batch-code", { "reference.csv": calCsv, "new-batch.csv": testCsv });
check("batch: the code panel prints the page's limits and counts", batchPrinted[0], `limits: Q ${batchFiles.qLimit.toExponential(4)}, T² ${batchFiles.t2Limit.toFixed(4)}; beyond Q: ${batchFiles.qExceeded.filter(Boolean).length}, beyond T²: ${batchFiles.t2Exceeded.filter(Boolean).length}; PSI flag ${batchFiles.psiFlag}, mean-shift flag ${batchFiles.meanShiftFlag}`);
const [batchDownload] = await Promise.all([page.waitForEvent("download"), page.click("#batch-download")]);
const batchLines = readFileSync(await batchDownload.path(), "utf8").trim().split("\n");
check("batch: the per-spectrum CSV has one row per spectrum with Q at full precision", [batchLines.length - 1, Number(batchLines[1].split(",")[2]) === batchFilesApi.q[0]], [20, true]);

// ---- 2g. text from files is shown as text, never run as HTML (each card)
{
  const xss = (n) => `<img src=x onerror=window.__xss=${n}>`;
  const x = await context.newPage();
  watch(x, "xss");
  await x.goto(`${origin}/monitor.html`);
  await ready(x);
  // Blend: ids and the file name.
  const evilBlend = pw.datasets.toCSV(new pw.Dataset({ ...blendSet, ids: blendSet.ids.map((id, i) => (i === 0 ? xss(1) : id)) }));
  await act(x, () => x.setInputFiles("#blend-files", csvFile(`${xss(2)}.csv`, evilBlend)));
  await act(x, () => x.click("#blend-run"));
  // Chart: a calibration whose response name and unit, and a sequence whose ids and unit, hold HTML.
  const evilCal = pw.datasets.toCSV(new pw.Dataset({ ...beer, responseName: `extract ${xss(3)}`, responseUnit: xss(4) }));
  await x.selectOption("#cal-source", "spectra");
  await act(x, () => x.setInputFiles("#cal-files", csvFile("cal.csv", evilCal)));
  const evilSeq = pw.datasets.toCSV(new pw.Dataset({ ...driftSet, ids: driftSet.ids.map((id, i) => (i === 0 ? xss(5) : id)), responseName: `extract ${xss(3)}`, responseUnit: xss(4) }));
  await act(x, () => x.setInputFiles("#seq-files", csvFile("seq.csv", evilSeq)));
  await act(x, () => x.click("#chart-run"));
  const chartTextShown = await x.textContent("#cal-text");
  // A saved analysis naming a study with HTML in its name.
  const crafted = structuredClone(saved);
  crafted.study = { name: xss(6), sha256: "0".repeat(64) };
  writeFileSync(join(scratch, "crafted.json"), JSON.stringify(crafted));
  await x.selectOption("#cal-source", "analysis");
  await act(x, () => x.setInputFiles("#cal-analysis", join(scratch, "crafted.json")));
  const studyText = await x.textContent("#cal-text");
  // Batch: MRSpectra files whose name, dimension labels and units hold HTML.
  const mrs = (name, n, shift) => {
    const p = 12;
    const f = new Float32Array(n * p).map((_, k) => 1 + (k % p) * 0.01 + Math.floor(k / p) * 0.001 * ((k * 7919) % 13) + shift);
    const json = JSON.stringify({ spectraDimensions: { Shape: [n, p], Labels: [xss(7), xss(8)], Units: ["", xss(9)], AxesCoords: [Array.from({ length: n }, (_, i) => i + 1), Array.from({ length: p }, (_, j) => 100 + j)] } });
    return [
      { name: `${name}.mrspectra`, mimeType: "application/octet-stream", buffer: Buffer.from(f.buffer) },
      { name: `${name}.json`, mimeType: "application/json", buffer: Buffer.from(json) },
    ];
  };
  await act(x, () => x.setInputFiles("#batch-ref-files", mrs(`<i>ref${xss(10)}`, 20, 0)));
  await act(x, () => x.setInputFiles("#batch-new-files", mrs("<i>new", 6, 0.01)));
  await x.fill("#batch-components", "2");
  await act(x, () => x.click("#batch-run"));
  const batchShown = (await x.textContent("#batch-source")) + (await x.textContent("#batch-status"));
  // Two sidecars of one name are refused, as the workbench refuses them.
  const [bin, side] = mrs("dup", 4, 0);
  await act(x, () => x.setInputFiles("#batch-new-files", [bin, side, { ...side, name: "DUP.JSON" }]));
  const dupText = await x.textContent("#batch-source");
  await x.waitForTimeout(300);
  check(
    "xss: HTML in ids, file names, response names and units, study names and MRSpectra labels runs nothing and makes no element",
    [await x.evaluate(() => window.__xss ?? null), await x.evaluate(() => document.querySelectorAll("img").length)],
    [null, 0],
  );
  check(
    "xss: ... and shows as text, literally, in each card",
    [
      (await x.textContent("#blend-table")).includes(xss(1)),
      (await x.textContent("#blend-source")).includes(`${xss(2)}.csv`),
      chartTextShown.includes(xss(4)),
      (await x.textContent("#chart-table")).includes(xss(5)),
      studyText.includes(xss(6)),
      batchShown.includes(xss(9)) && batchShown.includes(`<i>ref${xss(10)}`),
      (await x.textContent("#batch-table")).includes("<i>new.mrspectra#1"),
    ],
    [true, true, true, true, true, true, true],
  );
  check("files: two MRSpectra sidecars of one name are refused", /two sidecars of one name/.test(dupText), true);
  await x.close();
}

// ---- 2h. the workers: Stop while the engine loads, opens one after another, a failed load and recovery
{
  const w = await context.newPage();
  watch(w, "workers");
  await w.goto(`${origin}/monitor.html`);
  await ready(w);
  await act(w, () => w.click("#blend-example"));
  // A slow engine start (test-only hook): Stop while it loads frees the card at once.
  await w.evaluate(() => {
    window.patworksMonitor.runners.blend.stop(); // the next run starts a new worker
    window.__patworksTestOnlyMonitorWorker = { loadDelayMs: 4000 };
  });
  await w.click("#blend-run");
  await w.waitForTimeout(200);
  await w.click("#blend-stop");
  await w.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 2000 }).catch(() => {});
  check(
    "workers: Stop while a card's engine is still loading ends at once and frees the card",
    [await w.textContent("#blend-status"), await w.isDisabled("#blend-run"), await w.isDisabled("#blend-replay"), await w.isDisabled("#blend-stop"), await w.evaluate(() => document.body.dataset.busy ?? null)],
    ["Stopped.", false, false, true, null],
  );
  await w.evaluate(() => (window.__patworksTestOnlyMonitorWorker = { loadDelayMs: 1500 }));
  await w.click("#blend-run");
  await w.waitForTimeout(100);
  const waiting = [await w.isDisabled("#blend-run"), await w.isDisabled("#blend-replay"), await w.isDisabled("#blend-stop")];
  await idle(w);
  check("workers: a run asked while the engine loads waits for it (the card shows it busy, Stop on), then computes", [waiting, await w.textContent("#blend-status"), (await w.evaluate(() => window.patworksMonitor.blend)).endPoint.scan], [[true, true, false], "Done in a worker.", 20]);
  // Two files opened one right after the other: both are read in turn, and the second is the one shown.
  await w.evaluate(() => (window.__patworksTestOnlyMonitorWorker = null));
  await w.setInputFiles("#blend-files", csvFile("first.csv", blendCsv));
  await w.setInputFiles("#blend-files", csvFile("second.csv", testCsv));
  await w.waitForTimeout(100);
  await idle(w);
  check("workers: of two files opened in quick succession the second is shown, and the card is free", [/^Second\.csv: 20 spectra/.test(await w.textContent("#blend-source")), await w.isDisabled("#blend-run")], [true, false]);
  // The chart card: a sequence opened while a saved analysis is being fitted waits for the fit.
  await w.selectOption("#cal-source", "analysis");
  await w.setInputFiles("#cal-analysis", savedPath);
  await w.waitForTimeout(30);
  await w.click("#seq-example-drift");
  await w.waitForTimeout(100);
  await idle(w);
  check(
    "workers: a sequence opened during a calibration fit waits for it; both finish",
    [/Reproduces/.test(await w.textContent("#cal-text")), /^The test beers/.test(await w.textContent("#seq-source")), await w.isDisabled("#chart-stop"), await w.isDisabled("#chart-run")],
    [true, true, true, false],
  );
  await w.evaluate(() => {
    window.patworksMonitor.runners.chart.stop();
    window.__patworksTestOnlyMonitorWorker = { loadDelayMs: 1500 };
  });
  await w.setInputFiles("#cal-analysis", savedPath);
  await w.waitForTimeout(100);
  await w.evaluate(() => (window.__patworksTestOnlyMonitorWorker = null));
  check("workers: while the card has work, Stop is on and Chart waits", [await w.isDisabled("#chart-stop"), await w.isDisabled("#chart-run")], [false, true]);
  await idle(w);
  // The batch card: the new batch opened right after the reference does not end the reference's read.
  await w.setInputFiles("#batch-ref-files", csvFile("ref.csv", calCsv));
  await w.setInputFiles("#batch-new-files", csvFile("new.csv", testCsv));
  await w.waitForTimeout(100);
  await idle(w);
  check("workers: reference and new batch opened in quick succession are both read", /^Reference: Ref\.csv: 40 spectra.*New batch: New\.csv: 20 spectra/.test(await w.textContent("#batch-source")), true);
  // A worker whose engine fails to load: the run says so; the next run starts a new worker and works.
  await w.evaluate(() => {
    window.patworksMonitor.runners.batch.stop();
    window.__patworksTestOnlyMonitorWorker = { failLoads: 1 };
  });
  await act(w, () => w.click("#batch-run"));
  const failed = await w.textContent("#batch-status");
  await act(w, () => w.click("#batch-run"));
  check("workers: a failed engine load is reported, and the next run recovers in a new worker", [/did not load/.test(failed), await w.textContent("#batch-status"), await w.evaluate(() => window.patworksMonitor.batch.stream.same)], [true, "Done in a worker.", true]);
  await w.close();
}

// ---- 2i. calibration window, time order, saved-analysis details, % RSD, time units
{
  const v = await context.newPage();
  watch(v, "details");
  await v.goto(`${origin}/monitor.html`);
  await ready(v);
  // Spectra on another axis (wavenumbers 5500-9200): the window follows the opened spectra.
  const shifted = new pw.Dataset({ ...beer, axis: Float64Array.from(beer.axis, (a) => 10000 - a * 2), axisUnit: "cm-1" });
  await v.selectOption("#cal-source", "spectra");
  await act(v, () => v.setInputFiles("#cal-files", csvFile("wn.csv", pw.datasets.toCSV(shifted))));
  const wn = await v.evaluate(() => window.patworksMonitor.calibration);
  check("window: opened spectra set the calibration window to their whole axis", [await v.inputValue("#cal-from"), await v.inputValue("#cal-to"), wn?.rows, wn?.axis], ["5500", "9200", 40, [9200, 5500]]);
  await v.fill("#cal-from", "7000");
  await v.fill("#cal-to", "7000");
  await act(v, () => v.click("#cal-fit"));
  const narrow = await v.evaluate(() => window.patworksMonitor.calibration);
  check("window: a window narrower than 10 variables is widened to 10 around its centre, as the workbench does", narrow?.cols, 10);
  // Time-order ties (two scans per second): broken by file name, numbers as numbers.
  const tieFiles = jcampFiles.slice(0, 12).map((f, i) => ({
    name: `scan-${i + 1}.jdx`,
    mimeType: f.mimeType,
    buffer: Buffer.from(f.buffer.toString().replace(/##LONGDATE=.*\n/, `##LONGDATE=${stamp(Math.floor(i / 2))}\n`).replace(/##TITLE=.*\n/, `##TITLE=t${i + 1}\n`)),
  }));
  await act(v, () => v.setInputFiles("#blend-files", tieFiles));
  await v.fill("#blend-block", "3");
  await act(v, () => v.click("#blend-run"));
  check("order: equal acquisition times are ordered by file name, numbers as numbers", (await v.evaluate(() => window.patworksMonitor.blend)).ids, Array.from({ length: 12 }, (_, i) => `t${i + 1}`));
  const tieCode = await v.evaluate(async (files) => {
    const printed = [];
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("files", "print", "plot", "table", document.getElementById("blend-code").textContent)(files, (...a) => printed.push(a.join(" ")), { line() {} }, () => {});
    return printed[0];
  }, Object.fromEntries(tieFiles.map((f) => [f.name, f.buffer.toString()])));
  const tieRun = await v.evaluate(() => window.patworksMonitor.blend);
  check("order: the code panel breaks ties the same way", tieCode, tieRun.endPoint ? `end point: scan ${tieRun.endPoint.scan + 1} (${tieRun.endPoint.id}), block ${tieRun.endPoint.block + 1}` : "no end point");
  // Files without times: the order shown is the order used.
  const untimed = tieFiles.map((f) => ({ ...f, buffer: Buffer.from(f.buffer.toString().replace(/##LONGDATE=.*\n/, "")) }));
  await act(v, () => v.setInputFiles("#blend-files", untimed));
  await act(v, () => v.click("#blend-run"));
  check(
    "order: without times the summary names the file-name order, the one the run uses",
    [/by file name: first t1, t2 and t3, last t12/.test(await v.textContent("#blend-source")), await v.inputValue("#blend-order"), (await v.evaluate(() => window.patworksMonitor.blend)).ids.slice(0, 3)],
    [true, "name", ["t1", "t2", "t3"]],
  );
  // % RSD is off with preprocessing.
  await v.selectOption("#blend-pre", "snv");
  check("blend: % RSD is disabled with preprocessing", [await v.isDisabled("#blend-relative"), await v.isChecked("#blend-relative")], [true, false]);
  await v.selectOption("#blend-pre", "none");
  // A CSV time column in minutes is converted to seconds.
  const minutesCsv = pw.datasets.toCSV(new pw.Dataset({ ...blendSet, y: Float64Array.from(scanTimes, (t) => t / 60), responseName: "time", responseUnit: "min" }));
  await act(v, () => v.setInputFiles("#blend-files", csvFile("minutes.csv", minutesCsv)));
  await v.selectOption("#blend-time", "column");
  await v.fill("#blend-gap", "30");
  await v.fill("#blend-block", "4");
  await act(v, () => v.click("#blend-run"));
  const minutes = await v.evaluate(() => window.patworksMonitor.blend);
  check("blend: a time column in minutes is read in seconds (the gap rule finds the 120 s gap)", [minutes.times[25], minutes.blocks.filter((b) => b.gap).map((b) => b.last + 1)], [(scanTimes[25] / 60) * 60, [26, 27, 28]]);
  check("blend: the page names the column's unit", /read as minutes, converted to seconds/.test(await v.textContent("#blend-time-note")), true);
  // Saved analyses: unknown excluded ids, predictions that are not numbers, and one that does not reproduce.
  const variants = [
    ["unknown", (f) => (f.settings.excluded = [{ id: "nope", reason: "", at: "" }])],
    ["strings", (f) => (f.results.outOfFoldPredictions = f.results.outOfFoldPredictions.map(String))],
    ["differs", (f) => (f.results.outOfFoldPredictions = f.results.outOfFoldPredictions.map((p) => p + 0.01))],
  ];
  const texts = {};
  await v.selectOption("#cal-source", "analysis");
  for (const [label, change] of variants) {
    const f = structuredClone(saved);
    change(f);
    writeFileSync(join(scratch, `${label}.json`), JSON.stringify(f));
    await act(v, () => v.setInputFiles("#cal-analysis", join(scratch, `${label}.json`)));
    texts[label] = await v.textContent("#cal-text");
  }
  check(
    "analysis: unknown excluded ids are named as ignored; non-numeric predictions are not counted as reproduced; a refit that differs says so",
    [/Ignored: excluded id not among the calibration rows \(nope\)/.test(texts.unknown), /Not compared .*not all numbers/.test(texts.strings) && !/Reproduces/.test(texts.strings), /Differs from differs\.json/.test(texts.differs)],
    [true, true, true],
  );
  await act(v, () => v.click("#seq-example-drift"));
  await act(v, () => v.click("#chart-run"));
  const [differsDownload] = await Promise.all([v.waitForEvent("download"), v.click("#chart-download")]);
  const differsLines = readFileSync(await differsDownload.path(), "utf8").trim().split("\n");
  const reproducedColumn = differsLines[0].split(",").indexOf("calibration_reproduces_saved_analysis");
  check(
    "analysis: a refit that does not reproduce is flagged on the chart and in its CSV",
    [/does not reproduce differs\.json/.test(await v.textContent("#chart-text")), differsLines[1].split(",")[reproducedColumn]],
    [true, "0"],
  );
  // The values behind the charts are in tables; the readouts are not announced on every tap.
  check(
    "a11y: a table of every check; the chart readouts are not live regions",
    [await v.locator("#chart-table tbody tr").count(), await v.getAttribute("#chart-readout", "aria-live"), await v.getAttribute("#blend-readout", "aria-live")],
    [40, null, null],
  );
  // An analysis saved with the van der Voet rule (version 4) is a calibration too: the file holds the count the rule chose.
  const ruled = await context.newPage();
  watch(ruled, "workbench, van der Voet");
  await ruled.goto(`${origin}/?lv=vandervoet&pre=none`);
  await ruled.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  const [ruledDownload] = await Promise.all([ruled.waitForEvent("download"), ruled.click("#analysis-save")]);
  const ruledFile = JSON.parse(readFileSync(await ruledDownload.path(), "utf8"));
  await ruled.close();
  const openRuled = async (label, change = () => {}) => {
    const f = structuredClone(ruledFile);
    change(f);
    writeFileSync(join(scratch, `${label}.json`), JSON.stringify(f));
    await act(v, () => v.setInputFiles("#cal-analysis", join(scratch, `${label}.json`)));
    return v.textContent("#cal-text");
  };
  const ruledText = await openRuled("ruled");
  const ruledCal = await v.evaluate(() => window.patworksMonitor.calibration);
  check(
    "analysis: one saved with the van der Voet rule (version 4) is fitted with the count it chose, and reproduced",
    [ruledFile.version, ruledFile.requires, ruledFile.settings.lv, ruledCal?.settings.preprocess, ruledCal?.settings.lv, ruledCal?.reproduction?.maxDifference <= 1e-9, /Reproduces/.test(ruledText)],
    [4, ["van-der-voet"], "vandervoet", "none", 3, true, true],
  );
  check(
    "analysis: version 4 with any other requirement, or none named, is still refused",
    [
      /not a saved analysis of a version this view reads/.test(await openRuled("ruled-split", (f) => f.requires.push("split"))),
      /not a saved analysis of a version this view reads/.test(await openRuled("ruled-unnamed", (f) => delete f.requires)),
    ],
    [true, true],
  );
  check("analysis: one of a later format is refused, and the view says how to open it", await openRuled("ruled-v6", (f) => (f.version = 6)), "Not fitted: ruled-v6.json was saved by a newer version of this page (format 6). Open it with the page online, so that it updates; nothing changed.");
  check(
    "analysis: one that requires columns chosen or gaps filled at opening (which this view reads) and does not say which is refused",
    [await openRuled("ruled-columns", (f) => f.requires.push("column-choice")), await openRuled("ruled-gaps", (f) => f.requires.push("filled-gaps"))],
    ["Not fitted: ruled-columns.json: it requires a choice of columns and does not say which.", "Not fitted: ruled-gaps.json: it requires filled gaps and does not say which."],
  );
  check("analysis: the refusal says what the file needs", /version this view reads: it needs a calibration\/test split chosen in the workbench, PLS-DA, later\.$/.test(await openRuled("ruled-later", (f) => f.requires.push("split", "classes", "later"))), true);
  // The later preprocessing steps (version 4), as Compare's best candidates on beer use them.
  const later = await context.newPage();
  watch(later, "workbench, later steps");
  await later.goto(`${origin}/?lv=5&pre=${encodeURIComponent(LATER_CHAIN)}`);
  await later.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  const [laterDownload] = await Promise.all([later.waitForEvent("download"), later.click("#analysis-save")]);
  const laterFile = JSON.parse(readFileSync(await laterDownload.path(), "utf8"));
  await later.close();
  const openLater = async (label, change = () => {}) => {
    const f = structuredClone(laterFile);
    change(f);
    writeFileSync(join(scratch, `${label}.json`), JSON.stringify(f));
    await act(v, () => v.setInputFiles("#cal-analysis", join(scratch, `${label}.json`)));
    return [await v.textContent("#cal-text"), await v.evaluate(() => window.patworksMonitor.calibration)];
  };
  const [laterText, laterCal] = await openLater("later");
  check(
    "analysis: one with a later preprocessing step (version 4) is fitted with that step, and reproduced",
    [laterFile.version, laterFile.requires, laterFile.settings.preprocess, laterCal?.settings.preprocess, laterCal?.settings.lv, laterCal?.reproduction?.maxDifference <= 1e-9, /Reproduces/.test(laterText)],
    [4, ["later-preprocessing"], LATER_CHAIN, LATER_CHAIN, 5, true, true],
  );
  await act(v, () => v.click("#seq-example-drift"));
  await act(v, () => v.click("#chart-run"));
  const laterRun = await v.evaluate(() => window.patworksMonitor.chart);
  const laterCode = await v.evaluate(async () => {
    const lines = [];
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("files", "print", "plot", "table", document.getElementById("chart-code").textContent)({}, (...a) => lines.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
    return lines;
  });
  check("analysis: ... and the code panel fits the same steps", [laterRun.checks.count > 0, laterCode.some((l) => l.startsWith(`flagged ${laterRun.checks.count} of ${laterRun.ids.length}`)), laterCode.some((l) => l.startsWith(`RMSEP ${laterRun.statistics.rmse.toFixed(4)}`))], [true, true, true]);
  check(
    "analysis: ... and refused when its chain is unknown or missing, rather than fitted with another",
    [await openLater("later-unknown", (f) => (f.settings.preprocess = "snv>nosuchstep")), await openLater("later-missing", (f) => delete f.settings.preprocess)].map(([text, fitted]) => [/settings this view cannot fit \((no )?preprocess\)/.test(text), fitted]),
    [[true, null], [true, null]],
  );
  // The steps of a recipe that the workbench's controls cannot show (version 4, feature "recipe").
  const stepped = await context.newPage();
  watch(stepped, "workbench, a recipe");
  await stepped.goto(origin);
  await stepped.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–", null, { timeout: 60000 });
  const derived = [pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.snv()];
  const saveRecipe = async (model, steps = derived) => {
    const classes = model.op === "plsda";
    const recipe = pw.recipe({
      study: classes ? pw.datasets.withClasses(beer, (row) => (row.reference >= 11 ? "high" : "low"), { name: "original extract class" }) : beer,
      window: [400, 2250], template: pw.pipeline(...steps, model), validation: { method: "venetian", folds: 5 },
    });
    if (classes) recipe.classDefinition = { token: "cut:11", from: "original extract", unit: "% Plato", cuts: [11] };
    await stepped.evaluate(() => (document.getElementById("file-status").textContent = "")); // (what it says of the one before)
    await stepped.setInputFiles("#recipe-open", { name: "steps.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(recipe)) });
    await stepped.waitForFunction((kind) => /^Opened steps\.json/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy && globalThis.patworksPage.state().model === kind, { pls1: "pls", pcr: "pcr", plsda: "plsda" }[model.op], { timeout: 60000 });
    const [download] = await Promise.all([stepped.waitForEvent("download"), stepped.click("#analysis-save")]);
    return JSON.parse(readFileSync(await download.path(), "utf8"));
  };
  const recipeFile = await saveRecipe(pw.pls({ components: 4, scale: false }));
  const classFile = await saveRecipe(pw.plsda({ components: 3 }));
  // Filters that hold spectra of a nuisance (three made-up ones here).
  const nuisance = Array.from({ length: 3 }, (_, i) => Array.from({ length: beer.cols }, (_, j) => Math.sin(((i + 1) * j) / 200 + 1)));
  const nuisanceFiles = [];
  for (const steps of [[pw.epo({ xExternal: nuisance })], [pw.glsw({ xExternal: nuisance, alpha: 0.02 }), pw.snv()]]) nuisanceFiles.push(await saveRecipe(pw.pls({ components: 2 }), steps));
  const originFile = await saveRecipe(pw.pcr({ components: 3, fitIntercept: false }), []);
  // A recipe whose step reads the batch of every row, with batches that are in no column of the file: they were given in the workbench.
  await stepped.setInputFiles("#spectra-open", csvFile("beer-study.csv", beerCsv));
  await stepped.waitForFunction(() => /^Opened beer-study\.csv/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy);
  await stepped.click("#batch-offer");
  await stepped.selectOption("#batch-source", "runs");
  await stepped.fill("#batch-given", "5");
  await stepped.waitForFunction(() => /^12 batches/.test(document.getElementById("batch-preview").textContent));
  await stepped.click("#batch-apply");
  await stepped.waitForFunction(() => globalThis.patworksPage.numbers()?.batch && !document.body.dataset.busy);
  const centred = pw.recipe({
    study: beer, window: [400, 2250],
    template: pw.pipeline(pw.step("GroupCenter", { unseenGroup: "centroid" }), pw.pls({ components: 3 })), validation: { method: "venetian", folds: 5 },
  });
  await stepped.setInputFiles("#recipe-open", { name: "centred.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(centred)) });
  await stepped.waitForFunction(() => /^Opened centred\.json/.test(document.getElementById("file-status").textContent) && !document.body.dataset.busy, null, { timeout: 60000 });
  const [batchDownload] = await Promise.all([stepped.waitForEvent("download"), stepped.click("#analysis-save")]);
  const batchFile = JSON.parse(readFileSync(await batchDownload.path(), "utf8"));
  await stepped.close();
  const openStepped = async (label, file, change = () => {}) => {
    const f = structuredClone(file);
    change(f);
    writeFileSync(join(scratch, `${label}.json`), JSON.stringify(f));
    await act(v, () => v.setInputFiles("#cal-analysis", join(scratch, `${label}.json`)));
    return [await v.textContent("#cal-text"), await v.evaluate(() => window.patworksMonitor.calibration)];
  };
  const [recipeText, recipeCal] = await openStepped("recipe", recipeFile);
  check(
    "analysis: one of a recipe (version 4) is fitted with the recipe's steps, reproduced to the last bit, and named",
    [recipeFile.requires, recipeCal?.settings.lv, recipeCal?.rmsecv === recipeFile.results.rmsecv, recipeCal?.reproduction?.maxDifference, /Reproduces/.test(recipeText), /the steps of the recipe steps\.json \(SavGol, SNV\)/.test(recipeText)],
    [["recipe"], 4, true, 0, true, true],
  );
  /** The sequence charted on the calibration on screen, and what the code panel prints. */
  const chartAndCode = async () => {
    await act(v, () => v.click("#chart-run"));
    const run = await v.evaluate(() => window.patworksMonitor.chart);
    const printed = await v.evaluate(async () => {
      const lines = [];
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      await new AsyncFunction("files", "print", "plot", "table", document.getElementById("chart-code").textContent)({}, (...a) => lines.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
      return lines;
    }).catch((error) => [error.message.split("\n")[0]]);
    return [run, printed];
  };
  const [recipeRun, recipeCode] = await chartAndCode();
  check("analysis: ... and the code panel fits the same steps", [recipeCode.some((l) => l.startsWith(`flagged ${recipeRun.checks.count} of ${recipeRun.ids.length}`)), recipeCode.some((l) => l.startsWith(`RMSEP ${recipeRun.statistics.rmse.toFixed(4)}`))], [true, true]);
  // (The spectra held by a filter are lost to structuredClone, which copies only the shape around them.)
  for (const file of nuisanceFiles) {
    const { op } = file.settings.recipe.steps[0];
    const [text, fitted] = await openStepped(op, file);
    const [run, printed] = await chartAndCode();
    check(
      `analysis: one of a recipe with ${op} on nuisance spectra is fitted with them, reproduced to the last bit, charted, and the code panel prints the same`,
      [fitted ? fitted.rmsecv === file.results.rmsecv : text, fitted?.reproduction?.maxDifference, printed.includes(`RMSECV ${file.results.rmsecv.toFixed(4)}`) || printed, printed.some((l) => l.startsWith(`flagged ${run?.checks.count} of ${run?.ids.length}`)), run?.calibration.settings.recipe?.steps[0].op],
      [true, 0, true, true, op],
    );
  }
  // Its T² and Q have no limits: the calibration is fitted, and neither the chart nor the code goes on to the sequence.
  {
    const [text, fitted] = await openStepped("origin", originFile);
    const [, printed] = await chartAndCode();
    const why = "New spectra cannot be charted on it: the PCR of the recipe steps.json has no intercept, so its scores are not centred, and there are no limits for T² and Q to check a new spectrum against.";
    check(
      "analysis: a PCR without an intercept is reproduced, and the view says why it charts nothing on it; the code panel says the same and prints the calibration",
      [fitted?.rmsecv === originFile.results.rmsecv, text.includes(why), await v.textContent("#chart-status"), printed, (await v.textContent("#chart-code")).split("\n").at(-1)],
      [true, true, why, [`RMSECV ${originFile.results.rmsecv.toFixed(4)}`], `// 2) ${why}`],
    );
  }
  const recipeRefusals = [];
  for (const [label, file, change] of [
    ["recipe-gone", recipeFile, (f) => delete f.settings.recipe],
    ["recipe-unnamed", recipeFile, (f) => (f.requires = ["later-preprocessing"])],
    ["recipe-unknown", recipeFile, (f) => (f.settings.recipe.steps[0].op = "Magic")],
    ["recipe-model", recipeFile, (f) => (f.settings.model = "pcr")],
    ["recipe-classes", classFile, () => {}],
  ]) recipeRefusals.push(await openStepped(label, file, change));
  check(
    "analysis: ... and refused, in words, when its steps are missing, not named as needed, unknown or of another model, and for PLS-DA",
    recipeRefusals.map(([text, fitted], k) => [[/cannot fit \(the steps of its recipe\)/, /cannot fit \(the steps of its recipe\)/, /the steps of its recipe cannot be used here: .*Magic/, /its model is not that of its recipe/, /it needs PLS-DA\.$/][k].test(text) || text, fitted]),
    Array(5).fill([true, null]),
  );
  // Its batches come from the file: for the fit, and in the code.
  await openStepped("batches", batchFile);
  await act(v, () => v.setInputFiles("#cal-files", csvFile("beer-study.csv", beerCsv)));
  const batchCal = await v.evaluate(() => window.patworksMonitor.calibration);
  check(
    "analysis: a recipe whose step reads batches that were given in the workbench: fitted with those saved, and reproduced to the last bit",
    [batchFile.requires, batchCal?.settings.lv, batchCal?.rmsecv === batchFile.results.rmsecv, batchCal?.reproduction?.maxDifference],
    [["batches", "recipe"], 3, true, 0],
  );
  await act(v, () => v.setInputFiles("#seq-files", csvFile("sequence.csv", driftCsv)));
  await act(v, () => v.click("#chart-run"));
  check("analysis: ... new spectra without batches are refused, in words", [await v.evaluate(() => window.patworksMonitor.chart.calibration.settings.recipe.name), /Step 1 \(GroupCenter\) of the recipe centred\.json needs the batch of every new spectrum too, and .*sequence\.csv.* has none\. Open them as a table with a column of batches\./.test(await v.evaluate(() => document.body.innerText))], ["steps.json", true]);
  const withBatches = driftCsv.split("\n").map((line, i) => (line ? line.replace(/^([^,]*),/, i ? `$1,B${1 + (i % 3)},` : "$1,batch,") : line)).join("\n");
  await act(v, () => v.setInputFiles("#seq-files", csvFile("batched.csv", withBatches)));
  await act(v, () => v.click("#chart-run"));
  const batchChart = await v.evaluate(() => window.patworksMonitor.chart);
  const batchCode = await v.evaluate(async (files) => {
    const lines = [];
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
    await new AsyncFunction("files", "print", "plot", "table", document.getElementById("chart-code").textContent)(files, (...a) => lines.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
    return lines;
  }, { "beer-study.csv": beerCsv, "batched.csv": withBatches }).catch((error) => [error.message]);
  check("analysis: ... with a column of batches they are charted, and the code panel, with the batches written out, prints the same", [batchChart?.ids.length > 0, batchCode.some((l) => l === `RMSECV ${batchFile.results.rmsecv.toFixed(4)}`), batchCode.some((l) => l.startsWith(`flagged ${batchChart?.checks.count} of ${batchChart?.ids.length}`))], [true, true, true]);
  const [lostText, lostCal] = await openStepped("batches-lost", batchFile, (f) => delete f.batches.labels.C7);
  check("analysis: ... and one that names no batch for a calibration sample is refused, in words", [/Step 1 \(GroupCenter\) of the recipe centred\.json needs the batch of every calibration sample, and batches-lost\.json names none for C7\./.test(lostText), lostCal], [true, null]);
  // A flat spectrum among the new ones: what the engine says of the recipe's SNV.
  await openStepped("recipe-flat", recipeFile);
  const [columns, ...drifting] = driftCsv.trim().split("\n").map((line) => line.split(","));
  drifting[2] = drifting[2].map((cell, j) => (columns[j] !== "" && Number.isFinite(Number(columns[j])) ? "1" : cell));
  await act(v, () => v.setInputFiles("#seq-files", csvFile("flat.csv", [columns, ...drifting].map((line) => line.join(",")).join("\n"))));
  await act(v, () => v.click("#chart-run"));
  check("analysis: new spectra that a step of the recipe refuses: said in words of the page, without the code of the API", await v.textContent("#chart-status"), `SNV is undefined for flat spectra: ${drifting[2][0]}.`);
  await v.close();
}

// ---- 2i2. the dashed keys of the legends are dashed: clear gaps, unlike the solid key of the same colour
{
  const v = await context.newPage();
  watch(v, "legend keys");
  await v.goto(`${origin}/monitor.html`);
  await ready(v);
  await v.evaluate(() => {
    const row = document.createElement("div");
    row.id = "key-test";
    row.className = "legend";
    row.style.cssText = "position:fixed;top:0;left:0;z-index:99;padding:10px;gap:20px;background:#fff";
    row.innerHTML = '<i class="key dash ink"></i><i class="key dash key-1-dash"></i><i class="key line key-1"></i>';
    document.body.append(row);
  });
  // Along the middle of each key: how many of its pixels are (nearly) the background.
  const gaps = [];
  for (const key of await v.locator("#key-test i").all()) {
    const { x, y, width } = await key.boundingBox();
    const png = (await v.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: 2 } })).toString("base64");
    gaps.push(await v.evaluate(async (png) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      let clear = 0;
      for (let i = 0; i < image.width; i++) if ([...Array(image.height).keys()].every((r) => Math.min(...data.slice(4 * (r * image.width + i), 4 * (r * image.width + i) + 3)) > 230)) clear++;
      return clear / image.width;
    }, png));
  }
  check("legend: a dashed key has clear gaps over at least a fifth of its length, a solid one has none", [gaps[0] >= 0.2, gaps[1] >= 0.2, gaps[2]], [true, true, 0]);
  if (!(gaps[0] >= 0.2 && gaps[1] >= 0.2)) console.log(`     measured ${gaps}`);
  await v.close();
}

// ---- 2j. line breaks in file names and headers never start a line of the generated code
{
  const inj = await context.newPage();
  watch(inj, "injection");
  await inj.goto(`${origin}/monitor.html`);
  await ready(inj);
  const payload = (n) => `\u2028globalThis.__injected = ${n}; print("INJECTED") //`;
  const runPanel = (id, files) =>
    inj.evaluate(async ([id, files]) => {
      const code = document.getElementById(id).textContent;
      const printed = [];
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      let threw = null;
      try {
        await new AsyncFunction("files", "print", "plot", "table", code)(files, (...a) => printed.push(a.join(" ")), { line() {} }, () => {});
      } catch (error) {
        threw = error.message;
      }
      const live = code.split(/[\n\r\u2028\u2029\u0085]/).filter((line) => /^\s*globalThis\.__injected/.test(line)).length;
      return { injected: globalThis.__injected ?? null, live, printed: printed.some((l) => /INJECTED/.test(l)), threw };
    }, [id, files]);
  // Blend: a file name with U+2028 and a CSV time column whose quoted header holds a newline.
  const n = 12;
  const cols = Array.from({ length: 20 }, (_, j) => 1000 + j);
  const timeHeader = `t\nglobalThis.__injected = 2; print('INJECTED') //`;
  const blendText = [`id,"${timeHeader}",${cols.join(",")}`, ...Array.from({ length: n }, (_, i) => [`s${i}`, i * 5, ...cols.map((_, j) => (1 + Math.sin(i + j) * 0.01).toFixed(5))].join(","))].join("\n");
  const blendName = `blend${payload(1)}.csv`;
  await act(inj, () => inj.setInputFiles("#blend-files", csvFile(blendName, blendText)));
  await inj.selectOption("#blend-time", "column");
  await inj.fill("#blend-block", "3");
  await act(inj, () => inj.click("#blend-run"));
  const blendInjected = await runPanel("blend-code", { [blendName]: blendText });
  // Chart: a saved analysis and a sequence whose names hold U+2028.
  const analysisName = `analysis${payload(3)}.json`;
  writeFileSync(join(scratch, "plain.json"), JSON.stringify(saved));
  await inj.selectOption("#cal-source", "analysis");
  await act(inj, () => inj.setInputFiles("#cal-analysis", { name: analysisName, mimeType: "application/json", buffer: readFileSync(join(scratch, "plain.json")) }));
  const seqName = `sequence${payload(4)}.csv`;
  await act(inj, () => inj.setInputFiles("#seq-files", csvFile(seqName, driftCsv)));
  await act(inj, () => inj.click("#chart-run"));
  const chartInjected = await runPanel("chart-code", { [seqName]: driftCsv });
  // Batch: both files' names hold U+2028.
  const refName = `ref${payload(5)}.csv`;
  const newName = `new${payload(6)}.csv`;
  await act(inj, () => inj.setInputFiles("#batch-ref-files", csvFile(refName, calCsv)));
  await act(inj, () => inj.setInputFiles("#batch-new-files", csvFile(newName, testCsv)));
  await act(inj, () => inj.click("#batch-run"));
  const batchInjected = await runPanel("batch-code", { [refName]: calCsv, [newName]: testCsv });
  check(
    "code: names and headers with line breaks start no line of code; each card's code runs and nothing injected runs",
    [blendInjected, chartInjected, batchInjected].map((r) => [r.injected, r.live, r.printed, r.threw]),
    [[null, 0, false, null], [null, 0, false, null], [null, 0, false, null]],
  );
  // A set point without a process SD says why there is no EWMA or CUSUM; the headings follow the mode.
  await act(inj, () => inj.click("#seq-example-band"));
  await inj.fill("#chart-setpoint", "13");
  await act(inj, () => inj.click("#chart-run"));
  check("chart: a set point without a process SD says why there is no EWMA or CUSUM", /set point was given but no process SD/.test(await inj.textContent("#chart-status")), true);
  await inj.fill("#chart-sd", "2");
  await act(inj, () => inj.click("#chart-run"));
  check("chart: with the user's scale, the CUSUM heading and the EWMA chart's label name it", [await inj.textContent("#chart-cusum-title"), /your set point/.test(await inj.getAttribute("#chart-ewma", "aria-label"))], ["CUSUM (in your process SDs)", true]);
  await inj.close();
}

// ---- 2k. an open asked during a paced replay says it waits
{
  const q = await context.newPage();
  watch(q, "queue");
  await q.goto(`${origin}/monitor.html`);
  await ready(q);
  await act(q, () => q.click("#blend-example"));
  await q.selectOption("#blend-pace", "250");
  await q.click("#blend-replay");
  await q.waitForFunction(() => /Replay: scan [2-9]/.test(document.getElementById("blend-progress").textContent), null, { timeout: 30000 });
  await q.setInputFiles("#blend-files", csvFile("later.csv", testCsv));
  const waitingText = await q.textContent("#blend-source");
  await q.click("#blend-stop");
  await idle(q);
  check("queue: a file opened during a paced replay says it waits for the replay (or Stop)", /Waiting for the replay to finish \(or press Stop\)/.test(waitingText), true);
  await q.close();
}

// ---- Housekeeping (wave 6): the axis fields take the minus sign U+2212 as "-" (Chromium dropped it: "−5" became 5).
{
  const mn = await context.newPage();
  watch(mn, "minus");
  await mn.goto(`${origin}/monitor.html`);
  await ready(mn);
  const typed = [];
  const fields = ["blend-from", "blend-to", "cal-from", "cal-to", "batch-from", "batch-to", "chart-setpoint"];
  // Every number field without a minimum of 0 or more takes negatives: those above, and no other.
  const negatives = await mn.evaluate(() => [...document.querySelectorAll('input[type="number"]')].filter((f) => !(f.min !== "" && Number(f.min) >= 0)).map((f) => f.id));
  check("minus: the number fields that take negative values are the window ends and the set point", negatives.slice().sort(), fields.slice().sort());
  for (const [k, id] of fields.entries()) {
    await mn.evaluate((i) => {
      const field = document.getElementById(i);
      field.disabled = false;
      field.closest("details")?.setAttribute("open", "");
      field.value = "";
      field.focus();
    }, id);
    // U+2212, the en dash and the full-width minus in turn.
    await mn.keyboard.insertText(`${["\u2212", "\u2013", "\uff0d"][k % 3]}5.5`);
    typed.push(await mn.inputValue(`#${id}`));
  }
  check("minus: those fields take −5.5 (U+2212, en dash, full-width minus) as -5.5", typed, fields.map(() => "-5.5"));
  // A field for positive numbers (block size, minimum 2) gets -3 (which it refuses), never a silent 3.
  await mn.evaluate(() => {
    const field = document.getElementById("blend-block");
    field.closest("details")?.setAttribute("open", "");
    field.value = "";
    field.focus();
  });
  await mn.keyboard.insertText("\u22123");
  check("minus: a field for positive numbers takes −3 as -3 (refused), not 3", [await mn.inputValue("#blend-block"), await mn.evaluate(() => document.getElementById("blend-block").validity.rangeUnderflow)], ["-3", true]);
  await mn.close();
}

// ---- 2l. predict new spectra: AppPredictTest's case, against the values made
// from definitions by tools/make_predict_reference.py (NumPy and SciPy). The
// engine's own tolerances for these (check_diagnostics.mjs) hold here: 1e-9
// relative (the inverse F and normal quantiles agree with SciPy's to about
// 1e-12, T² and Q to about 1e-11).
{
  const fixture = (name) => JSON.parse(readFileSync(join(root, `crates/patworks-core/tests/fixtures/${name}.json`), "utf8"));
  const ref = fixture("predict_reference");
  const upstream = fixture("predict_patworks");
  const near = (a, b, tol) => a.length === b.length && a.every((v, i) => (v === null || b[i] === null ? v === b[i] : Math.abs(v - b[i]) <= tol * Math.max(1e-300, Math.abs(b[i]))));
  const v = await context.newPage();
  watch(v, "predict");
  await v.goto(`${origin}/monitor.html`);
  await ready(v);
  const out = () => v.evaluate(() => window.patworksMonitor.chart);
  const chartIt = (tab = v) => act(tab, () => tab.click("#chart-run"));
  const openSeq = (name, text, tab = v) => act(tab, () => tab.setInputFiles("#seq-files", csvFile(name, text)));
  const save = async (id, tab = v) => {
    const [d] = await Promise.all([tab.waitForEvent("download"), tab.click(id)]);
    return { name: d.suggestedFilename(), text: readFileSync(await d.path(), "utf8") };
  };
  const rowsOf = (text) => splitCsv(text, ",").map((row) => row.cells);
  const table = (text) => {
    const [head, ...rows] = rowsOf(text);
    return rows.map((cells) => Object.fromEntries(head.map((h, i) => [h, cells[i]])));
  };

  const m = test.rows + 2;
  const X = new Float64Array(m * p);
  X.set(test.X, 0);
  const { height, centre, width } = upstream.case.band;
  const best = cal.y.indexOf(Math.max(...cal.y));
  const least = cal.y.indexOf(Math.min(...cal.y));
  for (let j = 0; j < p; j++) {
    X[test.rows * p + j] = test.X[j] + height * Math.exp(-(((cal.axis[j] - centre) / width) ** 2));
    const top = cal.X[best * p + j];
    X[(test.rows + 1) * p + j] = top + upstream.case.extrapolation * (top - cal.X[least * p + j]);
  }
  const ids = [...test.ids, ...upstream.case.ids];
  const newY = [...test.y, NaN, NaN];
  // A CSV written here, so that columns can be added; numbers at full precision.
  const csvOf = (columns, order = [...ids.keys()], names = ids) =>
    [["id", ...columns.map((c) => c.header), ...cal.axis].join(","), ...order.map((i) => [names[i], ...columns.map((c) => c.cells[i]), ...X.subarray(i * p, (i + 1) * p)].join(","))].join("\n") + "\n";
  const refs = { header: "Original extract (% Plato)", cells: newY.map((y) => (Number.isFinite(y) ? String(y) : "")) };
  const plain = csvOf([refs]);
  await act(v, () => v.selectOption("#cal-lv", "4"));
  await openSeq("new-beers.csv", plain);
  await chartIt();
  const r = await out();
  const at95 = ref.byConfidence["0.95"];
  check("predict: 22 new rows; predictions, T², Q and limits equal the independent reference (1e-9)", [
    r.ids, near(r.predictions, ref.predicted, 1e-9), near(r.diagnostics.t2, ref.t2, 1e-9), near(r.diagnostics.q, ref.q, 1e-9), near([r.diagnostics.limits.t2, r.diagnostics.limits.q], [at95.limitT2, at95.limitQ], 1e-9),
  ], [ids, true, true, true, true]);
  check("predict: ... and T² and Q of the 40 calibration rows on the plot", [near(r.diagnostics.calibration.t2, ref.calibrationT2, 1e-9), near(r.diagnostics.calibration.q, ref.calibrationQ, 1e-9)], [true, true]);
  check("predict: every flag and every reason equal the reference's", [r.checks.flags.t2, r.checks.flags.q, r.checks.flags.range, r.checks.reasons, r.checks.range], [at95.t2Flag, at95.qFlag, at95.rangeFlag, at95.reasons, ref.range]);
  const at = (id) => ids.indexOf(id);
  const { qFlag, qReason, rangeFlag, rangeReason } = upstream.expected;
  check("predict: PATworks' own expectations: the band is flagged by Q, the extrapolated row by range; flagged is any flag, a reason only when flagged", [
    r.checks.flags.q[at(qFlag)], r.checks.reasons[at(qFlag)].includes(qReason), r.checks.flags.range[at(rangeFlag)], r.predictions[at(rangeFlag)] > Math.max(...cal.y), r.checks.reasons[at(rangeFlag)].includes(rangeReason),
    r.checks.flagged.every((f, i) => f === Object.values(r.checks.flags).some((flags) => flags[i]) && f === (r.checks.reasons[i] !== "")),
  ], [true, true, true, true, true, true]);
  const wantedStats = ref.statistics;
  const own = (s) => [s.n, s.rmse, s.bias, s.sep, s.r2, s.referenceSD, s.rpd];
  check("predict: RMSEP, bias, SEP, R², SD and RPDP of the 20 rows with a reference (1e-9); RMSEP is the study's", [near(own(r.statistics), own(wantedStats), 1e-9), r.statistics.rmse.toFixed(10)], [true, "0.7921665930"]);
  const accuracyLine = await v.textContent("#predict-accuracy");
  check("predict: the line says so", accuracyLine, `RMSEP ${wantedStats.rmse.toPrecision(4)} · bias ${wantedStats.bias.toPrecision(3).replace("-", "−")} · SEP ${wantedStats.sep.toPrecision(4)} % Plato · R² ${wantedStats.r2.toFixed(3)} · N 20 · RPDP (SD/RMSE) ${wantedStats.rpd.toPrecision(4)} · reference SD ${wantedStats.referenceSD.toPrecision(4)} % Plato`);
  const flaggedRows = at95.reasons.flatMap((reason, i) => (reason ? [i] : []));
  check("predict: the table has every row, the flagged ones with their reasons", await v.$$eval("#predict-table tbody tr", (rows) => rows.map((row) => row.querySelector("td.reason").textContent)), at95.reasons);

  // Next flagged goes round; F and Esc; a tap in the table and in the T²–Q plot.
  const marked = () => v.$$eval("#predict-table tbody tr.selected", (rows) => rows.map((row) => Number(row.dataset.row)));
  const seen = [];
  for (let k = 0; k <= flaggedRows.length; k++) {
    await v.click("#predict-next");
    seen.push(...(await marked()));
  }
  check("predict: Next flagged visits each flagged row in order, then the first again", seen, [...flaggedRows, flaggedRows[0]]);
  const boxed = await v.evaluate(() => {
    const row = document.querySelector("#predict-table tr.selected").getBoundingClientRect();
    const box = document.querySelector(".predict-table").getBoundingClientRect();
    return row.top >= box.top && row.bottom <= box.bottom + 1;
  });
  check("predict: the marked row is scrolled into the table's box, and its reason is named", [boxed, (await v.textContent("#predict-mark")).includes(at95.reasons[flaggedRows[0]])], [true, true]);
  await v.keyboard.press("f");
  const afterF = await marked();
  await v.keyboard.press("Escape");
  check("predict: F goes to the next flagged row, Esc clears", [afterF, await marked(), await v.isDisabled("#predict-clear")], [[flaggedRows[1]], [], true]);
  await v.locator("#predict-table tbody tr").nth(3).locator("td").nth(2).click();
  check("predict: a tap on a table row marks it", await marked(), [3]);
  // Where the plot draws a point: its axes are log10, padded by 6 % (plot.js), margins 64, 16, 12 and 42.
  const spot = async (t2, q) => {
    const canvas = v.locator("#predict-influence");
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    const lg = Math.log10;
    const span = (values) => {
      const [a, b] = [Math.min(...values), Math.max(...values)];
      return [a - 0.06 * (b - a), b + 0.06 * (b - a)];
    };
    const [x0, x1] = span([...r.diagnostics.t2, ...r.diagnostics.calibration.t2, r.diagnostics.limits.t2].map(lg));
    const [y0, y1] = span([...r.diagnostics.q, ...r.diagnostics.calibration.q, r.diagnostics.limits.q].map(lg));
    await v.mouse.click(box.x + 64 + ((lg(t2) - x0) / (x1 - x0)) * (box.width - 80), box.y + 12 + (1 - (lg(q) - y0) / (y1 - y0)) * (box.height - 54));
  };
  await spot(r.diagnostics.t2[at(rangeFlag)], r.diagnostics.q[at(rangeFlag)]);
  check("predict: a tap on the extrapolated point of the T²–Q plot (log axes) marks its row", await marked(), [at(rangeFlag)]);
  const lone = r.diagnostics.calibration.t2.indexOf(Math.min(...r.diagnostics.calibration.t2));
  await spot(r.diagnostics.calibration.t2[lone], r.diagnostics.calibration.q[lone]);
  check("predict: a tap on a calibration point names it and marks nothing new", [(await v.textContent("#predict-mark")).startsWith(`Calibration row ${r.diagnostics.calibration.ids[lone]} (it sets the limits)`), await marked()], [true, [at(rangeFlag)]]);
  await v.check("#predict-only");
  check("predict: Flagged rows only", await v.$$eval("#predict-table tbody tr", (rows) => rows.map((row) => Number(row.dataset.row))), flaggedRows);
  await v.uncheck("#predict-only");

  // The files.
  const csv = await save("#predict-download");
  const lines = table(csv.text);
  check("predict: the CSV has every row at full precision, with its flags and reason (T² as T2)", [
    lines.map((l) => l.id), lines.map((l) => Number(l.predicted)), lines.map((l) => l.flagged), lines.map((l) => l.reason), lines[21].reference, lines[0].references_hidden, Object.values(lines[0]).length,
  ], [ids, r.predictions, r.checks.flagged.map((f) => (f ? "1" : "0")), at95.reasons.map((s) => s.replaceAll("T²", "T2")), "", "0", 22]);
  const stats = table((await save("#predict-stats-download")).text)[0];
  check("predict: the accuracy CSV has the statistics at full precision", [stats.n, stats.rmsep, stats.rpdp_sd_over_rmse].map(Number), [20, r.statistics.rmse, r.statistics.rpd]);
  const runHere = (files, tab = v) =>
    tab.evaluate(async (files) => {
      const lines = [];
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
      await new AsyncFunction("files", "print", "plot", "table", document.getElementById("chart-code").textContent)(files, (...a) => lines.push(a.join(" ")), { line() {}, scatter() {} }, () => {});
      return lines;
    }, files);
  const code = await runHere({ "new-beers.csv": plain });
  const flaggedLine = (run) => `flagged ${run.checks.count} of ${run.ids.length}: ${run.ids.flatMap((id, i) => (run.checks.flagged[i] ? [`${id} (${[["t2", "T²"], ["q", "Q"], ["range", "range"], ["chart", `${run.checks.rule.toUpperCase()} alarm`]].filter(([k]) => run.checks.flags[k][i]).map(([, t]) => t).join(", ")})`] : [])).join("; ")}`;
  check("predict: the code panel prints the same flagged rows and accuracy", [code.find((l) => l.startsWith("flagged")), code.find((l) => l.startsWith("RMSEP"))], [flaggedLine(r), `RMSEP ${wantedStats.rmse.toFixed(4)}, bias ${wantedStats.bias.toFixed(4)}, SEP ${wantedStats.sep.toFixed(4)}, R² ${wantedStats.r2.toFixed(4)}, RPDP (SD/RMSE) ${wantedStats.rpd.toFixed(4)}`]);

  // Another confidence.
  await v.selectOption("#chart-confidence", "0.99");
  await chartIt();
  const r99 = await out();
  const at99 = ref.byConfidence["0.99"];
  check("predict: at 99 % the limits (1e-9), flags and reasons follow", [near([r99.diagnostics.limits.t2, r99.diagnostics.limits.q], [at99.limitT2, at99.limitQ], 1e-9), r99.checks.reasons], [true, at99.reasons]);
  await v.selectOption("#chart-confidence", "0.95");

  // Chart alarms as flags; without cross-validation the fit residuals set the spread.
  await v.selectOption("#chart-flag", "ewma");
  await chartIt();
  const withCv = await out();
  await v.selectOption("#cal-cv", "none");
  await chartIt();
  const withFit = await out();
  await v.selectOption("#chart-flag", "cusum");
  await chartIt();
  const cusum = await out();
  check("predict: EWMA alarms as flags, against the cross-validated residuals and, without cross-validation, the fit's (scales to 1e-9)", [
    near([withCv.chart.referenceScale], [ref.charts.cv.scale], 1e-9), withCv.checks.flags.chart, withFit.calibration.residualSource, withFit.checks.flags.chart, cusum.checks.flags.chart,
  ], [true, ref.charts.cv.ewma, "fit", ref.charts.fit.ewma, ref.charts.fit.cusum]);
  check("predict: the page says the spread is the fit's, and the reasons name the alarm", [/No cross-validation: RMSEC .*alarm sooner/.test(await v.textContent("#cal-text")), /fit residuals of the calibration rows/.test(await v.textContent("#chart-limits")), cusum.checks.reasons.filter((s) => s.includes("CUSUM alarm")).length], [true, true, ref.charts.fit.cusum.filter(Boolean).length]);
  const fitCode = await runHere({ "new-beers.csv": plain });
  check("predict: ... and so does the code, with the same flagged rows", fitCode.find((l) => l.startsWith("flagged")), flaggedLine(cusum));
  await v.selectOption("#cal-lv", "auto");
  await chartIt();
  check("predict: automatic components need a cross-validation, it says", /Without cross-validation there is no RMSECV/.test(await v.textContent("#chart-status")), true);
  await v.selectOption("#cal-lv", "4");

  // An order column: the test's times, one hour apart and reversed.
  await v.selectOption("#chart-flag", "ewma");
  const stamp = (i) => new Date(Date.UTC(2026, 11, 1) + (m - i) * 3600000).toISOString().slice(0, 16).replace("T", " ");
  const timed = csvOf([{ header: "Time", cells: ids.map((_, i) => stamp(i)) }, refs]);
  await openSeq("timed.csv", timed);
  check("order: a Time column is found and offered with the other columns", [await v.locator("#seq-column option:checked").textContent(), await v.$$eval("#seq-column option", (o) => o.map((x) => x.textContent)), /In the order of the column Time\./.test(await v.textContent("#seq-source"))], ["Time", ["none: file order", "Time", refs.header], true]);
  await chartIt();
  const inTime = await out();
  check("order: the rows, the chart and its alarms run in time order; x is hours from the first; the CSV row is kept", [
    inTime.ids, inTime.orderX, inTime.orderLabel, inTime.sourceRows, inTime.checks.flags.chart, inTime.statistics.n, near([inTime.statistics.rmse], [wantedStats.rmse], 1e-9),
  ], [[...ids].reverse(), ids.map((_, i) => i), "Time (h from the first sample)", ids.map((_, i) => m - i), ref.charts.fit.ewmaReversed, 20, true]);
  const timedCsv = table((await save("#predict-download")).text);
  check("order: the CSV gives each row's time as in the file, and its row there", [timedCsv[0].id, timedCsv[0].order, timedCsv[0].source_row], ["extrapolated", stamp(m - 1), String(m)]);
  check("order: the code orders the same way", (await runHere({ "timed.csv": timed })).find((l) => l.startsWith("flagged")), flaggedLine(inTime));
  await act(v, () => v.selectOption("#seq-column", { label: "none: file order" }));
  check("order: without it, the file order; the times are named as not read, and the references stay", [/22 spectra .* 20 with Original extract references\. In file order .* Not read: the column "Time"\./.test(await v.textContent("#seq-source")), await v.locator("#seq-reference option:checked").textContent()], [true, refs.header]);
  await act(v, () => v.selectOption("#seq-column", { label: "Time" }));
  await chartIt();
  check("order: chosen again, the same result", (await out()).ids[0], "extrapolated");
  // A numeric column, with ties in file order; without references beside it.
  const position = ids.map((_, i) => (i % 2 ? 7.5 : -2));
  await openSeq("numbered.csv", csvOf([{ header: "Position on belt", cells: position }]));
  await act(v, () => v.selectOption("#seq-column", { label: "Position on belt" }));
  await chartIt();
  const numbered = await out();
  check("order: any numeric column can be chosen; ties keep file order; it is not taken for the references", [numbered.ids, numbered.orderLabel, numbered.withReferences, await v.textContent("#predict-accuracy")], [[...ids.filter((_, i) => i % 2 === 0), ...ids.filter((_, i) => i % 2)], "Position on belt", false, "Accuracy: the new spectra have no references."]);
  const holed = ids.map((_, i) => (i === 4 ? "" : stamp(i)));
  await openSeq("holed.csv", csvOf([{ header: "Time", cells: holed }, refs]));
  check("order: a missing time is refused, naming its line", /Not opened: .*Line 6, column "Time": the order is missing/.test(await v.textContent("#seq-source")), true);

  // Which column is the order and which the references: files with more side columns, as process files have.
  const letters = { header: "Class", cells: ids.map((_, i) => (i % 2 ? "A" : "B")) };
  const time = { header: "Time (min)", cells: ids.map((_, i) => m - i) };
  const temp = { header: "Temp", cells: ids.map((_, i) => 20 + i / 10) };
  const seqText = () => v.textContent("#seq-source");
  const used = () => v.evaluate(() => ["seq-column", "seq-reference"].map((id) => (document.getElementById(`${id}-field`).hidden ? "hidden" : document.getElementById(id).selectedOptions[0].textContent)));
  await v.selectOption("#chart-flag", "none");
  const opened = [];
  for (const columns of [[time, letters], [time, { header: "Operator", cells: ids.map(() => "Bo") }], [{ header: "Order", cells: ids.map((_, i) => i + 1) }, time, refs], [time, letters, refs, { header: "Batch", cells: ids.map(() => 1) }, { header: "Lot", cells: ids.map(() => 2) }]]) {
    await openSeq("process.csv", csvOf(columns));
    await chartIt();
    const o = await out();
    opened.push([...(await used()), o?.ids[0], o?.withReferences]);
    await v.evaluate(() => document.getElementById("seq-source").textContent = "");
  }
  check("columns: Time + Class, Time + a text column (no references), Order + Time + references, and classes with two group columns all open", opened, [
    ["Time (min)", "none", "extrapolated", false], ["Time (min)", "none", "extrapolated", false], ["Order", refs.header, ids[0], true], ["Time (min)", refs.header, "extrapolated", true],
  ]);
  const processCsv = csvOf([time, refs, temp]);
  await openSeq("process.csv", processCsv);
  check("columns: two columns that could be the references: the page says what to choose, in its own words", [await seqText(), await used()], [
    `Not opened: AMBIGUOUS_REFERENCE: Several columns could hold the references ("${refs.header}", "Temp"): choose one under Reference column, or none.`, ["Time (min)", "choose…"],
  ]);
  await act(v, () => v.selectOption("#seq-reference", { label: refs.header }));
  await chartIt();
  const chosen = await out();
  check("columns: chosen, the references are read, the time still orders, and the statistics are the study's", [await used(), chosen.ids[0], near([chosen.statistics.rmse], [wantedStats.rmse], 1e-9), /Not read: the column "Temp"\./.test(await seqText())], [["Time (min)", refs.header], "extrapolated", true, true]);
  const chosenCode = await runHere({ "process.csv": processCsv });
  check("columns: the code reads the same columns", [chosenCode.find((l) => l.startsWith("flagged")), chosenCode.find((l) => l.startsWith("RMSEP"))?.slice(0, 12)], [flaggedLine(chosen), `RMSEP ${wantedStats.rmse.toFixed(4)}`]);
  await act(v, () => v.selectOption("#seq-reference", { label: "none" }));
  await chartIt();
  check("columns: none: no references, and the unread columns are named", [(await out()).withReferences, (await out()).ids[0], /Not read: the columns "Original extract \(% Plato\)", "Temp" \(choose it under Reference column/.test(await seqText())], [false, "extrapolated", true]);
  await act(v, () => v.selectOption("#seq-column", { label: "Temp" }));
  await act(v, () => v.selectOption("#seq-reference", { label: "Temp" }));
  check("columns: one column is not both: chosen as the references it stops being the order", await used(), ["none: file order", "Temp"]);
  const dated = csvOf([{ header: "Date", cells: ids.map((_, i) => `${i + 1}/12/2026`) }, refs]);
  await openSeq("dated.csv", dated);
  const refusedDate = [/Line 2, column "Date": "1\/12\/2026" is not .*Choose another Order column, or none/.test(await seqText()), (await used())[0]];
  await act(v, () => v.selectOption("#seq-column", { label: "none: file order" }));
  await chartIt();
  check("columns: a date that cannot be read is refused as the order, and the file opens without it", [refusedDate, (await out()).ids[0], (await out()).statistics.n], [[true, "choose…"], ids[0], 20]);
  await openSeq("typo.csv", csvOf([time, { ...refs, cells: refs.cells.map((c, i) => (i === 3 ? "12.5x" : c)) }]));
  check("columns: a reference that is no number is refused, naming its line, without the API's hint", [/Line 5, .*"12\.5x" is not a number\. Choose another Reference column, or none\./.test(await seqText()), /\{/.test(await seqText())], [true, false]);
  // A cell of the reference column may be a hidden reference: not quoted while anything is hidden, and taken off the page when something is.
  const typo = (cell) => csvOf([time, { ...refs, cells: refs.cells.map((c, i) => (i === 3 ? cell : c)) }]);
  const leftOut = `Not opened: INVALID_NUMBER: Line 5, column "${refs.header}": the cell is not a number (not quoted: references are hidden). Choose another Reference column, or none.`;
  await v.check("#seq-blind");
  check("blind: ticking the box takes a quoted reference cell off the page", await seqText(), leftOut);
  await openSeq("typo.csv", typo('12.3456 (rep) " is not a number'));
  check("blind: with the box ticked a reference that is no number is not quoted, whatever it holds", await seqText(), leftOut);
  const spectrum = (i) => ({ name: `r${i}.jdx`, mimeType: "text/plain", buffer: Buffer.from(["##TITLE=r" + i, "##JCAMP-DX=4.24", "##DATA TYPE=NEAR INFRARED SPECTRUM", "##XUNITS=NANOMETERS", "##YUNITS=ABSORBANCE", "##NPOINTS=12", "##FIRSTX=400", "##LASTX=422", "##XFACTOR=1", "##YFACTOR=1", "##XYPOINTS=(XY..XY)", ...Array.from({ length: 12 }, (_, k) => `${400 + 2 * k}, ${0.5 + 0.01 * k * i}`), "##END="].join("\n") + "\n") });
  const instrument = [...[0, 1, 2].map(spectrum), csvFile("refs.csv", "id,extract\nr0,11.1\nr1,12.7x\nr2,9\n")];
  await act(v, () => v.setInputFiles("#seq-files", instrument));
  const tableBlind = await seqText();
  await v.uncheck("#seq-blind");
  await act(v, () => v.setInputFiles("#seq-files", instrument));
  check("blind: nor is a cell of an instrument set's reference table (it is without the box)", [/refs\.csv: Line 3, column "extract": the cell is not a number/.test(tableBlind), /12\.7/.test(tableBlind), /Line 3, column "extract": "12\.7x" is not a number/.test(await seqText())], [true, false, true]);
  // Two columns of one name: the reader would take the first, whichever is chosen.
  const shifted = { ...refs, cells: refs.cells.map((c) => (c === "" ? "" : String(Number(c) + 5))) };
  await openSeq("twins.csv", csvOf([time, refs, shifted]));
  const twins = [[await seqText(), await used()]];
  for (const index of [1, 0]) {
    await openSeq("twins.csv", csvOf([time, temp, refs, shifted]));
    await act(v, async () => {
      const values = await v.$$eval("#seq-reference option", (o, header) => o.filter((x) => x.textContent === header).map((x) => x.value), refs.header);
      await v.selectOption("#seq-reference", values[index]);
    });
    twins.push([await seqText(), await used()]);
  }
  const twinsRefused = [`Not opened: AMBIGUOUS_REFERENCE: Several columns are called "${refs.header}", so which one holds the references is not clear: rename one in the file, or choose another Reference column, or none.`, ["Time (min)", "choose…"]];
  check("columns: a header two columns have is refused as the references, found or chosen, the second or the first", twins, [twinsRefused, twinsRefused, twinsRefused]);
  await act(v, () => v.selectOption("#seq-reference", { label: "none" }));
  await chartIt();
  check("columns: ... and the file opens without references", [(await out()).withReferences, (await out()).ids[0]], [false, "extrapolated"]);
  // A time from 0 reads as 0.
  await openSeq("from-zero.csv", csvOf([{ header: "Time (min)", cells: ids.map((_, i) => i / 2) }, refs]));
  await chartIt();
  check("predict: an order that starts at 0 is listed as 0", await v.$$eval("#predict-table tbody tr", (rows) => rows.slice(0, 3).map((row) => row.cells[3].textContent)), ["0", "0.5", "1"]);
  // The reason is read without scrolling sideways, on the narrow iPad with every column there.
  await v.setViewportSize({ width: 768, height: 1024 });
  await openSeq("timed.csv", timed);
  await chartIt();
  const reasonFits = await v.evaluate(() => {
    const box = document.querySelector(".predict-table");
    box.scrollLeft = 0;
    const edge = box.getBoundingClientRect().left + box.clientLeft + box.clientWidth;
    return [document.querySelectorAll("#predict-table th").length, [...document.querySelectorAll("#predict-table td.reason")].every((td) => td.getBoundingClientRect().right <= edge), document.documentElement.scrollWidth <= innerWidth];
  });
  check("predict: at 768 px every reason is inside the table's box, with order, reference and residual columns", reasonFits, [9, true, true]);
  if (process.env.SHOT) await v.screenshot({ path: process.env.SHOT, fullPage: true });
  await v.setViewportSize({ width: 1280, height: 900 });

  // Edges: a perfect reference (infinite RPD), one reference, another unit, text that a spreadsheet would run.
  await v.selectOption("#chart-flag", "none");
  await openSeq("exact.csv", csvOf([{ header: "Original extract", cells: ids.map((_, i) => (i < 5 ? String(r.predictions[i]) : "")) }]));
  await chartIt();
  const exact = await out();
  check("edges: references equal to the predictions: RMSEP about 0, and the line still reads", [exact.statistics.n, exact.statistics.rmse < 1e-9, /RPDP \(SD\/RMSE\) (Inf|[\d.]+e?\+?\d*)/.test(await v.textContent("#predict-accuracy"))], [5, true, true]);
  await openSeq("one.csv", csvOf([{ header: "Original extract", cells: ids.map((_, i) => (i === 2 ? "12.5" : "")) }]));
  await chartIt();
  check("edges: one reference gives no accuracy", [(await out()).statistics, await v.textContent("#predict-accuracy"), await v.isDisabled("#predict-stats-download")], [null, "Accuracy: fewer than two new rows have a reference.", true]);
  const nasty = ["=1+1", "+2+3", "-3+1", "@SUM(A1)", "=HYPERLINK(1)", ...ids.slice(5)];
  await openSeq("nasty.csv", csvOf([{ header: "order", cells: ids.map((_, i) => i) }, { ...refs, header: "=cmd" }], [...ids.keys()], nasty));
  await chartIt();
  const guarded = [(await save("#predict-download")).text, (await save("#predict-stats-download")).text, (await save("#chart-download")).text];
  const cells = guarded.flatMap((text) => rowsOf(text).slice(1).flat());
  check("csv: no text cell of any file starts a formula (=, +, @, or - but for numbers), the ids are kept behind an apostrophe", [
    cells.filter((c) => /^[=+@\t\r]/.test(c) || (/^-/.test(c) && !Number.isFinite(Number(c)))), table(guarded[0]).slice(0, 5).map((l) => l.id), table(guarded[1])[0].response,
  ], [[], nasty.slice(0, 5).map((s) => `'${s}`), r.calibration.responseName]);

  // ---- 2m. blind: hidden references are nowhere: page, tables, code, files, or what the worker sent.
  await v.selectOption("#cal-cv", "venetian");
  await openSeq("new-beers.csv", plain);
  await chartIt();
  check("blind: before, the residuals are charted", (await out()).withReferences, true);
  await act(v, () => v.check("#seq-blind"));
  check("blind: ticking the box clears the charts made from the references at once", [await out(), await v.isVisible("#chart-result"), await v.textContent("#predict-accuracy"), await v.locator("#chart-table tr").count()], [null, false, "", 0]);
  // Every trace of the references: all text of the page, the result object, the code and both files.
  const secrets = [...test.y].flatMap((y, i) => {
    const e = r.predictions[i] - y;
    return [String(y), String(e), e.toPrecision(3)].filter((s) => s.replace(/[^1-9]/g, "").length >= 3);
  }).concat([r.statistics.rmse, r.statistics.bias, r.statistics.sep, r.statistics.rpd].flatMap((s) => [String(s), s.toPrecision(4), s.toFixed(4)]));
  const leaks = async (tab) => {
    const shown = await tab.evaluate(() => [document.body.innerText, document.body.textContent, JSON.stringify(window.patworksMonitor.chart), document.getElementById("chart-code").textContent].join("\n"));
    const files = [(await save("#predict-download", tab)).text, (await save("#chart-download", tab)).text];
    const legit = JSON.stringify([r.predictions, r.diagnostics, [...cal.y]]) + r.predictions.concat(r.diagnostics.t2, r.diagnostics.q).map((x) => `${x.toPrecision(3)} ${x.toPrecision(4)}`).join(" ");
    const all = [shown.replaceAll("−", "-"), ...files].join("\n");
    return secrets.filter((s) => new RegExp(`(?<![\\d.])${s.replace(/[.+-]/g, "\\$&")}(?!\\d)`).test(all) && !legit.includes(s));
  };
  await chartIt();
  const hiddenRun = await out();
  check("blind: with the box ticked the references leave the worker nowhere: no residual, statistic, EWMA or CUSUM; the other checks stand", [
    hiddenRun.blind, hiddenRun.hiddenBy, hiddenRun.references.every((x) => x === null), hiddenRun.residuals.every((x) => x === null), hiddenRun.statistics, hiddenRun.chart, hiddenRun.checks.reasons, await v.textContent("#predict-accuracy"),
  ], [true, "view", true, true, null, null, at95.reasons, "Accuracy: hidden (blind)."]);
  check("blind: the table has no Reference or Residual column, the CSV leaves them empty and says why", [await v.$$eval("#predict-table th", (h) => h.map((x) => x.textContent)), table((await save("#predict-download")).text).every((l) => l.reference === "" && l.residual === "" && l.references_hidden === "1")], [["Check", "Id", "Reason", "Predicted", "T²", "Q"], true]);
  check("blind: no reference, residual or statistic in the page's text, its result, code or files", await leaks(v), []);
  check("blind: the leak check finds them when they are shown", await (async () => {
    await act(v, () => v.uncheck("#seq-blind"));
    await chartIt();
    return (await leaks(v)).length > 20;
  })(), true);
  const blindCode = await (async () => {
    await act(v, () => v.check("#seq-blind"));
    await chartIt();
    return runHere({ "new-beers.csv": plain });
  })();
  check("blind: the code computes nothing from them", [blindCode.some((l) => /RMSEP|EWMA|CUSUM/.test(l)), blindCode.find((l) => l.startsWith("flagged"))], [false, flaggedLine(r)]);
  // The user's own scale still gives charts.
  await v.fill("#chart-setpoint", "11");
  await v.fill("#chart-sd", "2");
  await chartIt();
  check("blind: a set point and process SD still chart the predictions", [(await out()).mode, (await out()).chart !== null], ["process", true]);
  await v.fill("#chart-setpoint", "");
  await v.fill("#chart-sd", "");
  // A column that may be the references cannot be shown as the order.
  await openSeq("maybe.csv", csvOf([refs]));
  await act(v, () => v.selectOption("#seq-column", { label: refs.header }));
  check("blind: a value column cannot be shown as the order while hidden", /could be them/.test(await v.textContent("#seq-source")), true);
  // ... and one chosen before goes from the screen, with its files, when the box is ticked.
  await act(v, () => v.uncheck("#seq-blind"));
  await openSeq("maybe.csv", csvOf([refs], [...test.ids.keys()]));
  await act(v, () => v.selectOption("#seq-column", { label: refs.header }));
  await chartIt();
  const ordering = await out();
  await act(v, () => v.check("#seq-blind"));
  check("blind: a chart ordered by a value column goes when the box is ticked after it", [ordering.withReferences, ordering.orderX, await out(), await v.isVisible("#chart-result"), await v.isVisible("#predict-download")], [false, [...test.y].sort((a, b) => a - b), null, false, false]);
  await chartIt();
  check("blind: ... and is refused after", [/could be them/.test(await v.textContent("#chart-status")), await out()], [true, null]);
  await act(v, () => v.uncheck("#seq-blind"));
  await v.close();

  // The workbench's own blind mode, in one browser with both pages.
  const both = await browser.newContext({ viewport: { width: 1180, height: 900 }, acceptDownloads: true });
  const wb = await both.newPage();
  watch(wb, "blind workbench");
  const settled = () => wb.waitForFunction(() => document.getElementById("tile-rmsecv").textContent !== "–" && !document.body.dataset.busy, null, { timeout: 60000 });
  await wb.goto(`${origin}/?lv=4`);
  await settled();
  const mon = await both.newPage();
  watch(mon, "blind monitor");
  await mon.goto(`${origin}/monitor.html`);
  await ready(mon);
  const monOut = () => mon.evaluate(() => window.patworksMonitor.chart);
  await mon.selectOption("#cal-lv", "4");
  await act(mon, () => mon.click("#seq-example-drift"));
  await chartIt(mon);
  const open = await monOut();
  // Also shown when Blind comes: a sequence ordered by a value column, a blend timed by one, and a calibration on beer's test rows.
  const third = await both.newPage();
  watch(third, "blind monitor, order and times");
  await third.goto(`${origin}/monitor.html`);
  await ready(third);
  await openSeq("maybe.csv", csvOf([refs], [...test.ids.keys()]), third);
  await act(third, () => third.selectOption("#seq-column", { label: refs.header }));
  await chartIt(third);
  const testBlend = csvOf([{ ...refs, header: "Extract" }], [...test.ids.keys()]);
  const blendBy = async (name, text, column = "column") => {
    await act(third, () => third.setInputFiles("#blend-files", csvFile(name, text)));
    await third.selectOption("#blend-time", column);
    await act(third, () => third.click("#blend-run"));
  };
  await blendBy("copy.csv", testBlend);
  const thirdOut = () => third.evaluate(() => [window.patworksMonitor.chart, window.patworksMonitor.blend, window.patworksMonitor.calibration]);
  const before = await thirdOut();
  const fourth = await both.newPage();
  watch(fourth, "blind monitor, calibration");
  await fourth.goto(`${origin}/monitor.html`);
  await ready(fourth);
  await fourth.selectOption("#cal-source", "spectra");
  await fourth.selectOption("#cal-lv", "2");
  await act(fourth, () => fourth.setInputFiles("#cal-files", csvFile("as-calibration.csv", csvOf([refs], [...test.ids.keys()]))));
  const fittedBefore = await fourth.evaluate(() => window.patworksMonitor.calibration?.rows);
  // Errors that quote a cell of beer's references, in every card that reads a table.
  const slips = csvOf([{ ...refs, cells: refs.cells.map((c, i) => (i === test.ids.length - 1 ? "12.3456 (rep)" : c)) }], [...test.ids.keys()]);
  const slipTab = await both.newPage();
  watch(slipTab, "blind monitor, cells in errors");
  await slipTab.goto(`${origin}/monitor.html`);
  await ready(slipTab);
  await slipTab.selectOption("#cal-source", "spectra");
  const slipCards = [["#seq-files", "#seq-source"], ["#blend-files", "#blend-source"], ["#cal-files", "#cal-text"], ["#batch-ref-files", "#batch-source"]];
  const openSlips = async () => {
    for (const [input] of slipCards) await act(slipTab, () => slipTab.setInputFiles(input, csvFile("slips.csv", slips)));
  };
  const slipTexts = () => Promise.all(slipCards.map(async ([, id]) => {
    const text = await slipTab.textContent(id);
    return [/Line 21, column "Original extract \(% Plato\)": /.test(text), /12\.3456/.test(text)];
  }));
  await openSlips();
  const slipsBefore = await slipTexts();
  // A copy of the test rows under another name, charted while nothing is blind.
  const fifth = await both.newPage();
  watch(fifth, "blind monitor, a charted copy");
  await fifth.goto(`${origin}/monitor.html`);
  await ready(fifth);
  await openSeq("new-beers.csv", plain, fifth);
  await chartIt(fifth);
  const seqSays = (tab) => tab.evaluate(() => [/ Blind: the references are hidden/.test(document.getElementById("seq-source").textContent), /are charted/.test(document.getElementById("seq-source").textContent), document.getElementById("seq-blind-note").textContent !== "", document.getElementById("seq-blind").disabled]);
  const copyBefore = [await seqSays(fifth), await fifth.evaluate(() => window.patworksMonitor.chart?.withReferences)];
  const heldBefore = await chartResultsHeld(fifth);
  // A replay in progress, timed by the same column.
  await fourth.setInputFiles("#blend-files", csvFile("copy.csv", testBlend));
  await idle(fourth);
  await fourth.selectOption("#blend-time", "column");
  await fourth.selectOption("#blend-pace", "250");
  await fourth.click("#blend-replay");
  await fourth.waitForFunction(() => /scan [6-9]/.test(document.getElementById("blend-progress").textContent), null, { timeout: 20000 });
  await wb.locator("#blind").check();
  await settled();
  await mon.waitForFunction(() => window.patworksMonitor.chart === null, null, { timeout: 10000 }).catch(() => {});
  check("blind: Blind in the workbench clears the beer references here, in the other tab, at once", [open.withReferences, await monOut(), await mon.isDisabled("#seq-blind"), /blind in the workbench/.test(await mon.textContent("#seq-blind-note"))], [true, null, true, true]);
  await third.waitForFunction(() => window.patworksMonitor.chart === null && window.patworksMonitor.blend === null, null, { timeout: 10000 }).catch(() => {});
  const visible = (tab, ids) => tab.evaluate((ids) => ids.map((id) => !document.getElementById(id).hidden), ids);
  check("blind: ... and a chart ordered by, and a blend timed by, a value column that holds them", [before[0].orderX.length, before[1].times, (await thirdOut()).slice(0, 2), await visible(third, ["chart-result", "blend-result"])], [20, [...test.y], [null, null], [false, false]]);
  check("blind: ... and a calibration fitted to beer's test spectra, and a replay timed by them", [fittedBefore, await fourth.evaluate(() => [window.patworksMonitor.calibration, window.patworksMonitor.runners.blend.busy]), await visible(fourth, ["blend-result"]), /may hold references/.test(await fourth.textContent("#blend-status")), /keeps blind now/.test(await fourth.textContent("#cal-text"))], [20, [null, false], [false], true, true]);
  await fourth.close();
  await fifth.waitForFunction(() => window.patworksMonitor.chart === null, null, { timeout: 10000 }).catch(() => {});
  check("blind: ... and a charted copy of the test rows: its sequence line and the box's note change with it", [copyBefore, await seqSays(fifth), await fifth.evaluate(() => window.patworksMonitor.chart)], [[[false, true, false, false], true], [true, false, true, true], null]);
  if (heldBefore === null) console.log(`skip blind: no chart result stays in memory (${browserName} does not let a check look through a page's objects)`);
  else check("blind: ... and no chart result with their residuals stays in the page's memory", [heldBefore > 0, await chartResultsHeld(fifth)], [true, 0]);
  await fifth.close();
  const slipsAfter = await slipTexts();
  await openSlips();
  check("blind: an error in any card quotes a table's cell only while nothing is hidden: it goes at once, and is not written again", [slipsBefore, slipsAfter, await slipTexts()], [Array(4).fill([true, true]), Array(4).fill([true, false]), Array(4).fill([true, false])]);
  await slipTab.close();
  await chartIt(third);
  await blendBy("copy.csv", testBlend);
  check("blind: neither can be made again", [await third.textContent("#chart-status").then((t) => /could be them/.test(t)), await third.textContent("#blend-status").then((t) => /BLIND: .*some scans of copy\.csv are its spectra/.test(t)), (await thirdOut()).slice(0, 2)], [true, true, [null, null]]);
  await blendBy("copy-timed.csv", csvOf([{ header: "Time (min)", cells: ids.map((_, i) => 2 * i) }], [...test.ids.keys()]));
  check("blind: a column named as a time still times the same scans", (await thirdOut())[1]?.times.slice(0, 3), [0, 120, 240]);
  await third.close();
  await chartIt(mon);
  const closed = await monOut();
  check("blind: the example drawn from beer's test set stays blind, with the box unticked", [closed.blind, closed.hiddenBy, closed.statistics, closed.chart], [true, "workbench", null, null]);
  await openSeq("new-beers.csv", plain, mon);
  await chartIt(mon);
  check("blind: beer's test spectra opened from another file are recognised by their values", [(await monOut()).hiddenBy, (await monOut()).studies.includes("beer"), closed.studies], ["workbench", true, ["beer"]]);
  check("blind: no reference, residual or statistic there either", await leaks(mon), []);
  check("blind: ... and the sequence's line and the box's note say so, as the result does", await seqSays(mon), [true, false, true, true]);
  // Nor may they be the calibration: its range and residuals would be the hidden references.
  await mon.selectOption("#cal-source", "spectra");
  await act(mon, () => mon.setInputFiles("#cal-files", csvFile("as-calibration.csv", csvOf([refs], [...test.ids.keys()]))));
  await act(mon, () => mon.click("#cal-fit"));
  check("blind: beer's test spectra are refused as a calibration too, and nothing of them is shown", [/some calibration rows of as-calibration\.csv are its test spectra/.test(await mon.evaluate(() => document.getElementById("cal-text").textContent + document.getElementById("chart-status").textContent)), await mon.evaluate(() => window.patworksMonitor.calibration)], [true, null]);
  // Cropped, thinned and reversed copies hold the same values where the axes meet.
  const cut = (keep, columns = [refs], rows = [...test.ids.keys()]) => {
    const js = [...cal.axis.keys()].filter(keep);
    return [["id", ...columns.map((c) => c.header), ...js.map((j) => cal.axis[j])].join(","), ...rows.map((i) => [ids[i], ...columns.map((c) => c.cells[i]), ...js.map((j) => X[i * p + j])].join(","))].join("\n") + "\n";
  };
  const crop = cut((j) => cal.axis[j] >= 1200 && cal.axis[j] <= 2000);
  const thin = cut((j) => j % 2 === 0);
  const refusals = [];
  for (const [name, text, from, to] of [["cal-crop.csv", crop, "1100", "2250"], ["cal-thin.csv", thin, null, null]]) {
    await act(mon, () => mon.setInputFiles("#cal-files", csvFile(name, text)));
    if (from) await mon.fill("#cal-from", from), await mon.fill("#cal-to", to);
    await act(mon, () => mon.click("#cal-fit"));
    refusals.push(/are its test spectra/.test(await mon.textContent("#cal-text")));
  }
  check("blind: a cropped copy (in a wider window) and a thinned one are refused as calibrations", refusals, [true, true]);
  // A thinned calibration of beer's own calibration rows is fine, and a thinned sequence of the test rows is recognised on it.
  const calThin = pw.datasets.toCSV(cal).split("\n").filter(Boolean).map((l) => l.split(","));
  const lead = calThin[0].length - p;
  await act(mon, () => mon.setInputFiles("#cal-files", csvFile("lab-thin.csv", calThin.map((c) => c.filter((_, j) => j < lead || (j - lead) % 2 === 0).join(",")).join("\n") + "\n")));
  await openSeq("seq-thin.csv", thin, mon);
  await chartIt(mon);
  check("blind: a thinned sequence is recognised too", [(await monOut())?.calibration.studyName, (await monOut())?.hiddenBy, (await monOut())?.withReferences], ["lab-thin.csv", "workbench", false]);
  await mon.selectOption("#cal-source", "beer");
  await mon.selectOption("#cal-lv", "4");
  // Spectra from elsewhere are not blind.
  const moved = csvOf([refs]).split("\n").map((l, i) => (i && l ? l.replace(/,([^,]+)$/, (_, x) => `,${Number(x) + 1e-6}`) : l)).join("\n");
  await openSeq("elsewhere.csv", moved, mon);
  await chartIt(mon);
  check("blind: other spectra are charted with their references", [(await monOut()).blind, (await monOut()).withReferences], [false, true]);
  check("blind: ... and their line says they are charted, with the box free", await seqSays(mon), [false, true, false, false]);
  await wb.locator("#reveal").click();
  await settled();
  await mon.waitForTimeout(200);
  await openSeq("new-beers.csv", plain, mon);
  await chartIt(mon);
  check("blind: after the model is locked in the workbench the references show", [(await monOut()).blind, (await monOut()).statistics?.n], [false, 20]);
  // A split chosen in the workbench, blind: the file is no calibration here.
  await wb.setInputFiles("#spectra-open", csvFile("lab.csv", calCsv));
  await wb.waitForFunction(() => /lab\.csv/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await settled();
  await mon.selectOption("#cal-source", "spectra");
  await act(mon, () => mon.setInputFiles("#cal-files", csvFile("lab.csv", calCsv)));
  await chartIt(mon);
  check("blind: before the split, the file is a calibration", (await monOut())?.calibration.rows, 40);
  await wb.click("#split-toggle");
  await wb.waitForFunction(() => document.getElementById("split-method"), null, { timeout: 30000 });
  await wb.fill("#split-test", "10");
  await wb.click("#split-preview");
  await wb.waitForFunction(() => document.getElementById("split-apply") && !document.getElementById("split-apply").disabled, null, { timeout: 30000 });
  await wb.click("#split-apply");
  await wb.waitForFunction(() => document.getElementById("tile-rmsep").textContent === "hidden", null, { timeout: 60000 });
  await settled();
  await mon.waitForTimeout(200);
  const afterSplit = await monOut();
  await chartIt(mon);
  check("blind: once the workbench keeps a split of it blind, its charts go, and it is refused as a calibration", [afterSplit, /split chosen in the workbench for lab\.csv is blind/.test(await mon.textContent("#chart-status"))], [null, true]);
  // The same, but the split becomes blind after the job went to the worker: what comes back is not shown.
  const late = await both.newPage();
  watch(late, "blind while computing");
  await late.goto(`${origin}/monitor.html`);
  await ready(late);
  const labText = `${calCsv}\n`; // (another file than lab.csv: no record yet)
  const labKey = `csv-${createHash("sha256").update(labText).digest("hex").slice(0, 16)}~split-0123456789abcdef`;
  await late.selectOption("#cal-source", "spectra");
  await late.selectOption("#cal-lv", "3");
  await openSeq("plain.csv", csvOf([]), late);
  await act(late, () => late.setInputFiles("#cal-files", csvFile("late.csv", labText)));
  await chartIt(late);
  const shown = await late.evaluate(() => [window.patworksMonitor.chart?.calibration.rows, window.patworksMonitor.calibration?.rows]);
  const lateRun = async (button, status) => {
    await late.evaluate((key) => {
      localStorage.removeItem(`patworks-online:${key}:logs:v4`);
      const { worker } = window.patworksMonitor.runners.chart;
      worker.postMessage = (message) => {
        delete worker.postMessage;
        worker.postMessage(message);
        localStorage.setItem(`patworks-online:${key}:logs:v4`, JSON.stringify({ blind: true, revealed: false, curation: [] })); // (after the job took its copy)
      };
    }, labKey);
    await act(late, () => late.click(button));
    return [await late.evaluate(() => [window.patworksMonitor.chart, window.patworksMonitor.calibration, document.getElementById("chart-result").hidden]), /keeps blind now/.test(await late.textContent(status)), /RMSECV/.test(await late.textContent("#cal-text"))];
  };
  check("blind: a split made blind while the chart is computed: neither it nor the calibration is shown, nor an earlier one", [shown, await lateRun("#chart-run", "#chart-status")], [[40, 40], [[null, null, true], true, false]]);
  check("blind: ... and while the calibration is fitted", await lateRun("#cal-fit", "#cal-text"), [[null, null, true], true, false]);
  // A refusal as BLIND takes an earlier result with it (the record is written in this tab, which hears no storage event).
  await late.evaluate((key) => localStorage.removeItem(`patworks-online:${key}:logs:v4`), labKey);
  await chartIt(late);
  const again = await late.evaluate(() => window.patworksMonitor.chart?.calibration.rows);
  await late.evaluate((key) => localStorage.setItem(`patworks-online:${key}:logs:v4`, JSON.stringify({ blind: true, revealed: false, curation: [] })), labKey);
  await chartIt(late);
  check("blind: a run refused as BLIND clears the earlier result", [again, /^BLIND: /.test(await late.textContent("#chart-status")), await late.evaluate(() => [window.patworksMonitor.chart, window.patworksMonitor.calibration, document.getElementById("chart-result").hidden])], [40, true, [null, null, true]]);
  // A replay whose scan times become blind after the job was sent, before its first message: not one scan is shown.
  const timesText = csvOf([{ ...refs, header: "Extract" }], [...test.ids.keys()]).replaceAll("\n", "\r\n"); // (a file of its own, so a record of its own)
  const timesKey = `csv-${createHash("sha256").update(timesText).digest("hex").slice(0, 16)}`;
  await act(late, () => late.setInputFiles("#blend-files", csvFile("late-times.csv", timesText)));
  await late.selectOption("#blend-time", "column");
  await late.selectOption("#blend-pace", "250");
  const replaySeen = async (key) => {
    await late.evaluate((key) => {
      window.replaySeen = [];
      const look = () => {
        const text = document.getElementById("blend-progress").textContent;
        if (text) window.replaySeen.push(text);
        if (!document.getElementById("blend-result").hidden) window.replaySeen.push("chart");
      };
      window.replayObserver = new MutationObserver(look);
      window.replayObserver.observe(document.getElementById("blend-result"), { attributes: true });
      window.replayObserver.observe(document.getElementById("blend-progress"), { childList: true });
      if (!key) return;
      const { blend } = window.patworksMonitor.runners;
      blend.ensureWorker(); // (Stop ended the last one)
      const { worker } = blend;
      worker.postMessage = (message) => {
        delete worker.postMessage;
        worker.postMessage(message);
        localStorage.setItem(`patworks-online:${key}:logs:v4`, JSON.stringify({ blind: true, revealed: false, curation: [] }));
        window.dispatchEvent(new StorageEvent("storage")); // (as from another tab)
      };
    }, key);
    await late.click("#blend-replay");
    if (!key) {
      await late.waitForFunction(() => /scan [3-9]/.test(document.getElementById("blend-progress").textContent), null, { timeout: 20000 });
      await late.click("#blend-stop");
    }
    await idle(late);
    return late.evaluate(() => {
      window.replayObserver.disconnect();
      return [window.replaySeen.includes("chart"), window.replaySeen.some((t) => /scan 1 of/.test(t))];
    });
  };
  const openReplay = await replaySeen(null);
  await late.evaluate(() => (document.getElementById("blend-result").hidden = true));
  await late.evaluate(() => (document.getElementById("blend-progress").textContent = ""));
  check("blind: a replay timed by a column made blind before its first scan came back shows nothing (it does when not blind)", [openReplay, await replaySeen(timesKey), /may hold references/.test(await late.textContent("#blend-status")), await late.isVisible("#blend-result")], [[true, true], [false, false], true, false]);
  await both.close();
}

await context.close();

// ------------------------------------------------- 3. iPad layout, portrait and landscape

for (const device of ["iPad (gen 7)", "iPad (gen 7) landscape"]) {
  const ctx = await browser.newContext({ ...devices[device] });
  const ipad = await ctx.newPage();
  watch(ipad, device);
  await ipad.goto(`${origin}/monitor.html`);
  await ready(ipad);
  await act(ipad, () => ipad.locator("#blend-example").tap());
  await act(ipad, () => ipad.locator("#blend-run").tap());
  await act(ipad, () => ipad.locator("#seq-example-drift").tap());
  await act(ipad, () => ipad.locator("#chart-run").tap());
  await act(ipad, () => ipad.locator("#batch-example").tap());
  await act(ipad, () => ipad.locator("#batch-run").tap());
  for (const id of ["blend-code", "chart-code", "batch-code"]) await ipad.evaluate((id) => (document.getElementById(id).closest("details").open = true), id);
  const layout = await ipad.evaluate(() => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
    };
    const controls = [...document.querySelectorAll("main button, main select, main input:not(.visually-hidden):not([type='checkbox']), main label.button, main label.check, main summary, header a")].filter(visible);
    const small = controls.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.id || el.textContent.trim().slice(0, 30));
    const unlabelled = [...document.querySelectorAll("main select, main input")].filter((el) => !(el.labels?.length || el.getAttribute("aria-label"))).map((el) => el.id);
    const wide = [...document.querySelectorAll("main .card, main canvas")].filter((el) => el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.id || el.className);
    return { small, unlabelled, overflow: document.documentElement.scrollWidth > innerWidth, wide, charts: [...document.querySelectorAll("canvas")].filter((c) => c.width > 0).length };
  });
  check(`layout (${device}): every control is at least 44 px tall and labelled; nothing wider than the screen; every chart drawn`, layout, { small: [], unlabelled: [], overflow: false, wide: [], charts: 8 });
  check(`layout (${device}): the end point and the alarms are computed on the iPad too`, [(await ipad.evaluate(() => window.patworksMonitor.blend.endPoint.scan)), firstTrue(await ipad.evaluate(() => window.patworksMonitor.chart.chart.ewmaAlarm))], [20, ewmaAt]);
  await ctx.close();
}

// ------------------------------------------------- 4. offline after one visit

{
  const ctx = await browser.newContext({ ...devices["iPad (gen 7) landscape"] });
  const off = await ctx.newPage();
  watch(off, "offline");
  await off.goto(`${origin}/patworks-online/monitor.html`);
  await ready(off);
  await off.waitForFunction(() => /Offline copy/.test(document.getElementById("offline-status").textContent), null, { timeout: 60000 });
  const listed = await off.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      if (await cache.match("__complete__")) return Promise.all(["monitor.html", "monitor.js", "monitor-worker.js", "monitor.css"].map(async (f) => Boolean(await cache.match(f))));
    }
    return null;
  });
  check("offline: one visit to the view saves a complete copy holding its files", listed, [true, true, true, true]);
  await off.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
  await ctx.setOffline(true);
  await off.reload();
  await ready(off);
  check("offline: the view itself reloads from the copy", await off.textContent("h1"), "PATworks Online: monitoring");
  await act(off, () => off.locator("#blend-example").tap());
  await act(off, () => off.locator("#blend-run").tap());
  await act(off, () => off.locator("#batch-example").tap());
  await act(off, () => off.locator("#batch-run").tap());
  check(
    "offline: the worker computes the end point and the batch monitor (extras module) with no network",
    [await off.evaluate(() => window.patworksMonitor.blend.endPoint.scan), await off.evaluate(() => window.patworksMonitor.batch.stream.same)],
    [20, true],
  );
  await ctx.close();
}

check("no request left this server", foreign, []);
check("no errors in the console", errors, []);
await browser.close();
server.close();
if (failures) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll monitoring-view checks passed.");

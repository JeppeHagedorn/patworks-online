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
// beer study. Needs Playwright with Chromium (not a project dependency):
//
//   NODE_PATH=$(npm root -g) node tools/check_monitor_page.mjs

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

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

const browser = await chromium.launch();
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
check("view: it says blind mode does not apply", /Blind mode does not apply here/.test(await page.textContent("#blind-note")), true);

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
  check(`layout (${device}): every control is at least 44 px tall and labelled; nothing wider than the screen; every chart drawn`, layout, { small: [], unlabelled: [], overflow: false, wide: [], charts: 7 });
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

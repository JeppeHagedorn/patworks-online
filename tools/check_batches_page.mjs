#!/usr/bin/env node
// Batches in the page, in a browser (the numbers behind them: check_batches.mjs):
//   - whole batches held out by default, in the page's four designs, each
//     against pw.makeSplits and pw.evaluate, and the page's own code run;
//   - the components each scoring unit chooses, and what the tiles, the table
//     and the exports say of the unit;
//   - a split that puts a batch on both sides: refused without a reason, and
//     the reason kept with the result; test rows that share batches: labelled;
//   - saved analyses, also those without batches and those that were edited;
//   - studies this browser has seen before: their own design, and never the
//     test results of another model;
//   - a column of batches the reader cannot tell, a split chosen in the page,
//     exclusions, one batch, a batch per row, PLS-DA;
//   - Model checks and Compare in the unit chosen, and Monitoring;
//   - beer: no control, no field, today's numbers, before and after a study
//     with batches.
//
//   NODE_PATH=$(npm root -g) node tools/check_batches_page.mjs
//
// The studies are the bundled beer spectra with made-up batches. Tolerances:
// scores 1e-12 relative against pw.evaluate; everything else exact.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, servePage, web } from "./page_browser.mjs";
import { applySplitCard } from "./saved_analyses.mjs";

const beer = JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8"));
const { origin, close } = await servePage();
// A page from before batches (wave 9), for the files it must refuse.
const before9 = await servePage({ commit: "3d2b8f1245d1edec95d2113f29488e17226e54c7" });
const browser = await launchBrowser();
const errors = [];
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
const section = (name) => console.log(`\n${name}`);

const idle = async (page) => {
  await page.waitForFunction(() => !document.body.dataset.busy, null, { timeout: 60000 });
};
/** A page of its own browser storage (or of `context`), with the worker running. */
const openPage = async (options = {}, context = null, at = origin) => {
  const page = await (context ?? (await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block", ...options }))).newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(`${at}/`);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker, null, { timeout: 60000 });
  await idle(page);
  return page;
};
const text = (page, id) => page.textContent(`#${id}`);
const visible = (page, id) => page.isVisible(`#${id}`);
const numbers = (page) => page.evaluate(() => globalThis.patworksPage.numbers());
const choose = async (page, id, value) => {
  await page.selectOption(`#${id}`, value);
  await idle(page);
};
const type = async (page, id, value) => {
  await page.fill(`#${id}`, String(value));
  await page.press(`#${id}`, "Enter");
  await idle(page);
};
const tick = async (page, id, on) => {
  await page.setChecked(`#${id}`, on);
  await idle(page);
};
const giveReason = async (page, reason) => {
  await page.fill("#batch-reason", reason);
  await page.click("#batch-anyway");
  await idle(page);
};

/** Batches B1, B2, ... of these sizes, one after another. */
const inRuns = (sizes) => sizes.flatMap((size, b) => Array(size).fill(`B${b + 1}`));
/** The beer study as a CSV: `columns` maps a header to its values, (row, role) => text; `response` false leaves the extract out. */
const csv = (columns, { response = true } = {}) => {
  const names = Object.keys(columns);
  const line = (role, letter) => (x, i) => [`${letter}${i + 1}`, role, ...names.map((name) => columns[name](i, role)), ...(response ? [beer[role].y[i]] : []), ...x].join(",");
  return [["id", "role", ...names, ...(response ? ["extract (% Plato)"] : []), ...beer.axis].join(","), ...beer.calibration.X.map(line("calibration", "C")), ...beer.test.X.map(line("test", "T"))].join("\n");
};
const SIZES = [2, 3, 5, 10, 20];
const labels = inRuns(SIZES);
const testLabel = (i) => (i < 2 ? "T1" : i < 7 ? "T2" : "T3");
const FILE = csv({ batch: (i, role) => (role === "calibration" ? labels[i] : testLabel(i)) });
/** Open a CSV; `ask`: what to choose in the page's question about its columns (null: none of them). */
const openCsv = async (page, content, name = "batches.csv", ask = undefined) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  if (ask !== undefined) {
    await page.waitForSelector("#ask[open]");
    if (ask !== null) await page.selectOption("#ask-column", ask);
    await page.click(ask === null ? "#ask-no" : "#ask-yes");
  }
  await page.waitForFunction(() => /^Opened|not opened/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(page);
  return text(page, "file-status");
};
const save = async (page) => {
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#analysis-save")]);
  return JSON.parse(readFileSync(await download.path(), "utf8"));
};
const openSaved = async (page, saved, name = "saved.json") => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
  await page.waitForFunction(() => /^Opened|[Nn]othing( was)? changed|not opened/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(page);
  return text(page, "file-status");
};
const runCode = async (page) => {
  await page.evaluate(() => (document.getElementById("code-panel").open = true));
  await page.click("#code-run");
  await page.waitForFunction(() => /results|rror|ailed|iffer/.test(document.getElementById("code-status").textContent), null, { timeout: 60000 });
  return text(page, "code-status");
};
/** The Monitoring view in `context`, and what it says of a saved analysis with its spectra. */
const openMonitor = async (context) => {
  const monitor = await context.newPage();
  monitor.on("pageerror", (error) => errors.push(`monitor: ${error.message}`));
  await monitor.goto(`${origin}/monitor.html`);
  await monitor.waitForFunction(() => globalThis.patworksMonitor, null, { timeout: 60000 });
  return monitor;
};
const calibrate = async (monitor, saved, file = FILE, name = "batches.csv") => {
  await monitor.selectOption("#cal-source", "analysis");
  await monitor.setInputFiles("#cal-files", { name, mimeType: "text/csv", buffer: Buffer.from(file) });
  await monitor.evaluate(() => (document.getElementById("cal-text").textContent = ""));
  await monitor.setInputFiles("#cal-analysis", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) });
  await monitor.waitForFunction(() => /RMSECV|holds the folds|do not|gives no reason/.test(document.body.innerText), null, { timeout: 60000 });
  await idle(monitor);
  return monitor.evaluate(() => document.body.innerText);
};
const close2 = (a, b) => a === b || Math.abs(a - b) <= 1e-12 * Math.abs(b);
const partition = (ids) => {
  const codes = new Map();
  return ids.map((id) => codes.set(id, codes.get(id) ?? codes.size).get(id)).join();
};

// ---------------------------------------------------------------- beer
section("Beer: nothing of this shows");
const page = await openPage();
await choose(page, "lv", "4");
{
  const n = await numbers(page);
  const saved = await save(page);
  check("RMSEP at full precision", n.rmsep.toFixed(10), "0.7921665930");
  check("no Batches controls, no batch field, no batches in the recipe or the file", [await visible(page, "batch-controls"), "batch" in n, "units" in n, /batch|weighting": "equal-batch/i.test(await text(page, "recipe")), "batches" in saved, "requires" in saved], [false, false, false, false, false, false]);
  check("the tiles as ever", [await text(page, "tile-rmsec-note"), await text(page, "tile-rmsecv-note"), await text(page, "tile-rpdcv"), await text(page, "tile-rmsep-note")], ["% Plato, calibration fit", "% Plato, 5 venetian blinds", "RPDCV 2.06 (SD/RMSE)", "% Plato, 20 test beers"]);
  check("the 32 px design controls as ever", await page.$eval("#cv-method", (e) => e.getBoundingClientRect().height), 32);
}
await choose(page, "cv-method", "contiguous");
await type(page, "cv-folds", 7);

// ---------------------------------------------------------------- the default design
section("A study with batches of 2, 3, 5, 10 and 20 rows");
check("opened: says that batches are kept whole", /5 groups|8 groups/.test(await openCsv(page, FILE)) && /The cross-validation keeps batches whole: one batch at a time\./.test(await text(page, "file-status")));
check("the controls: the column, whole, every batch equal, one at a time", await page.evaluate(() => [document.getElementById("batch-source").selectedOptions[0].text, document.getElementById("batch-whole").checked, document.getElementById("batch-unit").value, document.getElementById("cv-method").selectedOptions[0].text]), ['Column "batch"', true, "batch", "One batch at a time"]);
check("the line under them: rows, batches, sizes", /^40 calibration samples in 5 batches \(2–20 each\)\./.test(await text(page, "batch-line")));
/** Export one kind: { name, text }. */
const exported = async (page, kind) => {
  await page.evaluate(() => (document.getElementById("export-panel").open = true));
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(`[data-export="${kind}"]`)]);
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), "utf8") };
};
/**
 * Where the page writes an error in a unit, against the errors of every unit
 * (numbers().units): the tiles, the chart's curves, every cell of the table,
 * the statistics file and the file names. [] when all agree.
 */
const UNITS = ["batch", "row", "mean"];
const UNIT_WORDS = { batch: "every batch equal", row: "every row equal", mean: "mean of batch errors" };
const wrongUnits = async (page, unit) => {
  const { units, drawn, lv } = await numbers(page);
  const wrong = [];
  const same = (what, a, b) => JSON.stringify(a) === JSON.stringify(b) || wrong.push([what, a, b]);
  for (const which of ["rmsec", "rmsecv", "rmsep"]) same(`tile ${which}`, await text(page, `tile-${which}`), units[unit][which].toFixed(3));
  same("chart", drawn, [units[unit].calibrationCurve, units[unit].curve]);
  const order = [unit, ...UNITS.filter((other) => other !== unit)];
  const cells = await page.$$eval("#table-lv tbody tr", (rows) => rows.map((row) => [...row.cells].slice(1, 7).map((cell) => cell.textContent)));
  same("table", cells, units[unit].curve.map((_, a) => order.flatMap((name) => [units[name].calibrationCurve[a].toFixed(4), units[name].curve[a].toFixed(4)])));
  const file = await exported(page, "statistics");
  const [head, ...rows] = file.text.trim().split(/\r?\n/).map((line) => line.split(","));
  const column = (start) => head.findIndex((name) => name.startsWith(start));
  same("statistics", rows.map((row) => ["rmse_every_batch_equal", "rmse_mean_of_batches"].map((name) => Number(row[column(name)]))), ["rmsec", "rmsecv", "rmsep"].map((which) => [units.batch[which], units.mean[which]]));
  same("statistics, by row", rows.map((row) => close2(Number(row[head.findIndex((name) => /^rmse(_|$)/.test(name))]), units.row[{ calibration: "rmsec", "cross-validation": "rmsecv", test: "rmsep" }[row[0]]])), [true, true, true]);
  same("file name", /-(equal-batch|equal-row|mean-batch)-/.exec(file.name)?.[1], { batch: "equal-batch", row: "equal-row", mean: "mean-batch" }[unit]);
  same("components in the file name", file.name.includes(`-${lv}lv-`), true);
  return wrong;
};
const units = {};
await choose(page, "lv", "auto");
for (const [unit, lv] of [["batch", 8], ["row", 9], ["mean", 9]]) {
  await choose(page, "batch-unit", unit);
  const n = (units[unit] = await numbers(page));
  check(`${unit}: the count of its lowest RMSECV, and its error on the tiles`, [n.lv, await text(page, "tile-rmsecv"), await text(page, "tile-rmsep")], [lv, n.units[unit].rmsecv.toFixed(3), n.units[unit].rmsep.toFixed(3)]);
  check(`${unit}: the tiles, the chart, the table, the statistics file and its name are each in it`, await wrongUnits(page, unit), []);
  check(`${unit}: the model's text, for the blind-mode log and Model checks, names it alone`, [n.batch.text.split(", ").pop(), Object.values(UNIT_WORDS).filter((words) => n.batch.text.includes(words)).length], [UNIT_WORDS[unit], 1]);
}
await choose(page, "lv", "2"); // where RMSEC, too, differs between the units on the tile
for (const unit of ["batch", "row", "mean"]) {
  await choose(page, "batch-unit", unit);
  const n = await numbers(page);
  check(`${unit}, 2 LV: the three units differ, and the tiles, the chart, the table, the statistics file and its name are each in it`, [["rmsec", "rmsecv", "rmsep"].map((which) => new Set(UNITS.map((name) => n.units[name][which].toFixed(3))).size), await wrongUnits(page, unit)], [[3, 3, 3], []]);
}
await choose(page, "lv", "auto");
check("the tile names the unit and gives the other two", await text(page, "tile-rmsecv-note"), `% Plato, one batch at a time (5); mean of batch errors; every batch ${units.mean.units.batch.rmsecv.toFixed(3)}, every row ${units.mean.units.row.rmsecv.toFixed(3)}`);
check("RPD, SEP: every row equal, said", [/every row equal/.test(await text(page, "tile-rpdcv")), /every row equal/.test(await text(page, "tile-sep")), units.mean.rmsecv === units.mean.units.row.rmsecv], [true, true, true]);
check("the table has the three errors, the chosen one first", await page.$$eval("#table-lv thead th", (cells) => cells.slice(1, 7).map((c) => c.textContent)), ["RMSEC, mean of batch errors", "RMSECV, mean of batch errors", "RMSEC, every batch equal", "RMSECV, every batch equal", "RMSEC, every row equal", "RMSECV, every row equal"]);
check("the unit changes no equal-row number of a count", (await choose(page, "lv", "4"), await (async () => {
  const seen = [];
  for (const unit of ["batch", "row", "mean"]) {
    await choose(page, "batch-unit", unit);
    const { rmsec, rmsecv, rmsep } = await numbers(page);
    seen.push([rmsec, rmsecv, rmsep, await text(page, "tile-rpdcv"), await text(page, "tile-sep")].join());
  }
  return new Set(seen).size;
})()), 1);
await choose(page, "lv", "auto");
check("the unit is not in the key, which ends in the digest of the design", [units.mean.batch.key.replace(/\|9\|/, "|8|") === units.batch.batch.key, /\|b:[0-9a-f]{8}$/.test(units.batch.batch.key)], [true, true]);
check("the model's text names the design and the unit", units.batch.batch.text, "SNV, 400–2250 nm, 8 LV, one batch at a time (5 folds), every batch equal".replace(" nm", /400–2250 nm/.test(units.batch.batch.text) ? " nm" : ""));

section("The four designs: folds, scores and the page's own code");
await choose(page, "batch-unit", "batch");
for (const [method, folds, options] of [["loo", 5, { method: "groups" }], ["venetian", 3, { method: "venetian", groups: true, numFolds: 3 }], ["contiguous", 3, { method: "contiguous", groups: true, numFolds: 3 }], ["kfold", 3, { method: "group", groups: true, numFolds: 3, seed: 7201 }]]) {
  await choose(page, "cv-method", method);
  if (method !== "loo") await type(page, "cv-folds", folds);
  const n = await numbers(page);
  const api = await page.evaluate(async ([groups, options, values]) => {
    const pw = await import("/patworks.js");
    await pw.load();
    const beer = (await pw.datasets.load("beer")).role("calibration");
    const cal = new pw.Dataset({ ...beer, groups, groupName: "batch" });
    const foldIds = options.method === "groups" ? groups : Array.from((await pw.makeSplits(cal, options)).foldIds);
    return { foldIds, scores: (await pw.evaluate(cal, { ids: cal.ids, values }, { by: "group" })).rmseByGroup };
  }, [labels, options, n.outOfFold]);
  check(`${method}: the folds are pw.makeSplits', the three scores pw.evaluate's`, [partition(n.batch.foldIds) === partition(api.foldIds), n.batch.leaked, close2(n.units.batch.rmsecv, api.scores.equalGroup), close2(n.units.row.rmsecv, api.scores.pooled), close2(n.units.mean.rmsecv, api.scores.meanGroup)], [true, null, true, true, true]);
  const ran = await runCode(page);
  check(`${method}: Run it here gives the page's predictions and errors by batch`, /^Same results: 40 cross-validation and 20 test predictions/.test(ran) && /errors by batch/.test(ran) ? true : ran);
}
check("folds: no more than batches", [await page.getAttribute("#cv-folds", "max"), (await type(page, "cv-folds", 12), (await numbers(page)).batch.foldIds.reduce((m, v) => Math.max(m, v), 0) + 1)], ["5", 5]);
await choose(page, "cv-method", "loo");

// ---------------------------------------------------------------- batches on both sides
section("A split that divides batches");
const whole = await numbers(page);
await tick(page, "batch-whole", false);
check("refused, with how many batches", [await visible(page, "batch-refusal"), await text(page, "batch-refusal-text")], [true, "This split puts 5 of 5 batches in both training and test, so its error would be too low for a new batch. Keep batches whole, or type why this is right."]);
check("the model on screen stays", (await numbers(page)).batch.key, whole.batch.key);
await page.click("#batch-anyway");
check("no reason, no fit", [await page.getAttribute("#batch-reason", "aria-invalid"), (await numbers(page)).batch.key], ["true", whole.batch.key]);
await giveReason(page, "  subsamples of\tone tank ");
{
  const n = await numbers(page);
  check("with a reason: fitted, and labelled", [n.batch.reason, n.batch.whole, n.batch.leaked, /\|b:/.test(n.batch.key), /leave-one-out, batches split across folds/.test(await text(page, "tile-rmsecv-note")), /batches split across folds/.test(n.batch.text), await visible(page, "batch-refusal")], ["subsamples of one tank", false, { count: 5, of: 5 }, false, true, true, false]);
  const recipe = JSON.parse(await text(page, "recipe"));
  check("the reason is in the recipe and in the code, on one comment line", [recipe.validation.reason, recipe.validation.split, recipe.validation.groupColumn, recipe.evaluation.weighting, (await text(page, "code")).split("\n").filter((line) => line.startsWith("// Batches are split")).length], ["subsamples of one tank", "rows", "batch", "equal-batch", 1]);
}
const split = await save(page);
await choose(page, "lv", "3");
check("another number of components: the reason stays", [await visible(page, "batch-refusal"), (await numbers(page)).batch.reason], [false, "subsamples of one tank"]);
await choose(page, "lv", "auto");
check("... and in the saved file", [split.version, split.requires, split.batches.reason, split.batches.whole, split.batches.unit, split.batches.source, Object.keys(split.batches.labels).length], [4, ["batches"], "subsamples of one tank", false, "batch", { kind: "column", column: "batch" }, 60]);
await choose(page, "cv-method", "venetian");
check("another design: the reason was not for it", await visible(page, "batch-refusal"));
await page.click("#batch-keep");
await idle(page);
check("Keep batches whole", [(await numbers(page)).batch.whole, await visible(page, "batch-refusal")], [true, false]);
await choose(page, "cv-method", "loo");
await choose(page, "batch-source", "none");
check("No batches: the column still counts", await visible(page, "batch-refusal"));
await giveReason(page, "the batch column is a tray number");
check("... with a reason: rows, every row equal, no unit to choose", [(await numbers(page)).batch.kind, "units" in (await numbers(page)) && (await numbers(page)).units, await visible(page, "batch-unit"), JSON.parse(await text(page, "recipe")).evaluation.weighting], ["none", null, false, "equal-row"]);
const none = await save(page);
await choose(page, "batch-source", "column");
await tick(page, "batch-whole", true);

// ---------------------------------------------------------------- the van der Voet rule and Model checks
section("Model checks and Compare in the unit chosen");
const checksDone = (kind) => page.waitForFunction((kind) => globalThis.patworksModelChecks.running() === null && globalThis.patworksModelChecks.results()[kind]?.stale === false, kind, { timeout: 90000 });
/** Run a card's code in the page: what it logs, as JSON. */
const logged = (code) =>
  page.evaluate(async ([code, file]) => {
    const out = [];
    const console = { log: (...args) => out.push(args[0]), table: (rows) => out.push(rows) };
    await new Function("files", "console", `return (async () => {${code}\n})();`)({ "batches.csv": file }, console);
    return JSON.parse(JSON.stringify(out));
  }, [code, FILE]);
await page.evaluate(() => (document.getElementById("checks-panel").open = true));
await page.selectOption("#perm-count", "99");
for (const [unit, rule] of [["batch", "auto"], ["batch", "vandervoet"], ["batch", "3"], ["mean", "auto"], ["mean", "3"]]) {
  await choose(page, "batch-unit", unit);
  await choose(page, "lv", rule);
  const n = await numbers(page);
  await page.click("#perm-run");
  await checksDone("permutation");
  const { data } = (await page.evaluate(() => globalThis.patworksModelChecks.results())).permutation;
  const [own] = await logged(await text(page, "perm-code"));
  check(`permutation test, ${unit}, ${rule}: of the tile's RMSECV and count; its code gives the same`, [close2(data.observedStatistic, n.units[unit].rmsecv), data.observedComponents, close2(own.rmsecv, data.observedStatistic), own.pValue], [true, n.lv, true, data.pValue]);
}
for (const unit of ["batch", "row", "mean"]) {
  await choose(page, "batch-unit", unit);
  await choose(page, "lv", "auto");
  const n = await numbers(page);
  await page.click("#grid-run");
  await checksDone("grid");
  const board = await page.evaluate(() => globalThis.patworksModelChecks.board());
  const mine = board.find((row) => row.token === "snv" && row.model === "pls");
  const [rows] = await logged(await text(page, "grid-code"));
  const lowest = rows.filter((row) => row.rule === "lowest RMSECV").map((row) => row.rmsecv);
  const ranked = board.map((row) => row.rmsecv);
  check(`Compare, ${unit}: the model on screen has the page's error and count; ranked in that unit; its code gives the same`, [close2(mine.rmsecv, n.units[unit].rmsecv), mine.components, ranked.every((v, k) => k === 0 || v >= ranked[k - 1]), lowest.length === ranked.length && lowest.every((v, k) => close2(v, ranked[k]))], [true, n.lv, true, true]);
  check(`Compare, ${unit}: the van der Voet rule ${unit === "mean" ? "is off" : "can be chosen"}`, await page.$eval('#grid-rule option[value="vandervoet"]', (option) => option.disabled), unit === "mean");
}
check("interval PLS says that every row is equal", (await page.click("#ipls-run"), await checksDone("intervals"), /every row equal/.test(await text(page, "ipls-text"))));
await choose(page, "batch-unit", "batch");
check("another unit makes the results stale", await page.evaluate(() => Object.values(globalThis.patworksModelChecks.results()).map((r) => r.stale)), [true, true, true]);
await choose(page, "lv", "vandervoet");
const voet = await numbers(page);
check("van der Voet, every batch equal: said to be adapted", [voet.lv, /by group, every batch equal \(adapted from PATworks' rule by row\)/.test(await text(page, "tile-lv-note"))], [4, true]);
await choose(page, "batch-unit", "mean");
check("... with the mean of batch errors: the lowest RMSECV, and why", [(await numbers(page)).lv, /the van der Voet rule has no form for the mean of batch errors/.test(await text(page, "tile-lv-note")), await page.$eval("#lv", (e) => e.value)], [9, true, "auto"]);
await choose(page, "batch-unit", "batch");

// ---------------------------------------------------------------- too slow, exclusions
section("A fit that is too slow, and exclusions");
await page.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 }));
await page.selectOption("#batch-unit", "row");
await idle(page);
await page.evaluate(() => globalThis.patworksPage.slowWorker());
check("too slow: the unit goes back with the model", [await page.$eval("#batch-unit", (e) => e.value), (await numbers(page)).batch.unit], ["batch", "batch"]);
await page.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
await page.evaluate(() => (document.getElementById("curation-form-panel").open = true));
await page.selectOption("#exclude-id", "C1");
await page.click("#exclude-id-button");
await idle(page);
check("a row excluded: 39 rows, still 5 batches, whole folds of the rest", [(await numbers(page)).batch.rows, (await numbers(page)).batch.count, (await numbers(page)).batch.foldIds.length, (await numbers(page)).batch.leaked, /^Same results/.test(await runCode(page))], [39, 5, 39, null, true]);
await page.selectOption("#exclude-id", "C2");
await page.click("#exclude-id-button");
await idle(page);
check("... a whole batch: 4 left; the digest of the design is that of every calibration row", [(await numbers(page)).batch.count, (await numbers(page)).batch.digest], [4, whole.batch.digest]);
const excluded = await save(page);

// ---------------------------------------------------------------- saved analyses
section("Saved analyses");
const other = await openPage();
await openCsv(other, FILE);
check("in a fresh browser: every prediction matches, batches whole, the unit", [/: all 58 saved predictions match|: all 60 saved predictions match/.test(await openSaved(other, excluded)), (await numbers(other)).batch.whole, (await numbers(other)).batch.unit, (await numbers(other)).batch.key.split("|").pop()], [true, true, "batch", `b:${whole.batch.digest}`]);
check("a file whose design splits batches: opened with its reason, and said", [/Its cross-validation splits batches across folds \(subsamples of one tank\)/.test(await openSaved(other, split)), (await numbers(other)).batch.reason], [true, "subsamples of one tank"]);
check("a file with No batches: opened with its reason", [/all 60 saved predictions match/.test(await openSaved(other, none)), (await numbers(other)).batch.kind, (await numbers(other)).batch.reason, await other.$eval("#batch-source", (e) => e.value)], [true, "none", "the batch column is a tray number", "none"]);
{
  const old = await openPage({}, null, before9.origin);
  await openCsv(old, FILE);
  const kept = JSON.stringify(await numbers(old));
  check("the page before batches refuses the file, and keeps its model", [/needs a newer version of this page/.test(await openSaved(old, split)), JSON.stringify(await numbers(old)) === kept], [true, true]);
  await old.context().close();
}
await openSaved(other, split);
const before = JSON.stringify(await numbers(other));
const edited = (change) => {
  const copy = structuredClone(split);
  change(copy);
  return copy;
};
for (const [what, change, pattern] of [
  ["without its reason", (f) => (f.batches.reason = null), /puts 5 of 5 batches in both training and test, and it gives no reason\. Nothing was changed\./],
  ["with a sample it names no batch for", (f) => delete f.batches.labels.C7, /names no batch for 1 of the 60 samples \(C7\)/],
  ["with an unknown unit", (f) => (f.batches.unit = "rows"), /not in a form this page reads/],
  ["without its batches", (f) => delete f.batches, /requires batches but carries none/],
  ["that does not list them", (f) => ((f.requires = ["van-der-voet"]), (f.batches = structuredClone(split.batches))), /carries batches but does not list them/],
]) {
  const said = await openSaved(other, edited(change));
  check(`refused ${what}; nothing changed`, [pattern.test(said) || said, JSON.stringify(await numbers(other)) === before], [true, true]);
}
const relabelled = edited((f) => {
  for (const [id, label] of Object.entries(f.batches.labels)) f.batches.labels[id] = label === "B5" ? "Y" : "X";
  Object.assign(f.batches, { source: { kind: "pattern", pattern: "*" }, whole: true, reason: null });
  Object.assign(f.settings, { cvMethod: "loo" });
});
check("other batches than the column's: the saved ones, checked against the column too", [/Its batches are not those of the column "batch"/.test(await openSaved(other, relabelled)), (await numbers(other)).batch.count], [true, 2]);
check("... its code gives them by sample id, and runs", [/const batchOf = new Map/.test(await text(other, "code")), /^Same results/.test(await runCode(other))], [true, true]);
check("... a file refused after it puts them back", [/no reason/.test(await openSaved(other, edited((f) => (f.batches.reason = null)))), (await numbers(other)).batch.count], [true, 2]);
const older = edited((f) => {
  delete f.batches;
  delete f.requires;
  f.version = 3;
});
check("a file from before: its own design by row, every row equal, labelled", [/^Opened/.test(await openSaved(other, older)), (await numbers(other)).batch.whole, (await numbers(other)).batch.unit, (await numbers(other)).batch.reason, /batches split across folds/.test(await text(other, "tile-rmsecv-note"))], [true, false, "row", "opened from a file saved before the page checked batches", true]);

section("Monitoring");
{
  const monitor = await openMonitor(other.context());
  const said = await calibrate(monitor, excluded);
  check("a file with whole batches: its folds, reproduced; every row equal, said", [/one batch at a time, 4 folds, as saved; every row equal/.test(said), /Reproduces saved\.json/.test(said)], [true, true]);
  check("... the code holds those folds", /const foldIds = \[0, 0, 0, 1/.test(await monitor.textContent("#chart-code")));
  check("a file whose design splits batches: said", /leave-one-out, batches split across folds; every row equal/.test(await calibrate(monitor, split)));
  const silent = structuredClone(split);
  silent.batches.reason = null;
  check("... refused without its reason", /splits batches across folds and gives no reason/.test(await calibrate(monitor, silent)));
  const short = structuredClone(excluded);
  short.results.foldIds.pop();
  check("refused: folds for other rows", /holds the folds of 37 calibration rows, and 38 are in the model here/.test(await calibrate(monitor, short)));
  const mixed = structuredClone(excluded);
  mixed.results.foldIds[0] = 1;
  check("refused: folds that do not keep the batches whole", /says that its folds keep batches whole, but they do not/.test(await calibrate(monitor, mixed)));
  await monitor.close();
}
await other.context().close();

// ---------------------------------------------------------------- back to beer
section("Beer again");
await page.click("#study-beer");
await idle(page);
{
  const state = await page.evaluate(() => globalThis.patworksPage.state());
  check("the design it had, without batches", [state.cvMethod, state.folds, await visible(page, "batch-controls"), "batch" in (await numbers(page)), await page.$$eval("#cv-method option", (options) => options.map((o) => o.text))], ["contiguous", 7, false, false, ["Venetian blinds", "Contiguous blocks", "Shuffled k-fold", "Leave-one-out"]]);
  await choose(page, "cv-method", "venetian");
  await type(page, "cv-folds", 5);
  await choose(page, "lv", "4");
  check("... and its numbers", (await numbers(page)).rmsep.toFixed(10), "0.7921665930");
}
await page.context().close();

// ---------------------------------------------------------------- studies seen before
section("Studies this browser has seen before");
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  const again = async () => {
    await p.close();
    p = await openPage({}, context);
    await openCsv(p, FILE);
  };
  const shown = async () => [await text(p, "tile-rmsep"), (await numbers(p)).batch.key];
  /** What the page before batches left: nothing of how this page cross-validated the file. */
  const forget = () =>
    p.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (key.endsWith(":batch-designs:v1")) localStorage.removeItem(key);
    });
  await openCsv(p, FILE);
  await tick(p, "blind", true);
  await again();
  check("blind, whole batches: the same design again, the test set hidden", [(await numbers(p)).batch.whole, await text(p, "tile-rmsep")], [true, "hidden"]);
  await forget();
  await again();
  check("blind, from before the page kept batches whole: its row-wise design, labelled; hidden", [(await numbers(p)).batch.whole, await p.$eval("#cv-method", (e) => e.value), (await numbers(p)).batch.reason, /batches split across folds/.test(await text(p, "tile-rmsecv-note")), await text(p, "tile-rmsep")], [false, "venetian", "the design of this study's earlier results in this browser", true, "hidden"]);
  await choose(p, "lv", "6");
  await p.click("#reveal");
  await idle(p);
  const locked = await shown();
  await forget();
  await again();
  check("locked on a row-wise model: that model again, with the test results it was locked for", await shown(), locked);
  await tick(p, "batch-whole", true);
  const wholeShown = await shown();
  check("... then whole batches: another model, logged as seen after locking", [wholeShown[1], (await p.evaluate(() => globalThis.patworksPage.state().exposures.map((e) => e.how)))], [`snv|400|2250|venetian|5||6|b:${whole.batch.digest}`, ["locked", "seen after locking"]]);
  await again();
  check("... which opens next time (with every batch equal: the unit is not part of the design)", [(await shown())[1], (await numbers(p)).batch.unit], [wholeShown[1], "batch"]);
  await choose(p, "batch-unit", "row");
  check("... every row equal: the same model, with the test error the row-wise design showed (the same 6 LV)", await shown(), [locked[0], wholeShown[1]]);
  await choose(p, "batch-unit", "batch");
  check("... every batch equal again: the same test result", await shown(), wholeShown);
  // The record names a model this page would not make again: another device's batches.
  await p.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      const value = localStorage.getItem(key);
      if (/\|b:[0-9a-f]{8}/.test(value)) localStorage.setItem(key, value.replace(/\|b:[0-9a-f]{8}/g, "|b:00000000").replace(/venetian\|5\|\|6(?!\|b)/g, "venetian|5||7"));
    }
  });
  await again();
  check("a record of another model: the test set is blind again, and why", [await text(p, "tile-rmsep"), /The test set is blind again/.test(await text(p, "batch-line"))], ["hidden", true]);
  await context.close();
}

/** Lock the model on screen (blind mode on first). */
const lock = async (page) => {
  await tick(page, "blind", true);
  await page.click("#reveal");
  await idle(page);
};
/** The exposures logged for the study on screen, without the times. */
const exposures = (page) => page.evaluate(() => globalThis.patworksPage.state().exposures.map(({ how, key }) => `${how} ${key}`));
section("A locked study after one with batches");
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, FILE);
  await choose(p, "pre-scatter", "msc");
  await choose(p, "model", "pcr");
  await lock(p);
  const [batchKey] = await exposures(p);
  await p.close();
  p = await openPage({}, context);
  await choose(p, "lv", "vandervoet");
  await lock(p);
  const beerSays = async () => [await text(p, "tile-rmsep"), ...(await exposures(p)), ...(await p.evaluate(() => ["preprocess", "model", "lv", "cvMethod", "folds"].map((key) => globalThis.patworksPage.state()[key])))];
  const locked = await beerSays();
  await openCsv(p, FILE);
  check("the study with batches opens with its own locked model", [`locked ${(await numbers(p)).batch.key}`, /^\d/.test(await text(p, "tile-rmsep"))], [batchKey, true]);
  await p.click("#study-beer");
  await idle(p);
  check("beer, locked on another: its own model and test result again, and nothing new in its log", await beerSays(), locked);
  await openCsv(p, FILE);
  await choose(p, "pre-scatter", "snv");
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? labels[i] : "N") }), "next.csv");
  check("a preprocessing the person chose goes on to the next study, as ever; the model that came with the file does not", await p.evaluate(() => [globalThis.patworksPage.state().preprocess, globalThis.patworksPage.state().model]), ["snv", "pls"]);
  await context.close();
}

section("A typed reason is kept with the study");
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  const again = async () => {
    await p.close();
    p = await openPage({}, context);
    await openCsv(p, FILE);
  };
  const design = async () => {
    const { batches } = await save(p);
    return [(await numbers(p)).batch.key, batches.reason, batches.source.kind, batches.unit, await p.$eval("#batch-source", (e) => e.value), await text(p, "tile-rmsep")];
  };
  await openCsv(p, FILE);
  await tick(p, "blind", true);
  await choose(p, "batch-source", "none");
  await giveReason(p, "tray numbers, not batches");
  await lock(p);
  const none = await design();
  check("locked with No batches, for a reason", none.slice(1, 5), ["tray numbers, not batches", "none", "batch", "none"]);
  await again();
  check("... opened again: the same design, its reason, No batches", await design(), none);
  await choose(p, "batch-source", "column");
  check("... and back to the column: whole batches", (await numbers(p)).batch.whole);
  await tick(p, "batch-whole", false);
  await giveReason(p, "one tank");
  const rows = await design();
  await again();
  check("by row, with another reason: that one, and every batch equal", [await design(), rows.slice(1, 4)], [rows, ["one tank", "column", "batch"]]);
  // The reason could not be kept (storage was full then): it is not made up.
  const forgotten = async () => {
    await p.evaluate(() => {
      for (const key of Object.keys(localStorage)) if (/script/.test(key)) localStorage.removeItem(key);
      for (const key of Object.keys(localStorage)) if (key.endsWith(":batch-designs:v1")) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), rows: [] }));
    });
    await again();
  };
  await forgotten();
  check("a reason that was not kept: asked again; no test result meanwhile", [await visible(p, "batch-refusal"), await text(p, "tile-rmsep"), /not fitted yet: its cross-validation splits batches/.test(await p.$eval("#script", (e) => e.value))], [true, "–", true]);
  check("... the blind box follows the study", [await p.isChecked("#blind"), await p.evaluate(() => globalThis.patworksPage.state().blind)], [true, true]);
  await giveReason(p, "one tank");
  check("... answered: the locked model, with the result it was locked for", await design(), rows);
  await context.close();
}

// ---------------------------------------------------------------- the test set, one batch, a batch per row
section("Test rows of calibration batches, one batch, a batch per row");
{
  const p = await openPage();
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? labels[i] : `${i % 5 < 3 ? "B" : "N"}${1 + (i % 5)}`) }), "shared.csv");
  const note = "3 of 5 test batches are also in calibration: not an error for new batches";
  const said = async () => [(await text(p, "tile-rmsep-note")).includes(note), await text(p, "table-test-note")];
  check("RMSEP is shown, and labelled on the tile and over the table", [/^0\.\d{3}$/.test(await text(p, "tile-rmsep")), ...(await said())], [true, true, `${note}.`]);
  await tick(p, "blind", true);
  check("... while blind too, without the error", [await text(p, "tile-rmsep"), ...(await said()), /0\.7\d\d/.test(await text(p, "tile-rmsep-note"))], ["hidden", true, `${note}.`, false]);
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i < 5 ? "alpha" : "omega") : "N") }), "alpha.csv");
  check("a large batch limits the components: said under the count", /training without batch omega leaves 5 rows/.test(await text(p, "tile-lv-note")));
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i < 1 ? "x" : "y") : "N") }), "unfit.csv");
  check("... and not under a study that cannot be fitted", [await text(p, "tile-lv"), await text(p, "tile-lv-note")], ["–", ""]);
  await openCsv(p, FILE);
  await tick(p, "batch-whole", false);
  await p.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  await p.selectOption("#exclude-id", "C20");
  await p.click("#exclude-id-button");
  await idle(p);
  check("a row excluded while a split is refused: logged, and said not to be in the model yet", [await p.evaluate(() => globalThis.patworksPage.state().curationLog.length), (await numbers(p)).excludedIds, /^The last exclusion or restore is logged, but the model on screen does not include it yet/.test(await text(p, "curation-status"))], [1, [], true]);
  await p.click("#batch-keep");
  await idle(p);
  check("... then it is", [(await numbers(p)).excludedIds, await text(p, "curation-status")], [["C20"], "The model on screen includes every logged exclusion again."]);
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? "B1" : "B2") }), "one.csv");
  check("one batch: fitted by rows without a reason, labelled", [await visible(p, "batch-refusal"), (await numbers(p)).batch.kind, /one batch only: not an error for new batches/.test(await text(p, "tile-rmsecv-note")), /one test batch/.test(await text(p, "tile-rmsep-note")), await visible(p, "batch-unit"), await p.isDisabled("#batch-whole")], [false, "one", true, true, false, true]);
  await openCsv(p, csv({ batch: (i, role) => `${role[0]}${i}` }), "each.csv");
  check("a batch per row: the designs by row, nothing to choose", [(await numbers(p)).batch.kind, (await numbers(p)).batch.leaked, /Every row is its own batch/.test(await text(p, "batch-line")), await text(p, "tile-rmsecv-note")], ["single", null, true, "% Plato, 5 venetian blinds"]);
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i < 5 ? "small" : "large") : "new") }), "two.csv");
  await p.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  for (const id of ["C1", "C2", "C3", "C4"]) {
    await p.selectOption("#exclude-id", id);
    await p.click("#exclude-id-button");
    await idle(p);
  }
  check("a row is not excluded where a fold would train on one row", [await text(p, "curation-status"), (await numbers(p)).excludedIds], ["C4 was not excluded: without batch large, 1 row would be left to train on, and a model needs at least 2.", ["C1", "C2", "C3"]]);
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i < 1 ? "single" : "large") : "new") }), "last.csv");
  await tick(p, "batch-whole", false);
  if (await visible(p, "batch-refusal")) await giveReason(p, "one odd row");
  await p.selectOption("#exclude-id", "C1");
  await p.click("#exclude-id-button");
  await idle(p);
  check("... nor the last row of a batch where one batch would be left", [await text(p, "curation-status"), (await numbers(p)).excludedIds ?? [], await p.evaluate(() => globalThis.patworksPage.state().curationLog.length)], ["C1 was not excluded: 1 batch would be left, and a study with batches needs at least 2.", [], 0]);
  await p.context().close();
}

// ---------------------------------------------------------------- the default design, blind, quick changes, offline
section("20 and 21 batches; blind; quick changes; offline");
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  const p = await openPage({}, context);
  for (const [count, wanted] of [[20, ["loo", 20, "One batch at a time"]], [21, ["venetian", 5, "Every k-th batch"]]]) {
    await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? `B${i % count}` : "N") }), `b${count}.csv`);
    const n = await numbers(p);
    check(`${count} batches: ${wanted[2]}`, [await p.$eval("#cv-method", (e) => e.value), new Set(n.batch.foldIds).size, await p.$eval("#cv-method", (e) => e.selectedOptions[0].text), n.batch.leaked], [...wanted, null]);
  }
  await openCsv(p, FILE);
  await choose(p, "lv", "4");
  const rmseps = Object.values((await numbers(p)).units).map((unit) => String(unit.rmsep));
  await tick(p, "blind", true);
  const ran = await runCode(p);
  const files = [];
  await p.evaluate(() => (document.getElementById("export-panel").open = true));
  for (const button of await p.$$(".export-list button")) {
    const [download] = await Promise.all([p.waitForEvent("download", { timeout: 3000 }).catch(() => null), (await button.isVisible()) ? button.click() : null]);
    if (download) files.push(readFileSync(await download.path(), "utf8"));
  }
  const everything = [await p.evaluate(() => document.documentElement.textContent), JSON.stringify(await save(p)), JSON.stringify((await numbers(p)) ?? ""), ...files].join("\n");
  check("blind: no RMSEP of any unit on the page, in what its code printed, or in any file", [/^Same results/.test(ran), files.length >= 6, rmseps.length, rmseps.filter((v) => everything.includes(v.slice(0, 8)))], [true, true, 3, []]);
  // Quick changes: the last choice wins.
  await p.evaluate(() => {
    const set = (id, value) => {
      const e = document.getElementById(id);
      e.value = value;
      e.dispatchEvent(new Event("change", { bubbles: true }));
    };
    for (const method of ["kfold", "venetian", "kfold", "contiguous"]) set("cv-method", method);
    set("batch-unit", "mean");
  });
  await idle(p);
  check("four designs at once: the last one, with its folds and unit", [/\|contiguous\|/.test((await numbers(p)).batch.key), (await numbers(p)).batch.unit, await p.$eval("#cv-method", (e) => e.value), /^Same results/.test(await runCode(p))], [true, "mean", "contiguous", true]);
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForFunction(async () => (await caches.keys()).length > 0, null, { timeout: 30000 });
  await p.reload();
  await idle(p);
  await context.setOffline(true);
  await p.reload();
  await p.waitForFunction(() => globalThis.patworksPage?.engine().worker, null, { timeout: 60000 });
  await idle(p);
  await openCsv(p, FILE);
  await choose(p, "cv-method", "kfold");
  check("offline: shuffled batches, whose folds the engine's extras make", [/\|kfold\|/.test((await numbers(p)).batch.key), (await numbers(p)).batch.leaked], [true, null]);
  await context.close();
}

// ---------------------------------------------------------------- columns
section("Which column holds the batches");
{
  const p = await openPage();
  const day = (i) => `D${1 + (i % 4)}`;
  const two = csv({ lot: (i, role) => (role === "calibration" ? labels[i] : "N"), run: day });
  check("two batch columns: asked; cancelled, nothing changes", [/no column of batches was chosen\. Nothing changed\./.test(await openCsv(p, two, "two.csv", null)), await visible(p, "batch-controls")], [true, false]);
  check("... chosen: that one", [/^Opened two\.csv/.test(await openCsv(p, two, "two.csv", "run")), await p.$eval("#batch-source", (e) => e.selectedOptions[0].text), (await numbers(p)).batch.count], [true, 'Column "run"', 4]);
  check("... named in the code, which runs, and in the saved file", [(await text(p, "code")).includes('fromCSV(files["two.csv"], { group: "run" })'), /^Same results/.test(await runCode(p)), (await save(p)).batches.readOptions], [true, true, { group: "run" }]);
  {
    const byRun = await save(p);
    await openCsv(p, two, "two.csv", "lot");
    const said = await openSaved(p, byRun);
    check("... a file made with the other column: refused by that name, and what to do", [/made with the batches in the column "run", and two\.csv is open here with those in "lot"/.test(said), /choose "run"/.test(said), /gives no reason/.test(said)], [true, true, false]);
    await openCsv(p, two, "two.csv", "run");
    check("... which works", /all 60 saved predictions match/.test(await openSaved(p, byRun)));
  }
  await choose(p, "cv-method", "kfold");
  const monitor = await openMonitor(p.context());
  const said = await calibrate(monitor, await save(p), two, "two.csv");
  check("... and Monitoring reads that column and fits its shuffled folds", [/shuffled batches, \d folds, as saved; every row equal/.test(said) || said.match(/[^\n]*as saved[^\n]*/)?.[0], /Reproduces saved\.json/.test(said), /group: "run"/.test(await monitor.textContent("#chart-code"))], [true, true, true]);
  await monitor.close();
  const odd = csv({ BatchID: (i, role) => String(100 + (role === "calibration" ? Number(labels[i].slice(1)) : 9)) });
  check("a column it does not know: asked; none of them is refused as ever", /AMBIGUOUS_RESPONSE/.test(await openCsv(p, odd, "odd.csv", null)));
  await openCsv(p, odd, "odd.csv", "BatchID");
  check("... chosen: the batches, and the extract is the response", [(await numbers(p)).batch.count, await text(p, "tile-rmsecv")], [5, units.batch.units.batch.rmsecv.toFixed(3)]);
  const saved = await save(p);
  const alone = csv({ BatchID: (i) => String(100 + (i % 7)) }, { response: false });
  check("a response headed like a batch: said", /looks like a column of batches/.test(await openCsv(p, alone, "alone.csv")));
  await openCsv(p, odd, "odd.csv", "BatchID");
  check("... the file saved with that column opens again", /all 60 saved predictions match/.test(await openSaved(p, saved)));
  await p.context().close();
}

// ---------------------------------------------------------------- a split chosen in the page
section("A split chosen in the page");
{
  const p = await openPage();
  await openCsv(p, FILE);
  await p.click("#split-toggle");
  await p.waitForSelector("#split-preview");
  const propose = async () => {
    if (await p.isVisible("#split-replace")) await p.check("#split-replace");
    await p.fill("#split-test", "12");
    await p.dispatchEvent("#split-test", "change");
    await p.click("#split-preview");
    await p.waitForSelector("#split-apply:not([hidden])");
    if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
  };
  const apply = async () => {
    await p.click("#split-apply");
    await p.waitForFunction(() => /Not applied|Chosen in this page/.test(document.getElementById("split-card").textContent), null, { timeout: 60000 });
    await idle(p);
    return text(p, "split-card");
  };
  await propose();
  check("refused without a reason, and what to do instead", [/Not applied: it puts \d of 8 batches in both calibration and test/.test(await apply()), /set the roles in the file/.test(await text(p, "split-card")), (await numbers(p)).ids[0]], [true, true, "C1"]);
  await p.fill("#split-reason", "one tank");
  await p.click("#split-apply");
  await p.waitForFunction(() => globalThis.patworksPage.numbers()?.batch?.shared?.count > 0, null, { timeout: 60000 });
  await idle(p);
  check("with a reason: applied, RMSEP labelled, whole batches kept in cross-validation", [/also in calibration: not an error for new batches/.test(await text(p, "tile-rmsep-note")), (await numbers(p)).batch.whole, /^Same results/.test(await runCode(p))], [true, true, true]);
  const saved = await save(p);
  check("the file needs both features", saved.requires, ["split", "batches"]);
  // By row for a typed reason, then another split and the file's roles: the reason goes along, and the page keeps a model.
  await choose(p, "cv-method", "venetian");
  await tick(p, "batch-whole", false);
  await giveReason(p, "typed A");
  /** Does everything that says which study is on screen agree? */
  const agree = async () => {
    const state = await p.evaluate(() => globalThis.patworksPage.state());
    const split = await p.evaluate(() => globalThis.patworksPage.split().split);
    return [await visible(p, "batch-refusal"), (await numbers(p))?.batch.reason ?? null, (await p.isChecked("#blind")) === state.blind, (await text(p, "split-line")).includes("chosen here") === Boolean(split), split?.testIds.length ?? null];
  };
  const restore = async () => {
    if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
    await p.click("#split-restore");
    await p.waitForFunction(() => /roles are back|Not restored/.test(document.getElementById("split-card").textContent), null, { timeout: 60000 });
    await idle(p);
  };
  await restore();
  check("the file's roles restored under a design by row: fitted, for the same reason", await agree(), [false, "typed A", true, true, null]);
  await propose();
  await p.fill("#split-reason", "tank");
  await p.click("#split-apply");
  await p.waitForFunction(() => globalThis.patworksPage.split().split, null, { timeout: 60000 });
  await idle(p);
  check("... and a split applied: the same", await agree(), [false, "typed A", true, true, 12]);
  await restore();
  // A design by row that happens to keep the batches whole needs no reason; other calibration rows divide them.
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? `B${1 + Math.floor(i / 5)}` : testLabel(i)) }), "even.csv");
  await choose(p, "cv-method", "contiguous");
  await type(p, "cv-folds", 8);
  await tick(p, "batch-whole", false);
  check("blocks of rows that are the batches: fitted without a reason", [(await numbers(p)).batch.leaked, (await numbers(p)).batch.reason], [null, null]);
  await propose();
  await p.fill("#split-reason", "tank");
  await p.click("#split-apply");
  await p.waitForFunction(() => /Not applied|Split applied/.test(document.getElementById("split-card").textContent), null, { timeout: 60000 });
  await idle(p);
  check("... a split whose rows they would divide: refused before anything changes", [/Not applied: with those calibration rows, the cross-validation in use would put \d of \d+ batches in both training and test\. Under Batches, first keep batches whole/.test(await text(p, "split-card")), await agree()], [true, [true, null, true, true, null]]);
  await tick(p, "batch-whole", true);
  await p.click("#split-apply");
  await p.waitForFunction(() => globalThis.patworksPage.split().split, null, { timeout: 60000 });
  await idle(p);
  check("... applied once they are kept whole", (await numbers(p)).batch.whole);
  await p.context().close();
  const q = await openPage();
  await openCsv(q, FILE);
  await openSaved(q, saved);
  check("opened elsewhere: the split is offered", /offers that split/.test(await text(q, "file-status")));
  await q.waitForFunction(() => document.getElementById("split-replace") && globalThis.patworksPage.split().card?.proposal, null, { timeout: 60000 });
  if (await q.isVisible("#split-replace")) await q.check("#split-replace");
  await applySplitCard(q, { blind: false });
  check("... applied without asking again, then the file opens", /all 60 saved predictions match/.test(await openSaved(q, saved)));
  await q.context().close();
}

// ---------------------------------------------------------------- the page's own reasons
section("The page's own reason is for the old design only");
{
  const options = { viewport: { width: 1024, height: 768 }, serviceWorkers: "block" };
  const PAGE_FILE = "opened from a file saved before the page checked batches";
  const PAGE_STUDY = "the design of this study's earlier results in this browser";
  /** What `work` leaves in this browser with the page from before batches, for the page of today: { context, made }. */
  const madeBefore = async (work) => {
    const old = await browser.newContext(options);
    const p = await openPage({}, old, before9.origin);
    const made = await work(p, old);
    const stored = await p.evaluate(() => Object.entries(localStorage));
    await old.close();
    const context = await browser.newContext(options);
    const q = await openPage({}, context);
    await q.evaluate((stored) => (localStorage.clear(), stored.forEach(([key, value]) => localStorage.setItem(key, value))), stored);
    await q.close();
    return { context, made };
  };
  const reopen = async (context, content = FILE, name = "batches.csv") => {
    const p = await openPage({}, context);
    await openCsv(p, content, name);
    return p;
  };
  /** Preview a DUPLEX split of 12 and apply it (for a reason, as it shares batches with the test set), or give back the file's roles: what the page says. */
  const chosen = async (p, button) => {
    await p.evaluate(() => (document.getElementById("split-status").textContent = ""));
    if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
    await p.click(button);
    await p.waitForFunction(() => /Not applied|Split applied|Not restored|roles are back/.test(document.getElementById("split-status").textContent), null, { timeout: 60000 });
    await idle(p);
    return text(p, "split-status");
  };
  const openCard = async (p) => {
    if (!(await p.isVisible("#split-preview"))) await p.click("#split-toggle");
    await p.waitForSelector("#split-preview");
  };
  const apply = async (p) => {
    await openCard(p);
    if (await p.isVisible("#split-replace")) await p.check("#split-replace");
    await p.fill("#split-test", "12");
    await p.dispatchEvent("#split-test", "change");
    await p.click("#split-preview");
    await p.waitForSelector("#split-apply:not([hidden])");
    await p.fill("#split-reason", "tank");
    return chosen(p, "#split-apply");
  };
  /** The study on screen: [test rows of a split chosen here, whole batches, batches divided, reason, asked for a reason]. */
  const design = async (p) => {
    const { batch } = await numbers(p);
    return [await p.evaluate(() => globalThis.patworksPage.split().split?.testIds.length ?? null), batch.whole, batch.leaked?.of > 1, batch.reason, await visible(p, "batch-refusal")];
  };
  const refused = /^Not applied: with those calibration rows, the cross-validation in use would put \d of \d batches in both training and test\. Under Batches, first keep batches whole, type why this is right/;

  // An old file: its own design, then a split chosen now.
  const { context, made: oldFile } = await madeBefore((p) => openCsv(p, FILE).then(() => save(p)));
  let p = await reopen(context);
  await openSaved(p, oldFile);
  check("an old file: its design by row, with the page's reason", await design(p), [null, false, true, PAGE_FILE, false]);
  check("... then a split: refused, as no one typed why; the model stays, and the page asks", [refused.test(await apply(p)), await design(p), await text(p, "batch-refusal-title")], [true, [null, false, true, PAGE_FILE, true], "The calibration rows were not changed."]);
  await giveReason(p, "one tank");
  check("... a reason typed: the model on screen has it", await design(p), [null, false, true, "one tank", false]);
  check("... and the split is applied with it, also in the code and the saved file", [/^Split applied/.test(await apply(p)), await design(p), (await save(p)).batches.reason, /Reason given: one tank/.test(await text(p, "code")), (await text(p, "code")).includes(PAGE_FILE)], [true, [12, false, true, "one tank", false], "one tank", true, false]);
  await p.close();

  // An older study: a split of today is refused, or has whole batches; and its old split does not give the file's roles a reason.
  const study = await madeBefore((p) => openCsv(p, FILE));
  p = await reopen(study.context);
  check("an older study: its design by row, with the page's reason", await design(p), [null, false, true, PAGE_STUDY, false]);
  check("... then a split: refused", [refused.test(await apply(p)), await design(p)], [true, [null, false, true, PAGE_STUDY, true]]);
  await p.click("#batch-keep");
  await idle(p);
  check("... applied once batches are kept whole", [/^Split applied/.test(await apply(p)), await design(p)], [true, [12, true, false, null, false]]);
  await study.context.close();
  const split = await madeBefore((p) => openCsv(p, FILE).then(() => apply(p)));
  p = await reopen(split.context);
  check("an older split: its design by row, with the page's reason", await design(p), [12, false, true, PAGE_STUDY, false]);
  await openCard(p);
  check("... the file's roles: not restored under that design", [/^Not restored: with those calibration rows/.test(await chosen(p, "#split-restore")), await design(p)], [true, [12, false, true, PAGE_STUDY, true]]);
  await split.context.close();

  // One batch: its folds divide none, so nothing says that those of other rows may.
  const ONE = csv({ batch: (i, role) => (role === "calibration" ? "A" : `B${i % 2}`) });
  const one = await madeBefore(async (p) => {
    await openCsv(p, ONE, "one.csv");
    await tick(p, "blind", true);
    await p.click("#reveal");
    await idle(p);
    return text(p, "tile-rmsep");
  });
  p = await reopen(one.context, ONE, "one.csv");
  check("an older study of one batch, locked: its test result, labelled, without a reason", [await design(p), await text(p, "tile-rmsep"), /one batch only: not an error for new batches/.test(await text(p, "tile-rmsecv-note"))], [[null, false, false, null, false], one.made, true]);
  check("... then a split: refused", [/^Not applied: with those calibration rows, the cross-validation in use would put \d of \d batches/.test(await apply(p)), await design(p)], [true, [null, false, false, null, true]]);
  await p.click("#batch-keep");
  await idle(p);
  check("... applied once batches are kept whole", [/^Split applied/.test(await apply(p)), await design(p)], [true, [12, true, false, null, false]]);
  await one.context.close();

  // A split chosen today has no older design, although its file has one.
  const blind = await madeBefore((p) => openCsv(p, FILE));
  p = await reopen(blind.context);
  await choose(p, "cv-method", "contiguous");
  await giveReason(p, "one tank");
  check("a split applied for a typed reason", [/^Split applied/.test(await apply(p)), await design(p), await text(p, "tile-rmsep")], [true, [12, false, true, "one tank", false], "hidden"]);
  await p.close();
  p = await reopen(blind.context);
  check("... opened again: never with the page's reason", [await design(p), await text(p, "tile-rmsep")], [[12, true, false, null, false], "hidden"]);
  await blind.context.close();

  // An older split that waited for the file's own blind test set comes back with its own design.
  const waited = await madeBefore(async (p, old) => {
    await openCsv(p, FILE);
    const second = await openPage({}, old, before9.origin);
    await openCsv(second, FILE);
    await apply(p);
    await tick(second, "blind", true);
    await second.close();
  });
  p = await reopen(waited.context);
  check("an older split waits while the file's own test set is blind", [await design(p), await text(p, "tile-rmsep")], [[null, false, true, PAGE_STUDY, false], "hidden"]);
  await p.click("#reveal");
  await p.waitForFunction(() => globalThis.patworksPage.split().split, null, { timeout: 60000 });
  await idle(p);
  check("... then comes back: its older design, labelled; hidden", [await design(p), await text(p, "tile-rmsep")], [[12, false, true, PAGE_STUDY, false], "hidden"]);
  await waited.context.close();

  // The same design with a typed reason, then an old file: the typed one is kept.
  for (const source of ["column", "none"]) {
    const typed = await browser.newContext(options);
    p = await reopen(typed);
    await choose(p, "cv-method", "venetian");
    if (source === "none") await choose(p, "batch-source", "none");
    else await tick(p, "batch-whole", false);
    await giveReason(p, `typed for ${source}`);
    await lock(p);
    const says = async () => [(await numbers(p)).batch.reason, await p.$eval("#batch-source", (e) => e.value), await p.$eval("#batch-unit", (e) => e.value), await text(p, "tile-rmsecv"), await text(p, "tile-rmsep")];
    const locked = await says();
    await openSaved(p, oldFile);
    check(`${source}: an old file of the design in use, with its own label`, [(await numbers(p)).batch.reason, (await numbers(p)).batch.unit], [PAGE_FILE, "row"]);
    await p.close();
    p = await reopen(typed);
    check("... opened again: the typed reason, batches, unit and test result", [locked[0], await says()], [`typed for ${source}`, locked]);
    await typed.close();
  }

  // The unit an old file or study comes with, every row equal, is for its own design: no one chose it for another.
  /** [whole batches, the unit of the model on screen, the unit under Batches, test rows of a split chosen here]. */
  const units = async (p) => {
    const { batch } = await numbers(p);
    return [batch.whole, batch.unit, await p.$eval("#batch-unit", (e) => e.value), await p.evaluate(() => globalThis.patworksPage.split().split?.testIds.length ?? null)];
  };
  const older = await browser.newContext(options);
  const oldAgain = async () => {
    const page = await reopen(older);
    await openSaved(page, oldFile);
    return page;
  };
  p = await oldAgain();
  check("unit: an old file has every row equal, as then", await units(p), [false, "row", "row", null]);
  await tick(p, "batch-whole", true);
  check("unit: ... batches kept whole for the first time: every batch equal", await units(p), [true, "batch", "batch", null]);
  await tick(p, "batch-whole", false);
  check("unit: ... back to its own design: its own unit", await units(p), [false, "row", "row", null]);
  await choose(p, "batch-unit", "batch");
  await choose(p, "batch-unit", "row");
  await tick(p, "batch-whole", true);
  check("unit: ... every row equal, chosen by the person, stays", await units(p), [true, "row", "row", null]);
  await p.close();
  await older.close();
  // Its unit is still no one's choice once a reason was typed for its design and the study is opened again; a new split has the default.
  const later = await browser.newContext(options);
  p = await reopen(later);
  await openSaved(p, oldFile);
  await p.evaluate(() => (document.getElementById("batch-reason").value = ""));
  await apply(p); // (refused: the page asks for a reason)
  await giveReason(p, "one tank");
  check("unit: a reason typed for an old file's design: its unit stays", await units(p), [false, "row", "row", null]);
  await lock(p);
  await p.close();
  p = await reopen(later);
  check("unit: ... opened again: the same", [await units(p), (await numbers(p)).batch.reason], [[false, "row", "row", null], "one tank"]);
  check("unit: ... then a new split, for that reason: every batch equal", [/^Split applied/.test(await apply(p)), await units(p), (await numbers(p)).batch.reason], [true, [false, "batch", "batch", 12], "one tank"]);
  await later.close();
  const studyUnit = await madeBefore((p) => openCsv(p, FILE));
  p = await reopen(studyUnit.context);
  check("unit: an older study: every row equal", await units(p), [false, "row", "row", null]);
  await p.click("#split-toggle");
  await tick(p, "batch-whole", true);
  check("unit: ... and every batch equal with whole batches and in a new split", [await units(p), /^Split applied/.test(await apply(p)), await units(p)], [[true, "batch", "batch", null], true, [true, "batch", "batch", 12]]);
  await studyUnit.context.close();

  // Calibration rows of one batch: no fold divides it, so nothing is asked, and the page's own words must not stand as a typed reason.
  // A split that would leave one batch is refused before that; giving back the file's roles after an older split can.
  const plain = await openPage();
  await openCsv(plain, csv({}), "plain.csv");
  await apply(plain);
  const tested = new Set(await plain.evaluate(() => globalThis.patworksPage.split().split.testIds));
  await plain.context().close();
  const ALONE = csv({ batch: (i, role) => (tested.has(`${role === "calibration" ? "C" : "T"}${i + 1}`) ? `B${i % 2}` : "A") });
  const alone = await madeBefore((p) => openCsv(p, ALONE, "alone.csv").then(() => save(p)));
  p = await reopen(alone.context, ALONE, "alone.csv");
  await openSaved(p, alone.made);
  check("an old file, then a split whose calibration rows are one batch: refused", [/^Not applied: 1 batch would be left, and a study with batches needs at least 2/.test(await apply(p)), await design(p)], [true, [null, false, true, PAGE_FILE, false]]);
  await alone.context.close();
  const back = await madeBefore((p) => openCsv(p, ONE, "one.csv").then(() => apply(p)));
  p = await reopen(back.context, ONE, "one.csv");
  check("an older split of a file whose calibration rows are one batch", await design(p), [12, false, true, PAGE_STUDY, false]);
  await openCard(p);
  check("... the file's roles are back: without a reason, and with the default unit", [/^The file's roles are back/.test(await chosen(p, "#split-restore")), await design(p), await p.evaluate(() => globalThis.patworksPage.state().batchUnit)], [true, [null, false, false, null, false], "batch"]);
  await back.context.close();
  await context.close();
}

// ---------------------------------------------------------------- PLS-DA
section("PLS-DA");
{
  const p = await openPage();
  // "rare" only in batch B2: held out, it is never trained on.
  const classes = csv({ batch: (i, role) => (role === "calibration" ? labels[i] : "N"), class: (i, role) => (role === "calibration" && labels[i] === "B2" ? "rare" : i % 2 ? "odd" : "even") }, { response: false });
  await openCsv(p, classes, "classes.csv");
  check("whole batches, no unit to choose", [/one batch at a time \(5\)/.test(await text(p, "ctile-cv-ba-note")), await visible(p, "batch-unit")], [true, false]);
  check("a class that only the batch held out has: said, by name", /Without batch B2, no training row is of class "rare": that fold cannot predict it\./.test(await text(p, "batch-line")));
  check("Run it here", /^Same results/.test(await runCode(p)));
  const saved = await save(p);
  check("saved: classes and batches; opened again", [saved.requires, saved.batches.scores, /all 60 saved class predictions match/.test(await openSaved(p, saved))], [["classes", "batches"], null, true]);
  await tick(p, "batch-whole", false);
  check("a split that divides batches is refused here too", await visible(p, "batch-refusal"));
  await p.context().close();
}

// ---------------------------------------------------------------- layout
section("Layout");
for (const [width, height] of [[768, 1024], [1024, 768]]) {
  const p = await openPage({ viewport: { width, height }, hasTouch: true });
  await openCsv(p, csv({ "Production batch of the plant": (i, role) => (role === "calibration" ? labels[i] : "N") }), "long.csv", "Production batch of the plant");
  await tick(p, "batch-whole", false);
  const found = await p.evaluate(() => ({
    small: ["#cv-method", "#cv-folds", "#batch-source", 'label[for="batch-whole"]', "#batch-unit", "#batch-reason", "#batch-anyway", "#batch-keep"].filter((id) => !(document.querySelector(id).getBoundingClientRect().height >= 44)),
    sideways: document.documentElement.scrollWidth > innerWidth,
  }));
  check(`${width} px: every control 44 px high, nothing sideways`, found, { small: [], sideways: false });
  await p.context().close();
}

check("no page logged an error", errors, []);
await browser.close();
close();
before9.close();
console.log(failures ? `\n${failures} check(s) failed.` : "\nBatch page checks passed.");
process.exitCode = failures ? 1 : 0;

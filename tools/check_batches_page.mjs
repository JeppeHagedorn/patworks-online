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
//   - the split map, the table under it and the batches in the files, against
//     pw.evaluate by group, also with more than 60 batches or 100 folds;
//   - a column of batches the reader cannot tell, a split chosen in the page,
//     exclusions, one batch, a batch per row, PLS-DA;
//   - batches given in the page: from a table, a pattern in the sample ids and
//     runs of rows, each shown before it is used, refused where it does not
//     fit every row, and with the numbers of the same batches in a column;
//   - those batches given, or taken away, while a split or an exclusion waits
//     for its lock, while a fit runs or is too slow, and while another study
//     opens; the map below the buttons that exclude; the page left where the
//     person is when their result comes, and no word of them once taken away;
//   - Model checks and Compare in the unit chosen, and Monitoring;
//   - beer: no control, no field, today's numbers, before and after a study
//     with batches.
//
//   NODE_PATH=$(npm root -g) node tools/check_batches_page.mjs [--view=stages]
//
// The studies are the bundled beer spectra with made-up batches. Tolerances:
// scores 1e-12 relative against pw.evaluate; everything else exact.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, servePage, web } from "./page_browser.mjs";
import { jcampFile } from "./page_fixtures.mjs";
import { inStages, onScreen } from "./page_stages.mjs";
import { answered, pressWhile } from "./presses.mjs";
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
/** Lock the model on screen (blind mode on first). */
const lock = async (page) => {
  await tick(page, "blind", true);
  await page.click("#reveal");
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
/** Open a CSV; `ask`: the column of batches to choose in the page's list of its columns, what is not used left out (null: Cancel). */
const openCsv = async (page, content, name = "batches.csv", ask = undefined) => {
  await page.evaluate(() => (document.getElementById("file-status").textContent = ""));
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  if (ask !== undefined) {
    await page.waitForSelector("#columns-dialog[open]");
    if (ask !== null) {
      await page.selectOption(`#columns-dialog select[data-column="${ask}"]`, "batches");
      for (const select of await page.$$("#columns-dialog select")) if ((await select.inputValue()) === "sample") await select.selectOption("out");
    }
    await page.click(ask === null ? "#columns-cancel" : "#columns-open");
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

/** Export one kind: { name, text }. */
const exported = async (page, kind) => {
  await page.evaluate(() => (document.getElementById("export-panel").open = true));
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(`[data-export="${kind}"]`)]);
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), "utf8") };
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
  await onScreen(page, "#cv-method");
  check("the 32 px design controls as ever (44 px in stages)", await page.$eval("#cv-method", (e) => e.getBoundingClientRect().height), inStages ? 44 : 32);
}
{
  const files = [await exported(page, "predictions"), await exported(page, "outliers")].map((file) => file.text.split("\n")[0]);
  check("no Batches card (nor its module), no batch in the files or the list of files", [await visible(page, "batch-card"), await page.evaluate(() => performance.getEntriesByType("resource").some(({ name }) => /batch-card/.test(name))), files.filter((head) => /batch/.test(head)), await visible(page, "export-batches"), /batch/.test(await text(page, "csv-hint"))], [false, false, [], false, false]);
}
await choose(page, "cv-method", "contiguous");
await type(page, "cv-folds", 7);

// ---------------------------------------------------------------- the default design
section("A study with batches of 2, 3, 5, 10 and 20 rows");
check("opened: says that batches are kept whole", /5 groups|8 groups/.test(await openCsv(page, FILE)) && /The cross-validation keeps batches whole: one batch at a time\./.test(await text(page, "file-status")));
check("the controls: the column, whole, every batch equal, one at a time", await page.evaluate(() => [document.getElementById("batch-source").selectedOptions[0].text, document.getElementById("batch-whole").checked, document.getElementById("batch-unit").value, document.getElementById("cv-method").selectedOptions[0].text]), ['Column "batch"', true, "batch", "One batch at a time"]);
check("the line under them: rows, batches, sizes", /^40 calibration samples in 5 batches \(2–20 each\)\./.test(await text(page, "batch-line")));
/**
 * Where the page writes an error in a unit, against the errors of every unit
 * (numbers().units): the tiles, the chart's curves, every cell of the table,
 * the statistics file and the file names. [] when all agree.
 */
const UNITS = ["batch", "row", "mean"];
const UNIT_WORDS = { batch: "every batch equal", row: "every row equal", mean: "mean of batch errors" };
const wrongUnits = async (page, unit) => {
  await onScreen(page, "#chart-rmse"); // (a plot is drawn when its stage is on screen)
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
check("refused, with how many batches", [await visible(page, "batch-refusal"), await text(page, "batch-refusal-text")], [true, "This split (leave-one-out) puts 5 of 5 batches in both training and test, so its error would be too low for a new batch. Keep batches whole, or type why this is right."]);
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

// ---------------------------------------------------------------- the split map
section("The split map, and the batches in the files");
/** A CSV file's rows as { header: cell } (no cell here holds a comma). */
const records = ({ text: content }) => {
  const [head, ...rows] = content.trim().split("\n").map((line) => line.split(","));
  return rows.map((row) => Object.fromEntries(head.map((name, k) => [name, row[k]])));
};
const batchesOf = (page) => page.evaluate(() => globalThis.patworksPage.batches());
/** The errors of a study's batches from pw.evaluate(..., { by: "group" }) of the predictions on screen, by set. */
const byGroup = async (page, content) =>
  page.evaluate(async ([content, n]) => {
    const pw = await import("/patworks.js");
    const data = pw.datasets.fromCSV(content);
    const out = {};
    for (const [set, role, values] of [["cal", "calibration", n.outOfFold], ["test", "test", n.testPredictions]]) {
      const all = data.role(role);
      const rows = set === "cal" ? all.select(all.ids.filter((id) => !n.excludedIds.includes(id))) : all;
      for (const { group, n: count, rmse, bias } of (await pw.evaluate(rows, { ids: rows.ids, values }, { by: "group" })).byGroup) out[`${set}:${group}`] = [count, rmse, bias];
    }
    return out;
  }, [content, await numbers(page)]);
{
  const p = await openPage();
  // T2's rows are of batch B2 here: a test batch that is also in calibration. "=B3" would be a formula in a spreadsheet.
  const named = (label) => (label === "B3" ? "=B3" : label);
  const study = csv({ batch: (i, role) => named(role === "calibration" ? labels[i] : testLabel(i) === "T2" ? "B2" : testLabel(i)) });
  await openCsv(p, study);
  await p.waitForSelector("#chart-batches");
  const agrees = async () => {
    const { entries } = await batchesOf(p);
    const wanted = await byGroup(p, study);
    const list = records(await exported(p, "batches"));
    const wrong = entries.filter((entry, k) => {
      const [count, rmse, bias] = wanted[`${entry.set}:${entry.batch}`];
      const line = list[k];
      return !(entry.rows === count && close2(entry.rmse, rmse) && Math.abs(entry.bias - bias) <= 1e-12 && line.batch === entry.batch.replace("=", "'=") && Number(line.rmse_pct_plato) === entry.rmse && Number(line.bias_pct_plato) === entry.bias && Number(line.rows) === count && Number(line.excluded_rows) === entry.excluded && line.error === (entry.set === "cal" ? "RMSECV" : "RMSEP"));
    });
    return [entries.length, list.length, Object.keys(wanted).length, wrong.map((entry) => entry.batch)];
  };
  check("every batch's error: pw.evaluate's, and the Batches file's", await agrees(), [8, 8, 8, []]);
  const { map, entries } = await batchesOf(p);
  check("whole batches: one held out per fold, none outlined; three test batches, one of them outlined as in calibration too", [map.folds, map.drawn, entries.slice(0, 5).map((entry) => entry.parts), entries.slice(5).map((entry) => [entry.batch, entry.shared])], [5, { train: 20, held: 5, excluded: 0, test: 3, both: 1 }, SIZES.map((size, k) => [[k, size]]), [["T1", false], ["B2", true], ["T3", false]]]);
  const widths = map.columns.map(({ w }) => w / map.columns[0].w);
  check("as wide as their rows", widths.every((w, k) => Math.abs(w - [...SIZES, 2, 5, 13][k] / 2) < 1e-9));
  const tap = async (key) => {
    await onScreen(p, "#batch-map");
    await p.evaluate(() => document.getElementById("batch-card").scrollIntoView());
    const { x, y } = (await batchesOf(p)).map.columns.find((column) => column.key === key);
    await p.mouse.click(x, y);
    return text(p, "batch-detail");
  };
  const shown = (key) => entries.find((entry) => `${entry.set}:${entry.batch}` === key);
  check("a tap: the batch, its rows, fold and error", (await tap("cal:B4")).startsWith(`Batch B4, calibration: 10 samples; held out in fold 4. RMSECV ${shown("cal:B4").rmse.toFixed(3)} % Plato`));
  check("... a test batch that calibration has too", [(await tap("test:B2")).includes(`5 samples. RMSEP ${shown("test:B2").rmse.toFixed(3)}`), /not an error for a new batch/.test(await text(p, "batch-detail"))], [true, true]);
  await p.click("#batch-table-panel summary");
  await p.waitForSelector("#table-batches button");
  check("the table: every batch, with the chosen one marked", await p.$$eval("#table-batches tbody tr", (rows) => rows.map((row) => [...row.cells].slice(0, 5).map((cell) => cell.textContent).join(" ") + (row.className ? ` ${row.className}` : ""))), ["B1 Calibration 2 0 1", "B2 Calibration 3 0 2", "=B3 Calibration 5 0 3", "B4 Calibration 10 0 4", "B5 Calibration 20 0 5", "T1 Test 2 0 –", "B2 Test 5 0 – selected", "T3 Test 13 0 –"]);
  await p.click('#table-batches button[data-key="cal:B5"]');
  check("... which its buttons choose too, keeping the focus", [(await batchesOf(p)).selected, await p.evaluate(() => document.activeElement?.dataset.key)], ["cal:B5", "cal:B5"]);
  {
    const [predictions, outliers] = [records(await exported(p, "predictions")), records(await exported(p, "outliers"))];
    const wanted = [...labels, ...beer.test.y.map((_, i) => (testLabel(i) === "T2" ? "B2" : testLabel(i)))].map((label) => named(label).replace("=", "'="));
    check("the predictions and the outliers end in the batch of every row; formulas are guarded", [predictions, outliers].map((list) => [Object.keys(list[0]).pop(), JSON.stringify(list.map((row) => row.batch)) === JSON.stringify(wanted)]), [["batch", true], ["batch", true]]);
  }
  await p.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  for (const id of ["C1", "C2", "C10"]) {
    await p.selectOption("#exclude-id", id);
    await p.click("#exclude-id-button");
    await idle(p);
  }
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "venetian");
  await type(p, "cv-folds", 4);
  check("refused: the map still shows the model on screen", (await batchesOf(p)).entries.filter((entry) => entry.split).length, 0);
  await giveReason(p, "one tank");
  {
    const now = await batchesOf(p);
    const folds = (await numbers(p)).batch.foldIds;
    const kept = labels.filter((_, i) => ![0, 1, 9].includes(i));
    const counted = ["B2", "B3", "B4", "B5"].reduce((sum, label) => sum + new Set(folds.filter((_, i) => kept[i] === label)).size, 0);
    check("by row with a reason: the batches outlined in every fold that holds them out; a batch all of whose rows are excluded comes last", [now.map.drawn.both, now.entries[4].batch, now.entries[4].rows, now.entries[4].excluded, now.entries.filter((entry) => entry.split).length], [counted + 1, "B1", 0, 2, 4]);
    const list = records(await exported(p, "batches"));
    check("... and in the file: the folds of the predictions file, and what is on both sides", [list.filter((row) => row.split_across_folds === "1").length, list.filter((row) => row.shared_with_calibration === "1").map((row) => row.batch), JSON.stringify(list.filter((row) => row.set === "calibration" && row.rows !== "0").map((row) => row.folds)) === JSON.stringify(now.entries.slice(0, 4).map((entry) => [...new Set(folds.filter((_, i) => named(kept[i]) === entry.batch))].sort((a, b) => a - b).map((fold) => fold + 1).join(" "))), list.find((row) => row.batch === "B1").rmse_pct_plato], [4, ["B2"], true, ""]);
    const wanted = await byGroup(p, study);
    check("... each error still pw.evaluate's", now.entries.filter((entry) => entry.rows).every((entry) => close2(entry.rmse, wanted[`${entry.set}:${entry.batch}`][1])));
  }
  await p.context().close();
}
{
  // What the table's note says of independence, and which batches everything on screen names, whatever fit is asked for or fails.
  const p = await openPage();
  const saying = async () => /in cross-validation (.*?)\.(?: |$)/.exec(await text(p, "batch-table-note"))?.[1];
  const APART = "each row is predicted by a model that did not see its batch";
  const TOGETHER = "each row is predicted by a model trained on other rows of its batch";
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i ? labels[i] : "alone") : testLabel(i)) }), "alone.csv");
  await p.waitForSelector("#chart-batches");
  check("the note: whole batches are predicted by models that did not see them", await saying(), APART);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "loo");
  await giveReason(p, "one tank");
  check("... by row, two batches of one row among larger ones: both kinds, told apart", [(await batchesOf(p)).entries.filter((entry) => entry.set === "cal").map((entry) => entry.split), await saying()], [[false, false, true, true, true, true], "a row of a batch split across folds is predicted by a model trained on other rows of its batch, and any other row by a model that did not see its batch"]);

  // Saved batches (P1, P2) in place of the file's column (B1 to B5), which venetian blinds divide more of.
  await openCsv(p, FILE);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "venetian");
  await giveReason(p, "one tank");
  check("... every batch split: other rows of its batch", await saying(), TOGETHER);
  const coarse = await save(p);
  for (const id of Object.keys(coarse.batches.labels)) coarse.batches.labels[id] = id.startsWith("T") ? "Q1" : Number(id.slice(1)) <= 30 ? "P1" : "P2";
  check("... also where more batches of the file's own column are split", [/^Opened/.test(await openSaved(p, coarse)), (await numbers(p)).batch.leaked, (await batchesOf(p)).entries.map((entry) => [entry.batch, entry.split]), await saying(), /^5 venetian blinds, batches split across folds\. 5 of 5 batches of the file's own column are split across folds, which this does not show\.$/.test((await text(p, "batch-map-hint")).replace(/^One row per fold, one column per batch, as wide as its rows\. /, ""))], [true, { count: 5, of: 5, column: true }, [["P1", true], ["P2", true], ["Q1", false]], TOGETHER, true]);
  await tick(p, "batch-whole", true);
  await giveReason(p, "the plant's own batches are smaller");
  check("... and where only those are: true of the batches drawn, and the others named", [(await batchesOf(p)).entries.some((entry) => entry.split), await saying(), /5 batches of the file's own column (is|are) split across folds, which this does not show/.test(await text(p, "batch-map-hint"))], [false, APART, true]);

  // Keep batches whole puts the file's own batches in their place: only with the model fitted on them.
  await type(p, "cv-folds", 2);
  if (await visible(p, "batch-refusal")) await giveReason(p, "the plant's own batches are smaller");
  await choose(p, "cv-method", "contiguous"); // (its reason is another design's: refused, with Keep batches whole beside it)
  const everywhere = async () => {
    const names = (rows) => [...new Set(rows.map((row) => row.batch))].sort().join(" "); // (the card lists them by fold)
    const files = [];
    for (const kind of ["batches", "predictions", "outliers"]) files.push(names(records(await exported(p, kind))));
    await p.emulateMedia({ colorScheme: "dark" });
    await p.emulateMedia({ colorScheme: "light" }); // each draws the page again
    await p.waitForTimeout(50);
    return [...files, names((await batchesOf(p)).entries), /come from a saved analysis/.test(await text(p, "batch-line")), [...new Set(Object.values((await save(p)).batches.labels))].join(" ")];
  };
  const P = [...Array(4).fill("P1 P2 Q1"), true, "P1 P2 Q1"];
  check("before: the saved batches", [await visible(p, "batch-keep"), await everywhere()], [true, P]);
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 60000 }));
  await p.click("#batch-keep");
  await p.waitForFunction(() => document.body.dataset.busy);
  check("Keep batches whole, while its fit runs: the model on screen with its own batches, in the card and every file", [await everywhere(), await p.evaluate(() => document.body.dataset.busy)], [P, "1"]);
  await p.reload(); // (that fit is not waited for)
  await p.waitForFunction(() => globalThis.patworksPage?.engine().worker, null, { timeout: 60000 });
  await idle(p);
  await openCsv(p, FILE);
  await openSaved(p, coarse);
  await tick(p, "batch-whole", true);
  await p.waitForSelector("#batch-keep");
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 }));
  await p.click("#batch-keep");
  await idle(p);
  await p.evaluate(() => globalThis.patworksPage.slowWorker());
  await p.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  check("... stopped as too slow: still those, and the controls go back to them", [/previous result stays on screen/.test(await text(p, "error")), await everywhere(), await p.$eval("#batch-source", (select) => select.selectedOptions[0].text)], [true, P, "From the saved analysis (batch)"]);
  await tick(p, "batch-whole", true);
  await p.click("#batch-keep");
  await idle(p);
  check("... and once it is fitted: the file's own", await everywhere(), [...Array(4).fill("B1 B2 B3 B4 B5 T1 T2 T3"), false, "B1 B2 B3 B4 B5 T1 T2 T3"]);
  await p.context().close();
}
{
  // The new worker after a stop gets the batches the page went back to. The van der Voet rule under "No batches" is the
  // fit that reads them there: the same steps with and without the stop, on saved batches of two rows.
  const pairs = async (p) => {
    await openCsv(p, FILE);
    await tick(p, "batch-whole", false);
    await choose(p, "cv-method", "venetian");
    await giveReason(p, "one tank");
    const saved = await save(p);
    for (const id of Object.keys(saved.batches.labels)) saved.batches.labels[id] = id.startsWith("T") ? "Q1" : `P${Math.floor(Number(id.slice(1)) / 2)}`;
    return saved;
  };
  const voetByRow = async (p) => {
    await choose(p, "batch-source", "none");
    await giveReason(p, "tray numbers");
    await choose(p, "lv", "vandervoet");
  };
  /** The next fit is stopped; the one after it is not. */
  const stopOne = (p) => p.evaluate(() => {
    globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 });
    const before = globalThis.patworksPage.engine().timeouts;
    const wait = setInterval(() => {
      if (globalThis.patworksPage.engine().timeouts === before) return;
      clearInterval(wait);
      globalThis.patworksPage.slowWorker();
    }, 5);
  });
  const scores = async (p) => [(await numbers(p)).lv, await text(p, "tile-rmsecv"), await text(p, "tile-rmsep")];
  const kept = [];
  for (const stopped of [false, true]) {
    const p = await openPage();
    await openSaved(p, await pairs(p));
    if (stopped) {
      await tick(p, "batch-whole", true);
      await stopOne(p);
      await p.click("#batch-keep");
      await idle(p);
      check("Keep batches whole, stopped as too slow", [/Too slow for this device/.test(await text(p, "error")), await p.evaluate(() => globalThis.patworksPage.engine().timeouts)], [true, 1]);
    }
    await voetByRow(p);
    kept.push(await scores(p));
    if (stopped) check("... then van der Voet with No batches: the model of the same steps without the stop, which its saved file gives again", [kept[1], /^Opened/.test(await openSaved(p, await save(p))), await scores(p)], [kept[0], true, kept[0]]);
    await p.context().close();
  }
  {
    // A file with other batches, refused as too slow by a locked study: neither its model nor its test result shows.
    const p = await openPage();
    const saved = await pairs(p);
    await tick(p, "blind", true);
    await voetByRow(p);
    await lock(p);
    const says = async () => [await scores(p), await p.evaluate(() => globalThis.patworksPage.state().exposures.map((entry) => [entry.how, entry.key]))];
    const locked = await says();
    check("(those batches would give another model)", locked[0][0] !== kept[0][0]);
    await stopOne(p);
    check("a locked study, and a file refused as too slow: said", /could not be fitted, so nothing was changed\.$/.test(await openSaved(p, saved)));
    check("... the locked model with its own test result, and nothing new in its log", await says(), locked);
    await choose(p, "lv", "auto");
    await choose(p, "lv", "vandervoet");
    check("... also when it is fitted again", await scores(p), locked[0]);
    const logged = (await says())[1]; // (with the lowest RMSECV's model, seen just now)
    const unexplained = { ...saved, batches: { ...saved.batches, reason: null } };
    check("... and after a file refused for its split, with the worker running", [/was not opened: its cross-validation puts .* Nothing was changed\.$/.test(await openSaved(p, unexplained)), await says()], [true, [locked[0], logged]]);
    await p.context().close();
  }
}
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  await context.route("**/batch-card.js", (route) => route.abort());
  const p = await openPage({}, context);
  const logged = errors.length;
  await openCsv(p, FILE);
  await p.waitForFunction(() => /could not load/.test(document.getElementById("batch-card").textContent));
  check("the map's module cannot be loaded: said in its place; the model and its files are there", [await visible(p, "batch-card"), (await numbers(p)).batch.count, records(await exported(p, "batches")).length], [true, 5, 8]);
  await openCsv(p, FILE.split("\n").map((line) => line.split(",").filter((_, k) => k !== 2).join(",")).join("\n"), "without.csv");
  check("... and gone with the next study without batches", [await visible(p, "batch-card"), await visible(p, "batch-controls")], [false, false]);
  errors.splice(logged, errors.length, ...errors.slice(logged).filter((text) => !/ERR_FAILED|Failed to load resource/.test(text))); // the module refused above
  await context.close();
}
/** Many batches, two rows each, on 20 made-up points. */
const many = (batches) => {
  const axis = Array.from({ length: 20 }, (_, j) => 1100 + 10 * j);
  const row = (i) => [`s${i}`, `B${1 + (i % batches)}`, (5 + Math.sin(i) + 0.2 * Math.cos(7 * i)).toFixed(4), ...axis.map((_, j) => (1 + 0.3 * Math.sin(i) * Math.sin(j / 3) + 0.1 * Math.cos(5 * i + j) + 0.05 * Math.sin(11 * i * j)).toFixed(5))];
  return [["id", "batch", "fat", ...axis].join(","), ...Array.from({ length: 2 * batches }, (_, i) => row(i).join(","))].join("\n");
};
{
  const p = await openPage({ viewport: { width: 768, height: 1024 } });
  const seen = () => p.evaluate(() => {
    const [table, map] = ["batch-table-panel", "batch-map"].map((id) => document.getElementById(id));
    return { open: table.open, first: table.getBoundingClientRect().top < map.getBoundingClientRect().top, map: !map.hidden, scrolls: map.scrollWidth > map.clientWidth, sideways: document.documentElement.scrollWidth > innerWidth, rows: document.querySelectorAll("#table-batches tbody tr").length };
  });
  /** What is said of the parts of the map out of view (null: nothing), and whether the test row is in view. */
  const outOfView = () => p.evaluate(() => {
    const [more, map, row] = [document.getElementById("batch-map-more"), document.getElementById("batch-map"), document.querySelector("path.map-test")];
    return [more?.getClientRects().length ? more.textContent : null, row && row.getBoundingClientRect().bottom <= map.getBoundingClientRect().bottom + 1];
  });
  const DOWN = "The map is larger than its frame: scroll it down to see every fold and the test set.";
  await openCsv(p, FILE);
  await p.waitForSelector("#chart-batches");
  check("five folds: the whole map in view, nothing said", await outOfView(), [null, true]);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "loo");
  await giveReason(p, "one tank");
  await p.setViewportSize({ width: 768, height: 700 });
  await p.waitForFunction(() => document.getElementById("batch-map-more")?.hidden === false, null, { timeout: 5000 }).catch(() => {});
  check("40 folds in a low window: the test row is out of view, and that is said", await outOfView(), [DOWN, false]);
  await p.click("#batch-table-panel summary");
  await p.click('#table-batches button[data-key="test:T2"]');
  check("... a test batch chosen in the table: the map scrolls to it", await outOfView(), [DOWN, true]);
  await p.setViewportSize({ width: 768, height: 1024 });
  await p.waitForFunction(() => document.getElementById("batch-map-more")?.hidden !== false, null, { timeout: 5000 }).catch(() => {});
  check("... in a higher window: all of it, and nothing said", await outOfView(), [null, true]);
  await openCsv(p, many(60), "sixty.csv");
  await p.waitForSelector("#chart-batches");
  check("60 batches: the map first", await seen(), { open: false, first: false, map: true, scrolls: false, sideways: false, rows: 0 });
  await openCsv(p, many(120), "many.csv");
  check("120 batches: the table first, open; the map scrolls inside the card", await seen(), { open: true, first: true, map: true, scrolls: true, sideways: false, rows: 120 });
  check("... which is said", (await outOfView())[0], "The map is larger than its frame: scroll it sideways to see every batch.");
  await choose(p, "cv-method", "loo");
  check("... one at a time: nothing of a map to scroll", (await outOfView())[0], null);
  check("... one at a time, 120 folds: no map, said; the table has all", [(({ map, rows, sideways }) => [map, rows, sideways])(await seen()), /^No map: 120 folds are too many rows to read; the table has every batch\./.test(await text(p, "batch-map-hint"))], [[false, 120, false], true]);
  await p.context().close();
}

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
  const logged = await p.evaluate(() => globalThis.patworksPage.state().exposures.length);
  await again();
  check("... the locked model opens next time all the same, with its test results; nothing new in the log", [await shown(), await p.evaluate(() => globalThis.patworksPage.state().exposures.length)], [locked, logged]);
  await tick(p, "batch-whole", true);
  check("... whole batches again: the other model, with every batch equal (the unit is not part of the design)", [await shown(), (await numbers(p)).batch.unit], [wholeShown, "batch"]);
  await choose(p, "batch-unit", "row");
  check("... every row equal: the same model, with the test error the row-wise design showed (the same 6 LV)", await shown(), [locked[0], wholeShown[1]]);
  await choose(p, "batch-unit", "batch");
  check("... every batch equal again: the same test result", await shown(), wholeShown);
  // The record names only models this page cannot make again: another device's batches.
  await p.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      const value = localStorage.getItem(key);
      if (/\|b:[0-9a-f]{8}/.test(value)) localStorage.setItem(key, value.replace(/\|b:[0-9a-f]{8}/g, "|b:00000000").replace(/venetian\|5\|\|6(?!\|b)/g, "venetian|5||6|b:00000000"));
    }
  });
  await again();
  /** The blind state stored, the newest own entry's place in the log, and whether the opening left a key beside the record that says it hid the test set (as the page before this one did). */
  const stored = () => p.evaluate(() => {
    const [record] = Object.keys(localStorage).filter((key) => /^patworks-online:csv-.*:logs:v4$/.test(key)).map((key) => JSON.parse(localStorage.getItem(key)));
    return [record.blind, record.revealed, record.exposures.at(-1).seq, Object.keys(localStorage).some((key) => key.endsWith(":hidden-on-opening:v1"))];
  });
  check("a record of models with other batches: the test results are held back, and why", [await text(p, "tile-rmsep"), /This is not the model locked here on .*: that one had other batches\. Its test results were not seen here; lock it to see them\./.test(await text(p, "blind-status")) || (await text(p, "blind-status"))], ["hidden", true]);
  const [blind, revealed, newest, key] = await stored();
  check("... which is a fact of this page: the record says that the study is locked, as before", [blind, revealed, newest, key], [true, true, await p.evaluate(() => globalThis.patworksPage.state().exposures.at(-1).seq), false]);
  await p.click("#reveal");
  await idle(p);
  const [, , lock2] = await stored();
  await p.click("#reblind");
  await idle(p);
  const own = await stored();
  check("... Lock and Blind again after it: hidden in the record too, after an entry newer than that one", [own, lock2 > newest], [[true, false, lock2, false], true]);
  await again();
  check("... so it is still when the study is opened again", [await text(p, "tile-rmsep"), await stored()], ["hidden", own]);
  await context.close();
}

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
  check("... the controls and the message name the design asked about", await p.evaluate(() => [...["cv-method", "lv"].map((id) => document.getElementById(id).value), document.getElementById("cv-folds").disabled, document.getElementById("batch-whole").checked, /^This split \(leave-one-out\) puts 5 of 5 batches/.test(document.getElementById("batch-refusal-text").textContent)]), ["loo", "auto", true, false, true]); // (it was locked with the lowest RMSECV)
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
  await choose(p, "cv-method", "contiguous");
  await openCsv(p, csv({ batch: (i, role) => (role === "calibration" ? (i < 1 ? "x" : "y") : "N") }), "unfit.csv");
  check("a first fit that fails in the engine: said, and the controls show this study's design, not the last one's", [await visible(p, "batch-refusal"), (await visible(p, "error")) && /^The model could not be fitted\./.test(await text(p, "error")), await p.inputValue("#cv-method"), await p.isChecked("#batch-whole"), await p.isDisabled("#cv-folds")], [false, true, "loo", true, true]);
  check("... which has no map of batches either", [await visible(p, "batch-card"), await p.evaluate(() => globalThis.patworksPage.batches())], [false, null]);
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
  await p.waitForSelector("#chart-batches");
  await p.click("#batch-table-panel summary");
  await p.click('#table-batches button[data-key="test:T2"]');
  // The errors of the test batches too, as the table and the line under the map write them.
  const ofBatches = (await batchesOf(p)).entries.filter((entry) => entry.set === "test").flatMap(({ rmse, bias }) => [String(rmse), String(bias).replace("-", ""), rmse.toFixed(4), Math.abs(bias).toFixed(4)]);
  const drawn = await text(p, "batch-card");
  const readable = ofBatches.filter((v) => drawn.includes(v)).length;
  const rmseps = Object.values((await numbers(p)).units).map((unit) => String(unit.rmsep));
  await tick(p, "blind", true);
  const ran = await runCode(p);
  const files = [];
  await p.evaluate(() => (document.getElementById("export-panel").open = true));
  await onScreen(p, "#export-panel");
  for (const button of await p.$$(".export-list button")) {
    const [download] = await Promise.all([p.waitForEvent("download", { timeout: 3000 }).catch(() => null), (await button.isVisible()) ? button.click() : null]);
    if (download) files.push(readFileSync(await download.path(), "utf8"));
  }
  const everything = [await p.evaluate(() => document.documentElement.textContent), JSON.stringify(await save(p)), JSON.stringify((await numbers(p)) ?? ""), ...files].join("\n");
  check("blind: no RMSEP of any unit on the page, in what its code printed, or in any file", [/^Same results/.test(ran), files.length >= 6, rmseps.length, rmseps.filter((v) => everything.includes(v.slice(0, 8)))], [true, true, 3, []]);
  check("... nor the error of any test batch, which the table showed before; the batches themselves stay", [readable, await (async () => {
    // Ten characters of each at full precision anywhere (eight meet another number by chance), and none as written in the card.
    const card = await text(p, "batch-card");
    return ofBatches.filter((v) => (v.length > 6 ? everything.includes(v.slice(0, 10)) : card.includes(v)));
  })(), /^Batch T2, test set: 5 samples\. RMSEP hidden \(blind\)\.$/.test(await text(p, "batch-detail")), (await p.$$eval("#table-batches tbody tr", (rows) => rows.slice(5).map((row) => row.cells[5].textContent + row.cells[6].textContent))).join()], [6, [], true, "hiddenhidden,hiddenhidden,hiddenhidden"]);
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
  await p.waitForSelector("#chart-batches");
  check("offline: the map of the batches", (await p.evaluate(() => globalThis.patworksPage.batches().map.columns.length)) >= 6);
  check("offline: shuffled batches, whose folds the engine's extras make", [/\|kfold\|/.test((await numbers(p)).batch.key), (await numbers(p)).batch.leaked], [true, null]);
  await context.close();
}

// ---------------------------------------------------------------- columns
section("Which column holds the batches");
{
  const p = await openPage();
  const day = (i) => `D${1 + (i % 4)}`;
  const two = csv({ lot: (i, role) => (role === "calibration" ? labels[i] : "N"), run: day });
  check("two batch columns: asked; cancelled, nothing changes", [/no columns were chosen\. Nothing changed\./.test(await openCsv(p, two, "two.csv", null)), await visible(p, "batch-controls")], [true, false]);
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
  check("a column it does not know: asked; cancelled, nothing changes", /^odd\.csv was not opened: no columns were chosen\. Nothing changed\.$/.test(await openCsv(p, odd, "odd.csv", null)));
  await openCsv(p, odd, "odd.csv", "BatchID");
  check("... chosen: the batches, and the extract is the response", [(await numbers(p)).batch.count, await text(p, "tile-rmsecv")], [5, units.batch.units.batch.rmsecv.toFixed(3)]);
  const saved = await save(p);
  const alone = csv({ BatchID: (i) => String(100 + (i % 7)) }, { response: false });
  check("a response headed like a batch: said", /looks like a column of batches/.test(await openCsv(p, alone, "alone.csv")));
  await openCsv(p, odd, "odd.csv", "BatchID");
  check("... the file saved with that column opens again", /all 60 saved predictions match/.test(await openSaved(p, saved)));
  await p.context().close();
}

// ---------------------------------------------------------------- batches given in the page
section("Batches from a table, a pattern in the sample ids, and runs of rows");
/** The study of FILE without its column: the batch is in the sample ids ("B1-1", "T1-1"). */
const NAMES = [...labels, ...beer.test.y.map((_, i) => testLabel(i))].map((batch, i, all) => `${batch}-${all.slice(0, i + 1).filter((other) => other === batch).length}`);
const named = (content) => content.split("\n").map((line, i) => (i ? line.replace(/^[^,]*/, NAMES[i - 1]) : line)).join("\n");
const PLAIN = named(csv({}));
const TABLE = ["Sample;Batch;who", ...NAMES.map((id) => `${id};${id.split("-")[0]};x`).reverse(), "S-1;B9;x", "S-2;B9;x"].join("\n").replace(/;x$/gm, "").replace(";who", "");
/** Open the panel of a source and fill it in; what it then says. */
const give = async (p, kind, given, name = "batches-by-id.csv") => {
  if (await p.isVisible("#batch-offer")) await p.click("#batch-offer");
  await p.selectOption("#batch-source", kind);
  await p.waitForSelector(kind === "table" ? 'label[for="batch-table-open"]' : "#batch-given");
  if (given === null) return "";
  if (kind === "table") {
    await p.evaluate(() => (document.getElementById("batch-preview").textContent = ""));
    await p.setInputFiles("#batch-table-open", { name, mimeType: "text/csv", buffer: Buffer.from(given) });
    await p.waitForFunction(() => document.querySelector("#ask[open]") || document.getElementById("batch-preview").textContent);
  } else {
    await p.fill("#batch-given", given);
    await p.press("#batch-given", "Enter");
  }
  return text(p, "batch-preview");
};
const apply = async (p) => {
  await p.click("#batch-apply");
  await idle(p);
  await p.waitForFunction(() => document.getElementById("batch-panel").hidden);
};
/** Why the results of a study locked with such batches are held back, in the blind mode box. */
const GIVEN = /^Blind: test outcomes are hidden\. This is not the model locked here on .*\): that one had batches that were given in the page\. Its test results were not seen here; lock it to see them\./;
const applicable = (p) => p.isEnabled("#batch-apply");
const chosen = (p) => p.$eval("#batch-source", (e) => [e.value, e.selectedOptions[0].text]);
/** The numbers that must not depend on where the batches come from. */
const fitted = async (p) => {
  const { lv, rmsec, rmsecv, rmsep, outOfFold, units, batch } = await numbers(p);
  return JSON.stringify({ lv, rmsec, rmsecv, rmsep, outOfFold, units, key: batch?.key, folds: batch?.foldIds, count: batch?.count, kind: batch?.kind });
};
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  const p = await openPage({}, context);
  await choose(p, "cv-method", "contiguous");
  await type(p, "cv-folds", 7);
  check("beer: no way to give batches", [await visible(p, "batch-offer"), await visible(p, "batch-controls")], [false, false]);
  await openCsv(p, FILE);
  const column = await fitted(p);
  await openCsv(p, PLAIN, "plain.csv");
  const plain = await fitted(p);
  const plainSaved = await save(p);
  const texts = async () => [await text(p, "tile-rmsec-note"), await text(p, "tile-rmsecv-note"), await text(p, "tile-rmsep-note"), await text(p, "csv-hint"), await visible(p, "export-batches"), await visible(p, "batch-card"), await text(p, "code"), await text(p, "recipe")];
  const plainTexts = await texts();
  check("a file without batches: offered with one button, and nothing else of batches", [await visible(p, "batch-offer"), await visible(p, "batch-controls"), JSON.parse(plain).units, "batches" in plainSaved || "requires" in plainSaved, /batch/i.test(plainTexts.slice(0, 4).join() + plainTexts[7])], [true, false, undefined, false, false]);
  await p.click("#batch-offer");
  check("... which shows the choices, the other batch controls still away", [await p.$$eval("#batch-source option", (list) => list.map((o) => o.text)), await p.isVisible("#batch-whole"), await p.isVisible("#batch-unit"), await p.evaluate(() => document.activeElement.id)], [["No batches", "Table of ids and batches…", "Pattern in the sample ids…", "Runs of rows…"], false, false, "batch-source"]);
  await p.selectOption("#batch-source", "pattern");
  await p.waitForSelector("#batch-given");
  const suggested = await text(p, "batch-panel-status");
  await p.fill("#batch-given", "T{batch}-*");
  check("a suggestion is called one only until the text is changed", [suggested, await text(p, "batch-panel-status")], ["A suggestion from the ids: check that it means the batch.", ""]);
  await p.click("#batch-cancel");
  await p.click("#batch-offer");
  await p.selectOption("#batch-source", "pattern");
  await p.waitForSelector("#batch-given");
  check("a pattern is suggested from the ids and shown, not applied", [await p.inputValue("#batch-given"), await text(p, "batch-preview"), await fitted(p) === plain], ["{batch}-*", "8 batches in the 60 samples, 2–20 each: B1 (2), B2 (3), B3 (5), B4 (10), B5 (20), T1 (2) and 2 more.", true]);
  await p.click("#batch-cancel");
  check("Cancel: as before", [await visible(p, "batch-offer"), await visible(p, "batch-controls"), await fitted(p) === plain], [true, false, true]);

  // Refused, and nothing applied.
  for (const [kind, given, wanted] of [
    ["pattern", "B{batch}-*", /^20 of the 60 sample ids do not match the pattern: T1-1, .*T3-13\.$/],
    ["pattern", "T{batch}-*", /^40 of the 60 sample ids do not match the pattern: (B[1-5]-\d+, ){19}B4-10 and 20 more\.$/],
    ["pattern", "*{batch}*", /^60 ids can be read in more than one way, with different batches: .* Write more of the id in the pattern\.$/],
    ["pattern", "batch-*", /needs \{batch\} once/],
    ["pattern", "*".repeat(190) + "{batch}", /At most 3 of \* and #/],
    ["runs", "12, 12, 9", /^The runs add up to 33 rows; the file has 60\.$/],
    ["runs", "0", /at least one row/],
    ["runs", "a dozen", /Give the rows per batch/],
    ["runs", "39, 1, 20", /^Without batch B1, 1 row of the calibration would be left to train on, and a model needs at least 2\.$/],
    ["table", "id,batch\nB1-1,x\nB1-1,y\n", /^59 of the 60 samples are not in batches-by-id\.csv: .* and 39 more\. 1 sample is in it more than once: B1-1\.$/],
    ["table", "sample no,batch\n1,x\n", /cannot be used: A table of batches needs an id column/],
    ["table", "id,batch,batch\nB1-1,x,y\n", /^batches-by-id\.csv cannot be used: 2 columns are headed "batch": keep one of them, or give them different names\.$/],
    ["table", PLAIN, /cannot be used: This is a spectra file, not a table of batches/],
  ]) {
    const said = await give(p, kind, given);
    check(`refused: ${kind} ${JSON.stringify(given.slice(0, 24))}`, [wanted.test(said) || said, await applicable(p), await fitted(p) === plain], [true, false, true]);
  }
  // What is shown is what is applied: typing takes the preview's button away until the new text is shown.
  await give(p, "pattern", "{batch}-*");
  await p.evaluate(() => {
    const input = document.getElementById("batch-given");
    input.value = "*{batch}";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    globalThis.whileTyping = document.getElementById("batch-apply").disabled;
  });
  check("while the text changes nothing can be applied", await p.evaluate(() => globalThis.whileTyping));
  await p.waitForFunction(() => /ambiguous|more than one way|batches in/.test(document.getElementById("batch-preview").textContent));

  // The same batches three ways: the numbers of the file with the column, bit for bit.
  const cases = [
    ["pattern", "{batch}-*", ["given", "Pattern {batch}-* in the sample ids"], { kind: "pattern", pattern: "{batch}-*" }, "batch"],
    ["runs", [...SIZES, 2, 5, 13].join(", "), ["given", "Runs of 2, 3, 5, 10, 20, … rows"], { kind: "runs", lengths: [...SIZES, 2, 5, 13] }, "batch"],
    ["table", TABLE, ["given", 'Table batches-by-id.csv (column "Batch")'], { kind: "table", column: "Batch", file: "batches-by-id.csv" }, "Batch"],
  ];
  const kept = {};
  for (const [kind, given, choice, source, name] of cases) {
    const said = await give(p, kind, given);
    if (kind === "table") check("table: its extra rows are counted", / 2 rows of the table belong to no sample here and are ignored\.$/.test(said) || said);
    await apply(p);
    check(`${kind}: applied, the numbers of the same batches in a column of the file`, [await fitted(p) === column, await chosen(p)], [true, choice]);
    const ran = await runCode(p);
    check(`... its code gives them by sample id and runs`, [/const batchOf = new Map\(\[\["B1-1",/.test(await text(p, "code")), /^Same results: 40 cross-validation and 20 test predictions/.test(ran) || ran], [true, true]);
    const saved = (kept[kind] = await save(p));
    check(`... the file names the source, holds every label and lists the feature; the recipe names it`, [saved.version, saved.requires, saved.batches.source, saved.batches.name, Object.keys(saved.batches.labels).length, saved.batches.readOptions, JSON.parse(await text(p, "recipe")).validation.batchSource], [4, ["batches"], source, name, 60, null, kind]);
    if (kind === "pattern") {
      const predictions = await exported(p, "predictions");
      check("... the exports name the batch of every row", [predictions.text.trim().split(/\r?\n/).slice(1).every((line) => line.endsWith(`,${line.split(/,|-/)[0].replace(/^"/, "")}`)), await visible(p, "export-batches"), /, batch, at full precision/.test(await text(p, "csv-hint"))], [true, true, true]);
    }
  }
  // Taken away: the file as it was.
  await choose(p, "batch-source", "read");
  check("No batches: the file as it was read, in its numbers, its texts and its saved file", [await fitted(p) === plain, await texts(), await visible(p, "batch-offer"), await visible(p, "batch-controls")], [true, plainTexts, true, false]);
  {
    const again = await save(p);
    for (const file of [again, plainSaved]) delete file.savedAt;
    check("... the saved file the same, byte for byte but for its time", JSON.stringify(again) === JSON.stringify(plainSaved));
  }

  // The settings that go with them.
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await choose(p, "cv-method", "venetian");
  await type(p, "cv-folds", 3);
  await choose(p, "batch-unit", "mean");
  await give(p, "runs", "4");
  await apply(p);
  check("other batches keep the whole design and the unit chosen", [(await numbers(p)).batch.key.split("|").slice(3, 5), new Set((await numbers(p)).batch.foldIds).size, (await numbers(p)).batch.unit, (await numbers(p)).batch.count, await chosen(p)], [["venetian", "3"], 3, "mean", 10, ["given", "Runs of 4 rows"]]);
  await tick(p, "batch-whole", false);
  check("by row: refused as with a column, the model on screen stays", [await visible(p, "batch-refusal"), /puts \d+ of 10 batches in both training and test/.test(await text(p, "batch-refusal-text")), (await numbers(p)).batch.whole], [true, true, true]);
  await giveReason(p, "one tank");
  check("... with a reason: used, and labelled", [(await numbers(p)).batch.reason, /batches split across folds/.test(await text(p, "tile-rmsecv-note"))], ["one tank", true]);
  await give(p, "runs", "5");
  await apply(p);
  check("other batches after that: kept whole, the reason was for the others", [(await numbers(p)).batch.whole, (await numbers(p)).batch.reason, (await numbers(p)).batch.count], [true, null, 8]);

  const single = await give(p, "runs", "1");
  await apply(p);
  check("every row its own batch: said, and the designs by row", [/Every sample is its own batch/.test(single), (await numbers(p)).batch.kind, /\|b:/.test((await numbers(p)).batch.key), await visible(p, "batch-unit")], [true, "single", false, false]);
  const one = await give(p, "runs", "40, 20");
  await apply(p);
  check("all calibration rows in one batch: said, fitted and labelled without a reason", [/All calibration rows in the model are of one batch/.test(one), (await numbers(p)).batch.kind, /one batch only: not an error for new batches/.test(await text(p, "tile-rmsecv-note")), await visible(p, "batch-refusal")], [true, "one", true, false]);
  const crossing = await give(p, "runs", "12");
  await apply(p);
  check("runs cross the calibration and test rows: said, and RMSEP labelled", [/1 of 2 test batches is also in calibration\.$/.test(crossing), /1 of 2 test batches is also in calibration: not an error for new batches/.test(await text(p, "tile-rmsep-note"))], [true, true]);

  // Exclusions and a split chosen in the page keep them.
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await p.click("#split-toggle");
  await p.waitForSelector("#split-preview");
  if (await p.isVisible("#split-replace")) await p.check("#split-replace");
  await p.fill("#split-test", "12");
  await p.dispatchEvent("#split-test", "change");
  await p.click("#split-preview");
  await p.waitForSelector("#split-apply:not([hidden])");
  if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
  await p.click("#split-apply");
  await p.waitForFunction(() => /Not applied|Chosen in this page/.test(document.getElementById("split-card").textContent), null, { timeout: 60000 });
  check("a split that puts given batches on both sides: refused", /Not applied: it puts \d of 8 batches in both calibration and test/.test(await text(p, "split-card")));
  await p.fill("#split-reason", "one tank");
  await p.click("#split-apply");
  await p.waitForFunction(() => globalThis.patworksPage.numbers()?.batch?.shared?.count > 0, null, { timeout: 60000 });
  await idle(p);
  check("... with a reason: the batches go along, in the code too", [await chosen(p), (await numbers(p)).batch.whole, /^Same results/.test(await runCode(p))], [["given", "Pattern {batch}-* in the sample ids"], true, true]);
  await give(p, "runs", "4");
  await apply(p);
  const inSplit = await numbers(p);
  check("... and others can be given there: runs of the whole file", [inSplit.batch.name, inSplit.batch.leaked, Object.values((await save(p)).batches.labels).filter((label) => label === "B15").length], ["batch", null, 4]);
  await p.click("#study-beer");
  await idle(p);
  check("beer afterwards: its design, without batches", await p.evaluate(() => [globalThis.patworksPage.state().cvMethod, globalThis.patworksPage.state().folds, document.getElementById("batch-controls").hidden, document.getElementById("batch-offer").hidden, "batch" in globalThis.patworksPage.numbers()]), ["contiguous", 7, true, true, false]);
  await context.close();

  // Saved analyses: opened with the file alone, in another browser; in the Monitoring view; not by the page before.
  const fresh = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  const q = await openPage({}, fresh);
  await openCsv(q, PLAIN, "plain.csv");
  await openSaved(q, plainSaved);
  const alone = await fitted(q);
  for (const [kind, , choice] of cases) {
    const said = await openSaved(q, kept[kind]);
    const words = choice[1].charAt(0).toLowerCase() + choice[1].slice(1);
    check(`${kind}: opened without its ${kind === "table" ? "table" : "definition"}, every prediction the same`, [/: all 60 saved predictions match/.test(said) || said, await fitted(q) === column, await chosen(q)], [true, true, ["given", `From the saved analysis (${words})`]]);
    const again = await save(q);
    check("... and saved again with the same batches", JSON.stringify(again.batches) === JSON.stringify(kept[kind].batches));
  }
  const bad = structuredClone(kept.pattern);
  Object.assign(bad.batches, { whole: false, reason: null });
  bad.settings.cvMethod = "venetian";
  await openSaved(q, plainSaved);
  check("a file refused for its split leaves the study without batches, and its design", [/gives no reason\. Nothing was changed\./.test(await openSaved(q, bad)), await fitted(q) === alone, await visible(q, "batch-offer")], [true, true, true]);
  await openSaved(q, kept.runs);
  check("... or with those it had", [/gives no reason/.test(await openSaved(q, bad)), await fitted(q) === column, (await chosen(q))[1]], [true, true, "From the saved analysis (runs of 2, 3, 5, 10, 20, … rows)"]);
  await choose(q, "batch-source", "read");
  check("... taken away: the design before that file", await fitted(q) === alone);
  await openSaved(q, kept.table);
  check("an analysis without batches takes them away too", [/all 60 saved predictions match/.test(await openSaved(q, plainSaved)), await fitted(q) === alone, await visible(q, "batch-controls")], [true, true, false]);
  await openSaved(q, bad);
  await choose(q, "cv-method", "venetian");
  await q.click("#study-beer");
  await idle(q);
  check("a refused file replaced no design either", await q.evaluate(() => globalThis.patworksPage.state().cvMethod), "venetian");
  const monitor = await openMonitor(fresh);
  for (const kind of ["pattern", "table", "runs"]) {
    const said = await calibrate(monitor, kept[kind], PLAIN, "plain.csv");
    check(`${kind}: Monitoring fits it on the saved folds`, [/one batch at a time, 5 folds, as saved; every row equal/.test(said), /Reproduces saved\.json/.test(said)], [true, true]);
  }
  await monitor.close();
  // An analysis without batches has every row equal, and may leave rows out: batches given after it.
  await openCsv(q, PLAIN, "plain.csv");
  await openSaved(q, plainSaved);
  await give(q, "pattern", "{batch}-*");
  await apply(q);
  check("batches given after an analysis without them: every batch equal", [(await numbers(q)).batch.unit, await q.inputValue("#batch-unit"), await fitted(q) === column], ["batch", "batch", true]);
  await choose(q, "batch-source", "read");
  const curated = structuredClone(plainSaved);
  curated.settings.excluded = ["B1-1", "B1-2", "B2-1"].map((id) => ({ id, reason: "one tank" }));
  await openSaved(q, curated);
  const enough = [await give(q, "runs", "5, 35, 20"), await applicable(q)];
  const few = [await give(q, "runs", "4, 36, 20"), await applicable(q)];
  check("rows left out do not count as rows to train on", [await q.evaluate(() => globalThis.patworksPage.state().excluded.length), /^3 batches in the 60 samples/.test(enough[0]) || enough[0], enough[1], ...few], [3, true, true, "Without batch B2, 1 row of the calibration would be left to train on, and a model needs at least 2.", false]);
  await fresh.close();
  const old = await openPage({}, null, before9.origin);
  await choose(old, "cv-method", "contiguous");
  await type(old, "cv-folds", 7);
  await openCsv(old, PLAIN, "plain.csv");
  {
    // What a file without batches saves here is what that page saved, but for the time and the build.
    const [ours, theirs] = [plainSaved, await save(old)].map(({ savedAt, app, ...rest }) => JSON.stringify(rest));
    check("a file without batches: the page before batches saves the same analysis", ours === theirs);
  }
  check("the page before batches refuses it", /needs a newer version of this page/.test(await openSaved(old, kept.pattern)));
  await old.context().close();
}
{
  // Beside the file's own column, which still counts.
  const p = await openPage();
  await openCsv(p, named(FILE), "own.csv");
  const own = await fitted(p);
  check("a file with a column has the same choices", await p.$$eval("#batch-source option", (list) => list.map((o) => o.text)), ['Column "batch"', "No batches", "Table of ids and batches…", "Pattern in the sample ids…", "Runs of rows…"]);
  const said = await give(p, "runs", "4");
  check("said before it is used", / They take the place of the column "batch", which still counts: a design that splits its batches needs a reason\.$/.test(said) || said);
  await apply(p);
  check("finer batches than the column's: whole, but the column's are divided: refused", [await visible(p, "batch-refusal"), /\d of 5 batches of the file's own column in both training and test/.test(await text(p, "batch-refusal-text")), await fitted(p) === own], [true, true, true]);
  await p.click("#batch-keep");
  await idle(p);
  check("... Keep batches whole: the column again", [await fitted(p) === own, await chosen(p)], [true, ["column", 'Column "batch"']]);
  await give(p, "runs", "4");
  await apply(p);
  await giveReason(p, "the column is the week, not the batch");
  check("... with a reason: used, the reason kept", [(await numbers(p)).batch.count, (await numbers(p)).batch.leaked.column, (await numbers(p)).batch.reason], [10, true, "the column is the week, not the batch"]);
  await choose(p, "batch-source", "none");
  check("No batches does not pass by the column, nor the batches given", [await visible(p, "batch-refusal"), (await numbers(p)).batch.whole], [true, true]);
  await choose(p, "batch-source", "column");
  check("... and the column can be chosen again", [await fitted(p) === own, await chosen(p)], [true, ["column", 'Column "batch"']]);
  await p.context().close();
}
{
  // Which column of the table: asked. Two choices at once, a table read while another file opens, and a fit too slow.
  const p = await openPage();
  await openCsv(p, PLAIN, "plain.csv");
  const plain = await fitted(p);
  const two = ["id,lot,run", ...NAMES.map((id, i) => `${id},L${i % 3},${id.split("-")[0]}`)].join("\n");
  await give(p, "table", two);
  await p.click("#ask-no");
  await p.waitForFunction(() => document.getElementById("batch-preview").textContent);
  check("a table with two batch columns: asked; cancelled", [await text(p, "batch-preview"), await applicable(p)], ["No column of batches was chosen.", false]);
  await give(p, "table", two);
  await p.selectOption("#ask-column", "run");
  await p.click("#ask-yes");
  await p.waitForFunction(() => document.getElementById("batch-preview").textContent);
  const said = await text(p, "batch-preview");
  await apply(p);
  check("... chosen: that column", [/^Column "run": 8 batches/.test(said), (await numbers(p)).batch.name, (await numbers(p)).batch.count], [true, "run", 5]);
  // The worker is too slow for the next ones: the batches on screen are back, and later the design by row.
  const before = await fitted(p);
  await give(p, "runs", "4");
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 }));
  await p.click("#batch-apply");
  await idle(p);
  await p.evaluate(() => globalThis.patworksPage.slowWorker());
  await p.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  check("too slow: the model and its batches stay", [/previous result stays on screen/.test(await text(p, "error")), await fitted(p) === before, await chosen(p)], [true, true, ["given", 'Table batches-by-id.csv (column "run")']]);
  await choose(p, "batch-source", "read");
  check("... taken away after that: the design by row", await fitted(p) === plain);
  await give(p, "pattern", "{batch}-*");
  await p.evaluate(() => {
    document.getElementById("batch-apply").click();
    const select = document.getElementById("batch-source");
    select.value = "read";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await idle(p);
  check("used and taken away at once: the last choice", [await fitted(p) === plain, await visible(p, "batch-controls")], [true, false]);
  // Batches that were never fitted replaced no design: the one chosen after them goes on to the next study.
  await give(p, "runs", "4");
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 }));
  await p.click("#batch-apply");
  await idle(p);
  await p.evaluate(() => globalThis.patworksPage.slowWorker());
  await p.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  check("too slow for a study without batches: it has none again", [await fitted(p) === plain, await visible(p, "batch-controls"), await visible(p, "batch-offer")], [true, false, true]);
  await choose(p, "cv-method", "contiguous");
  await give(p, "pattern", "{batch}-*");
  await p.click("#study-beer");
  await idle(p);
  check("... and the design chosen then is the next study's", await p.evaluate(() => globalThis.patworksPage.state().cvMethod), "contiguous");
  check("another study closes the panel", [await visible(p, "batch-controls"), await visible(p, "batch-panel"), await visible(p, "batch-offer")], [false, false, false]);
  await p.context().close();
}
{
  // A locked study: opened again without the batches it was locked with, it shows no other model's test result.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  const again = async () => {
    await p.close();
    p = await openPage({}, context);
    return openCsv(p, PLAIN, "plain.csv");
  };
  await openCsv(p, PLAIN, "plain.csv");
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await tick(p, "blind", true);
  const hidden = JSON.stringify(await numbers(p));
  await give(p, "runs", "4");
  check("blind: what the panel says has no test result, and other batches show none", [/RMSEP|error/i.test(await text(p, "batch-preview")), (await apply(p), await text(p, "tile-rmsep")), /"rmsep":\d/.test(hidden)], [false, "hidden", false]);
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await p.click("#reveal");
  await idle(p);
  const [lockedKey, seen] = [(await numbers(p)).batch.key, await text(p, "tile-rmsep")];
  const said = await again();
  const box = await text(p, "blind-status");
  check("locked with given batches, opened again without them: hidden, and why; nothing new in the log", [await text(p, "tile-rmsep"), /It opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why\./.test(said) || said, /This is not the model locked here on .*: that one had batches that were given in the page\./.test(box) || box, await exposures(p)], ["hidden", true, true, [`locked ${lockedKey}`]]);
  check("... and that only locking shows this one's results", /Its test results were not seen here; lock it to see them\./.test(box) || box);
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  check("... the same batches again: the very model that was locked, with its test result, nothing to lock and nothing new in the log", [(await numbers(p)).batch.key, await text(p, "tile-rmsep"), await visible(p, "reveal"), /This is not the model/.test(await text(p, "blind-status")), await exposures(p)], [lockedKey, seen, false, false, [`locked ${lockedKey}`]]);
  await give(p, "runs", "4");
  await apply(p);
  const others = await text(p, "blind-status");
  check("... other batches: not a model whose results were seen", [await text(p, "tile-rmsep"), await visible(p, "reveal"), /This is not the model locked here on .*Its test results were not seen here; lock it to see them\./.test(others) || others, await exposures(p)], ["hidden", true, true, [`locked ${lockedKey}`]]);
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  check("... the same batches again: the same model and test result", [(await numbers(p)).batch.key, await text(p, "tile-rmsep")], [lockedKey, seen]);
  // By row for a reason: a key without a digest, and still not the model the file opens with.
  await tick(p, "batch-whole", false);
  await giveReason(p, "one tank");
  await again();
  check("... also when the last design was by row", await text(p, "tile-rmsep"), "hidden");
  await context.close();
}
{
  // Batches given once and taken away, then a design by row locked: that model had none.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, PLAIN, "plain.csv");
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await choose(p, "batch-source", "read");
  await choose(p, "cv-method", "contiguous");
  await lock(p);
  const model = async () => (({ lv, rmsecv, rmsep, batch }) => [lv, rmsecv, rmsep, batch ?? null])(await numbers(p));
  const [locked, log] = [await model(), await exposures(p)];
  await p.close();
  p = await openPage({}, context);
  const said = await openCsv(p, PLAIN, "plain.csv");
  check("locked without batches after some were given: it opens with that model and its result, and is not said to have had them", [await model(), locked[2] > 0, /\d/.test(await text(p, "tile-rmsep")), await p.inputValue("#cv-method"), /It opened with the model locked here on .*, contiguous blocks \(5 folds\)\. Its test results were seen then; opening it showed nothing new\./.test(said) || said, /given in the page/.test(said), await exposures(p)], [locked, true, true, "contiguous", true, false, log]);
  await context.close();
}
{
  // Locked by row with batches given in place of the file's column: the file opens with a model, of its own batches.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, named(FILE), "own.csv");
  await give(p, "runs", "4");
  await apply(p);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "contiguous");
  await giveReason(p, "the week");
  await lock(p);
  const [log, seen] = [await exposures(p), await text(p, "tile-rmsep")];
  for (const time of ["opened again", "and again"]) {
    await p.close();
    p = await openPage({}, context);
    const said = await openCsv(p, named(FILE), "own.csv");
    const n = await numbers(p);
    check(`locked by row with batches given beside the column, ${time}: the column's kept whole, said, the test set hidden, no new entry`, [n?.batch.whole, n?.batch.leaked, n?.batch.unit, await visible(p, "batch-refusal"), await text(p, "tile-rmsep"), / keeps batches whole: one batch at a time\. It opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why\./.test(said) || said, GIVEN.test(await text(p, "blind-status")) || (await text(p, "blind-status")), await exposures(p)], [true, null, "batch", false, "hidden", true, true, log]);
    // (It was locked with the lowest RMSECV; so is this one chosen.)
    check("... and the controls are that model's", [await p.inputValue("#cv-method"), await p.isChecked("#batch-whole"), await p.inputValue("#lv"), await text(p, "tile-lv"), await chosen(p)], ["loo", true, "auto", String(n?.lv), ["column", 'Column "batch"']]);
  }
  // The same batches and design again: its reason was kept for them, and it is the model that was locked.
  await give(p, "runs", "4");
  await apply(p);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "contiguous");
  await giveReason(p, "the week");
  check("... the same batches and design again: that model, with the result it was locked for, nothing new in the log", [`locked ${(await numbers(p)).batch.key}`, await text(p, "tile-rmsep"), await visible(p, "reveal"), await exposures(p)], [log[0], seen, false, log]);
  // Blind again: the study opens as one that is not locked, with the design of its last model, or whole batches in place of one for given batches.
  await p.click("#reblind");
  await p.close();
  p = await openPage({}, context);
  const blind = await openCsv(p, named(FILE), "own.csv");
  check("... Blind again, and opened again: the column's kept whole, said, the test set hidden", [(await numbers(p)).batch.whole, await p.inputValue("#lv"), await text(p, "tile-rmsep"), / keeps batches whole: one batch at a time\. The last model shown here was cross-validated by row, with batches that were given in the page and are not in the file\./.test(blind) || blind, await exposures(p)], [true, "10", "hidden", true, log]);
  await context.close();
}
for (const [what, batch, runs, kind] of [
  ["a batch per row", (i, role) => `${role[0]}${i}`, "4", "single"],
  ["one batch", () => "B1", "4", "one"],
  ["batches that the design leaves whole", (i, role) => `${role[0]}${Math.floor(i / (role === "test" ? 10 : 8))}`, "5", "batches"], // (test batches of one size: RMSEP is the same in every unit)
]) {
  // A file's own column that a design by row does not divide needs no reason, whatever batches that design was used with here.
  const file = named(csv({ batch }));
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, file, "own.csv");
  await give(p, "runs", runs);
  await apply(p);
  await tick(p, "batch-whole", false);
  await choose(p, "cv-method", "contiguous");
  if (await visible(p, "batch-refusal")) await giveReason(p, "the week");
  await lock(p);
  const [log, { batch: locked, lv }, rmsep] = [await exposures(p), await numbers(p), await text(p, "tile-rmsep")];
  await p.close();
  p = await openPage({}, context);
  const said = await openCsv(p, file, "own.csv");
  const n = await numbers(p);
  check(`the file's column has ${what}: locked by row with given batches, it opens with the locked model and its result`, [log, /^0\.\d{3}$/.test(rmsep), n?.batch.kind, n?.batch.key, n?.lv, n?.batch.reason, await text(p, "tile-rmsep"), await p.inputValue("#cv-method"), await visible(p, "batch-refusal"), /last model shown here/.test(said), await exposures(p)], [[`locked ${locked.key}`], true, kind, locked.key, lv, null, rmsep, "contiguous", false, false, log]);
  await context.close();
}
{
  // Every row its own batch, given in place of a column that the design divides: the reason typed is for the column.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, named(FILE), "own.csv");
  await give(p, "runs", "1");
  await apply(p);
  await choose(p, "cv-method", "contiguous");
  const asked = await visible(p, "batch-refusal");
  await giveReason(p, "the week");
  await lock(p);
  const log = await exposures(p);
  for (const time of ["opened again", "and again"]) {
    await p.close();
    p = await openPage({}, context);
    const said = await openCsv(p, named(FILE), "own.csv");
    const n = await numbers(p);
    check(`locked with a batch per row given beside the column, ${time}: a model of the column's whole batches, said, the test set hidden`, [asked, n?.batch.whole, n?.batch.leaked, await visible(p, "batch-refusal"), await text(p, "tile-rmsep"), /It opened with a model whose test results were not seen here, so they were hidden: the blind mode box says why\./.test(said) || said, GIVEN.test(await text(p, "blind-status")) || (await text(p, "blind-status")), await exposures(p)], [true, true, null, false, "hidden", true, true, log]);
  }
  await context.close();
}
{
  // Offline after the first visit; and the panel's module refused.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  let p = await openPage({}, context);
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.waitForFunction(async () => (await caches.keys()).length > 0, null, { timeout: 30000 });
  await p.reload();
  await idle(p);
  await context.setOffline(true);
  await p.reload();
  await p.waitForFunction(() => globalThis.patworksPage?.engine().worker, null, { timeout: 60000 });
  await idle(p);
  await openCsv(p, PLAIN, "plain.csv");
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  check("offline: batches from the ids", (await numbers(p)).batch.count, 5);
  await context.close();
  const without = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  await without.route("**/batch-card.js", (route) => route.abort());
  const logged = errors.length;
  p = await openPage({}, without);
  await openCsv(p, PLAIN, "plain.csv");
  await p.click("#batch-offer");
  await p.selectOption("#batch-source", "pattern");
  await p.waitForFunction(() => /Batches cannot be given now/.test(document.getElementById("file-status").textContent));
  check("the panel cannot be loaded: said, and the button is back", [await visible(p, "batch-offer"), await visible(p, "batch-controls")], [true, false]);
  errors.splice(logged, errors.length, ...errors.slice(logged).filter((text) => !/ERR_FAILED|Failed to load resource/.test(text)));
  await without.close();
}
{
  // PLS-DA on a file of labels alone: whole batches, scored by row.
  const p = await openPage();
  const classes = named(csv({ class: (i, role) => (beer[role].y[i] < 12 ? "low" : "high") }, { response: false }));
  await openCsv(p, classes, "classes.csv");
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  check("PLS-DA: given batches kept whole; no unit to choose", [await p.isChecked("#batch-whole"), /one batch at a time \(5\)/.test(await text(p, "ctile-cv-ba-note")), await visible(p, "batch-unit"), /^Same results/.test(await runCode(p))], [true, true, false, true]);
  await p.context().close();
}
{
  // Model checks follow the batches given.
  const p = await openPage();
  await openCsv(p, PLAIN, "plain.csv");
  await p.evaluate(() => (document.getElementById("checks-panel").open = true));
  const compared = async () => {
    await p.click("#grid-run");
    await p.waitForFunction(() => globalThis.patworksModelChecks.running() === null && globalThis.patworksModelChecks.results().grid?.stale === false, null, { timeout: 90000 });
    const mine = (await p.evaluate(() => globalThis.patworksModelChecks.board())).find((row) => row.token === "snv" && row.model === "pls");
    const n = await numbers(p);
    return close2(mine.rmsecv, n.units?.[n.batch.unit].rmsecv ?? n.rmsecv) && mine.components === n.lv;
  };
  const stale = () => p.evaluate(() => globalThis.patworksModelChecks.results().grid.stale);
  const seen = [await compared()];
  for (const [kind, given] of [["pattern", "{batch}-*"], ["runs", "4"], ["runs", "6, 2, 4, 4, 4, 4, 4, 4, 4, 4, 20"]]) {
    await give(p, kind, given);
    await apply(p);
    seen.push(await stale(), await compared());
  }
  await choose(p, "batch-source", "read");
  seen.push(await stale());
  check("Compare: stale with every other batches, also of one design and count, and then in agreement with the tiles", seen, [true, true, true, true, true, true, true, true]);
  await give(p, "runs", "1, 39, 20");
  check("one batch of 1 row beside 39: refused before it is used", await applicable(p), false);
  await p.context().close();
}
{
  // Instrument files: the ids are titles; stacked by file name, so runs of rows mean nothing and are not offered.
  const p = await openPage();
  const rows = beer.calibration.X.slice(0, 24).map((x, i) => ({ title: `B${1 + Math.floor(i / 6)}-${(i % 6) + 1}`, values: x.filter((_, k) => k % 40 === 0), y: beer.calibration.y[i] }));
  const files = rows.map(({ title, values }) => ({ name: `${title}.jdx`, mimeType: "chemical/x-jcamp-dx", buffer: Buffer.from(jcampFile({ title, first: 400, last: 400 + 80 * (values.length - 1), values })) }));
  files.push({ name: "references.csv", mimeType: "text/csv", buffer: Buffer.from(["id,extract (% Plato)", ...rows.map(({ title, y }) => `${title},${y}`)].join("\n")) });
  await p.setInputFiles("#spectra-open", files);
  await p.waitForFunction(() => /^Opened|not opened/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(p);
  await p.click("#batch-offer");
  check("instrument files: a table or a pattern, no runs of rows", await p.$$eval("#batch-source option", (list) => list.map((o) => o.value)), ["read", "table", "pattern"]);
  await give(p, "table", ["name,tank", ...rows.map(({ title }) => `${title},T${title[1]}`)].join("\n"));
  await apply(p);
  const ran = await runCode(p);
  check("... used, and in the code that reads those files", [(await numbers(p)).batch.count, (await numbers(p)).batch.name, /^Same results/.test(ran) || ran], [4, "tank", true]);
  const saved = await save(p);
  await choose(p, "batch-source", "read");
  check("... and in a saved analysis", [/: all 24 saved predictions match/.test(await openSaved(p, saved)) || (await text(p, "file-status")), (await numbers(p)).batch.count], [true, 4]);
  await p.context().close();
}

// ---------------------------------------------------------------- the batches given, and what waits for a lock
section("Batches given while a log is held up, a fit runs or another study opens");
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  const p = await openPage({}, context);
  const keeper = await context.newPage();
  await keeper.goto(`${origin}/sw.js`);
  /** Hold the lock `name` as another tab would, do `act`, and let go: the page is then idle. */
  const heldUp = async (name, act) => {
    await keeper.evaluate((lock) => new Promise((held) => void navigator.locks.request(`patworks-online:${lock}`, () => (held(), new Promise((release) => (globalThis.release = release))))), name);
    await act();
    await keeper.evaluate(() => globalThis.release());
    await idle(p);
  };
  const waits = (count = 1) => keeper.waitForFunction((n) => navigator.locks.query().then(({ pending }) => pending.length >= n), count);
  const split = () => p.evaluate(() => globalThis.patworksPage.split().split);
  const records = () => p.evaluate(() => Object.keys(localStorage).filter((key) => /~split-.*:logs:v4$/.test(key)).length);
  await openCsv(p, PLAIN, "plain.csv");
  const file = await p.evaluate(() => globalThis.patworksPage.split().key);
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await p.click("#split-toggle");
  await p.waitForSelector("#split-preview");
  const propose = async () => {
    if (await p.isVisible("#split-replace")) await p.check("#split-replace");
    await p.fill("#split-test", "12");
    await p.dispatchEvent("#split-test", "change");
    await p.click("#split-preview");
    await p.waitForSelector("#split-apply:not([hidden])");
    if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
    await p.fill("#split-reason", "one tank");
  };
  const status = () => text(p, "split-status");
  const AGAIN = /^Not applied: the batches of this study were set again before it could be stored; try again\. Nothing changed\.$/;

  // A split was checked against the batches in use; others while it waits: it is not applied, and nothing of it is stored.
  await propose();
  await heldUp(`${file}:split`, async () => {
    await p.click("#split-apply");
    await waits();
    await give(p, "runs", "4");
    await p.click("#batch-apply");
    const said = await text(p, "batch-panel-status");
    check("a split waits for its turn: batches given meanwhile are not used, and why", [said, (await numbers(p)).batch.count], ["Not used yet: the page is changing the calibration and test rows; try again in a moment.", 5]);
    await p.click("#batch-cancel");
    await p.selectOption("#batch-source", "read");
    await p.waitForFunction(() => !globalThis.patworksPage.numbers().batch);
  });
  check("... taken away meanwhile: the split is not applied, and nothing is stored", [AGAIN.test(await status()) || (await status()), await split(), await records(), (await numbers(p)).batch ?? null], [true, null, 0, null]);

  // The same when a fit with other batches is too slow, and those of the model on screen come back.
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  const before = await fitted(p);
  await propose();
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 4000, watchdog: 1500 }));
  await heldUp(`${file}:split`, async () => {
    await give(p, "runs", "4");
    await p.click("#batch-apply");
    await p.click("#split-apply");
    await waits();
    await p.waitForFunction(() => /previous result stays on screen/.test(document.getElementById("error").textContent), null, { timeout: 60000 });
    await p.evaluate(() => globalThis.patworksPage.slowWorker());
    await p.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  });
  check("a fit with other batches is too slow while a split waits: the model and its batches are back, the split is not applied", [await fitted(p) === before, await chosen(p), AGAIN.test(await status()) || (await status()), await split(), await records()], [true, ["given", "Pattern {batch}-* in the sample ids"], true, null, 0]);

  // Nothing changes meanwhile: the split is applied, with the batches given.
  await propose();
  await heldUp(`${file}:split`, async () => {
    await p.click("#split-apply");
    await waits();
  });
  check("... and applied when the batches stay: with those batches, whole", [(await split())?.testIds.length, (await numbers(p)).batch.whole, await chosen(p), await records()], [12, true, ["given", "Pattern {batch}-* in the sample ids"], 1]);
  await heldUp(`${file}:split`, async () => {
    if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
    await p.click("#split-restore");
    await waits();
    await p.selectOption("#batch-source", "read");
    await p.waitForFunction(() => !globalThis.patworksPage.numbers().batch);
  });
  check("the file's roles restored, the batches taken away meanwhile: not restored, and the split stays", [/^Not restored: the batches of this study were set again/.test(await status()) || (await status()), (await split())?.testIds.length], [true, 12]);
  if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
  await p.click("#split-restore");
  await p.waitForFunction(() => !globalThis.patworksPage.split().split, null, { timeout: 60000 });
  await idle(p);

  // An exclusion waits for the study's log while batches are given: one decision, in both logs, and in the model with those batches.
  await lock(p);
  const [count] = [(await exposures(p)).length];
  await p.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  const id = NAMES[12];
  await heldUp(file, async () => {
    await p.selectOption("#exclude-id", id);
    await p.click("#exclude-id-button");
    await waits();
    await give(p, "runs", "4");
    await p.click("#batch-apply");
    await p.waitForFunction(() => globalThis.patworksPage.numbers().batch?.count === 10);
  });
  await p.waitForFunction(() => globalThis.patworksPage.numbers().excludedIds.length === 1);
  await idle(p);
  const log = (await exposures(p)).slice(count);
  check("an exclusion waits for the log while batches are given: logged once, and the model on screen has both", [(await numbers(p)).excludedIds, (await numbers(p)).batch.count, log.filter((entry) => entry.includes(`excluded:${id}`)).length, log.filter((entry) => /^sample excluded after test results were seen/.test(entry)).length], [[id], 10, 1, 1]);
  // A fit that was too slow after another change: what the batches had replaced comes back with the study without batches.
  await choose(p, "batch-source", "read");
  await choose(p, "cv-method", "venetian");
  await give(p, "pattern", "{batch}-*");
  await p.evaluate(() => {
    globalThis.patworksPage.slowWorker({ delay: 1500, watchdog: 200 });
    document.getElementById("batch-apply").click();
    const unit = document.getElementById("batch-unit"); // (a second change, asked for while the first is fitted)
    unit.value = "row";
    unit.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await idle(p);
  await p.evaluate(() => globalThis.patworksPage.slowWorker());
  await p.waitForFunction(() => globalThis.patworksPage.engine().worker, null, { timeout: 60000 });
  check("two changes, both too slow: no batches again", [await visible(p, "batch-controls"), (await numbers(p)).batch ?? null], [false, null]);
  await choose(p, "cv-method", "contiguous");
  await p.click("#study-beer");
  await idle(p);
  check("... they replaced no design: the one chosen after them goes on to the next study", await p.evaluate(() => globalThis.patworksPage.state().cvMethod), "contiguous");
  await openCsv(p, PLAIN, "plain.csv");
  // Another study is opened while the batches just given are fitted: it has its own, and keeps the keyboard; the design chosen before them goes on.
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ delay: 2500 }));
  await give(p, "pattern", "{batch}-*");
  await p.click("#batch-apply");
  await p.waitForFunction(() => document.activeElement.id === "batch-source", null, { timeout: 5000 }).catch(() => {});
  await p.focus("#spectra-open"); // (the file is chosen with it)
  await openCsv(p, FILE, "own.csv");
  check("another study opened while given batches are fitted: its own batches and design, the keyboard not taken", [await chosen(p), (await numbers(p)).batch.count, await p.inputValue("#cv-method"), await visible(p, "batch-panel"), await p.evaluate(() => document.activeElement?.id === "batch-source")], [["column", 'Column "batch"'], 5, "loo", false, false]);
  await p.evaluate(() => globalThis.patworksPage.slowWorker());
  await p.click("#study-beer");
  await p.waitForFunction(() => globalThis.patworksPage.split().key === "beer" && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await idle(p);
  check("... and beer after it: no batches, with the design chosen before them", [(await numbers(p)).batch ?? null, await visible(p, "batch-controls"), await visible(p, "batch-card"), await p.evaluate(() => globalThis.patworksPage.state().cvMethod)], [null, false, false, "contiguous"]);
  await context.close();
}
{
  // The person has gone on to something else when the result with the batches given comes: the page stays where it is, and so does the keyboard.
  const p = await openPage({ viewport: { width: 768, height: 1024 } });
  await p.addStyleTag({ content: "* { overflow-anchor: none !important; }" }); // (as in Safari)
  await openCsv(p, PLAIN, "plain.csv");
  await p.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  const focus = () => p.evaluate(() => document.activeElement.id);
  const place = () => p.evaluate(() => [scrollY, document.getElementById("exclude-id-button").getBoundingClientRect().y]);
  const id = NAMES[12];
  await p.selectOption("#exclude-id", id);
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  const result = async () => {
    const waited = await p.evaluate(() => Boolean(document.body.dataset.busy));
    await p.evaluate(() => globalThis.patworksPage.slowWorker());
    await idle(p);
    return waited;
  };
  await give(p, "runs", "4");
  await p.click("#batch-apply");
  await p.waitForFunction(() => document.activeElement.id === "batch-source", null, { timeout: 5000 }).catch(() => {});
  check("batches given: the keyboard is on Batches at once, before the result", [await focus(), await p.evaluate(() => Boolean(document.body.dataset.busy))], ["batch-source", true]);
  await onScreen(p, "#exclude-id-button");
  await p.evaluate(() => (document.activeElement.blur(), document.getElementById("exclude-id-button").scrollIntoView({ block: "center" })));
  const at = await place();
  let waited;
  let then;
  const pressed = await pressWhile(p, "#exclude-id-button", async () => {
    waited = await p.evaluate(() => Boolean(document.body.dataset.busy));
    await p.evaluate(() => globalThis.patworksPage.slowWorker());
    await answered(p, 0);
    await p.waitForTimeout(250);
    then = await place();
  });
  await p.waitForFunction(() => globalThis.patworksPage.state().excluded.length, null, { timeout: 5000 }).catch(() => {});
  await idle(p);
  check("... scrolled to Exclude sample and pressing it when the result comes: nothing moves or is drawn until the click, and the sample is excluded", [waited, then, pressed, (await numbers(p)).excludedIds], [true, at, [true, 0, 1], [id]]);
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await give(p, "runs", "5");
  await p.click("#batch-apply");
  await p.click("#window-from", { clickCount: 3 });
  await p.keyboard.type("11");
  const typing = await result();
  await p.keyboard.type("50");
  await p.keyboard.press("Enter");
  await idle(p);
  check("... a number typed while the result comes: the whole number is taken", [typing, await p.inputValue("#window-from"), await p.evaluate(() => globalThis.patworksPage.state().from), (await numbers(p)).batch.count], [true, "1150", 1150, 8]);

  // Taken away again: nothing under Batches speaks of them, nor keeps their room, in this study and in the next.
  const line = () => p.evaluate(() => {
    const element = document.getElementById("batch-line");
    return [element.getClientRects().length > 0, element.textContent, Math.round(element.parentElement.getBoundingClientRect().height)];
  });
  check("(the line about the batches)", (await line())[1].includes("These batches come from runs of 5 rows"));
  await p.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
  await p.focus("#batch-source");
  await p.selectOption("#batch-source", "read");
  const taken = [await p.evaluate(() => Boolean(document.body.dataset.busy)), await focus(), await visible(p, "batch-source"), await visible(p, "batch-offer")];
  await p.keyboard.press("Enter"); // (on the button that has the keyboard now)
  const reached = [await focus(), await visible(p, "batch-source")];
  const during = await line();
  await result();
  check("the batches given are taken away, the list with them: the keyboard is on Set batches… at once, which it presses", [taken, reached], [[true, "batch-offer", false, true], ["batch-source", true]]);
  check("the batches given are taken away, and Set batches… pressed: no line about them, before and after the result, and no room for one", [during, await line(), (await numbers(p)).batch ?? null], [[true, "", 0], [true, "", 0], null]);
  await p.selectOption("#batch-source", "pattern");
  await p.waitForSelector("#batch-given");
  check("... nor with the pattern being set", await line(), [true, "", 0]);
  await openCsv(p, FILE, "own.csv");
  check("(a study with its own batches has the line)", (await line())[1].includes("in 5 batches"));
  await openCsv(p, PLAIN, "plain.csv");
  await p.click("#batch-offer");
  check("... and after it the file without batches: no line, and no room", await line(), [true, "", 0]);
  await p.context().close();
}
{
  // More batches given than before, in the same study: beyond 60 the table comes first, open.
  const p = await openPage({ viewport: { width: 768, height: 1024 } });
  await openCsv(p, many(60).split("\n").map((line) => line.split(",").filter((_, k) => k !== 1).join(",")).join("\n"), "given.csv");
  const table = () => p.evaluate(() => {
    const panel = document.getElementById("batch-table-panel");
    return [panel.open, panel.getBoundingClientRect().top < document.getElementById("batch-map").getBoundingClientRect().top, document.querySelectorAll("#table-batches tbody tr").length];
  });
  const seen = [];
  for (const every of ["4", "60", "1, 1, ".repeat(35) + "50"]) {
    await give(p, "runs", every);
    await apply(p);
    await p.waitForSelector("#chart-batches");
    seen.push([(await batchesOf(p)).entries.length, ...(await table())]);
  }
  check("batches given, 30, then 2, then 71: the table comes first and is open with the 71", seen, [[30, false, false, 0], [2, false, false, 0], [71, true, true, 71]]);
  await p.click("#batch-table-panel summary");
  await choose(p, "lv", "2");
  check("... closed by hand, it stays closed at the next result", (await table())[0], false);
  await p.context().close();
}
{
  // The file's own test set was made blind in a tab opened before its split, which therefore waits. Lock brings the split
  // back once that is stored: with the batches given by then, not with those from before the wait.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  const early = await openPage({}, context);
  await openCsv(early, PLAIN, "plain.csv");
  const file = await early.evaluate(() => globalThis.patworksPage.split().key);
  let p = await openPage({}, context);
  await openCsv(p, PLAIN, "plain.csv");
  await p.click("#split-toggle");
  await p.waitForSelector("#split-preview");
  await p.check("#split-replace");
  await p.fill("#split-test", "12");
  await p.dispatchEvent("#split-test", "change");
  await p.click("#split-preview");
  await p.waitForSelector("#split-apply:not([hidden])");
  if (await p.isVisible("#split-confirm")) await p.check("#split-confirm");
  await p.click("#split-apply");
  await p.waitForFunction(() => globalThis.patworksPage.split().split, null, { timeout: 60000 });
  await idle(p);
  await p.close();
  await tick(early, "blind", true);
  p = await openPage({}, context);
  await openCsv(p, PLAIN, "plain.csv");
  const waiting = [await p.evaluate(() => globalThis.patworksPage.split().split), await text(p, "tile-rmsep")];
  await give(p, "pattern", "{batch}-*");
  await apply(p);
  await early.evaluate((lock) => new Promise((held) => void navigator.locks.request(`patworks-online:${lock}`, () => (held(), new Promise((release) => (globalThis.release = release))))), file);
  await p.click("#reveal");
  await early.waitForFunction(() => navigator.locks.query().then(({ pending }) => pending.length > 0));
  await p.selectOption("#batch-source", "read");
  await p.waitForFunction(() => !globalThis.patworksPage.numbers().batch);
  await early.evaluate(() => globalThis.release());
  await p.waitForFunction(() => globalThis.patworksPage.split().split && globalThis.patworksPage.numbers(), null, { timeout: 60000 });
  await idle(p);
  check("a split that waited comes back after Lock: without the batches taken away meanwhile", [waiting, (await p.evaluate(() => globalThis.patworksPage.split().split.testIds.length)), (await numbers(p)).batch ?? null, await visible(p, "batch-controls")], [[null, "hidden"], 12, null, false]);
  await context.close();
}
{
  // One batch per row, given to a file without batches: the designs stay by row, and the page opens the file without them.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  let p = await openPage({}, context);
  await openCsv(p, PLAIN, "plain.csv");
  await give(p, "runs", "1");
  await apply(p);
  await choose(p, "cv-method", "contiguous");
  await lock(p);
  const [kind, seen, log] = [(await numbers(p)).batch.kind, await text(p, "tile-rmsep"), await exposures(p)];
  await p.close();
  p = await openPage({}, context);
  const said = await openCsv(p, PLAIN, "plain.csv");
  check("locked with a batch per row given, opened again without them: the same model (its numbers are the same), its result, nothing new in the log", [kind, /\d/.test(seen), (await numbers(p)).batch ?? null, await text(p, "tile-rmsep"), await p.inputValue("#cv-method"), /It opened with the model locked here on .*, contiguous blocks \(5 folds\)\. Its test results were seen then; opening it showed nothing new\./.test(said) || said, await exposures(p)], ["single", true, null, seen, "contiguous", true, log]);
  await choose(p, "cv-method", "venetian");
  const other = await exposures(p);
  await choose(p, "cv-method", "contiguous");
  check("... another design is shown and logged, as after any lock; that model again: the result it was locked for", [other.length, other.at(-1).startsWith("seen after locking snv|400|2250|venetian|5||"), await text(p, "tile-rmsep")], [2, true, seen]);
  await p.close();
  // Opened with the very model that was locked (the same numbers, with or without a batch per row): its result, as for any file.
  p = await openPage({}, context);
  await choose(p, "cv-method", "contiguous");
  await openCsv(p, PLAIN, "plain.csv");
  check("... opened with the very model that was locked: its result", await text(p, "tile-rmsep"), seen);
  await context.close();
}
{
  // The map: below the buttons that exclude, and no error of the window when it is resized.
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: "block" });
  await context.addInitScript(() => addEventListener("error", (event) => (globalThis.windowErrors ??= []).push(event.message)));
  const p = await openPage({}, context);
  await openCsv(p, PLAIN, "plain.csv");
  await give(p, "runs", "2");
  await apply(p);
  await p.waitForSelector("#batch-map svg");
  const drawn = [];
  for (const [width, height] of [[800, 700], [500, 400], [1180, 820], [700, 300], [1024, 768]]) {
    await p.setViewportSize({ width, height });
    await p.waitForTimeout(150);
    drawn.push(await p.evaluate(() => {
      const box = document.getElementById("batch-map");
      return document.getElementById("batch-map-more").hidden === !(box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1);
    }));
  }
  check("the window resized: the map says whether a part of it is out of view, and no error event", [drawn, await p.evaluate(() => globalThis.windowErrors ?? [])], [[true, true, true, true, true], []]);
  check("every button that excludes is above the map", await p.evaluate(() => ["exclude-sample", "exclude-id-button", "exclude-range-button", "diagnostics-exclude"].filter((id) => !(document.getElementById(id).compareDocumentPosition(document.getElementById("batch-card")) & Node.DOCUMENT_POSITION_FOLLOWING))), []);
  await context.close();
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
  {
    await p.waitForSelector("#chart-batches");
    const [list, predictions] = [records(await exported(p, "batches")), records(await exported(p, "predictions"))];
    const right = (batch, role) => String(predictions.filter((row) => row.batch === batch && row.role === role && row.correct === "1").length);
    check("the batches: rows whose class is right, as the predictions file counts them; no error", [list.map((row) => row.correct), "rmse" in list[0], await visible(p, "batch-card")], [list.map((row) => right(row.batch, row.set)), false, true]);
    await tick(p, "blind", true);
    const blind = records(await exported(p, "batches"));
    check("... blind: none for the test batch", [blind.find((row) => row.set === "test").correct, blind[0].correct], ["", list[0].correct]);
    await tick(p, "blind", false);
  }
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
  await p.waitForSelector("#chart-batches");
  await p.click("#batch-table-panel summary");
  await p.waitForSelector("#table-batches button");
  const found = await p.evaluate(() => ({
    small: ["#cv-method", "#cv-folds", "#batch-source", 'label[for="batch-whole"]', "#batch-unit", "#batch-reason", "#batch-anyway", "#batch-keep", "#batch-table-panel summary", "#batch-download", "#table-batches button"].filter((id) => !(document.querySelector(id).getBoundingClientRect().height >= 44)),
    sideways: document.documentElement.scrollWidth > innerWidth,
  }));
  check(`${width} px: every control 44 px high, nothing sideways`, found, { small: [], sideways: false });
  // Batches given in the page: the button, the choice of a source and every panel.
  await openCsv(p, PLAIN, "plain.csv");
  const small = async (...ids) => p.evaluate((ids) => [...ids.filter((id) => !(document.querySelector(id).getBoundingClientRect().height >= 44)), ...(document.documentElement.scrollWidth > innerWidth ? ["sideways"] : []), ...[...document.querySelectorAll("#batch-panel input:not([type=file]), #batch-panel button")].filter((e) => !(e.getAttribute("aria-label") || e.textContent)).map((e) => e.id)], ids);
  const panels = [...(await small("#batch-offer"))];
  for (const [kind, given] of [["table", "id,batch\nx,y\n"], ["pattern", "T{batch}-*"], ["runs", "12"]]) {
    await give(p, kind, given);
    panels.push(...(await small("#batch-source", kind === "table" ? 'label[for="batch-table-open"]' : "#batch-given", "#batch-apply", "#batch-cancel")));
  }
  check(`${width} px: the panels of the three sources: 44 px, named, nothing sideways`, panels, []);
  await openCsv(p, csv({ batch: (i, role) => (role === "test" ? "N" : i < 2 ? "Tank 01 of the plant" : `Tank${" ".repeat(2 + (i % 2))}01 of the plant`) }), "spaces.csv");
  await tick(p, "batch-whole", false);
  await giveReason(p, "one tank");
  await p.click("#batch-table-panel summary"); // closed again with another study
  await p.waitForSelector("#table-batches button");
  const seen = await p.evaluate(() => {
    const scroll = document.querySelector(".batch-table");
    const width = (node) => Math.round(node.getBoundingClientRect().width);
    return {
      names: new Set([...document.querySelectorAll("#table-batches button")].slice(0, 3).map(width)).size,
      map: new Set([...document.querySelectorAll("#chart-batches text")].filter((node) => node.textContent.startsWith("Tank")).map(width)).size,
      labels: [...document.querySelectorAll("#chart-batches text")].filter((node) => node.textContent.startsWith("Tank")).length,
      said: Boolean(document.getElementById("batch-table-wide")?.getClientRects().length) === scroll.scrollWidth > scroll.clientWidth + 1,
      fallback: ["held", "test"].map((kind) => new RegExp(`^url\\("?#map-${kind}"?\\) rgb`).test(getComputedStyle(document.querySelector(`path.map-${kind}`)).fill)),
    };
  });
  check(`${width} px: names that differ in their spaces look different; columns out of view are said; the map's patterns have a colour behind them`, [seen.names, seen.map === seen.labels && seen.labels > 1, seen.said, seen.fallback], [3, true, true, [true, true]]);
  await p.context().close();
}

check("no page logged an error", errors, []);
await browser.close();
close();
before9.close();
console.log(failures ? `\n${failures} check(s) failed.` : "\nBatch page checks passed.");
process.exitCode = failures ? 1 : 0;

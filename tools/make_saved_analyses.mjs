#!/usr/bin/env node
// Write the frozen saved analyses, tools/fixtures/saved/: each is made in a
// browser by the page of a named commit (served from git), with its own
// controls and its own Save analysis button, and stored exactly as that
// page wrote it. tools/check_saved_analyses.mjs opens every one in today's
// page and compares the numbers.
//
//   NODE_PATH=$(npm root -g) node tools/make_saved_analyses.mjs
//
// The set only grows. A file that exists is never written again: it stands
// for the files people hold, so a page that cannot open it is what has to
// change. To add one (for a new name in `requires`, say), add it to FILES
// with the commit whose page writes it, and run this. index.json records
// each file's commit, SHA-256 and content; the checker holds the size and a
// checksum of the whole set (SET), which this prints after adding to it.
//
// The data are the public beer study in the page, and made-up.csv,
// made-up-batches.csv, made-up-gaps.csv and made-up-columns.csv, which are made here by a fixed-seed generator: no
// measurement is in them.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, root, servePage } from "./page_browser.mjs";
import { synthetic } from "./page_fixtures.mjs";
import { applySplitCard, idle, openPage, openSpectra, saveAnalysis, setDigest } from "./saved_analyses.mjs";

const dir = join(root, "tools/fixtures/saved");

// The pages that wrote the files: the last one of the main line before each
// step of the format, or the first one with it, and the one this set was
// started on.
const PAGES = {
  v1: "bda7d931d3d3b3c10d19720adf85856a62d0df68", // before curation: writes version 1 only
  v2: "45f46c7d202b211ff6df430a02dd92eca9a5a498", // curation: version 2
  v3: "f161d4a98303005757e7670e7b647af7984d2b18", // preprocessing card and PCR: version 3
  "v4-later": "e3bfe8e1de9ed8ff9e7f21b6749e127c14fbb20e", // version 4 with `requires`
  "v4-split": "0449de57072b8371131b61762902af4ea8704508",
  "v4-classes": "1b1f9f131dc6cfe1c42ed7c685ad37c8c6928230",
  "v4-vdv": "a94f57058f1b9253563da24de74bf64a7cc41be6",
  wave9: "3d2b8f1245d1edec95d2113f29488e17226e54c7", // writes every version and feature
  batches: "d5b57125d733d22ceb1ed0a36b8e032a1c3a3ead", // version 4 with `batches`
  given: "b14c9a0031804d06de5a0c04bae961bc8ac1fd2b", // batches given in the page, to a file without a column of them
  recipe: "3263d47a5f4346f5080037fd2586c576b6e0d6c7", // version 4 with `recipe`: steps the controls cannot show
  wave10: "fdab075fa23f3e4c66b29037165ac0a552cc0ebc", // the last one whose linear baseline leaves rounding noise at its last point
  gaps: "35e98a6b55adc0021c7cd77ffd05edb4edd18f2f", // version 4 with `gaps`: spectra whose gaps were filled at opening
  figures: "e8d721431799598f3f0b9cab8ad4970ddf7a1756", // the last one whose rubber band leaves rounding noise at its last point
  columns: "67cc4a90b4894182ecc23b95e0e190ee640c60b0", // version 4 with `read`: columns that the person chose
};

const exclude = (id, reason) => async (page) => {
  if (!(await page.isVisible("#exclude-id"))) await page.click("#curation-form-panel summary");
  await page.selectOption("#exclude-id", id);
  await page.fill("#exclude-id-reason", reason);
  await page.click("#exclude-id-button");
  await idle(page);
};
const excludeRange = (from, to) => async (page) => {
  if (!(await page.isVisible("#range-from"))) await page.click("#curation-form-panel summary");
  await page.fill("#range-from", String(from));
  await page.fill("#range-to", String(to));
  await page.click("#exclude-range-button");
  await idle(page);
};
const give = (kind, given) => async (page) => {
  await page.click("#batch-offer");
  await page.selectOption("#batch-source", kind);
  await page.waitForSelector(kind === "table" ? 'label[for="batch-table-open"]' : "#batch-given");
  if (kind === "table") await page.setInputFiles("#batch-table-open", { name: "tanks.csv", mimeType: "text/csv", buffer: Buffer.from(given) });
  else await page.fill("#batch-given", given);
  await page.click("#batch-apply"); // (waits until it can be used)
  await idle(page);
};
const choose = (id, value) => async (page) => {
  await page.selectOption(`#${id}`, value);
  await idle(page);
};
const cutAt = (cuts) => async (page) => {
  await choose("class-source", "cut")(page);
  await page.fill("#class-cuts", cuts);
  await page.press("#class-cuts", "Enter");
  await idle(page);
  await choose("model", "plsda")(page);
};
/** Open a recipe of these steps and this model with Open recipe… (for beer). */
const recipe = (steps, model) => async (page) => {
  const classes = model.op === "plsda";
  const file = {
    schema: "patworks.recipe", version: 1, steps: [...steps, model],
    input: { axisUnit: "nm", window: { from: 400, to: 2250 }, ...(classes ? { response: null, responseUnit: null, classes: { name: "original extract class", order: ["low", "high"] } } : { response: "original extract", responseUnit: "% Plato" }) },
    validation: { rows: 40, method: "venetian", folds: 5, blockSize: 1, seed: 0 },
    ...(classes ? { classDefinition: { token: "cut:11", from: "original extract", unit: "% Plato", cuts: [11] } } : {}),
  };
  await page.setInputFiles("#recipe-open", { name: "made-up steps.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await page.waitForFunction(() => /^Opened made-up steps\.json|was not opened/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(page);
  const said = await page.textContent("#file-status");
  if (!said.startsWith("Opened")) throw new Error(said);
};
const byRow = (reason) => async (page) => {
  await page.uncheck("#batch-whole");
  await page.waitForSelector("#batch-refusal:not([hidden])");
  await page.fill("#batch-reason", reason);
  await page.click("#batch-anyway");
  await idle(page);
};

/** The files: `query` (settings in the address), `steps` (the page's controls), `split` ({ method, space, test }), `study` (null: beer). */
const recipes = {
  v1: { query: "pre=msc&from=1100&to=1600&lv=5" },
  v2: { query: "pre=snv&lv=4", steps: [exclude("C7", "made up: a spilled cuvette")] },
  v3: { query: "pre=msc&from=1100&to=1600&lv=4", steps: [choose("model", "pcr")] },
  "v4-later": { query: `pre=${encodeURIComponent("snv>whittaker(gcv)")}&lv=4` },
  "v4-split": { query: "pre=snv&lv=4", split: { method: "duplex", space: "model", test: 20 } },
  "v4-classes": { query: "pre=snv&lv=4", steps: [cutAt("10.6, 11.5")] },
  "v4-vdv": { query: "pre=snv", steps: [choose("lv", "vandervoet")] },
};
const FILES = [];
const add = (page, name, recipe, blinds = [false, true]) => {
  for (const blind of blinds) FILES.push({ page, name: `${name}-${page}${blind === true ? "-blind" : blind ? "-locked" : ""}.json`, ...recipe, blind });
};
for (const [name, recipe] of Object.entries(recipes)) {
  // The page that wrote this kind of file first (or last), and the page of wave 9.
  add(name, name, recipe);
  add("wave9", name, recipe);
}
for (const file of FILES) file.name = file.name.replace(/^(.+)-\1(?=[-.])/, "$1");
// More of what one file can hold, by the page of wave 9.
add("wave9", "v1-beer", recipes.v1, ["locked"]);
add("wave9", "v2-ranges", { query: "pre=snv&lv=4", steps: [exclude("C7", ""), exclude("C12", "made up"), excludeRange(1400, 1500)] });
add("wave9", "v3-chain", { query: `pre=${encodeURIComponent("airpls(1e5)>emsc(2)>sg(15,3,1)>pareto")}&lv=5` });
add("wave9", "v4-own", { study: "made-up.csv", steps: [choose("class-source", "column"), choose("model", "plsda"), choose("lv", "3")] });
add("wave9", "v4-all", { study: "made-up.csv", split: { method: "kennard-stone", space: "file", test: 8 }, steps: [exclude("M5", "made up"), choose("pre-spikes", "median"), choose("class-source", "column"), choose("model", "plsda")] });
add("wave9", "v4-vdv-own-split", { study: "made-up.csv", split: { method: "duplex", space: "scores", test: 8 }, steps: [choose("pre-filter", "whittaker"), choose("lv", "vandervoet")] });
// A study with batches, by the page of wave 9: folds by row, every row equal (the van der Voet rule by group).
add("wave9", "v1-batches", { study: "made-up-batches.csv", steps: [choose("lv", "3")] });
add("wave9", "v4-vdv-batches", { study: "made-up-batches.csv", steps: [choose("lv", "vandervoet")] }, ["locked"]);
// Batches of 2, 3, 4, 6 and 9 rows: whole, one at a time; and split across folds for a reason.
add("batches", "v4-whole", { study: "made-up-batches.csv", steps: [choose("lv", "3")] });
add("batches", "v4-rows", { study: "made-up-batches.csv", steps: [byRow("made up: subsamples of one tank"), choose("batch-unit", "row"), choose("lv", "3")] });
add("batches", "v4-shuffled", { study: "made-up-batches.csv", steps: [exclude("M5", "made up"), choose("cv-method", "kfold"), choose("batch-unit", "mean")] }, ["locked"]);
add("batches", "v4-voet", { study: "made-up-batches.csv", steps: [choose("lv", "vandervoet")] }, [false]);
add("batches", "v4-classes", { study: "made-up-batches.csv", steps: [choose("class-source", "column"), choose("model", "plsda"), choose("lv", "2")] }, [true]);
// Batches of 8 rows of the file (their test rows shared), and from a table of ids: 3 batches of 8 calibration rows.
add("given", "v4-runs", { study: "made-up.csv", steps: [give("runs", "8"), choose("lv", "3")] });
add("given", "v4-table", { study: "made-up.csv", steps: [give("table", `id,tank\n${Array.from({ length: 32 }, (_, i) => `M${i + 1},${i % 4 === 3 ? "T9" : `T${(i % 4) + 1}`}`).join("\n")}\n`), choose("lv", "3")] });
// Steps the controls cannot show, from a recipe: a derivative before SNV, scores of a PCA, and PLS-DA.
const derivative = { op: "SavGol", version: 1, Window: 15, PolyOrder: 2, Derivative: 1, PaddingMode: "nearest", Dimension: 2 };
const snv = { op: "snv", version: 1, ddof: 0 };
add("recipe", "v4-steps", { steps: [recipe([derivative, snv], { op: "pls1", version: 1, components: 6, center: true, scale: false }), choose("lv", "4")] });
add("recipe", "v4-scores", { steps: [exclude("C7", "made up"), recipe([snv, { op: "PCA", version: 1, NumComponents: 5, Whiten: false, Solver: "full", StoreCovariance: false, MissingX: "error", MaxIterations: 500, Tolerance: 1e-8 }], { op: "pcr", version: 1, components: 3, fitIntercept: true, scale: false })] }, ["locked"]);
add("recipe", "v4-steps-classes", { steps: [recipe([derivative, snv], { op: "plsda", version: 1, components: 4, scale: false, algorithm: 1 })] });
// Numbers that a correction changes on purpose: `changed` names it, and check_saved_analyses.mjs holds the numbers of each side.
// Autoscale made the noise a linear baseline left at the last point a predictor.
add("wave10", "v4-linear", { query: `pre=${encodeURIComponent("linear>autoscale")}&lv=5`, changed: "linear-autoscale" });
// So did what scales, of the noise a rubber band left there after SNV or MSC.
const hull = { op: "RubberbandBaseline", version: 1 };
add("figures", "v4-hull", { steps: [recipe([snv, hull], { op: "LSSVM", version: 1, gamma: 10, kernel: "linear", kernelScale: "auto", degree: 3, coef0: 1, scale: true, cacheSizeMB: 128 })], changed: "rubberband-scaled" });
add("figures", "v4-hull-autoscale", { steps: [recipe([{ op: "MSC", version: 1, Method: "mean", Reference: null, Weights: null }, hull, { op: "StandardScaler", version: 1, WithMean: true, WithStd: true }], { op: "pls1", version: 1, components: 4, center: true, scale: false })], changed: "rubberband-autoscale" });
// Spectra with gaps, filled as the page asks; the last point is left out, since no spectrum has it.
add("gaps", "v4-filled", { study: "made-up-gaps.csv", steps: [choose("lv", "3")] });
// Two columns of reference values, and what else a file says of its samples: the second is the reference (COLUMNS of saved_analyses.mjs).
add("columns", "v4-chosen", { study: "made-up-columns.csv", steps: [choose("lv", "3")] });

/** The same kind of spectra in batches: 24 calibration rows in 5 batches of unequal size, 8 test rows in 2. */
function madeUpBatches() {
  const axis = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
  const { y, rows } = synthetic({ count: 32, axis, seed: 20261223 });
  const batches = [2, 3, 4, 6, 9, 3, 5].flatMap((size, b) => Array(size).fill(`B${b + 1}`));
  const lines = rows.map((row, i) => [`M${i + 1}`, i < 24 ? "calibration" : "test", batches[i], y[i], y[i] < 10 ? "low" : "high", ...row.map((v) => v.toFixed(5))].join(","));
  return `${["id", "role", "batch", "made-up content (%)", "class", ...axis].join(",")}\n${lines.join("\n")}\n`;
}

/** 32 made-up spectra of 40 points, 8 of them test rows, with gaps: single points, 3 in a row, one at the start, and the last point of all. */
function madeUpGaps() {
  const axis = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
  const { y, rows } = synthetic({ count: 32, axis, seed: 20261225 });
  const gap = (i, k) => k === 39 || (i === 5 && k >= 17 && k <= 19) || (i === 8 && k === 0) || (7 * i + 11 * k) % 97 === 0;
  const lines = rows.map((row, i) => [`M${i + 1}`, i % 4 === 3 ? "test" : "calibration", y[i], ...row.map((v, k) => (gap(i, k) ? "" : v.toFixed(5)))].join(","));
  return `${["id", "role", "made-up content (%)", ...axis].join(",")}\n${lines.join("\n")}\n`;
}

/** The same kind of spectra with two columns of reference values, two of batches, a temperature and a time: 24 calibration rows, 8 test rows. */
function madeUpColumns() {
  const axis = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
  const { y, rows } = synthetic({ count: 32, axis, seed: 20261226 });
  const lines = rows.map((row, i) => [
    `M${i + 1}`, i < 24 ? "calibration" : "test", (30 - 0.8 * y[i] + ((i * 7) % 5) / 10).toFixed(2), y[i], `L${(i % 3) + 1}`, `R${Math.floor(i / 4) + 1}`, (20 + ((i * 11) % 13) / 4).toFixed(2), `2026-03-${String(1 + (i % 28)).padStart(2, "0")}T08:${String(10 + i)}`, ...row.map((v) => v.toFixed(5)),
  ].join(","));
  return `${["id", "role", "made-up other (%)", "made-up content (%)", "lot", "run", "Temperature (°C)", "Time", ...axis].join(",")}\n${lines.join("\n")}\n`;
}

/** 32 made-up spectra of 40 points with a response and a class, 8 of them test rows. */
function madeUp() {
  const axis = Array.from({ length: 40 }, (_, k) => 1100 + 10 * k);
  const { y, rows } = synthetic({ count: 32, axis, seed: 20261222 });
  const lines = rows.map((row, i) => [`M${i + 1}`, i % 4 === 3 ? "test" : "calibration", y[i], y[i] < 10 ? "low" : "high", ...row.map((v) => v.toFixed(5))].join(","));
  return `${["id", "role", "made-up content (%)", "class", ...axis].join(",")}\n${lines.join("\n")}\n`;
}

async function write(browser, origin, file, errors) {
  const page = await openPage(browser, `${origin}/${file.query && !file.study ? `?${file.query}` : ""}`, errors);
  try {
    if (file.study) await openSpectra(page, join(dir, file.study), file.study);
    for (const step of file.split ? [] : file.steps ?? []) await step(page);
    if (file.split) {
      await page.click("#split-toggle");
      await page.waitForFunction(() => globalThis.patworksPage.split().card);
      if (await page.isVisible("#split-replace")) await page.check("#split-replace");
      await page.selectOption("#split-method", file.split.method);
      await page.selectOption("#split-space", file.split.space);
      await page.fill("#split-test", String(file.split.test));
      await page.click("#split-preview");
      await applySplitCard(page, { blind: Boolean(file.blind) });
      for (const step of file.steps ?? []) await step(page);
    } else if (file.blind) {
      await page.check("#blind");
      await idle(page);
    }
    if (file.blind === "locked") {
      await page.click("#reveal");
      await idle(page);
    }
    return await saveAnalysis(page);
  } finally {
    await page.context().close();
  }
}

mkdirSync(dir, { recursive: true });
const studies = { "made-up.csv": madeUp, "made-up-batches.csv": madeUpBatches, "made-up-gaps.csv": madeUpGaps, "made-up-columns.csv": madeUpColumns };
for (const [name, make] of Object.entries(studies)) if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), make());
const indexPath = join(dir, "index.json");
const index = existsSync(indexPath)
  ? JSON.parse(readFileSync(indexPath, "utf8"))
  : { _: "Saved analyses written by the page of the commit named (tools/make_saved_analyses.mjs), opened by tools/check_saved_analyses.mjs. Never edit or rewrite one.", files: [] };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
index.studies ??= {};
for (const name of Object.keys(studies)) index.studies[name] ??= sha256(readFileSync(join(dir, name), "utf8"));

const browser = await launchBrowser();
const errors = [];
for (const [page, commit] of Object.entries(PAGES)) {
  const wanted = FILES.filter((file) => file.page === page && !existsSync(join(dir, file.name)));
  if (!wanted.length) continue;
  const server = await servePage({ commit });
  for (const file of wanted) {
    const text = await write(browser, server.origin, file, errors).catch((error) => {
      throw new Error(`${file.name}: ${error.message}`);
    });
    const saved = JSON.parse(text);
    index.files.push({
      file: file.name,
      writtenBy: commit,
      sha256: sha256(text),
      study: file.study ?? "beer",
      version: saved.version,
      requires: saved.requires ?? [],
      testSet: file.blind === true ? "blind" : file.blind ? "locked and shown" : "shown",
      ...(file.changed ? { changed: file.changed } : {}),
    });
    writeFileSync(join(dir, file.name), text);
    writeFileSync(indexPath, `${JSON.stringify(index, null, 1)}\n`);
    console.log(`${file.name}: version ${saved.version}${saved.requires ? ` (${saved.requires.join(", ")})` : ""}, ${saved.settings.model ?? "pls"}, ${saved.settings.numComponents} LV, ${text.length} bytes`);
  }
  server.close();
}
await browser.close();
console.log(`For tools/check_saved_analyses.mjs: const SET = { files: ${index.files.length}, digest: "${setDigest(index)}" };`);
if (errors.length) {
  console.error(`The pages logged errors: ${errors.join(" | ")}`);
  process.exit(1);
}

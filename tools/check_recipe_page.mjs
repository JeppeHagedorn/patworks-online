#!/usr/bin/env node
// Open recipe… in the page (web/recipe-card.js; the reading itself:
// check_open_recipe.mjs).
//   Without a browser:
//   - controlsOf: 1500 chains of the page's own steps come back from a recipe's
//     JSON as the same controls and the same steps, every option; what the
//     controls cannot show is refused, and says which step and option;
//   In a browser:
//   - recipes the page wrote open with its numbers, bit for bit, and give the
//     same recipe again; recipes from pw.recipe() give the numbers of
//     pw.crossValidate and fit (beer: RMSEP 0.7921665930);
//   - a recipe of other spectra: what differs is said, and nothing of its own
//     samples, batches and rows is used; another axis unit is refused;
//   - recipes that the controls cannot show: the numbers of the API bit for bit, two of them those of
//     an independent NumPy calculation (make_recipe_reference.py); the list of steps; "Use the controls
//     instead"; computed features; saved analyses; a locked one reopens, or says that it cannot;
//   - refused, stopped (also after another setting was changed meanwhile, or while its exclusions wait for the log), too slow, too few components, no room
//     for the log: settings, model, log, record and card are what they were;
//   - a recipe in use without a result (its first fit was stopped, or its steps need batches that are gone): its
//     steps on screen, not the controls, and what can be done;
//   - the recipes kept beside the log: the one that was locked opens again after the same steps with another
//     number of components, after recipes too large to be kept, and from a summary, or the page says why not; one that
//     was lost is kept again once its file is opened; a large one is read once, not for every entry of the log;
//   - the recipe text on the page has every entry of the log, also those logged once its model is drawn;
//   - one Undo, off once the settings are others, with the exclusions logged;
//   - blind mode: no test result that no one asked to see, also after Undo;
//   - calibration and test rows, batches, classes, texts of a file as text, and the card at 390 to 1194 px, light and dark;
//   - a press while the result comes, while a saved analysis waits for the module that reads its recipe, and on a
//     button of the recipe that a file opened meanwhile takes away;
//   - models that the controls do not have (12 of them): the numbers and classes of the API bit for bit, a reason
//     in every card that is empty, no test class to be seen while blind, locked, reopened, saved, exported, left;
//   - a fit that takes long: Stop, with the result from before kept;
//   - without a recipe: the module is not loaded and the card not shown.
//
//   NODE_PATH=$(npm root -g) node tools/check_recipe_page.mjs [--browser=webkit] [--only=<words of a section>,...] [--pictures=<folder>]
//
// Everything is exact, except the page against pw.crossValidate (1e-12 relative), the logarithms of SIMCA's class
// scores (1e-12), Sample diagnostics and the NumPy calculation (1e-9 relative).
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchBrowser, servePage, web } from "./page_browser.mjs";
import { pageFixtures } from "./page_fixtures.mjs";
import { pressWhile } from "./presses.mjs";
import { applySplitCard, idle, saveAnalysis, summarise } from "./saved_analyses.mjs";

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
let failures = 0;
const check = (what, actual, wanted = true) => {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `\n       got ${JSON.stringify(actual)}\n    wanted ${JSON.stringify(wanted)}`}`);
};
/** Does the text hold what is wanted? The text itself when not. */
const says = (words, pattern) => pattern.test(words) || words;
const sections = [];
const section = (name, run) => sections.push([name, run]);

const pw = await import(join(web, "patworks.js"));
const { canonicalPreprocess, keptRanges, preprocessCalls } = await import(join(web, "analysis.js"));
const { controlsOf, unitKey } = await import(join(web, "recipe-card.js"));
await pw.load({ module: readFileSync(join(web, "pkg/patworks_wasm_bg.wasm")), extra: readFileSync(join(web, "pkg/patworks_extra_bg.wasm")) });
const beer = JSON.parse(readFileSync(join(web, "data/beer.json"), "utf8"));
const plain = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------- the controls of a chain (no browser)
const stepsOf = (token, ranges) => preprocessCalls(token, ranges).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]()));
const modelOf = { pls: (components) => pw.pls({ components, scale: false }), pcr: (components) => pw.pcr({ components, scale: false, fitIntercept: true }), plsda: (components) => pw.plsda({ components, scale: false, algorithm: 1 }) };
const describe = ({ token, ranges, model, components }) => pw.pipeline(...stepsOf(token, ranges), modelOf[model](components)).describe();
section("controls", async () => {
  const slots = [
    ["hampel(7,3)", "hampel(21,6)", "median(5)"],
    ["detrend(1)", "detrend(3)", "asls(1e2,0.001)", "asls(1e9,0.1)", "arpls(1e6)", "airpls(1e5)", "rubberband", "linear"],
    ["snv", "msc", "emsc(0)", "emsc(3)", "rnv(25)", "band(1100,1300)", "peak(1200.5)", "vector(1)", "vector(2)", "range(minmax)", "range(max)"],
    ["sg(15,2,0)", "sg(15,2,1)", "sg(51,4,2)", "nw(5,3,1)", "nw(7,5,2)", "whittaker(1e0)", "whittaker(1e8)", "whittaker(gcv)", "whittaker(cv,cal)", "mean(5)"],
    ["autoscale", "pareto"],
  ];
  const alone = slots.flat();
  const outs = [[], [[1300, 1400]], [[1299.5, 1400.3], [1900, 1901]], [[400, 700]], [[2000, 2250]]];
  let seed = 5;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const wrong = [];
  for (let i = 0; i < 1500; i++) {
    const chain = i < alone.length ? [alone[i]] : slots.map((slot) => pick([null, ...slot])).filter(Boolean);
    const controls = { token: canonicalPreprocess(chain.join(">") || "none"), ranges: keptRanges(beer.axis, pick(outs)), model: pick(["pls", "pcr", "plsda"]), components: 1 + (i % 10) };
    try {
      const back = controlsOf(plain(describe(controls)), describe);
      if (JSON.stringify(back) !== JSON.stringify(controls)) wrong.push([controls, back]);
    } catch (error) {
      wrong.push([controls, error.message]);
    }
  }
  check("1500 chains, every option of every control among them, come back as they were", wrong.slice(0, 3), []);

  const refusal = (steps, model = modelOf.pls(3)) => {
    try {
      return JSON.stringify(controlsOf(plain(pw.pipeline(...steps, model).describe()), describe));
    } catch (error) {
      return error.code === "RECIPE_CONTROLS" ? error.message : `${error.code} ${error.message}`;
    }
  };
  const cases = {
    "SNV twice": [[pw.snv(), pw.snv()], /^Step 2 \(snv\) is the second scatter correction or normalisation; the controls have one of each kind\.$/i],
    "the derivative before SNV": [[pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), pw.snv()], /^Step 2 \(snv\) comes after step 1 \(SavGol\); the controls apply spikes, baseline, scatter, smoothing and scaling in this order/i],
    "another padding": [[pw.snv(), pw.savgol({ window: 15, polyOrder: 2, paddingMode: "mirror" })], /^Step 2 \(SavGol\): PaddingMode "mirror" has no control on this page \(here it is "nearest"\)\.$/],
    "a window beyond the choices": [[pw.savgol({ window: 53, polyOrder: 2 })], /^Step 1 \(SavGol\): the control has no choice for Window 53, PolyOrder 2, Derivative 0\.$/],
    "λ between the choices": [[pw.asls({ lambda: 3e5 })], /^Step 1 \(AsLS\): the control has no choice for Lambda 300000, Asymmetry 0\.\d+\.$/],
    "another number of iterations": [[pw.asls({ lambda: 1e5, asymmetry: 0.01, maxIterations: 20 })], /^Step 1 \(AsLS\): MaxIterations 20 has no control/],
    "variables left out before SNV": [[pw.selectRange({ ranges: [[400, 1298], [1402, 2250]] }), pw.snv()], /^Step 2 \(snv\) comes after step 1 \(RangeSelector\)/i],
    "variables left out after the scaling": [[pw.standardScale(), pw.selectRange({ ranges: [[400, 1298], [1402, 2250]] })], /^Step 2 \(RangeSelector\) comes after step 1 \(StandardScaler\)/],
    "variables from start to end": [[pw.selectRange({ start: 1100, end: 1800 })], /^Step 1 \(RangeSelector\) keeps the variables from one position to another/],
    "MSC on the median": [[pw.msc({ method: "median" })], /^Step 1 \(MSC\): Method "median" has no control/],
    "a scaler without the spread": [[pw.standardScale({ withStd: false })], /^Step 1 \(StandardScaler\): WithStd false has no control/],
    "a step the page does not have": [[pw.snv(), pw.osc()], /^Step 2 \(OSC\) has no control on this page yet\.$/],
    "PCA before PLS": [[pw.pca({ numComponents: 5 })], /^Step 1 \(\w+\) has no control on this page yet\.$/],
    "scaled PLS": [[pw.snv()], /^PLS: scale true has no control on this page \(here it is false\)\.$/, pw.pls({ components: 3, scale: true })],
    "eleven components": [[pw.snv()], /^It has 11 components, and the page goes to 10\.$/, modelOf.pls(11)],
    "another model": [[pw.snv()], /^Its model is MLR, which has no control on this page\.$/, pw.mlr()],
  };
  for (const [name, [steps, wanted, model]] of Object.entries(cases)) check(`refused, with the reason: ${name}`, says(refusal(steps, model), wanted));
  check("the ways to write a unit", [["cm-1", "cm⁻¹", "cm^-1", "1/cm", "CM-1", "cm^{-1}"].map(unitKey), ["nm", "nanometers", "Nanometres"].map(unitKey), ["\u00b5m", "\u03bcm", "um", "micrometer", "Micrometres", "micron", "microns"].map(unitKey)].map((v) => (Array.isArray(v) ? new Set(v).size : v)), [1, 1, 1]);
});

// ---------------------------------------------------------------- the page
const { origin, close } = await servePage();
const browser = await launchBrowser();
const errors = [];
const text = (page, id) => page.textContent(`#${id}`);
const status = (page) => text(page, "file-status");
const newContext = (options = {}) => browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true, serviceWorkers: "block", ...options });
const go = async (target, query = "/") => {
  const page = target.goto ? target : await target.newPage();
  if (!target.goto) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  }
  await page.goto(`${origin}${query}`);
  await page.waitForFunction(() => globalThis.patworksPage?.engine().worker && globalThis.patworksPage.engine().drawn > 0, null, { timeout: 60000 });
  await idle(page);
  return page;
};
/** The recipes this browser keeps are gone before the page is opened again. From a file that is no page: the page that has the recipe may be drawn once more before it goes, and keep it again. */
const loseRecipes = async (page) => {
  await page.goto(`${origin}/pkg/build.json`);
  await page.evaluate(() => Object.keys(localStorage).filter((key) => key.endsWith(":recipes:v1")).forEach((key) => localStorage.removeItem(key)));
};
const click = async (page, id) => {
  await page.evaluate((name) => document.getElementById(name).click(), id);
  await idle(page);
};
const choose = async (page, id, value) => {
  await page.selectOption(`#${id}`, value);
  await idle(page);
};
const exclude = async (page, id, reason = "") => {
  await page.evaluate(([name, why]) => ((document.getElementById("exclude-id").value = name), (document.getElementById("exclude-id-reason").value = why), document.getElementById("exclude-id-button").click()), [id, reason]);
  await page.waitForFunction((name) => globalThis.patworksPage.state().excluded.some((entry) => entry.id === name), id);
  await idle(page);
};
const leaveOut = async (page, from, to) => {
  await page.evaluate(([a, b]) => ((document.getElementById("range-from").value = a), (document.getElementById("range-to").value = b), document.getElementById("exclude-range-button").click()), [from, to]);
  await page.waitForFunction((a) => globalThis.patworksPage.state().excludedRanges.some((r) => r[0] === a), from);
  await idle(page);
};
const recipeOf = async (page) => JSON.parse(await text(page, "recipe"));
const START = "(asked)";
/** Give a recipe to Open recipe…; not waited for. */
const give = async (page, recipe, name = "recipe.json") => {
  await page.evaluate((said) => (document.getElementById("file-status").textContent = said), START);
  await page.setInputFiles("#recipe-open", { name, mimeType: "application/json", buffer: Buffer.from(typeof recipe === "string" ? recipe : JSON.stringify(recipe)) });
};
const settled = async (page) => {
  await page.waitForFunction((said) => {
    const now = document.getElementById("file-status").textContent;
    return now !== said && !now.startsWith("Fitting");
  }, START, { timeout: 60000 });
  await idle(page);
  return status(page);
};
const openRecipe = async (page, recipe, name) => {
  await give(page, recipe, name);
  return settled(page);
};
const undo = async (page) => {
  await page.evaluate((said) => ((document.getElementById("file-status").textContent = said), document.getElementById("recipe-undo").click()), START);
  return settled(page);
};
const card = (page) => page.evaluate(() => globalThis.patworksPage.recipe());
const numbers = (page) => page.evaluate(() => globalThis.patworksPage.numbers() ?? globalThis.patworksPage.classes());
const rmsep = (page) => text(page, "tile-rmsep");
/** Everything a refused recipe may not change: settings, numbers, what the page shows, logs and what is stored. (`not`: fields that are compared by themselves.) */
const everything = (page, not = []) =>
  page.evaluate((left) => {
    const { state, numbers: n, classes, logLines, recipe, spectra, engine } = globalThis.patworksPage;
    const settings = state();
    for (const key of left) delete settings[key];
    return JSON.stringify([settings, n(), classes(), logLines("blind"), logLines("curation"), recipe(), spectra().cols, engine().worker, document.getElementById("recipe").textContent, document.getElementById("tile-rmsep").textContent, document.getElementById("curation-panel")?.textContent ?? null,
      [...document.querySelectorAll("#controls select, #controls input")].map((c) => (c.type === "checkbox" ? c.checked : c.value)), Object.entries(localStorage).sort(), location.search]);
  }, not);

/** Where two of those differ, in short (true: nowhere). */
const alike = (now, before) => {
  if (now === before) return true;
  const [a, b] = [now, before].map((v) => JSON.parse(v));
  return a.flatMap((v, k) => (JSON.stringify(v) === JSON.stringify(b[k]) ? [] : [`${k}: ${JSON.stringify(v).slice(0, 300)} | ${JSON.stringify(b[k]).slice(0, 300)}`]));
};

/** The beer spectra as a CSV: `columns` maps a header to (row, role) => text; every `each`th point; another `response`. */
const csv = ({ columns = {}, each = 6, response = "extract (% Plato)", rows = { calibration: 40, test: 20 }, letter = "" } = {}) => {
  const names = Object.keys(columns);
  const some = (_, j) => j % each === 0;
  const line = (role) => (x, i) => [`${letter}${role[0].toUpperCase()}${i + 1}`, role, ...names.map((name) => columns[name](i, role)), ...(response ? [beer[role].y[i]] : []), ...x.filter(some)].join(",");
  return [["id", "role", ...names, ...(response ? [response] : []), ...beer.axis.filter(some)].join(","), ...["calibration", "test"].flatMap((role) => beer[role].X.slice(0, rows[role]).map(line(role)))].join("\n");
};
const openCsv = async (page, content, name) => {
  await page.setInputFiles("#spectra-open", { name, mimeType: "text/csv", buffer: Buffer.from(content) });
  await page.waitForFunction((file) => document.getElementById("file-status").textContent.startsWith(`Opened ${file}`), name, { timeout: 60000 });
  await idle(page);
};
/** A recipe as one of other spectra. */
const foreign = (recipe, change = () => {}) => {
  const out = plain(recipe);
  out.study = { name: "Wheat 2024", sha256: "0".repeat(64) };
  change(out);
  return out;
};
/** A recipe without the words on how its count was chosen: opened, it is a given number. */
const method = (recipe) => {
  const out = plain(recipe);
  delete out.validation.selection;
  return out;
};

section("round trip", async () => {
  const context = await newContext();
  let page = await go(context, "/");
  const own = {
    "SNV, 4 LV": ["?lv=4"],
    "three steps, a window, shuffled folds": [`?pre=${encodeURIComponent("hampel(7,3)>msc>sg(15,2,1)")}&cv=kfold&folds=7&lv=5&from=1100&to=1900`],
    "PCR, contiguous blocks, scaled": [`?pre=${encodeURIComponent("detrend(1)>autoscale")}&model=pcr&cv=contiguous&folds=8&lv=6`],
    "leave-one-out, lowest error": ["?cv=loo&from=1000&to=1500"],
    "PLS-DA on cut points": ["?model=plsda&classes=cut:10.6,11.5&lv=3"],
    "samples and variables left out": ["?pre=msc&lv=4", async (p) => {
      await exclude(p, "C3", "a bubble");
      await exclude(p, "C17");
      await leaveOut(p, 1400, 1500);
      await leaveOut(p, 1900, 1960);
    }],
  };
  const made = [];
  for (const [name, [query, prepare]] of Object.entries(own)) {
    const source = await newContext();
    const p = await go(source, `/${query}`);
    await prepare?.(p);
    made.push([name, await recipeOf(p), await numbers(p)]);
    await source.close();
  }
  page = await go(page, "/");
  for (const [name, recipe, was] of made) {
    const said = await openRecipe(page, recipe, `${name}.json`);
    const now = await numbers(page);
    // (The key of the study's record is the browser's own.)
    check(`${name}: the numbers on screen are those it was written with`, [says(said, new RegExp(`^Opened ${name}\\.json: `)), JSON.stringify(now) === JSON.stringify(was)], [true, true]);
    check("... and it is written again as it was", method(await recipeOf(page)), method(recipe));
  }
  const log = await page.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check("what a recipe leaves out is logged with its file and its reason", [log.length, log.some((line) => /C3\b/.test(line) && /a bubble/.test(line) && /samples and variables left out\.json/.test(line)), await page.evaluate(() => globalThis.patworksPage.invariant().ok)], [4, true, true]);
  check("... and said on the card", says((await card(page)).notes.join(" "), /Opening it changed what is left out, as logged: excluded C3, excluded C17, excluded 1400–1500 nm and excluded 1900–1960 nm\./));
  await openRecipe(page, made[0][1], "whole.json");
  check("a recipe of the same spectra that leaves nothing out puts everything back, logged", [await page.evaluate(() => [globalThis.patworksPage.state().excluded, globalThis.patworksPage.state().excludedRanges, globalThis.patworksPage.logLines("curation").length]), await numbers(page)], [[[], [], 8], made[0][2]]);
  await context.close();
});

section("from code", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&lv=2");
  /** A script's recipe, and its own errors: crossValidate over the folds, and the test samples. */
  const written = async (template, validation, window = [beer.axis[0], beer.axis.at(-1)]) => {
    const part = study.window(...window);
    const cv = await pw.crossValidate(template, part.role("calibration"), validation);
    const fitted = await template.fit(part.role("calibration"));
    const { rmse } = await pw.evaluate(part.role("test"), await fitted.predict(part.role("test")));
    fitted.dispose();
    return { recipe: plain(pw.recipe({ study: part, window, template, validation })), rmsecv: cv.rmse, rmsep: rmse };
  };
  const near = (a, b) => Math.abs(a - b) <= 1e-12 * Math.abs(b) || [a, b];
  const first = await written(pw.pipeline(pw.snv(), pw.pls({ components: 4 })), { method: "venetian", folds: 5 });
  const said = await openRecipe(page, first.recipe, "beer_snv_pls4.json");
  let n = await numbers(page);
  check("pw.recipe() of the beer example: RMSEP 0.7921665930, and nothing to say", [says(said, /^Opened beer_snv_pls4\.json: SNV, 400–2250 nm, 4 LV, venetian blinds \(5 folds\)\.$/), n.rmsep.toFixed(10), (await card(page)).notes], [true, "0.7921665930", []]);
  const second = await written(pw.pipeline(pw.detrend({ order: 2 }), pw.savgol({ window: 11, polyOrder: 2, derivative: 1 }), pw.pcr({ components: 5 })), { method: "kfold", folds: 6, seed: 3 }, [1100, 1800]);
  await openRecipe(page, second.recipe, "pcr.json");
  n = await numbers(page);
  check("... of a chain, a window and PCR: the page's errors are those of crossValidate and evaluate", [near(n.rmsecv, second.rmsecv), near(n.rmsep, second.rmsep)], [true, true]);
  await context.close();
});

section("other spectra", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&lv=4&from=1100&to=1900");
  await exclude(page, "C5");
  const recipe = await recipeOf(page);
  await click(page, "study-beer");
  await go(page, "/?lv=3");
  const wheat = foreign(recipe, (r) => {
    r.steps.splice(1, 0, ...plain(pw.pipeline(pw.savgol({ window: 15, polyOrder: 2, derivative: 1 }), modelOf.pls(1)).describe()).slice(0, 1));
    Object.assign(r.input, { response: "protein", responseUnit: "%", channels: 801 });
    r.selection.excluded = [{ id: "C1", reason: "wet" }, { id: "W-9", reason: "" }];
    r.selection.split = { method: "ks", space: "file", count: 8, testIds: ["C2"], notCandidates: [], scale: false };
    r.confirmation = { blind: false, testResultsShown: true, exposures: [{ how: "shown", at: "2026-01-01T00:00:00.000Z" }] };
  });
  const before = await page.evaluate(() => [globalThis.patworksPage.state().excluded.map(({ id }) => id), globalThis.patworksPage.logLines("curation").length]);
  const said = await openRecipe(page, wheat, "wheat.json");
  const { notes } = await card(page);
  check("it opens, and the page says so in the status line", says(said, /^Opened wheat\.json: MSC, .*4 LV, .* It was made from other spectra; the Recipe card says what to know\.$/));
  check("... which spectra", notes[0], "It was made from other spectra (Wheat 2024). Its method is used here on beer.");
  check("... what its widths cover here", notes[1], "Its window held 801 variables; here it holds 401. 15 points of SavGol covered about 14 nm; here they cover 28 nm.");
  check("... what it predicted", notes[2], "It predicted protein (%); here it predicts original extract (% Plato).");
  check("... what of it is not used, and nothing more", notes.slice(3), ["Not used, as they belong to its own spectra: the exclusion of 2 samples and its calibration and test rows."]);
  check("... the samples left out here stay so, and nothing is logged", await page.evaluate(() => [globalThis.patworksPage.state().excluded.map(({ id }) => id), globalThis.patworksPage.logLines("curation").length]), before);
  check("... its log is not taken over", await page.evaluate(() => globalThis.patworksPage.logLines("blind").length), 0);

  check("... said in the status line as it is", says(await openRecipe(page, foreign(recipe, (r) => delete r.study.sha256), "no-name.json"), /4 LV, .*\. It does not say which spectra it was made from; the Recipe card says what to know\.$/));
  check("spectra it does not name", (await card(page)).notes[0], "It does not say which spectra it was made from (it names Wheat 2024). Its method is used here on beer.");
  await openRecipe(page, foreign(recipe, (r) => (r.input.axisUnit = "")), "no-unit.json");
  check("an axis without a unit: opened, and said", says((await card(page)).notes.join(" "), /It does not say the unit of its positions: check that they are in nm\./));
  await openRecipe(page, foreign(recipe, (r) => (r.input.axisUnit = "nanometers")), "nanometers.json");
  check("the same unit in other words: nothing to say", /unit/.test((await card(page)).notes.join(" ")), false);
  await openRecipe(page, foreign(recipe, (r) => { r.input.window = { from: 1100.7, to: 1899.2 }; delete r.input.channels; }), "between.json");
  check("a window between the points here: the nearest, and said", says((await card(page)).notes.join(" "), /Its window is 1100\.7–1899\.2 nm; the nearest points here are 1100–1900 nm\./));
  await openRecipe(page, foreign(recipe, (r) => { delete r.input.window; delete r.input.channels; r.validation = {}; }), "bare.json");
  check("no window and no folds: those on screen stay, and said once", (await card(page)).notes.slice(1), ["It names no window, so the one on screen stays (1100–1900 nm).", "It records no cross-validation, so the one on screen stays.", "Not used, as it belongs to its own spectra: the exclusion of 1 sample."]);
  // An axis that falls (wavenumbers), with variables left out.
  const { opus } = pageFixtures();
  await page.setInputFiles("#spectra-open", opus.map(({ name, buffer }) => ({ name, mimeType: "application/octet-stream", buffer })));
  await page.waitForFunction(() => /^Opened/.test(document.getElementById("file-status").textContent) && globalThis.patworksPage.split().key !== "beer", null, { timeout: 60000 });
  await idle(page);
  await choose(page, "lv", "2");
  await leaveOut(page, 7800, 8000);
  const [falling, was] = [await recipeOf(page), await numbers(page)];
  await openRecipe(page, foreign(falling), "falling.json");
  const now = await numbers(page);
  check("a falling axis with variables left out: the same numbers", [now.rmsecv, now.rmsep, now.lv], [was.rmsecv, was.rmsep, was.lv]);
  // A CSV has no unit.
  await openCsv(page, csv(), "extract.csv");
  check("another study opens: the card goes", [await page.isVisible("#recipe-card"), await card(page)], [false, null]);
  await openRecipe(page, recipe, "beer.json");
  check("... and a file that does not say its unit: opened, and said", says((await card(page)).notes.join(" "), /^It was made from other spectra \(beer\)\. Its method is used here on extract\.csv\. Its positions are in nm\. extract\.csv does not say its unit: check that it is the same\./));
  for (const [what, list] of [["a registration", [pw.spectralRegistration({ maxShift: 6 }), pw.huberPls({ components: 3 })]], ["a registration in a view", [pw.sport({ views: [[], [pw.spectralRegistration({ maxShift: 6 })]] })]]]) {
    check(`... ${what} is refused there, as it needs the unit`, says(await openRecipe(page, foreign(scripted(list)), "aligned.json"), /^aligned\.json was not opened: SpectralRegistration needs the unit of the axis, and extract\.csv does not say it\. .*Nothing changed\.$/));
  }
  await context.close();
});

section("refused", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&lv=5");
  await exclude(page, "C7");
  const own = await recipeOf(page);
  await openRecipe(page, { ...plain(own), selection: { ...own.selection, excluded: [] } }, "first.json");
  const cal = pw.datasets.fromJSON(beer).role("calibration");
  const [selector] = plain(pw.pipeline(pw.vipSelector(await pw.pipeline(modelOf.pls(3)).fit(cal), { threshold: 1 }), modelOf.pls(3)).describe());
  const beside = async (name, recipe, wanted, target = page) => {
    const before = await everything(target);
    const said = await openRecipe(target, recipe, "x.json");
    check(`${name}: refused, with the reason, and nothing changed`, [says(said, wanted), alike(await everything(target), before)], [true, true]);
  };
  const steps = (r, ...list) => (r.steps = plain(pw.pipeline(...list).describe()));
  const change = (run) => {
    const out = plain(own);
    run(out);
    return out;
  };
  await beside("another axis unit", foreign(own, (r) => (r.input.axisUnit = "cm⁻¹")), /^x\.json was not opened: its positions are in cm⁻¹, and the axis of beer is in nm\. Nothing changed\.$/);
  await beside("another axis unit in a recipe of these very spectra", change((r) => (r.input.axisUnit = "cm-1")), /^x\.json was not opened: its positions are in cm-1, and the axis of beer is in nm\. Nothing changed\.$/);
  await beside("a window beyond these spectra", foreign(own, (r) => (r.input.window = { from: 900, to: 2600 })), /^x\.json was not opened: its window, 900–2600 nm, reaches beyond these spectra \(400–2250 nm\)\. Nothing changed\.$/);
  await beside("a window of too few points", foreign(own, (r) => (r.input.window = { from: 1100, to: 1106 })), /holds 4 variables of these spectra; a model here needs at least 10\. Nothing changed\.$/);
  await beside("a model that fills in missing values", change((r) => steps(r, pw.snv(), pw.pls({ components: 3, missingX: "em" }))), /^x\.json was not opened: PLS with missing values \(em\) gives no curve over the number of components, which the page shows\. A script can still use it: pw\.openRecipe, in the script cell\. Nothing changed\.$/);
  const together = (r) => Object.assign(r, { requires: ["several-responses"], input: { ...r.input, response: null, responseUnit: null, responses: ["Moisture", "Protein", "Fat"].map((name) => ({ name, unit: "%" })) } });
  await beside("a model of several responses", change(together), /^x\.json was not opened: it predicts 3 responses together \("Moisture", "Protein", "Fat"\), which this page does not show yet\. A script can still use it: pw\.openRecipe, in the script cell\. Nothing changed\.$/);
  await beside("... of other spectra too, in another unit", foreign(own, (r) => (together(r).input.axisUnit = "cm⁻¹")), /^x\.json was not opened: it predicts 3 responses together /);
  await beside("a model that leaves out samples without a reference value", change((r) => steps(r, pw.snv(), pw.pls({ components: 3, missingY: "omit" }))), /^x\.json was not opened: it leaves out the samples without a reference value \(missingY: "omit"\), which this page does not show yet\. A script can still use it: pw\.openRecipe, in the script cell\. Nothing changed\.$/);
  await beside("a step that needs batches, where there are none", change((r) => steps(r, pw.step("GroupCenter"), modelOf.pls(3))), /^x\.json was not opened: step 1 \(GroupCenter\) needs the batch of every sample, and beer has no batches here\. They can be set under Cross-validation\./);
  // A step that reads other columns about the samples (tools/check_columns.mjs): the page does not hand them to a recipe's steps.
  const heated = cal.withSamples([{ name: "Temperature", values: cal.ids.map((_, i) => 20 + 10 * (i % 4)) }, { name: "SampleID", values: cal.ids.map((_, i) => i >> 2) }]);
  await beside("a step that reads a column of the samples", change((r) => steps(r, pw.loadingSpaceStandardizationStep({ xExternal: heated }), modelOf.pls(3))), /^x\.json was not opened: step 1 \(LoadingSpaceStandardization\) reads “Temperature” of every sample, and the page gives the steps of a recipe the spectra and the batches, no other column of the file\. A script can still use it: pw\.openRecipe, in the script cell\. Nothing changed\.$/);
  await beside("a step that reads its groups from a column", change((r) => steps(r, pw.groupCenterStep({ groupField: "Instrument" }), modelOf.pls(3))), /^x\.json was not opened: step 1 \(GroupCenter\) reads “Instrument” of every sample, .* no other column of the file\. Written without groupField, it reads the batches\. A script can still use it/);
  await beside("a view that reads more of a sample than its spectrum", change((r) => steps(r, pw.sport({ views: [[], [pw.step("GroupCenter")]], components: [2, 1] }))), /^x\.json was not opened: view 2 of SPORT has GroupCenter, which needs more of every sample than its spectrum\. The page gives the views the spectra alone; a script can fit it\./);
  await beside("a step across the samples", change((r) => steps(r, pw.savgol({ window: 15, polyOrder: 2, dimension: 1 }), modelOf.pls(3))), /^x\.json was not opened: step 1 \(SavGol\) works across the samples, so what it makes of one depends on the others\./);
  await beside("a band beside these spectra, in steps the controls cannot show", change((r) => steps(r, pw.bandNormalize({ start: 3000, end: 3100 }), pw.snv(), modelOf.pls(2))), /^x\.json was not opened: .*3000.*400.*2250.*Nothing changed\.$/);
  await beside("steps that leave one variable", change((r) => steps(r, pw.selectFeatures({ features: [30] }), pw.mlr())), /^x\.json was not opened: its steps leave one variable, and the charts here need at least 2\. Nothing changed\.$/);
  await beside("a seed beyond the control", change((r) => Object.assign(r.validation, { method: "kfold", seed: 2 ** 40 })), /^x\.json was not opened: .*Nothing changed\.$/);
  await beside("a fitted selector", change((r) => r.steps.splice(1, 0, selector)), /^x\.json was not opened: step 2 \(VIPSelector\) keeps the variables that a fitted PLS model chose\. (?!.*patworks:).*Nothing changed\.$/s);
  await beside("a peak outside its window", change((r) => { steps(r, pw.peakNormalize({ point: 700 }), modelOf.pls(3)); r.input.window = { from: 1100, to: 1900 }; delete r.input.channels; }), /^x\.json was not opened: .*700.*Nothing changed\.$/);
  await beside("folds given sample by sample", change((r) => { r.validation = { role: "calibration", rows: 40, method: "foldIds", folds: 4, blockSize: 1, seed: 0, foldIds: Array.from({ length: 40 }, (_, i) => i % 4) }; }), /its folds are given sample by sample, which has no control on this page yet/);
  await beside("folds beyond the control", change((r) => (r.validation.folds = 25)), /it has 25 folds, and the page goes from 2 to 20\./);
  await beside("blinds of two", change((r) => (r.validation.blockSize = 2)), /its venetian blinds take 2 samples at a time; here it is one\./);
  await beside("too few samples left", change((r) => (r.selection.excluded = Array.from({ length: 36 }, (_, i) => ({ id: `C${i + 1}`, reason: "" })))), /it leaves out 36 calibration samples, and 4 would remain; a model here needs at least 6\./);
  // (Written by hand: pw.recipe() makes no such recipe. The page leaves out the functions a script would use instead.)
  const beforeClasses = (step) => change((r) => { r.steps = [plain(pw.pipeline(step, modelOf.pls(3)).describe())[0], plain(pw.pipeline(modelOf.plsda(3)).describe())[0]]; });
  await beside("a filter that learns from numbers, before a classifier", beforeClasses(pw.osc()), /^x\.json was not opened: these steps cannot be one pipeline: OSC is not available in PLS-DA: it learns its directions from a numeric response, and a PLS-DA pipeline is fitted on class labels\. EPO and GLSW \(which learn no response\) may stay\. Nothing changed\.$/);
  await beside("a selector that learns from numbers, before a classifier", beforeClasses(pw.carsSelector()), /^x\.json was not opened: these steps cannot be one pipeline: CARSSelector is not available in PLS-DA: (?!.*Use spaSelector).*which the classifier never sees\. Nothing changed\.$/);
  await beside("no JSON", "not a recipe", /^x\.json was not opened: (?!.*patworks:).*Nothing changed\.$/s);
  await beside("another kind of file", { schema: "patworks.analysis", version: 4 }, /^x\.json was not opened: .*Nothing changed\.$/s);
  await beside("a newer version", change((r) => (r.version = 99)), /^x\.json was not opened: .*Nothing changed\.$/s);
  await beside("cut points of another reference value", foreign(own, (r) => {
    steps(r, pw.snv(), modelOf.plsda(3));
    Object.assign(r.input, { response: null, responseUnit: null, classes: { name: "class", order: ["low", "high"] } });
    r.classDefinition = { token: "cut:12", from: "protein", unit: "%", cuts: [12] };
  }), /its classes are cut points on protein \(%\), and the reference value here is original extract \(% Plato\)\. Choose the classes here by hand, under Classes\./);
  await beside("classes of a column, where there is none", foreign(own, (r) => {
    steps(r, pw.snv(), modelOf.plsda(3));
    Object.assign(r.input, { response: null, responseUnit: null, classes: { name: "variety", order: ["a", "b"] } });
  }), /it needs a column of classes \(“variety”\), and beer has none\./);
  // Errors weighed in a way that this study has not.
  const weighed = async (weighting) => (await openRecipe(page, change((r) => (r.evaluation.weighting = weighting)), "weighed.json"), (await card(page)).notes.filter((note) => /weighs/.test(note)));
  check("errors weighed by batch, where there are none: opened, and said", [await weighed("equal-batch"), await weighed("mean-batch"), await weighed("by mood"), await weighed("equal-row")], [["It weighs its errors otherwise (every batch equal). Here: every row equal, as beer has no batches."], ["It weighs its errors otherwise (mean of batch errors). Here: every row equal, as beer has no batches."], ["It weighs its errors otherwise (“by mood”). Here: every row equal."], []]);
  await openRecipe(page, change((r) => (r.validation.wholeGroups = "Lot")), "whole.json");
  check("a script that refuses folds that cut a group: opened, and said", (await card(page)).notes.filter((note) => /cut a group/.test(note)), ["Its script refuses folds that cut a group. The page keeps batches whole where they are set under Cross-validation."]);
  // Hostile text is text.
  await openRecipe(page, foreign(own, (r) => { r.study.name = "<img src=x onerror=alert(1)>"; r.input.response = "<b>protein</b>"; }), "<i>name</i>.json");
  check("texts of a file are shown as text", await page.evaluate(() => [document.querySelectorAll("#recipe-card img, #recipe-card b, #recipe-card i:not([data-room]), #file-status i").length, document.getElementById("recipe-title").textContent, /<img src=x/.test(document.getElementById("recipe-notes").textContent)]), [0, "Recipe from <i>name</i>.json", true]);
  // The other way round.
  await page.setInputFiles("#analysis-open", { name: "own.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(own)) });
  await page.waitForFunction(() => /own\.json/.test(document.getElementById("file-status").textContent));
  check("a recipe given to Open analysis…: where to open it", await status(page), "own.json is a recipe, not a saved analysis: open it with Open recipe…. Nothing changed.");
  await context.close();
});

section("a fit that fails", async () => {
  const context = await newContext();
  let page = await go(context, "/?pre=msc&lv=5&from=1000&to=1800");
  await exclude(page, "C7");
  const own = await recipeOf(page);
  const other = { ...plain(own), selection: { ...own.selection, excluded: [{ id: "C1", reason: "wet" }, { id: "C2", reason: "" }] }, steps: plain(pw.pipeline(pw.snv(), modelOf.pls(3)).describe()) };
  await openRecipe(page, own, "first.json");
  const slow = (values) => page.evaluate((v) => globalThis.patworksPage.slowWorker(v), values);
  let before = await everything(page);
  await slow({ delay: 60000 });
  await give(page, other, "stopped.json");
  await page.waitForFunction(() => globalThis.patworksPage.recipe()?.fitting && globalThis.patworksPage.engine().busy);
  check("while it is fitted the card says so, and offers Stop only", await page.evaluate(() => [document.getElementById("recipe-text").textContent, [...document.querySelectorAll("#recipe-card button")].filter((b) => b.offsetParent).map((b) => b.textContent)]), ["Fitting its model…", ["Stop"]]);
  await slow({});
  await page.click("#recipe-stop");
  let said = await settled(page);
  check("stopped: everything is as it was, the card of the recipe before too", [said, alike(await everything(page), before)], ["stopped.json was not opened: its fit was stopped. Nothing changed.", true]);
  // Another setting chosen while the recipe is fitted: its fit takes the place of the recipe's, and Stop ends both.
  const steps = { ...other, steps: plain(pw.pipeline(...DS2, modelOf.pls(6)).describe()) };
  const controls = () => page.evaluate(() => [document.getElementById("recipe-steps").offsetParent !== null, document.getElementById("pre-scatter").offsetParent !== null, document.getElementById("model").disabled]);
  const fits = () => page.waitForFunction(() => globalThis.patworksPage.recipe()?.fitting && globalThis.patworksPage.engine().busy);
  for (const [name, recipe] of [["controls", other], ["steps", steps]]) {
    await slow({ delay: 60000 });
    await give(page, recipe, `${name}.json`);
    await fits();
    await page.selectOption("#lv", "3");
    await slow({});
    await page.click("#recipe-stop");
    said = await settled(page);
    check(`stopped after another number of components was chosen (${name}): all of it goes back, and the controls are on screen`, [said, alike(await everything(page), before), await controls()], [`${name}.json was not opened: its fit was stopped. Nothing changed.`, true, [false, true, false]]);
  }
  await slow({ delay: 900, watchdog: 400 });
  await give(page, steps, "slower.json");
  await fits();
  await page.selectOption("#lv", "3");
  await page.waitForFunction(() => globalThis.patworksPage.engine().timeouts > 1, null, { timeout: 30000 }); // (the recipe's own fit, then that one)
  await slow({});
  said = await settled(page);
  check("... and when that fit is too slow", [says(said, /^slower\.json was not opened: it was stopped after \S+ s in the worker\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  // Without a Stop its settings stay, with what was chosen; what the card says is so.
  const during = async (name, change) => {
    await slow({ delay: 900 });
    await give(page, steps, name);
    await fits();
    const seen = await controls();
    await change();
    said = await settled(page);
    await slow({});
    const { text: words, notes } = await card(page);
    return [seen, said, words, notes.some((note) => /They are listed under Preprocessing/.test(note)), await page.evaluate(() => { const { recipe, lv, excluded } = globalThis.patworksPage.state(); return [recipe?.name ?? null, lv, excluded.map(({ id }) => id)]; })];
  };
  check("its steps are on screen while it is fitted, not controls that would do nothing; another count chosen then is fitted", await during("three.json", () => page.selectOption("#lv", "3")), [[true, false, true], "Opened three.json, but the settings were changed before it was fitted.", "Its settings were taken over, but its own model was not fitted.", true, ["three.json", 3, ["C1", "C2"]]]);
  await openRecipe(page, own, "first.json");
  check("... and when it is left then, the card does not say that its steps are in use", await during("left.json", () => page.click("#recipe-leave")), [[true, false, true], "Opened left.json, but the settings were changed before it was fitted.", "Its steps are not in use: they were left before its model was fitted.", false, [null, 6, ["C1", "C2"]]]);
  // Its model is fitted, and its exclusions wait for the log, which another tab holds.
  const holder = await context.newPage();
  await holder.goto(`${origin}/sw.js`);
  const waiting = async (name, change, begin = () => give(page, steps, name)) => {
    await holder.evaluate(() => new Promise((held) => void navigator.locks.request("patworks-online:beer", () => (held(), new Promise((release) => (globalThis.release = release))))));
    const drawn = await page.evaluate(() => globalThis.patworksPage.engine().drawn);
    await begin();
    await page.waitForFunction((n) => globalThis.patworksPage.engine().drawn > n, drawn);
    await change();
    await holder.evaluate(() => globalThis.release());
    said = await settled(page);
    const shown = await card(page);
    return [said, shown?.text, shown?.undo, await page.evaluate(() => { const { recipe, cvMethod, excluded } = globalThis.patworksPage.state(); return [recipe?.name ?? null, cvMethod, excluded.map(({ id }) => id)]; })];
  };
  await openRecipe(page, own, "first.json");
  check("a setting changed while its exclusions wait for the log of another tab: not said to be the recipe's, and no Undo", await waiting("waits.json", () => page.selectOption("#cv-method", "contiguous")), ["Opened waits.json, but the settings were changed before its exclusions were logged.", "Its settings were taken over, and then changed.", false, ["waits.json", "contiguous", ["C1", "C2"]]]);
  await openRecipe(page, own, "first.json");
  check("... its steps left meanwhile: not said to be in use", await waiting("gone.json", () => page.click("#recipe-leave")), ["Opened gone.json, but the settings were changed before its exclusions were logged.", "Its steps are not in use: they were left before its exclusions were logged.", false, [null, "venetian", ["C1", "C2"]]]);
  await openRecipe(page, own, "first.json");
  check("... nothing changed meanwhile: opened, with Undo", await waiting("stays.json", () => {}), ["Opened stays.json: recipe stays.json (SavGol + SNV), 1000–1800 nm, 6 LV, venetian blinds (5 folds), without C1, C2.", "recipe stays.json (SavGol + SNV), 1000–1800 nm, 6 LV, venetian blinds (5 folds), without C1, C2", true, ["stays.json", "venetian", ["C1", "C2"]]]);
  const twice = (first, second = {}) => async () => {
    const { drawn } = await page.evaluate(() => globalThis.patworksPage.engine());
    await slow(first);
    await page.selectOption("#cv-method", "contiguous");
    if (!first.delay) await page.waitForFunction((n) => globalThis.patworksPage.engine().drawn > n, drawn);
    await slow(second);
    await page.selectOption("#cv-method", "venetian");
    if (!second.delay) await page.waitForFunction((n) => globalThis.patworksPage.engine().drawn > n + 1, drawn);
  };
  const itsOwn = "recipe back.json (SavGol + SNV), 1000–1800 nm, 6 LV, venetian blinds (5 folds), without C1, C2";
  for (const [what, change] of [["the model of the recipe still on screen", twice({ delay: 900 }, { delay: 900 })], ["both fits over", twice({})]]) {
    await openRecipe(page, own, "first.json");
    const got = await waiting("back.json", change);
    await slow({});
    check(`... a setting changed and changed back meanwhile, ${what}: they are the recipe's, with Undo`, [...got, (await card(page)).undo], [`Opened back.json: ${itsOwn}.`, itsOwn, true, ["back.json", "venetian", ["C1", "C2"]], true]);
  }
  await openRecipe(page, own, "first.json");
  const between = await waiting("between.json", twice({}, { delay: 900 }));
  await slow({});
  check("... and with the model of the other setting on screen, which is not said to be the recipe's", between.slice(0, 3), ["Opened between.json, but the settings were changed before its exclusions were logged.", "Its settings were taken over, and then changed.", false]);
  await openRecipe(page, own, "first.json");
  await waiting("stays.json", () => {});
  check("... a setting changed while the exclusions of its Undo wait: the settings from before are not said to be back", (await waiting("", () => page.selectOption("#cv-method", "contiguous"), () => page.evaluate((start) => ((document.getElementById("file-status").textContent = start), document.getElementById("recipe-undo").click()), START)))[0], "stays.json is undone, and the settings were changed meanwhile.");
  await holder.close();
  await openRecipe(page, own, "first.json");
  before = await everything(page);
  await slow({ delay: 3000, watchdog: 300 });
  const timeouts = await page.evaluate(() => globalThis.patworksPage.engine().timeouts);
  await give(page, other, "slow.json");
  await page.waitForFunction((n) => globalThis.patworksPage.engine().timeouts > n, timeouts, { timeout: 30000 });
  await slow({});
  said = await settled(page);
  check("too slow: everything is as it was", [says(said, /^slow\.json was not opened: it was stopped after \d+ s in the worker\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  check("... and the page works on", [says(await openRecipe(page, other, "again.json"), /^Opened again\.json: SNV/), await page.evaluate(() => globalThis.patworksPage.state().excluded.map(({ id }) => id))], [true, ["C1", "C2"]]);
  await undo(page);

  // The log of the exclusions cannot be written.
  await page.evaluate(() => {
    const { setItem } = Storage.prototype;
    globalThis.fill = (full) => (Storage.prototype.setItem = full ? () => { throw new DOMException("full", "QuotaExceededError"); } : setItem);
  });
  before = await everything(page);
  await page.evaluate(() => globalThis.fill(true));
  said = await openRecipe(page, other, "full.json");
  await page.evaluate(() => globalThis.fill(false));
  check("no room for its exclusions: everything is as it was", [says(said, /^full\.json was not opened: this browser's storage is full or unavailable.*Nothing changed\.$/), alike(await everything(page), before)], [true, true]);

  // Fewer rows than it needs components, or folds.
  await openCsv(page, csv({ rows: { calibration: 8, test: 3 }, each: 20 }), "small.csv");
  before = await everything(page);
  said = await openRecipe(page, foreign(own, (r) => { r.steps = plain(pw.pipeline(pw.snv(), modelOf.pls(9)).describe()); }), "nine.json");
  check("more folds than there are rows: refused", [says(await openRecipe(page, foreign(own, (r) => (r.validation.folds = 12)), "twelve.json"), /^twelve\.json was not opened: its cross-validation needs at least 12 calibration samples, and small\.csv has 8\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  check("more components than these rows allow: refused, never fewer in silence", [says(said, /^nine\.json was not opened: it needs 9 latent variables, and these rows allow \d\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  await context.close();
});

// ---------------------------------------------------------------- recipes that the controls cannot show
const reference = JSON.parse(readFileSync(new URL("fixtures/recipe_reference.json", import.meta.url), "utf8"));
const derivative = pw.savgol({ window: 15, polyOrder: 2, derivative: 1 });
const study = pw.datasets.fromJSON(beer);
const lowHigh = (data) => pw.datasets.withClasses(data, (row) => (row.reference >= 11 ? "high" : "low"), { name: "original extract class" });
const whole = [beer.axis[0], beer.axis.at(-1)];
const CLASSIFIERS = ["plsda", "simca", "knn", "discriminantAnalysis"];
/** pw.recipe() of these steps on beer, as a script writes it. */
const scripted = (list, { window = whole, validation = { method: "venetian", folds: 5 }, excluded = [] } = {}) => {
  const template = pw.pipeline(...list);
  const classes = CLASSIFIERS.includes(list.at(-1).op);
  const data = study.window(...window);
  const out = plain(pw.recipe({ study: classes ? lowHigh(data) : data, window, template, validation }));
  if (excluded.length) out.selection.excluded = excluded.map((id) => ({ id, reason: "" }));
  if (classes) out.classDefinition = { token: "cut:11", from: "original extract", unit: "% Plato", cuts: [11] };
  return out;
};
const details = (page) => page.evaluate(() => globalThis.patworksPage.details());
const same = (a, b) => (a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]))) || [Array.from(a).slice(0, 2), Array.from(b).slice(0, 2), a.length, b.length];
const close9 = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Math.abs(v - b[i]) <= 1e-9 * Math.max(1, Math.abs(b[i])));
/** What Run it here says of the code on screen. */
const ran = async (page) => {
  await page.evaluate(() => ((document.getElementById("code-status").textContent = ""), document.getElementById("code-run").click()));
  await page.waitForFunction(() => /^(Same|Different|The API)/.test(document.getElementById("code-status").textContent), null, { timeout: 60000 });
  return text(page, "code-status");
};
/** A run of the Model checks card (perm, ipls, grid): what it says at the end. */
const runCheck = async (page, id) => {
  await page.evaluate((name) => ((document.getElementById(`${name}-status`).textContent = "(asked)"), document.getElementById(`${name}-run`).click()), id);
  await page.waitForFunction((name) => /^(Done|The |Not )/.test(document.getElementById(`${name}-status`).textContent), id, { timeout: 60000 });
  return text(page, `${id}-status`);
};
const DS2 = [derivative, pw.snv()];
/** Give the study batches in the page: runs of five rows. */
const giveBatches = async (page) => {
  await page.click("#batch-offer");
  await page.waitForSelector("#batch-source");
  await page.selectOption("#batch-source", "runs");
  await page.fill("#batch-given", "5");
  await page.waitForFunction(() => /^12 batches/.test(document.getElementById("batch-preview").textContent));
  await page.click("#batch-apply");
  await page.waitForFunction(() => globalThis.patworksPage.numbers()?.batch);
  await idle(page);
};

section("steps the controls cannot show", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&lv=5");
  const cases = {
    "a derivative, then SNV": [[...DS2, pw.pls({ components: 6, scale: false })], 4],
    "SNV twice, PCR": [[pw.snv(), pw.snv(), pw.pcr({ components: 5 })], 3],
    "scaled PLS without steps": [[pw.pls({ components: 4, scale: true })]],
    "SIMPLS": [[pw.snv(), pw.pls({ components: 4, algorithm: "simpls" })], 2],
    "PCR without an intercept": [[pw.snv(), pw.pcr({ components: 4, fitIntercept: false })]],
    "twelve components": [[pw.snv(), pw.pls({ components: 12, scale: false })]],
    "variables chosen in every fold (CARS)": [[pw.snv(), pw.step("CARSSelector", { seed: 1 }), pw.pls({ components: 3 })]],
    "PCA before PLS": [[pw.snv(), pw.pca({ numComponents: 5 }), pw.pls({ components: 3 })]],
    "band features": [[pw.spectralBandFeatures({ bands: [[1100, 1200], [1300, 1500]], measures: ["area", "height"] }), pw.pls({ components: 2 })]],
    "a measured background": [[pw.backgroundFit({ background: study.select([study.ids[0]]), nonNegativeScale: false }), pw.pls({ components: 3 })]],
    "BEADS, the peaks alone": [[pw.beads({ solver: "pcg", cutoff: 0.01, lambdas: [0.02, 0.2, 0.16], maxIterations: 4, output: "denoised" }), pw.snv(), pw.pls({ components: 3 })]],
    // (Steps that the engine's own loops do not take: the curve is there all the same.)
    "a registration before PLS": [[pw.spectralRegistration({ maxShift: 6 }), pw.snv(), pw.pls({ components: 5, scale: false })], 3, { window: [1100, 1800], excluded: ["C3"] }],
    "a registration before PCR": [[pw.snv(), pw.spectralRegistration({ maxShift: 6 }), pw.pcr({ components: 4 })], 2, { window: [1100, 1800] }],
    "another axis": [[pw.interpolateAxisStep({ commonXAxis: Array.from({ length: 60 }, (_, k) => 1105 + 10 * k) }), pw.pls({ components: 4 })], 3, { window: [1100, 1800] }],
    "VSN": [[pw.vsn({ numParameters: 3, numCouples: 40, numIterations: 60, seed: 5 }), pw.pls({ components: 3 })]],
    "a window, shuffled folds, samples left out": [[pw.snipBaseline({ maxHalfWidth: 40 }), pw.msc(), pw.pls({ components: 4 })], 3, { window: [1100, 1900], validation: { method: "kfold", folds: 6, seed: 3 }, excluded: ["C3", "C17"] }],
  };
  for (const [name, [list, lv = list.at(-1).components, options = {}]] of Object.entries(cases)) {
    const { window = whole, validation = { method: "venetian", folds: 5 }, excluded = [] } = options;
    const recipe = scripted(list, options);
    const said = await openRecipe(page, recipe, "steps.json");
    if (lv !== list.at(-1).components) await choose(page, "lv", String(lv));
    const all = study.window(...window);
    const calibration = all.role("calibration");
    const cal = excluded.length ? calibration.select(calibration.ids.filter((id) => !excluded.includes(id))) : calibration;
    const cv = await pw.crossValidate(pw.pipeline(...list), cal, validation);
    const fitted = await pw.pipeline(...list.slice(0, -1), { ...list.at(-1), components: lv }).fit(cal);
    const [n, d] = [await numbers(page), await details(page)];
    const vip = list.at(-1).op === "pls1" && list.at(-1).algorithm === undefined ? await fitted.vip() : null;
    check(`${name}: the page has the numbers of crossValidate, fit, predict and vip, bit for bit`, [
      says(said, /^Opened steps\.json: recipe steps\.json \(/), same([n.rmsecv], [cv.rmsecv[lv - 1]]), same(n.outOfFold, cv.outOfFold[lv - 1]), same(n.testPredictions, (await fitted.predict(all.role("test"))).values),
      same(d.coef, fitted.coef), Object.is(d.intercept, fitted.intercept), vip ? same(d.vip, vip.vip ?? vip.scores ?? vip) : true, n.lv,
    ], [true, true, true, true, true, true, true, lv]);
    const asNew = [];
    for (const id of excluded) asNew.push((await fitted.predict(calibration.select([id]))).values[0]);
    if (excluded.length) check("... and of the samples left out, as new ones", [n.excludedIds, same(n.excludedPredictions, asNew)], [excluded, true]);
    fitted.dispose();
    check("... Run it here agrees, and the recipe is written again with its steps", [says(await ran(page), /^Same results: .* largest difference from the plots 0\.0e\+0/), (await recipeOf(page)).steps], [true, plain(pw.pipeline(...list.slice(0, -1), { ...list.at(-1), components: lv }).describe())]);
  }
  for (const [name, list] of [["derivative-snv-pls", [...DS2, pw.pls({ components: 4, scale: false })]], ["snv-snv-pcr", [pw.snv(), pw.snv(), pw.pcr({ components: 3 })]]]) {
    await openRecipe(page, scripted(list), "steps.json");
    const [n, wanted] = [await numbers(page), reference[name]];
    check(`${name}: the numbers of an independent NumPy calculation (1e-9)`, [close9([n.rmsecv, n.rmsep], [wanted.rmsecv.at(-1), wanted.rmsep]), close9(n.outOfFold, wanted.outOfFold), close9(n.testPredictions, wanted.test)], [true, true, true]);
  }
  // PLS-DA: the classes predicted, and the curve.
  const list = [...DS2, pw.plsda({ components: 5 })];
  await openRecipe(page, scripted(list), "classes.json");
  await choose(page, "lv", "3");
  const cal = lowHigh(study).role("calibration");
  const cv = await pw.crossValidate(pw.pipeline(...list), cal, { method: "venetian", folds: 5 });
  const seen = await page.evaluate(() => globalThis.patworksPage.classes());
  check("PLS-DA: Run it here agrees (every class, every measure), and the recipe is written again", [says(await ran(page), /^Same results: 220 class predictions .* 0 different; largest difference in the accuracy, balanced accuracy and MCC 0\.0e\+0/), (await recipeOf(page)).steps.map(({ op }) => op), (await recipeOf(page)).classDefinition.token], [true, ["SavGol", "snv", "plsda"], "cut:11"]);
  check("... its classes stay a choice of the page, and no regression can be chosen", [seen !== null, cv.curve.balancedAccuracy.length, await page.evaluate(() => [...document.querySelectorAll("#class-source option")].filter((o) => !o.disabled).map((o) => o.value))], [true, 5, ["cut"]]);
  await context.close();
});

section("in the place of the controls", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&cv=kfold&folds=6&seed=2&lv=4");
  await leaveOut(page, 1400, 1500);
  const was = [await numbers(page), await recipeOf(page), await page.evaluate(() => globalThis.patworksPage.state())];
  await openRecipe(page, scripted([...DS2, pw.pls({ components: 12, scale: false })]), "steps.json");
  const shown = () => page.evaluate(() => ({
    list: [...document.querySelectorAll("#recipe-steps li")].map((e) => e.textContent), title: document.getElementById("recipe-steps-title")?.textContent ?? null, controls: document.getElementById("pre-scatter").offsetParent !== null,
    model: document.getElementById("model").disabled, counts: [...document.querySelectorAll("#lv option")].map((o) => o.value).join(), note: document.getElementById("tile-lv-note").textContent.split(";")[0],
  }));
  check("the steps are listed, with every option, and the preprocessing and the model cannot be set", await shown(), {
    list: ["SavGol: window 15, poly order 2, derivative 1, padding mode nearest, dimension 2", "SNV: ddof 0", "PLS: 12 latent variables, center yes, scale no"], title: "Recipe from steps.json", controls: false, model: true, counts: "1,2,3,4,5,6,7,8,9,10,11,12", note: "from the recipe",
  });
  check("... with the reason", says(await text(page, "recipe-steps"), /Step 2 \(SNV\) comes after step 1 \(SavGol\)/));
  check("the variables left out before are back in, logged, and said", [await page.evaluate(() => globalThis.patworksPage.state().excludedRanges), says((await card(page)).notes.join(" "), /Opening it changed what is left out, as logged: restored 1400–1500 nm\./)], [[], true]);
  await page.evaluate(() => ((document.getElementById("range-from").value = 1400), (document.getElementById("range-to").value = 1500), document.getElementById("exclude-range-button").click()));
  await idle(page);
  check("no variables can be left out beside its steps, and the page says why", [await page.evaluate(() => globalThis.patworksPage.state().excludedRanges), says(await text(page, "curation-status"), /^Not excluded: the recipe in use has its own choice of variables\./)], [[], true]);
  await choose(page, "lv", "11");
  check("another number of components: set by the person", (await shown()).note, "set by you");
  await choose(page, "lv", "12");
  await choose(page, "folds", "").catch(() => {});
  await undo(page);
  check("Undo: controls, exclusions and numbers are back", [await numbers(page), await recipeOf(page), (await shown()).controls, (await shown()).model], [was[0], was[1], true, false]);
  await openRecipe(page, scripted([...DS2, pw.pcr({ components: 12 })]), "steps.json");
  await click(page, "recipe-leave");
  const left = await page.evaluate(() => globalThis.patworksPage.state());
  check("Use the controls instead: the preprocessing they had, with the recipe's model and at most ten components", [left.recipe, left.preprocess, left.model, left.lv, (await shown()).controls, (await shown()).title, says(await status(page), /^The recipe steps\.json is no longer in use: the preprocessing is the one of the controls, MSC, with 10 principal components\.$/)], [null, "msc", "pcr", 10, true, null, true]);
  // Computed features.
  await openRecipe(page, scripted([pw.spectralBandFeatures({ bands: [[1100, 1200], [1300, 1500]], measures: ["area", "height"] }), pw.pls({ components: 2 })]), "bands.json");
  await click(page, "view-model");
  const download = async (id) => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.evaluate((name) => document.querySelector(`button[data-export="${name}"]`).click(), id)]);
    return [file.suggestedFilename(), readFileSync(await file.path(), "utf8").trim().split("\n")];
  };
  const [name, lines] = await download("coefficients");
  check("features: coefficients and VIP by their names", [lines[0], lines.slice(1).map((line) => line.split(",")[0]), /^patworks-beer-recipe-[0-9a-f]{8}-2lv-400-2250nm-/.test(name)], ["feature,coefficient,vip,vip_above_1,intercept", ["Band1_area", "Band1_height", "Band2_area", "Band2_height"], true]);
  await page.locator("#chart-spectra").scrollIntoViewIfNeeded();
  const plot = await page.locator("#chart-spectra").boundingBox();
  const across = (x) => page.mouse.move(plot.x + x * plot.width, plot.y + plot.height / 2, { steps: 3 });
  await across(0.3);
  await page.mouse.down();
  await across(0.7);
  await page.mouse.up();
  await idle(page);
  check("... the model view shows them, and dragging there sets no window", await page.evaluate(() => {
    const { from, to } = globalThis.patworksPage.state();
    return [from, to, document.getElementById("spectra-hint").textContent.startsWith("What the model sees: 4 features that the recipe's steps compute")];
  }), [400, 2250, true]);
  // A split by what the model sees would keep the preprocessing as a token.
  await click(page, "view-raw");
  await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.click("#split-preview");
  check("a split by the spectra as modelled: refused, with what to choose", says(await text(page, "split-status"), /The model on screen uses the steps of a recipe\. Measure the distances on the spectra as in the file/));
  await page.selectOption("#split-space", "file");
  await page.click("#split-preview");
  await applySplitCard(page, { blind: false });
  check("... by the spectra as in the file: applied, and the recipe stays in use", [await page.evaluate(() => [Boolean(globalThis.patworksPage.split().split), globalThis.patworksPage.state().recipe?.name])], [[true, "bands.json"]]);
  // Another study: the recipe goes.
  await openCsv(page, csv(), "extract.csv");
  check("another study opens with the controls", [await page.evaluate(() => globalThis.patworksPage.state().recipe), (await shown()).controls, (await shown()).model], [null, true, false]);
  await context.close();
});

// ---------------------------------------------------------------- models that the controls do not have
const snv = () => pw.snv();
const OTHERS = {
  "MLR": [pw.selectFeatures({ features: [10, 60, 150, 250] }), pw.mlr()],
  "k-NN regression": [snv(), pw.knnRegression({ neighbors: 4 })],
  "Huber PLS": [snv(), pw.huberPls({ components: 3 })],
  "kernel PLS": [snv(), pw.kernelPls({ components: 3 })],
  "locally weighted PLS": [snv(), pw.locallyWeightedPls({ components: 3 })],
  "LS-SVM": [snv(), pw.lssvm({})],
  "SPORT": [pw.sport({ views: [[pw.snv()], [derivative]], components: [2, 2] })],
  "CLS": [pw.cls()],
  "PACLS": [pw.msc(), pw.pacls()],
  "SIMCA": [snv(), pw.simca({})],
  "k-NN": [snv(), pw.knn({})],
  "discriminant analysis": [snv(), pw.pca({ numComponents: 4 }), pw.discriminantAnalysis({})],
};
const NEAR = { window: [1100, 1800] };
/** What the page shows of the cards: titles and hints; of each empty one, whether a drawing or a list is still in it. */
const cards = (page) => page.evaluate(() => {
  const seen = (e) => Boolean(e?.offsetParent);
  const empty = [...document.querySelectorAll(".no-view")].filter(seen);
  return {
    empty: empty.map((card) => [card.querySelector(".no-view-why h2")?.textContent ?? card.querySelector("h2").textContent, card.querySelector(".no-view-why p")?.textContent ?? card.querySelector(".hint").textContent]),
    rest: empty.flatMap((card) => [...card.querySelectorAll("canvas, .legend, details")].filter(seen).map((e) => e.id || e.className)),
    odd: [...document.querySelectorAll("main .card, main .tile, #table-lv, #table-test")].map((e) => e.textContent).filter((words) => /NaN|undefined|\[object|null/.test(words)).map((words) => words.slice(0, 200)),
    tile: ["tile-lv-label", "tile-lv", "tile-lv-note", "ctile-lv-label", "ctile-lv", "ctile-lv-note"].filter((id) => seen(document.getElementById(id))).map((id) => document.getElementById(id).textContent),
    count: [document.getElementById("lv").disabled, document.getElementById("lv").selectedOptions[0].textContent, document.getElementById("model").selectedOptions[0].textContent.toLowerCase()],
  };
});

section("other models", async () => {
  const context = await newContext();
  const page = await go(context);
  const plainCards = await cards(page);
  for (const [name, list] of Object.entries(OTHERS)) {
    const classifier = CLASSIFIERS.includes(list.at(-1).op);
    const excluded = ["C3", "C17"];
    const said = await openRecipe(page, scripted(list, { ...NEAR, excluded }), "other.json");
    const all = (classifier ? lowHigh(study.window(1100, 1800)) : study.window(1100, 1800));
    const calibration = all.role("calibration");
    const cal = calibration.select(calibration.ids.filter((id) => !excluded.includes(id)));
    const [test, template] = [all.role("test"), pw.pipeline(...list)];
    const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
    const fitted = await template.fit(cal);
    const predicted = await fitted.predict(test);
    const evaluation = await pw.evaluate(test, predicted);
    const n = await numbers(page);
    if (classifier) {
      const label = (value) => value ?? "";
      const own = calibration.ids.flatMap((id, i) => (excluded.includes(id) ? [] : [n.calibration[i]]));
      const asNew = [];
      for (const id of excluded) asNew.push(label((await fitted.predict(calibration.select([id]))).labels[0]));
      check(`${name}: the classes and measures of the API, bit for bit, of the samples left out too`, [
        says(said, /^Opened other\.json/), same(own, cv.predictions.labels.map(label)), same(n.test, predicted.labels.map(label)), same([n.cv.accuracy[0], n.cv.balancedAccuracy[0], n.cv.mcc[0]], [cv.metrics.accuracy, cv.metrics.balancedAccuracy, cv.metrics.mcc]),
        same([n.testMetrics.accuracy, n.testMetrics.balancedAccuracy, n.testMetrics.mcc], [evaluation.accuracy, evaluation.balancedAccuracy, evaluation.mcc]), same(calibration.ids.flatMap((id, i) => (excluded.includes(id) ? [n.calibration[i]] : [])), asNew),
      ], [true, true, true, true, true, true]);
      // What the classes were decided from, of each sample for its own class: from a fit of every fold here.
      const score = (p, truth) => truth.map((cls, i) => {
        const [k, width] = [p.classes.indexOf(cls), p.classes.length];
        const row = (values) => Array.from({ length: width }, (_, j) => values[i * width + j]);
        return p.probabilities ? row(p.probabilities)[k] - Math.max(...row(p.probabilities).filter((_, j) => j !== k)) : Math.log10(Math.max(row(p.reducedQ)[k], row(p.reducedT2)[k]));
      });
      const folds = [];
      for (let f = 0; f < 5; f++) {
        const part = (inside) => cal.select(cal.ids.filter((_, i) => (cv.foldIds[i] === f) === inside));
        const fold = await template.fit(part(false));
        const held = part(true);
        score(await fold.predict(held), held.classes).forEach((value, i) => folds.push([held.ids[i], value]));
        fold.dispose();
      }
      const byId = new Map(folds);
      // (SIMCA's are logarithms, whose last digit is the browser's own.)
      const equal = predicted.probabilities ? same : (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1e-12);
      check("... and the class scores: those of a fit of every fold, and of the model for test beers", [equal(calibration.ids.flatMap((id, i) => (excluded.includes(id) ? [] : [n.own.cal[i]])), cal.ids.map((id) => byId.get(id))), equal(n.own.test, score(predicted, test.classes))], [true, true]);
    } else {
      const asNew = [];
      for (const id of excluded) asNew.push((await fitted.predict(calibration.select([id]))).values[0]);
      check(`${name}: the numbers of the API, bit for bit, of the samples left out too`, [says(said, /^Opened other\.json/), same([n.rmsecv, n.rmsep], [cv.rmse, evaluation.rmse]), same(n.outOfFold, cv.predictions.values), same(n.testPredictions, predicted.values), same(n.excludedPredictions, asNew)], [true, true, true, true, true]);
    }
    fitted.dispose();
    const seen = await cards(page);
    const titles = classifier ? ["Choosing the number of components"] : ["Choosing the number of components", "Outliers: Q residual against Hotelling T²", ...(name === "MLR" ? [] : ["Regression coefficients"]), "Sample diagnostics: leverage, studentized residuals, Cook's distance", "Model checks", "Calibration transfer"];
    check("... each card that is empty says why, and nothing else is in it", [seen.empty.map(([title]) => title), seen.empty.filter(([, why]) => !why.startsWith(`Empty with ${name}: `)), seen.rest, seen.odd, seen.tile[0], seen.count], [titles, [], [], [], "Model", [true, "as in the recipe", name.toLowerCase()]]);
    check("... Run it here agrees, and the recipe is written again", [says(await ran(page), classifier ? /^Same results: .* 0 different; largest difference in the accuracy, balanced accuracy and MCC 0\.0e\+0/ : /^Same results: .* largest difference from the plots 0\.0e\+0/), (await recipeOf(page)).steps], [true, plain(template.describe())]);
  }
  // Steps that need the unit of the axis, which the page knows of its study.
  for (const [what, list] of [
    ["spectralRegistration()", [pw.spectralRegistration({ maxShift: 6 }), snv(), pw.huberPls({ components: 3 })]],
    ["spectralRegistration() in a view of sport()", [pw.sport({ views: [[pw.spectralRegistration({ maxShift: 6 })], [derivative]], components: [2, 1] })]],
    ["interpolateAxisStep()", [pw.interpolateAxisStep({ commonXAxis: Array.from({ length: 60 }, (_, k) => 1105 + 10 * k) }), pw.huberPls({ components: 3 })]],
    ["piecewiseSpectralRegistration() before a classifier", [pw.savgol({ window: 51, polyOrder: 2, derivative: 1 }), pw.piecewiseSpectralRegistration({ anchorWindows: [[1120, 1180], [1290, 1350]], maxShift: 30, minProminence: 0 }), pw.knn({})]],
  ]) {
    const classifier = CLASSIFIERS.includes(list.at(-1).op);
    const said = await openRecipe(page, scripted(list, NEAR), "aligned.json");
    const all = classifier ? lowHigh(study.window(1100, 1800)) : study.window(1100, 1800);
    const [template, cal] = [pw.pipeline(...list), all.role("calibration")];
    const cv = await pw.crossValidate(template, cal, { method: "venetian", folds: 5 });
    const predicted = await (await template.fit(cal)).predict(all.role("test"));
    const n = await numbers(page);
    check(`${what}: opened, with the numbers of the API, bit for bit`, [says(said, /^Opened aligned\.json/), classifier ? same(n.calibration, cv.predictions.labels.map((v) => v ?? "")) : same(n.outOfFold, cv.predictions.values), classifier ? same(n.test, predicted.labels.map((v) => v ?? "")) : same(n.testPredictions, predicted.values)], [true, true, true]);
    check("... and Run it here agrees", says(await ran(page), /^Same results: /));
  }
  await click(page, "recipe-leave");
  const after = await cards(page);
  check("the controls again: PLS-DA after a classifier, and every card as it is", [await page.evaluate(() => globalThis.patworksPage.state().model), after.empty, after.odd, after.tile[0], await text(page, "class-scores-title"), await text(page, "class-cv-title"), await text(page, "class-note-title"), says(await status(page), /with PLS-DA, which chooses its number of latent variables\.$/)], ["plsda", [], [], "Latent variables", "PLS-DA scores by class", "Choosing the latent variables", "Not shown for PLS-DA", true]);
  await openRecipe(page, scripted(OTHERS["Huber PLS"], NEAR), "huber.json");
  await click(page, "recipe-leave");
  check("... PLS after a regression model, with the count it chooses", [await page.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().lv]), (await cards(page)).empty, (await cards(page)).tile[0], (await cards(page)).count[0], plainCards.empty], [["pls", "auto"], [], "Latent variables", false, []]);
  await context.close();
});

section("other models in use", async () => {
  const log = (page) => page.evaluate(() => globalThis.patworksPage.logLines("blind").length);
  const drawn = (page) => page.evaluate(() => {
    const { point } = globalThis.patworksPage.classes();
    return Array.from({ length: 20 }, (_, i) => point("classScores", "test", i)).filter(({ x, y }) => Number.isFinite(x) || Number.isFinite(y)).length;
  });
  const huber = scripted(OTHERS["Huber PLS"], NEAR);
  const simca = scripted(OTHERS.SIMCA, NEAR);
  let context = await newContext();
  let page = await go(context, "/?blind=1");
  await openRecipe(page, simca, "simca.json");
  const blind = await numbers(page);
  check("the first classifier on a page has a class score for every calibration beer", blind.own.cal.filter(Number.isFinite).length, 40);
  check("a classifier, blind: no class, measure or place of a test sample, and nothing logged", [blind.own.test, blind.testTruth, blind.testMetrics, blind.testConfusion, await drawn(page), /\d/.test(blind.tiles["ctile-test-ba"]), says(await text(page, "class-scores-hint"), /Test beers are not drawn while blind/), await log(page)], [null, null, null, null, 0, false, true, 0]);
  await openRecipe(page, huber, "huber.json");
  check("a regression model, blind: hidden", [(await numbers(page)).rmsep, /\d/.test(await text(page, "tile-rmsep")), await log(page)], [null, false, 0]);
  await click(page, "reveal");
  const locked = await numbers(page);
  const key = await page.evaluate(() => globalThis.patworksPage.state().exposures[0].key);
  check("locked: its key names the model and has no count", [locked.rmsep !== null, says(key, /^recipe\|1100\|1800\|venetian\|5\|\|\|(.*\|)?m:HuberPLS(\|[^|]*)*\|p:[0-9a-f]{16}$/), await log(page)], [true, true, 1]);
  page = await go(page, "/");
  check("opened again: the locked model and its numbers, nothing new logged", [await numbers(page), await log(page), says(await status(page), /^Beer opened with the model locked here .*Huber PLS with 3 latent variables.*opening it showed nothing new\.$/), (await cards(page)).tile[1]], [locked, 1, true, "Huber PLS"]);
  check("... fitted in the worker, where it can be stopped, also as the first fit of the page", says(await text(page, "engine"), /^Computed in [\d.]+ ms in a worker: /));
  await openRecipe(page, scripted([pw.snv(), pw.huberPls({ components: 4 })], NEAR), "four.json");
  check("... the same model with another count is another model: held back", [(await numbers(page)).rmsep, await log(page)], [null, 1]);
  await undo(page);
  await openRecipe(page, simca, "simca.json");
  check("... and a classifier: held back", [(await numbers(page)).testMetrics, await drawn(page), await log(page)], [null, 0, 1]);
  await click(page, "reveal");
  const classes = await numbers(page);
  page = await go(page, "/");
  check("a locked classifier opens again", [await numbers(page), await log(page), await drawn(page)], [classes, 2, 20]);
  await context.close();

  // Saved, opened elsewhere, exported.
  context = await newContext();
  page = await go(context);
  const saved = {};
  for (const [name, recipe] of [["huber", huber], ["simca", simca], ["mlr", scripted(OTHERS.MLR, NEAR)]]) {
    await openRecipe(page, recipe, `${name}.json`);
    saved[name] = [await saveAnalysis(page), await numbers(page)];
  }
  const files = Object.fromEntries(Object.entries(saved).map(([name, [file]]) => [name, JSON.parse(file)]));
  check("saved: version 4, the features it needs, its model", Object.values(files).map(({ version, requires, settings }) => [version, requires.join(), settings.model]), [[4, "recipe", "HuberPLS"], [4, "classes,recipe", "simca"], [4, "recipe", "mlr"]]);
  const other = await newContext();
  const fresh = await go(other, "/?pre=msc");
  const opened = async (content) => {
    await fresh.evaluate((said) => (document.getElementById("file-status").textContent = said), START);
    await fresh.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
    return settled(fresh);
  };
  for (const [name, [content, was]] of Object.entries(saved)) check(`${name}: opened in another browser, every number matches`, [says(await opened(content), /^Opened saved\.json: all \d+ saved (class )?predictions match/), await numbers(fresh)], [true, was]);
  const wrong = plain(files.huber);
  wrong.settings.model = "mlr";
  check("another model than its steps have: refused", says(await opened(wrong), /^saved\.json was not opened: .*Nothing changed\.$/));
  await other.close();
  const exported = async (id) => {
    await page.evaluate(() => (document.getElementById("export-status").textContent = ""));
    const file = page.waitForEvent("download", { timeout: 3000 }).then(async (download) => [download.suggestedFilename(), readFileSync(await download.path(), "utf8").trim().split("\n")], () => null);
    await page.evaluate((name) => document.querySelector(`button[data-export="${name}"]`).click(), id);
    return (await Promise.race([file, page.waitForFunction(() => /^Not /.test(document.getElementById("export-status").textContent), null, { timeout: 3000 }).then(() => text(page, "export-status"), () => file)])) ?? text(page, "export-status");
  };
  const [mlrName, mlrLines] = await exported("coefficients");
  check("exports of MLR: its four coefficients; no outlier statistics, and why", [/-mlr-1100-1800nm-/.test(mlrName), mlrLines.length, /NaN|undefined/.test(mlrLines.join()), says(await exported("outliers"), /^Not made: T² and Q are of the components of PLS and PCR models; the page has none of MLR\.$/)], [true, 5, false, true]);
  await openRecipe(page, simca, "simca.json");
  const [simcaName, simcaLines] = await exported("predictions");
  check("exports of SIMCA: the predictions; no coefficients, and why", [/-simca-1100-1800nm-/.test(simcaName), simcaLines.length, /NaN|undefined/.test(simcaLines.join()), says(await exported("coefficients"), /^Not for SIMCA: /)], [true, 61, false, true]);

  // Other rows, other classes, another study.
  await choose(page, "class-source", "cut").catch(() => {});
  await page.fill("#class-cuts", "10.5, 12");
  await page.dispatchEvent("#class-cuts", "change");
  await idle(page);
  check("other cut points with a classifier of a recipe: fitted with three classes", [(await numbers(page)).order.filter(Boolean).length, await page.evaluate(() => globalThis.patworksPage.state().model), says(await ran(page), /^Same results/)], [3, "simca", true]);
  await exclude(page, "C5", "a bubble");
  check("... a sample left out: the recipe stays, and Run it here agrees", [await page.evaluate(() => globalThis.patworksPage.state().model), says(await ran(page), /^Same results/)], ["simca", true]);
  await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.selectOption("#split-space", "file");
  await page.click("#split-preview");
  await applySplitCard(page, { blind: false });
  check("... other calibration and test rows: the recipe and its classes stay", [await page.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().classes]), (await numbers(page)).order.filter(Boolean).length], [["simca", "cut:10.5,12"], 3]);
  await openCsv(page, csv(), "extract.csv");
  check("another study: the controls, with PLS", [await page.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().recipe]), (await cards(page)).empty], [["pls", null], []]);
  await context.close();

  // The same with a new page load that keeps the recipe.
  const hot = await newContext();
  await hot.addInitScript(() => {
    const kept = sessionStorage.getItem("hot");
    window.claude = { hot: { data: kept ? JSON.parse(kept) : undefined, snapshot: (take) => sessionStorage.setItem("hot", JSON.stringify(take())) } };
  });
  const tab = await go(hot);
  await openRecipe(tab, simca, "simca.json");
  const kept = await numbers(tab);
  await go(tab, "/");
  check("a hot reload keeps the model in use", [await numbers(tab), (await cards(tab)).tile[1]], [kept, "SIMCA"]);
  await hot.close();

  // Monitoring takes PLS and PCR only.
  const watch = await newContext();
  const monitor = await watch.newPage();
  await monitor.goto(`${origin}/monitor.html`);
  await monitor.waitForFunction(() => globalThis.patworksMonitor?.ready ?? globalThis.patworksMonitor, null, { timeout: 60000 });
  await monitor.selectOption("#cal-source", "analysis");
  for (const [name, wanted] of [["huber", /its model is Huber PLS\. This view fits PLS and PCR models only; the main page can open the file\./], ["simca", /it needs the classes of SIMCA/]]) {
    await monitor.setInputFiles("#cal-analysis", { name: `${name}.json`, mimeType: "application/json", buffer: Buffer.from(saved[name][0]) });
    await monitor.waitForFunction((words) => new RegExp(words).test(document.body.textContent), wanted.source, { timeout: 10000 }).catch(() => {});
    check(`the monitoring view says that it does not fit ${name}`, wanted.test(await monitor.textContent("body")));
  }
  await watch.close();
});

section("the other cards", async () => {
  // Sample diagnostics, Model checks and Calibration transfer with the steps of a recipe.
  const context = await newContext();
  const page = await go(context);
  const list = [...DS2, pw.pls({ components: 4, scale: false })];
  await openRecipe(page, scripted(list), "steps.json");
  await page.evaluate(() => ["diagnostics-panel", "checks-panel", "transfer-panel"].forEach((id) => (document.getElementById(id).open = true)));
  await page.waitForFunction(() => globalThis.patworksPage.diagnostics()?.rows?.length === 60, null, { timeout: 30000 });
  const [cal, test] = ["calibration", "test"].map((role) => study.role(role));
  const fitted = await pw.pipeline(...list).fit(cal);
  const wanted = await fitted.sampleDiagnostics(study.select([...cal.ids, ...test.ids]), { trainingRows: cal.ids });
  const shown = new Map((await page.evaluate(() => globalThis.patworksPage.diagnostics().rows)).map((row) => [row.id, row]));
  check("Sample diagnostics: leverage, studentized residual, Cook's distance, T² and Q of the API (1e-9)", ["leverage", "studentizedResidual", "cooksDistance", "t2", "q"].filter((key) => !wanted.rows.every((row) => Number.isNaN(row[key]) ? !Number.isFinite(shown.get(row.id)[key]) : close9([shown.get(row.id)[key]], [row[key]]))), []);
  fitted.dispose();
  const run = (id) => runCheck(page, id);
  check("Model checks: the permutation test, interval PLS and the comparison run", [says(await run("perm"), /^Done/), says(await run("ipls"), /^Done/), says(await run("grid"), /^Done/)], [true, true, true]);
  await page.waitForFunction(() => document.getElementById("transfer-example").offsetParent);
  await page.click("#transfer-example");
  await page.waitForFunction(() => !document.getElementById("transfer-run").disabled, null, { timeout: 30000 });
  await page.click("#transfer-run");
  await page.waitForFunction(() => /^Done/.test(document.getElementById("transfer-status").textContent), null, { timeout: 60000 });
  check("Calibration transfer: of the recipe's model, with its RMSEP", says(await text(page, "transfer-table"), new RegExp(`the page's test set\\).*${(await numbers(page)).rmsep.toFixed(4)}`, "s")));
  await openRecipe(page, scripted([pw.spectralBandFeatures({ bands: [[1100, 1200], [1300, 1500]], measures: ["area", "height"] }), pw.pls({ components: 2 })]), "bands.json");
  check("interval PLS where the steps compute features: not possible, in words of the page", await run("ipls"), "Not for this model: interval PLS compares intervals of the spectra, and the steps of this recipe compute features from them.");
  const some = "Not for this model: interval PLS compares intervals of the whole window, and the steps of this recipe keep only some of its variables.";
  for (const [name, list, wanted] of [
    ["ranges before SNV", [pw.selectRange({ ranges: [[1100, 1298], [1402, 1800]] }), pw.snv(), pw.pls({ components: 4, scale: false })], some],
    ["a selector", [pw.snv(), pw.step("CARSSelector", { seed: 1 }), pw.pls({ components: 2 })], some],
  ]) {
    await openRecipe(page, scripted(list), "some.json");
    check(`... with ${name}: so too`, await run("ipls"), wanted);
  }
  // A filter that learns from the reference values: made in every interval, as in the API.
  await openRecipe(page, scripted([pw.snv(), pw.osc(), pw.pls({ components: 2 })]), "osc.json");
  const [ran, code] = [await run("ipls"), await text(page, "ipls-code")];
  const options = /await pw\.intervalPLSSearch\(cal, (\{.*\})\);/.exec(code)?.[1];
  const byApi = await new Function("pw", "cal", `return pw.intervalPLSSearch(cal, ${options});`)(pw, cal);
  const inPage = (await page.evaluate(() => globalThis.patworksModelChecks.results())).intervals.data;
  check("... with a filter (OSC): it runs, with the numbers of the API (1e-9)", [says(ran, /^Done/), /OSC/i.test(options), close9(inPage.windows.flatMap((w) => Array.from(w.rmsecv, (v) => v ?? NaN)).filter(Number.isFinite), byApi.rmsecv.flatMap((list) => Array.from(list)).filter(Number.isFinite)), inPage.bestInterval === byApi.bestInterval], [true, true, true, true]);
  await openRecipe(page, scripted([pw.selectRange({ ranges: [whole] }), pw.snv(), pw.pls({ components: 4, scale: false })]), "all.json");
  check("... a choice of variables that keeps them all: it runs", says(await run("ipls"), /^Done/));
  // (The count of a recipe is the recipe's in every card.)
  await run("grid");
  check("Compare says where the number of components came from", says(await text(page, "grid-text"), /^The model on screen: 4 LV \(from the recipe\), /));
  await choose(page, "lv", "3");
  await run("grid");
  check("... another one was set by hand", says(await text(page, "grid-text"), /^The model on screen: 3 LV \(set by hand\), /));
  // What the API says of a recipe's steps, on a card: in words of the page, without its code, PATworks' id, or the names of its options.
  await openRecipe(page, scripted([pw.snv(), pw.carsSelector({ numIterations: 100, numComponents: 3, numFolds: 3, seed: 2 }), pw.pls({ components: 3 })], { excluded: ["C5"] }), "few.json");
  check("a selector that keeps fewer variables than components in one fold of a shuffle: the permutation test says so in words of the page", await run("perm"), "The check failed: with shuffled reference values: Training rows of fold 2 of 5 (without C2, C8, C13, … 8 rows): a model can have no more components than there are rows, or variables that the steps keep: here at most 2.");
  await openRecipe(page, scripted([pw.selectRange({ ranges: [[1100, 1102]] }), pw.snv(), pw.pls({ components: 1 })]), "two.json");
  await page.waitForFunction(() => /could not be computed/.test(document.getElementById("diagnostics-status").textContent), null, { timeout: 15000 }).catch(() => {});
  check("... and so do the sample diagnostics", says(await text(page, "diagnostics-status"), /^The sample diagnostics could not be computed for this model: Supplied responses\/design are inconsistent with the fitted least-squares projection\. (?!.*patworks:)/s));
  await openRecipe(page, scripted([pw.snv(), pw.pcr({ components: 4, fitIntercept: false })]), "no-intercept.json");
  const none = "Not made: these diagnostics need a PCR with an intercept, and the model of this recipe has none.";
  await page.waitForFunction((words) => document.getElementById("diagnostics-status").textContent === words, none, { timeout: 15000 }).catch(() => {});
  await page.evaluate(() => document.getElementById("export-sample-diagnostics").click());
  check("a PCR without an intercept: the diagnostics say why there are none, and those of the model before are gone", [await text(page, "diagnostics-status"), await page.evaluate(() => document.querySelectorAll("#diagnostics-panel tbody tr[data-id]").length), await text(page, "export-status")], [none, 0, none]);
  await openRecipe(page, scripted(OTHERS["Huber PLS"], NEAR), "huber.json");
  check("another model: the three cards say why they are empty, and show nothing of the model before", [(await cards(page)).empty.slice(-3).map(([title]) => title), (await cards(page)).rest], [["Sample diagnostics: leverage, studentized residuals, Cook's distance", "Model checks", "Calibration transfer"], []]);
  await page.evaluate(() => document.getElementById("export-sample-diagnostics").click());
  check("... nor does the export of the diagnostics give those of the model before", await text(page, "export-status"), "Not made: these diagnostics are of PLS and PCR models; the page has none of Huber PLS.");
  await click(page, "recipe-leave");
  await page.waitForFunction(() => globalThis.patworksPage.diagnostics()?.rows?.length === 60, null, { timeout: 30000 });
  check("... with the controls again they work", [(await cards(page)).empty, says(await run("ipls"), /^Done/)], [[], true]);
  await context.close();
});

section("a long fit", async () => {
  const context = await newContext({ viewport: { width: 390, height: 844 }, ...(option("browser") ? {} : { hasTouch: true }) });
  const page = await go(context);
  const slow = (values) => page.evaluate((v) => globalThis.patworksPage.slowWorker(v), values);
  const offered = () => page.waitForSelector("#fit-stop", { timeout: 5000 }).then(() => true, () => false);
  await slow({ delay: 1600 });
  await choose(page, "lv", "4");
  check("without a recipe: no Stop, as before", await page.evaluate(() => globalThis.patworksPage.stopOffered()), false);
  await slow({});
  await openRecipe(page, scripted(OTHERS["kernel PLS"], NEAR), "kernel.json");
  const was = await numbers(page);
  const place = () => page.evaluate(() => Math.round(document.getElementById("controls").getBoundingClientRect().top + scrollY));
  const at = await place();
  await slow({ delay: 60000 });
  await page.fill("#cv-folds", "7");
  await page.dispatchEvent("#cv-folds", "change");
  check("after a second there is a Stop", await offered());
  check("... at the bottom edge, 44 px, nothing moved", await page.evaluate(() => {
    const [bar, button] = ["fit-bar", "fit-stop"].map((id) => document.getElementById(id).getBoundingClientRect());
    return [bar.left >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight, button.height >= 44 && button.width >= 44, document.documentElement.scrollWidth > innerWidth];
  }), [true, true, false]);
  check("... (the page below stands where it was)", (await place()) - at, 0);
  await slow({});
  await page.click("#fit-stop");
  await idle(page);
  check("stopped: the result from before with its settings, and the page says so", [await numbers(page), await page.evaluate(() => globalThis.patworksPage.state().folds), await page.inputValue("#cv-folds"), says(await text(page, "error"), /Stopped\. The last change was not fitted\. The previous result stays, with its settings\./), await page.evaluate(() => globalThis.patworksPage.stopOffered()), (await card(page)).undo, await text(page, "recipe-state")], [was, 5, "5", true, false, true, "The settings are those of the recipe. Undo puts back the ones from before."]);
  await page.fill("#cv-folds", "7");
  await page.dispatchEvent("#cv-folds", "change");
  await idle(page);
  check("... the page works on", [await page.evaluate(() => globalThis.patworksPage.details() !== null), await page.inputValue("#cv-folds"), says(await ran(page), /^Same results/)], [true, "7", true]);
  await slow({ delay: 1800 });
  await page.fill("#cv-folds", "6");
  await page.dispatchEvent("#cv-folds", "change");
  const there = await offered();
  await idle(page);
  check("a fit that ends by itself takes the Stop away", [there, await page.evaluate(() => globalThis.patworksPage.stopOffered()), await page.inputValue("#cv-folds")], [true, false, "6"]);
  await slow({ delay: 60000 });
  await page.evaluate(() => ((document.getElementById("exclude-id").value = "C9"), document.getElementById("exclude-id-button").click()));
  await offered();
  await slow({});
  await page.click("#fit-stop");
  await page.waitForFunction(() => /was stopped/.test(document.getElementById("error").textContent));
  check("stopped after a sample was left out: the log keeps it, and the page says that the model does not have it yet", says(await text(page, "error"), /^Stopped\. The curation change is logged, but the model on screen does not include it yet: its fit was stopped\./));
  await context.close();
});

section("batches in the steps", async () => {
  const weeks = csv({ columns: { batch: (i, role) => (role === "test" ? `F${i % 3}` : "ABCDEFGH"[i % 8]) } });
  const context = await newContext();
  const page = await go(context);
  await openCsv(page, weeks, "weeks.csv");
  const before = await everything(page);
  const said = await openRecipe(page, foreign(scripted([pw.step("GroupCenter"), pw.pls({ components: 3 })])), "own.json");
  check("a step that takes no batch it has not seen, with whole batches left out: refused, and nothing changed", [says(said, /^own\.json was not opened: a sample belongs to a group absent from calibration: row C\d+\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  const centre = () => pw.step("GroupCenter", { unseenGroup: "centroid" });
  await openRecipe(page, foreign(scripted([centre(), pw.pls({ components: 3 })])), "centred.json");
  const n = await numbers(page);
  const data = pw.datasets.fromCSV(weeks, { group: "batch" });
  const cal = data.role("calibration");
  const template = pw.pipeline(centre(), pw.pls({ components: 3 }));
  const cv = await pw.crossValidate(template, cal, { foldIds: n.batch.foldIds });
  const fitted = await template.fit(cal);
  check("centred by batch, whole batches left out: the numbers of the API", [n.batch.whole, same(n.outOfFold, cv.predictions.values), same(n.testPredictions, (await fitted.predict(data.role("test"))).values)], [true, true, true]);
  fitted.dispose();
  check("... Run it here agrees", says(await ran(page), /^Same results/));
  // A script's recipe that says how it weighs its errors, where that can be done.
  await openRecipe(page, foreign(scripted([centre(), pw.pls({ components: 3 })]), (r) => (r.evaluation.weighting = "mean-batch")), "mean.json");
  check("errors as the mean of the batches: given so here, and nothing to say", [(await numbers(page)).batch.unit, (await card(page)).notes.filter((note) => /weighs/.test(note))], ["mean", []]);
  // A selector that names the batches it draws by: the name is that of the column, for the fit and for every card.
  const lots = csv({ columns: { lot: (i, role) => (role === "test" ? `F${i % 3}` : "ABCDEFGH"[i % 8]) } });
  await openCsv(page, lots, "lots.csv");
  const cars = (groupField) => [pw.carsSelector({ numIterations: 10, numComponents: 2, numFolds: 3, seed: 1, groupField }), pw.pls({ components: 2 })];
  const saidLots = await openRecipe(page, foreign(scripted(cars("lot"))), "lots.json");
  const m = await numbers(page);
  const byLot = await pw.crossValidate(pw.pipeline(...cars("lot")), pw.datasets.fromCSV(lots, { group: "lot" }).role("calibration"), { foldIds: m.batch.foldIds });
  check("a selector that draws by the batches of the column “lot”: opened, with the numbers of the API", [says(saidLots, /^Opened lots\.json/), same(m.outOfFold, byLot.predictions.values)], [true, true]);
  await page.evaluate(() => ["diagnostics-panel", "checks-panel"].forEach((id) => (document.getElementById(id).open = true)));
  await page.waitForFunction(() => globalThis.patworksPage.diagnostics()?.rows?.length === 60, null, { timeout: 15000 }).catch(() => {});
  check("... Run it here, Sample diagnostics and the permutation test work with it", [says(await ran(page), /^Same results/), (await page.evaluate(() => globalThis.patworksPage.diagnostics()?.rows?.length)) ?? (await text(page, "diagnostics-status")), says(await runCheck(page, "perm"), /^Done/)], [true, 60, true]);
  // A second instrument's file without batches: the model of a recipe that centres by batch cannot predict its spectra.
  await openRecipe(page, foreign(scripted([centre(), pw.pls({ components: 3 })])), "centred.json");
  await page.evaluate(() => (document.getElementById("transfer-panel").open = true));
  await page.setInputFiles("#transfer-open", { name: "second.csv", mimeType: "text/csv", buffer: Buffer.from(csv()) });
  await page.waitForFunction(() => !document.getElementById("transfer-run").disabled, null, { timeout: 30000 });
  await page.evaluate(() => ((document.getElementById("transfer-status").textContent = "(asked)"), document.getElementById("transfer-run").click()));
  await page.waitForFunction(() => /^(Done|The transfer)/.test(document.getElementById("transfer-status").textContent), null, { timeout: 60000 });
  check("Calibration transfer, to spectra without the batches its steps need: said in words of the page", await text(page, "transfer-status"), "The transfer could not be run: A step needs the batch of every sample, and these have no batches.");
  const there = await everything(page);
  check("... one that names batches the study does not have is refused, and nothing changed", [says(await openRecipe(page, foreign(scripted(cars("batch"))), "other.json"), /^other\.json was not opened: a step draws the samples by the batches “batch”, and those here are called “lot”\. Nothing changed\.$/), alike(await everything(page), there)], [true, true]);
  // The transfer card loads when it is opened: a file chosen before it has come waits for it.
  const slow = await go(context);
  let come = () => {};
  const held = new Promise((resolve) => (come = resolve));
  await slow.route("**/transfer-card.js", async (route) => (await held, route.continue()));
  await slow.evaluate(() => (document.getElementById("transfer-panel").open = true));
  await slow.setInputFiles("#transfer-open", { name: "second.csv", mimeType: "text/csv", buffer: Buffer.from(csv()) });
  come();
  await slow.waitForFunction(() => document.getElementById("transfer-file-status").textContent, null, { timeout: 15000 }).catch(() => {});
  check("... a second instrument's file chosen while the card still loads is opened once it has come", says(await text(slow, "transfer-file-status"), /^Secondary spectra: second/));
  await context.close();

  // Batches given in the page, not in the file.
  const first = await newContext();
  let tab = await go(first);
  const bare = csv();
  await openCsv(tab, bare, "plain.csv");
  await giveBatches(tab);
  await openRecipe(tab, foreign(scripted([centre(), pw.pls({ components: 3 })], { excluded: ["C4"] })), "centred.json");
  const saved = await saveAnalysis(tab);
  const was = await numbers(tab);
  check("batches given in the page: the recipe is fitted with them", [was.batch.whole, was.lv, JSON.parse(saved).requires], [true, 3, ["batches", "recipe"]]);
  // Taken away again, with the recipe in use.
  await choose(tab, "batch-source", "read");
  check("taken away again: the page says what the recipe needs, in its words", says(await text(tab, "error"), /^The model could not be fitted\. The recipe centred\.json is in use: its step 1 \(GroupCenter\) needs the batch of every sample, and plain\.csv has no batches here\. Give the batches under Cross-validation, or use the controls instead \(under Preprocessing\)\.$/));
  await first.close();
  const second = await newContext();
  tab = await go(second);
  await openCsv(tab, bare, "plain.csv");
  const opened = async (content) => {
    await tab.evaluate((said_) => (document.getElementById("file-status").textContent = said_), START);
    await tab.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
    return settled(tab);
  };
  // (The same file without its batches: refused, as the study has none either.)
  const none = JSON.parse(saved);
  delete none.batches;
  none.requires = ["recipe"];
  const now = await everything(tab);
  check("its saved analysis without the batches: refused, and nothing changed", [says(await opened(none), /^saved\.json was not opened: the steps of its recipe cannot be used here: Step 1 \(GroupCenter\) needs the batch of every sample, and plain\.csv has no batches here\./), alike(await everything(tab), now)], [true, true]);
  check("its saved analysis opens where the batches are not given: they come from the file, and every number matches", [says(await opened(saved), /^Opened saved\.json: all 60 saved predictions match/), (await numbers(tab)).rmsecv, (await numbers(tab)).batch?.foldIds], [true, was.rmsecv, was.batch.foldIds]);
  await second.close();
});

section("without a result", async () => {
  // A recipe in use whose first fit gives none: its steps are on screen, never controls that would do nothing.
  const bare = csv();
  const shown = (page) => page.evaluate(() => {
    const seen = (id) => document.getElementById(id).offsetParent !== null;
    const { recipe, preprocess } = globalThis.patworksPage.state();
    return { recipe: recipe?.name ?? null, preprocess, steps: seen("recipe-steps"), controls: seen("pre-scatter"), model: !document.getElementById("model").disabled, count: !document.getElementById("lv").disabled, scatter: document.getElementById("pre-scatter").value };
  });
  const inUse = { recipe: "steps.json", preprocess: "snv", steps: true, controls: false, model: false, count: true, scatter: "snv" };
  const slow = (page, values) => page.evaluate((v) => globalThis.patworksPage.slowWorker(v), values);
  const lock = async (context, recipe, prepare = async () => {}) => {
    const page = await go(context);
    await openCsv(page, bare, "plain.csv");
    await prepare(page);
    await click(page, "blind");
    await openRecipe(page, recipe, "steps.json");
    await click(page, "reveal");
    const locked = await numbers(page);
    check("(locked, with its test results)", locked.rmsep !== null);
    return [await go(page, "/"), locked];
  };
  const reopen = async (page, wait) => {
    await slow(page, { delay: 60000 });
    await page.setInputFiles("#spectra-open", { name: "plain.csv", mimeType: "text/csv", buffer: Buffer.from(bare) });
    await page.waitForSelector("#fit-stop", { timeout: 15000 });
    if (wait) check("while the first fit of a locked recipe runs, its steps are on screen", await shown(page), wait);
    await slow(page, {});
    await page.click("#fit-stop");
    await page.waitForFunction(() => !document.getElementById("error").hidden);
    await idle(page);
  };
  const context = await newContext();
  let [page, locked] = await lock(context, foreign(scripted([...DS2, pw.pls({ components: 4, scale: false })])));
  await reopen(page, inUse);
  check("stopped: the steps stay on screen, and the page says that the recipe is in use and what can be done", [await shown(page), says(await text(page, "error"), /^Stopped\. The recipe steps\.json is in use, and its model was not fitted\. The page shows no result yet\. You can also use the controls instead \(under Preprocessing\)\. Fit it again$/)], [inUse, true]);
  await click(page, "refit");
  check("... fitted again: the locked model with its test results, and nothing new is logged", [await numbers(page), await page.isVisible("#error"), await page.evaluate(() => globalThis.patworksPage.logLines("blind").length)], [locked, false, 1]);
  await go(page, "/");
  await reopen(page);
  await click(page, "recipe-leave");
  await choose(page, "pre-scatter", "msc");
  check("... or left: the controls do what they say, and test results no one asked for are held back", [await shown(page), (await numbers(page)).rmsep, await page.evaluate(() => globalThis.patworksPage.logLines("blind").length)], [{ ...inUse, recipe: null, preprocess: "msc", steps: false, controls: true, model: true, scatter: "msc" }, null, 1]);
  // The next study does not show the steps of the one before while it is fitted.
  await openRecipe(page, foreign(scripted(OTHERS["kernel PLS"], NEAR)), "kernel.json");
  await slow(page, { delay: 60000 });
  await page.setInputFiles("#spectra-open", { name: "other.csv", mimeType: "text/csv", buffer: Buffer.from(csv({ each: 7 })) });
  await page.waitForFunction(() => globalThis.patworksPage.split().key.startsWith("csv") && globalThis.patworksPage.numbers() === null && globalThis.patworksPage.engine().busy);
  const next = await shown(page);
  check("another study: its controls at once, not the steps of the recipe before", [next.recipe, next.steps, next.controls, next.model, next.count], [null, false, true, true, true]);
  await slow(page, {});
  await context.close();

  // Its steps need batches that were given in the page, and are gone after a reload.
  const given = await newContext();
  [page] = await lock(given, foreign(scripted([pw.step("GroupCenter", { unseenGroup: "centroid" }), pw.pls({ components: 3 })])), giveBatches);
  await openCsv(page, bare, "plain.csv");
  const there = await shown(page);
  check("a locked recipe that needs batches which are gone: the page opens with the controls and a result, holds the test results back, and says why", [there.recipe, there.steps, there.controls, (await numbers(page))?.rmsep, await page.isVisible("#error"), says(await text(page, "blind-status"), /that one had batches that were given in the page/)], [null, false, true, null, false, true]);
  await choose(page, "pre-scatter", "msc");
  check("... and the controls work", [(await shown(page)).preprocess, await page.isVisible("#error"), await page.evaluate(() => globalThis.patworksPage.logLines("blind").length)], ["msc", false, 1]);
  await given.close();
});

section("a locked recipe", async () => {
  const recipe = scripted([...DS2, pw.pls({ components: 4, scale: false })]);
  const context = await newContext();
  let page = await go(context, "/?blind=1&lv=6");
  const log = () => page.evaluate(() => globalThis.patworksPage.logLines("blind").length);
  const steps = () => page.evaluate(() => globalThis.patworksPage.state().recipe?.steps.map(({ op }) => op) ?? null);
  const box = () => text(page, "blind-status");
  await openRecipe(page, recipe, "steps.json");
  check("blind: hidden, and nothing is logged", [(await numbers(page)).rmsep, await log()], [null, 0]);
  await click(page, "reveal");
  const locked = await numbers(page);
  check("locked: shown, and logged with a key of its steps", [locked.rmsep !== null, await page.evaluate(() => { const { key } = globalThis.patworksPage.state().exposures[0]; return [/^recipe\|400\|2250\|venetian\|5\|\|4(\|[^|]*)*\|p:[0-9a-f]{16}$/.test(key), globalThis.patworksPage.sameModelKey(key, key.replace(/p:.*/, "p:0000000000000000"))]; })], [true, [true, false]]);
  page = await go(page, "/");
  check("opened again: the locked recipe, its numbers and its test results; nothing new is logged", [await steps(), await numbers(page), await log(), says(await status(page), /^Beer opened with the model locked here .*: recipe steps\.json \(SavGol \+ SNV\), 400–2250 nm, 4 LV, .*opening it showed nothing new\.$/)], [["SavGol", "snv"], locked, 1, true]);
  await openRecipe(page, scripted([pw.snv(), pw.snv(), pw.pls({ components: 2, scale: false })]), "other.json");
  check("another recipe after the lock: held back", [(await numbers(page)).rmsep, await log(), says(await status(page), /The test results of this model were not seen here, so they are hidden/)], [null, 1, true]);
  await click(page, "recipe-leave");
  check("... and what the controls had then: held back too", [(await numbers(page)).rmsep, await log()], [null, 1]);
  // A hot reload keeps the recipe in use, if its steps are what its key says.
  const hot = await newContext();
  await hot.addInitScript(() => {
    const kept = sessionStorage.getItem("hot");
    window.claude = { hot: { data: kept ? JSON.parse(kept) : undefined, snapshot: (take) => sessionStorage.setItem("hot", JSON.stringify(take())) } };
  });
  const tab = await go(hot, "/?pre=msc");
  await openRecipe(tab, recipe, "steps.json");
  await choose(tab, "lv", "3");
  const kept = await numbers(tab);
  await go(tab, "/");
  check("a hot reload keeps the recipe in use", [await numbers(tab), await tab.isVisible("#recipe-steps")], [kept, true]);
  await tab.evaluate(() => {
    const data = JSON.parse(sessionStorage.getItem("hot"));
    data.recipe.steps[0].Window = 21;
    sessionStorage.setItem("hot", JSON.stringify(data));
  });
  await go(tab, "/");
  check("... not one that was changed: the controls, then", [await tab.isVisible("#recipe-steps"), await tab.evaluate(() => globalThis.patworksPage.state().preprocess)], [false, "msc"]);
  await hot.close();
  // The steps are gone from this browser.
  await loseRecipes(page);
  page = await go(page, "/");
  check("the steps are gone: the page does not show another model's test results, and says how to get it back", [await steps(), (await numbers(page)).rmsep, await log(), says(await box(), /The model locked here cannot be built again: it was made with a recipe steps\.json \(SavGol \+ SNV\), which this browser no longer has: open the recipe file again to get it back\. Test results of the model on screen were not seen here; lock it to see them\./)], [null, null, 1, true]);
  await openRecipe(page, recipe, "again.json");
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.endsWith(":recipes:v1")).flatMap(([, value]) => JSON.parse(value).map(({ name, steps }) => [name, steps[0].Window])));
  check("... its file opened again: the locked model, shown, nothing new is logged, and the recipe is kept again", [await numbers(page), await log(), await stored()], [locked, 1, [["again.json", 15]]]);
  page = await go(page, "/");
  check("... opened once more: the locked model, without its file", [await steps(), await numbers(page), await log()], [["SavGol", "snv"], locked, 1]);
  // Steps in storage that are not those of the key.
  await page.evaluate(() => {
    const [key] = Object.keys(localStorage).filter((name) => name.endsWith(":recipes:v1"));
    const kept = JSON.parse(localStorage.getItem(key) ?? "[]");
    kept.forEach((recipe) => (recipe.steps[0].Window = 21));
    if (key) localStorage.setItem(key, JSON.stringify(kept));
  });
  page = await go(page, "/");
  check("stored steps that are not those locked are not used", [await stored(), await steps(), (await numbers(page)).rmsep, await log()], [[["again.json", 21]], null, null, 1]);
  await openRecipe(page, recipe, "right.json");
  check("... its file opened again: the right steps take their place", [await numbers(page), await log(), await stored()], [locked, 1, [["right.json", 15]]]);
  await context.close();
});

section("the recipes kept beside the log", async () => {
  const six = scripted([...DS2, pw.pls({ components: 6, scale: false })]);
  const cal = study.role("calibration");
  /** GLSW with `rows` stored spectra: a recipe of 280,000 (32) or 570,000 (64) characters. */
  const large = (rows, components) => scripted([pw.step("GLSW", { XExternal: Array.from({ length: rows }, (_, i) => Array.from(cal.X.subarray((i % cal.rows) * cal.cols, ((i % cal.rows) + 1) * cal.cols))) }), pw.pls({ components, scale: false })]);
  const kept = (page) => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.endsWith(":recipes:v1")).flatMap(([, value]) => JSON.parse(value).map(({ name, model }) => [name, model.components])));
  const now = (page) => page.evaluate(() => {
    const { recipe, lv } = globalThis.patworksPage.state();
    return recipe && [recipe.name, recipe.model.components, lv];
  });
  const log = (page) => page.evaluate(() => globalThis.patworksPage.logLines("blind").length);
  const box = (page) => text(page, "blind-status");
  const lock = async (recipe, name) => {
    const context = await newContext();
    const page = await go(context, "/?blind=1");
    await openRecipe(page, recipe, name);
    await click(page, "reveal");
    return [page, await numbers(page), context];
  };
  const opensLocked = /^Beer opened with the model locked here on .*opening it showed nothing new\.$/;

  // The same steps with fewer components, by the page's own files.
  let [page, locked, context] = await lock(six, "six.json");
  await choose(page, "lv", "4");
  const four = await recipeOf(page);
  const seen = await numbers(page);
  await choose(page, "lv", "6");
  await openRecipe(page, four, "four.json");
  check("locked at 6 components, then the same steps opened with 4, seen here before: shown", [four.steps.at(-1).components, await now(page), await numbers(page)], [4, ["four.json", 4, 4], seen]);
  let was = await log(page);
  await go(page, "/");
  check("... opened again: the locked recipe with its 6, and nothing new is logged", [await now(page), await numbers(page), await log(page), says(await status(page), opensLocked)], [["six.json", 6, 6], locked, was, true]);
  await openRecipe(page, foreign(six, (r) => (r.steps.at(-1).components = 3)), "three.json");
  check("... opened with a count not seen here: held back, and the page names the locked model", [(await numbers(page)).rmsep, says(await box(page), /This is not the model locked here on .* \(recipe six\.json \(SavGol \+ SNV\), .*6 LV.*\): another one was chosen\./), /log no longer/.test(await box(page))], [null, true, false]);
  await go(page, "/");
  check("... opened again: still the locked one", [await now(page), await numbers(page), await log(page)], [["six.json", 6, 6], locked, was]);
  await click(page, "blind");
  await openRecipe(page, four, "four.json");
  await go(page, "/");
  check("... and with blind mode off", [await now(page), await numbers(page), says(await status(page), opensLocked)], [["six.json", 6, 6], locked, true]);
  await context.close();

  // The other way round: the recipe that was locked, not one with its steps that goes further.
  [page, locked, context] = await lock(four, "four.json");
  await click(page, "blind");
  await openRecipe(page, six, "six.json");
  check("locked with 4, then 6 looked at with blind mode off: both are kept", await kept(page), [["four.json", 4], ["six.json", 6]]);
  await go(page, "/");
  check("... opened again: the recipe that was locked", [await now(page), await numbers(page), says(await status(page), opensLocked)], [["four.json", 4, 4], locked, true]);
  await context.close();

  // Recipes that take much room.
  [page, locked, context] = await lock(six, "six.json");
  await openRecipe(page, large(64, 3), "large.json");
  await click(page, "blind");
  check("a recipe too large to be kept: it is left out, not those before it", [await now(page), await kept(page)], [["large.json", 3, 3], [["six.json", 6]]]);
  was = await log(page);
  await go(page, "/");
  check("... opened again: the locked model, and nothing new is logged", [await now(page), await numbers(page), await log(page), says(await status(page), opensLocked)], [["six.json", 6, 6], locked, was, true]);
  await context.close();
  [page, locked, context] = await lock(large(32, 3), "locked.json");
  await click(page, "blind");
  await openRecipe(page, six, "six.json");
  await openRecipe(page, large(33, 3), "later.json");
  check("two large ones that do not fit together: the locked one is kept, and what fits beside it", await kept(page), [["locked.json", 3], ["six.json", 6]]);
  await go(page, "/");
  check("... opened again: the locked model", [await now(page), await numbers(page)], [["locked.json", 3, 3], locked]);
  await context.close();
  [page, , context] = await lock(large(64, 3), "large.json");
  await click(page, "blind");
  await go(page, "/");
  check("a locked one too large to be kept, blind mode off: another model opens, and the page says why and what helps", [await now(page), says(await status(page), /^The model locked here cannot be built again: it was made with a recipe large\.json \(.*\), which this browser no longer has: open the recipe file again to get it back\.$/)], [null, true]);
  await context.close();

  // Lost, and its file opened again while the storage is full: kept once there is room.
  [page, locked, context] = await lock(six, "six.json");
  const lose = () => page.evaluate(() => {
    Object.keys(localStorage).filter((key) => key.endsWith(":recipes:v1")).forEach((key) => localStorage.removeItem(key));
  });
  const fill = (full) => page.evaluate((on) => {
    globalThis.setItem ??= Storage.prototype.setItem;
    Storage.prototype.setItem = on ? () => { throw new DOMException("full", "QuotaExceededError"); } : globalThis.setItem;
  }, full);
  await lose();
  await go(page, "/");
  await fill(true);
  await openRecipe(page, six, "again.json");
  await choose(page, "pc-x", "3"); // (it draws the page again, and logs nothing)
  const whenFull = [await now(page), await kept(page)];
  await fill(false);
  await choose(page, "pc-x", "1");
  check("a locked one that was lost, its file opened again while the storage is full: kept once there is room", [whenFull, await kept(page)], [[["again.json", 6, 6], []], [["again.json", 6]]]);
  was = await log(page);
  await lose();
  await go(page, "/");
  await fill(true);
  await openRecipe(page, six, "once more.json");
  await fill(false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  check("... and before the page is left, where nothing was drawn again; nothing new is logged", [await kept(page), await log(page)], [[["once more.json", 6]], was]);
  await context.close();

  // It waits for room beside a log entry of another study: little room is made, and that is the entry's.
  const waiting = large(8, 3);
  [page, locked, context] = await lock(waiting, "waits.json");
  await page.evaluate(() => (document.getElementById("curation-form-panel").open = true));
  for (const id of ["C4", "C6", "C8"]) {
    await exclude(page, id, "a long reason to take some room in the log of this study");
    await page.locator(`#curation-list button[data-key="restore:${id}"]`).click();
    await page.waitForFunction(() => !globalThis.patworksPage.state().excluded.length);
    await idle(page);
  }
  const itsRoom = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.endsWith(":recipes:v1")).reduce((sum, [key, value]) => sum + key.length + value.length, 0));
  await openCsv(page, csv(), "other.csv");
  await click(page, "blind");
  await click(page, "reveal");
  await choose(page, "lv", "2");
  const entries = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => /:csv.*:logs:v4$/.test(key)).map(([, value]) => JSON.parse(value).exposures.map(({ model }) => /\d+ LV/.exec(model)[0])));
  await fill(true);
  await choose(page, "lv", "7");
  const before = await entries();
  await click(page, "study-beer");
  await lose();
  await openRecipe(page, waiting, "waits.json");
  const without = await kept(page);
  // Once the summary is stored there is room for the recipe, and a little more.
  await page.evaluate((room) => {
    const total = () => Object.entries(localStorage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    let limit = 0;
    Storage.prototype.setItem = function (key, value) {
      const summary = !limit && key === "patworks-online:beer:logs:v4" && value.includes('"action":"summary"');
      if (this === localStorage && !summary && total() - (this.getItem(key)?.length ?? -key.length) + value.length > limit) throw new DOMException("full", "QuotaExceededError");
      globalThis.setItem.call(this, key, value);
      if (summary) limit = total() + room + 100;
    };
  }, itsRoom);
  await choose(page, "pc-x", "3");
  const whileFull = await kept(page);
  await page.locator("#storage-warning button", { hasText: "summarise this study's logs" }).click();
  await click(page, "ask-yes");
  await page.waitForFunction(() => /log entries are summarised/.test(document.getElementById("curation-status").textContent), null, { timeout: 20000 });
  check("a recipe and a log entry of another study wait for room, and there is not enough for both: the entry is stored", [before, without, whileFull, await entries(), await kept(page)], [[["10 LV", "2 LV"]], [], [], [["10 LV", "2 LV", "7 LV"]], []]);
  await fill(false);
  await choose(page, "pc-x", "1");
  check("... and the recipe once there is room for it too", await kept(page), [["waits.json", 3]]);
  await context.close();

  // The same when another tab makes a little room, or the browser does: first a log entry that waits for it, then the recipe.
  const room = (page, more) => page.evaluate((chars) => {
    const total = () => Object.entries(localStorage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    globalThis.setItem ??= Storage.prototype.setItem;
    globalThis.most = total() + chars;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && total() - (this.getItem(key)?.length ?? -key.length) + value.length > globalThis.most) throw new DOMException("full", "QuotaExceededError");
      globalThis.setItem.call(this, key, value);
    };
  }, more);
  const redraw = async (page) => choose(page, "pc-x", (await page.locator("#pc-x").inputValue()) === "3" ? "1" : "3"); // (it logs nothing)
  const leave = async (page) => {
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await idle(page);
  };
  for (const [how, act] of [["drawn again", redraw], ["left", leave]]) {
    [page, locked, context] = await lock(waiting, "waits.json");
    await lose();
    await room(page, 0);
    await choose(page, "lv", "2");
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4")).exposures.length);
    const full = [await stored(), await log(page), await kept(page)];
    await room(page, itsRoom + 100);
    await act(page);
    check(`a log entry and a recipe wait for room, a little is made, and the page is ${how}: the entry is stored`, [full, await stored(), await kept(page)], [[1, 2, []], 2, []]);
    await room(page, 1e6);
    await act(page);
    check("... and the recipe once there is room for it too", [await stored(), await kept(page)], [2, [["waits.json", 3]]]);
    await context.close();
  }
  // (An entry of another study, which this page has left.)
  [page, locked, context] = await lock(waiting, "waits.json");
  await openCsv(page, csv(), "other.csv");
  await click(page, "blind");
  await click(page, "reveal");
  await room(page, 0);
  await choose(page, "lv", "7");
  await click(page, "study-beer");
  await lose();
  await room(page, 0);
  await openRecipe(page, waiting, "waits.json");
  const waits = [(await entries()).map((list) => list.length), await kept(page)];
  await room(page, itsRoom + 100);
  await redraw(page);
  check("... also when the entry is of another study, and the page is drawn again", [waits, (await entries()).map((list) => list.length), await kept(page), await page.locator("#storage-warning").isVisible()], [[[1], []], [2], [], false]);
  await room(page, 1e6);
  await redraw(page);
  check("... and the recipe after it", await kept(page), [["waits.json", 3]]);
  await context.close();

  // Something of beer could not be stored, and then another tab removes the entries that beer's log had copied from a file:
  // they stay removed as this page is drawn again, which tries to store what beer still lacks.
  context = await newContext();
  page = await go(context, "/?blind=1");
  await click(page, "reveal");
  for (const lv of ["2", "3"]) await choose(page, "lv", lv);
  const copy = await saveAnalysis(page);
  await context.close();
  const small = scripted([pw.snv(), pw.snv(), pw.pls({ components: 3, scale: false })]);
  for (const [what, refused, more] of [
    ["the entry of a script run", null, 1],
    ["an exclusion", (page) => page.evaluate(() => ((document.getElementById("exclude-id").value = "C4"), document.getElementById("exclude-id-button").click())), 0],
  ]) {
    context = await newContext();
    page = await go(context, "/?blind=1");
    await page.setInputFiles("#analysis-open", { name: "copy.json", mimeType: "application/json", buffer: Buffer.from(typeof copy === "string" ? copy : JSON.stringify(copy)) });
    await page.waitForFunction(() => /copy\.json/.test(document.getElementById("file-status").textContent));
    await idle(page);
    const ofBeer = () => page.evaluate(() => {
      const { generation, exposures } = JSON.parse(localStorage.getItem("patworks-online:beer:logs:v4"));
      return [generation, exposures.filter((entry) => !entry.imported).length, exposures.filter((entry) => entry.imported).length];
    });
    await click(page, "reveal"); // (an entry of its own)
    await click(page, "reblind");
    const first = await ofBeer();
    if (refused) {
      await room(page, 0);
      await refused(page);
      await page.waitForFunction(() => /was not/i.test(document.getElementById("curation-status").textContent));
      await idle(page);
    }
    // Another file, locked with a recipe that this browser then loses: drawn again, it is stored again, after the log entries that wait.
    await openCsv(page, csv(), "other.csv");
    if (refused) await room(page, 1e6);
    await click(page, "blind");
    await openRecipe(page, small, "small.json");
    await click(page, "reveal");
    await lose();
    if (!refused) {
      await room(page, 0);
      const quiet = await page.locator("#storage-warning").isHidden();
      await page.evaluate(() => document.getElementById("script-run").click());
      await page.waitForFunction(() => !document.getElementById("storage-warning").hidden, null, { timeout: 5000 }).catch(() => {});
      check("a script is run while beer's test set is hidden and the storage is full: the page says at once that the entry in beer's log is only here", [quiet, says(await text(page, "storage-warning"), /Entries of beer, which this page left, are only on this page, and closing or reloading it would lose them/), await ofBeer()], [true, true, first]);
      await idle(page);
    }
    const other = await context.newPage();
    await go(other, "/");
    await click(other, "remove-copied");
    await click(other, "ask-yes");
    await other.waitForFunction(() => /Copied entries removed/.test(document.getElementById("curation-status").textContent));
    const removed = await ofBeer();
    await room(page, 1e6);
    await redraw(page);
    await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.endsWith(":recipes:v1"))); // (the last of what is stored)
    const shown = await other.evaluate(() => globalThis.patworksPage.state().exposures.filter((entry) => entry.imported).length);
    check(`${what} of beer finds no room, another tab removes beer's copied entries, and this one is drawn again: they stay removed, and nothing is lost`, [first.slice(1).every((count) => count > 0), removed, await ofBeer(), shown, await page.locator("#storage-warning").isHidden()], [true, [1, first[1], 0], [1, first[1] + more, 0], 0, !refused]); // (a refusal is said until a decision is stored)
    await context.close();
  }

  // Every logged model asks for its recipe at every redraw: a large one is read, and checked against its digest, once.
  context = await newContext();
  await context.addInitScript(() => {
    globalThis.largeTexts = { read: 0, checked: 0 };
    const [parse, encode] = [JSON.parse, TextEncoder.prototype.encode];
    JSON.parse = (value, ...rest) => (String(value).length > 200000 && globalThis.largeTexts.read++, parse(value, ...rest));
    TextEncoder.prototype.encode = function (value) {
      if (value?.length > 200000) globalThis.largeTexts.checked++;
      return encode.call(this, value);
    };
  });
  page = await go(context, "/?blind=1");
  const work = () => page.evaluate(() => {
    const { read, checked } = globalThis.largeTexts;
    globalThis.largeTexts = { read: 0, checked: 0 };
    return [read, checked];
  });
  await openRecipe(page, large(32, 6), "large.json");
  await click(page, "reveal");
  for (const lv of ["1", "2", "3", "4", "5", "6"]) await choose(page, "lv", lv);
  await work();
  await openRecipe(page, scripted([pw.snv(), pw.snv(), pw.pls({ components: 3, scale: false })]), "small.json");
  const opening = await work();
  for (const lv of ["2", "1", "3"]) await choose(page, "lv", lv);
  check("a large recipe with 7 entries in the log, another one opened, held back and changed: the large one is not read or checked again", [opening, await work(), await log(page), await kept(page), (await numbers(page)).rmsep], [[0, 0], [0, 0], 7, [["large.json", 6]], null]);
  await go(page, "/");
  check("... opened again: the locked model, its recipe read and checked once for all 7 entries", [await work(), await now(page), await log(page)], [[1, 1], ["large.json", 6, 6], 7]);
  await context.close();

  // A summary has the key of the lock, not its words.
  [page, locked, context] = await lock(six, "six.json");
  for (const lv of ["1", "2", "3", "4", "5"]) await choose(page, "lv", lv);
  await summarise(page);
  await go(page, "/");
  check("the log summarised: the locked recipe opens", [await now(page), await numbers(page)], [["six.json", 6, 6], locked]);
  await loseRecipes(page);
  await go(page, "/");
  check("... its steps gone: the page says so", [await now(page), (await numbers(page)).rmsep, says(await box(page), /The model locked here cannot be built again: it was made with a recipe, which this browser no longer has: open the recipe file again to get it back\./)], [null, null, true]);
  await context.close();
});

section("a saved analysis of a recipe", async () => {
  const context = await newContext();
  const page = await go(context);
  const saved = {};
  for (const [name, list] of [["steps", [...DS2, pw.pls({ components: 5, scale: false })]], ["features", [pw.snv(), pw.pca({ numComponents: 5 }), pw.pcr({ components: 3 })]], ["classes", [...DS2, pw.plsda({ components: 5 })]]]) {
    await openRecipe(page, scripted(list, { excluded: ["C4"] }), `${name}.json`);
    await choose(page, "lv", "3");
    saved[name] = [await saveAnalysis(page), await numbers(page), await recipeOf(page)];
  }
  const file = JSON.parse(saved.steps[0]);
  check("version 4, with the feature it needs and the steps", [file.version, file.requires, file.settings.preprocess, file.settings.recipe.steps.map(({ op }) => op), file.settings.recipe.model.components, file.settings.numComponents], [4, ["recipe"], "recipe", ["SavGol", "snv"], 5, 3]);
  await context.close();
  const other = await newContext();
  const fresh = await go(other, "/?pre=msc");
  const opened = async (content) => {
    await fresh.evaluate((said) => (document.getElementById("file-status").textContent = said), START);
    await fresh.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
    return settled(fresh);
  };
  for (const [name, [content, was, recipe]] of Object.entries(saved)) {
    const said = await opened(content);
    check(`${name}: opened in another browser, every number matches`, [says(said, /^Opened saved\.json: all \d+ saved (class )?predictions match/), await numbers(fresh), (await recipeOf(fresh)).steps], [true, was, recipe.steps]);
  }
  const before = await everything(fresh);
  const refused = async (name, change, wanted) => {
    const bad = JSON.parse(saved.steps[0]);
    change(bad);
    const said = await opened(bad);
    check(`${name}: refused, and nothing changed`, [says(said, wanted), alike(await everything(fresh), before)], [true, true]);
  };
  await refused("steps without the feature", (f) => (f.requires = ["later-preprocessing"]), /^saved\.json was not opened: it holds the steps of a recipe but does not list "recipe" among the features it needs; nothing changed\.$/);
  await refused("the feature without steps", (f) => delete f.settings.recipe, /^saved\.json was not opened: it needs the steps of a recipe and does not hold them; nothing changed\.$/);
  await refused("a step this page does not know", (f) => (f.settings.recipe.steps[0].op = "Magic"), /^saved\.json was not opened: the steps of its recipe cannot be used here: .*Magic.* Nothing changed\.$/);
  await refused("another model than its steps have", (f) => (f.settings.model = "pcr"), /^saved\.json was not opened: the steps of its recipe cannot be used here: its model is not that of its steps\. Nothing changed\.$/);
  // Each with its own reason, not that of the failure before.
  await refused("more components than the rows allow", (f) => (f.settings.recipe.model.components = 1e9), /^saved\.json: its settings could not be fitted \(.*\b31 components\), so nothing was changed\.$/);
  await refused("variables left out beside the recipe", (f) => (f.settings.excludedRanges = [[1300, 1400]]), /^saved\.json: its settings could not be fitted \(The recipe has its own choice of variables, and 1300–1400 nm is excluded as well\), so nothing was changed\.$/);
  // Its own Stop, after another setting was changed while it was fitted.
  const slow = (values) => fresh.evaluate((v) => globalThis.patworksPage.slowWorker(v), values);
  await slow({ delay: 60000 });
  await fresh.evaluate((said) => (document.getElementById("file-status").textContent = said), START);
  await fresh.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(saved.classes[0].replace('"C4"', '"C5"')) });
  await fresh.waitForSelector("#fit-stop", { timeout: 15000 });
  await fresh.selectOption("#cv-method", "contiguous");
  await slow({});
  await fresh.click("#fit-stop");
  const stopped = await settled(fresh);
  check("stopped after another cross-validation was chosen: all of it goes back", [stopped, alike(await everything(fresh), before)], ["saved.json: its settings could not be fitted (its fit was stopped), so nothing was changed.", true]);
  const more = JSON.parse(saved.steps[0]);
  more.settings.lv = 9;
  check("more components than the recipe has: ignored, and said", says(await opened(more), /Ignored as invalid: lv\./));
  await other.close();
});

section("the recipe text after a lock", async () => {
  // A change of the excluded samples is logged after its model is drawn.
  const context = await newContext();
  const page = await go(context, "/?blind=1");
  const file = await saveAnalysis(page);
  const entries = async () => [(await recipeOf(page)).confirmation.exposures, await page.evaluate(() => globalThis.patworksPage.state().exposures)].map((log) => log.map(({ at, how, model }) => [at, how, model]));
  const same = async (what, count) => {
    const [shown, log] = await entries();
    check(`${what}: every entry of the log is in the recipe on the page`, [log.length, shown.length, JSON.stringify(shown) === JSON.stringify(log)], [count, count, true]);
  };
  await click(page, "reveal");
  await exclude(page, "C12");
  await same("C12 left out by hand", 3);
  await openRecipe(page, scripted([...DS2, pw.pls({ components: 6, scale: false })]), "six.json");
  await same("a recipe opened, which restores C12", 4);
  await undo(page);
  await same("undone", 6);
  await page.evaluate((said) => (document.getElementById("file-status").textContent = said), START);
  await page.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: Buffer.from(file) });
  await settled(page);
  await same("a saved analysis opened, which restores it", 8);
  await context.close();
});

section("undo", async () => {
  const context = await newContext();
  const page = await go(context, "/?pre=msc&cv=kfold&folds=6&from=1000&to=1800");
  await exclude(page, "C7", "a bubble");
  await leaveOut(page, 1400, 1450);
  const was = [await numbers(page), await recipeOf(page), await page.evaluate(() => globalThis.patworksPage.state().excluded.map(({ id, reason }) => [id, reason]))];
  const recipe = await recipeOf(page);
  const next = { ...plain(recipe), steps: plain(pw.pipeline(pw.snv(), modelOf.pcr(4)).describe()), selection: { fitRole: "calibration", externalRole: "test" } };
  delete next.input.excludedRanges;
  delete next.input.window;
  delete next.input.channels;
  next.input.window = { from: 1100, to: 2000 };
  await openRecipe(page, next, "next.json");
  check("(the recipe is on screen)", await page.evaluate(() => [globalThis.patworksPage.state().model, globalThis.patworksPage.state().excluded, globalThis.patworksPage.state().excludedRanges]), ["pcr", [], []]);
  await choose(page, "lv", "5");
  check("another setting: Undo is off, and the card says why", [await page.isDisabled("#recipe-undo"), (await card(page)).state], [true, "The settings were changed since, so this is no longer its model, and Undo is off."]);
  await choose(page, "lv", "4");
  check("... that setting put back: on again", [await page.isDisabled("#recipe-undo"), (await card(page)).undo], [false, true]);
  const said = await undo(page);
  check("Undo: model, settings and exclusions with their reasons are back", [said, await numbers(page), await recipeOf(page), await page.evaluate(() => globalThis.patworksPage.state().excluded.map(({ id, reason }) => [id, reason]))], ["next.json is undone: the settings from before are back.", ...was]);
  const log = await page.evaluate(() => globalThis.patworksPage.logLines("curation"));
  check("... logged, not erased", [log.length, log.filter((line) => /next\.json/.test(line)).length, await page.evaluate(() => globalThis.patworksPage.invariant().ok), await page.isVisible("#recipe-card")], [6, 3, true, false]);
  // One level: the second recipe's Undo goes back to the first recipe, not further.
  await openRecipe(page, next, "one.json");
  const one = await numbers(page);
  await openRecipe(page, recipe, "two.json");
  await undo(page);
  check("one Undo: of the recipe opened last", [await numbers(page), await page.isVisible("#recipe-card")], [one, false]);
  await openRecipe(page, recipe, "two.json");
  await page.click("#recipe-close");
  check("Close: the card goes, the settings stay", [await page.isVisible("#recipe-card"), await page.evaluate(() => globalThis.patworksPage.state().preprocess)], [false, "msc"]);
  await context.close();
});

section("blind mode", async () => {
  const source = await newContext();
  const recipe = await recipeOf(await go(source, "/?pre=msc&lv=3"));
  await source.close();
  let context = await newContext();
  let page = await go(context, "/?blind=1&lv=4");
  const hidden = () => page.evaluate(() => [globalThis.patworksPage.numbers().rmsep, /\d/.test(document.getElementById("tile-rmsep").textContent)]);
  const log = () => page.evaluate(() => globalThis.patworksPage.logLines("blind").length);
  await openRecipe(page, recipe, "blind.json");
  check("hidden: stays hidden, and nothing is logged", [await hidden(), await log()], [[null, false], 0]);
  await undo(page);
  check("... after Undo too", [await hidden(), await log()], [[null, false], 0]);
  await click(page, "reveal");
  const [locked, entries] = [await numbers(page), await log()];
  check("(locked)", [locked.rmsep !== null, entries], [true, 1]);
  const said = await openRecipe(page, recipe, "after.json");
  check("after a lock: a model not seen here is held back, and the page says so", [await hidden(), await log(), says(said, /The test results of this model were not seen here, so they are hidden: the blind mode box says why\.$/)], [[null, false], 1, true]);
  await undo(page);
  check("... Undo: the locked model with its test result, nothing logged", [await numbers(page), await log()], [locked, 1]);
  await openRecipe(page, recipe, "after.json");
  await click(page, "reveal");
  check("... locked by the person: shown, and logged", [(await hidden())[1], await log()], [true, 2]);
  await undo(page);
  check("... Undo then: the model seen before is shown, and logged as seen after that lock", [await numbers(page), await page.evaluate(() => globalThis.patworksPage.logLines("blind").map((line) => line.replace(/, [^,]*, [^,]*$/, "")))], [locked, [...["SNV, 400–2250 nm, 4 LV", "MSC, 400–2250 nm, 3 LV"].map((m) => `${m}, venetian blinds (5 folds): locked`), "SNV, 400–2250 nm, 4 LV, venetian blinds (5 folds): seen after locking"]]);
  await context.close();

  // Undo to a model whose results were hidden, when the recipe's were locked meanwhile.
  context = await newContext();
  page = await go(context, "/?blind=1&lv=6");
  await openRecipe(page, recipe, "blind.json");
  await click(page, "reveal");
  await undo(page);
  check("the recipe's model locked, then undone: the model before, never seen, stays hidden", [await page.evaluate(() => globalThis.patworksPage.state().lv), await hidden(), await log()], [6, [null, false], 1]);
  await context.close();

  context = await newContext();
  page = await go(context, "/?lv=4");
  await openRecipe(page, recipe, "open.json");
  check("without blind mode: shown like any other setting", [(await numbers(page)).rmsep !== null, says(await status(page), /^Opened open\.json: MSC, 400–2250 nm, 3 LV, venetian blinds \(5 folds\)\.$/)], [true, true]);
  await context.close();
});

section("calibration and test rows", async () => {
  let context = await newContext();
  let page = await go(context, "/?pre=msc&lv=3");
  const file = await recipeOf(page);
  await page.click("#split-toggle");
  await page.waitForSelector("#split-test");
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await page.fill("#split-test", "15");
  await page.dispatchEvent("#split-test", "change");
  await page.click("#split-preview");
  await applySplitCard(page, { blind: false });
  const [recipe, was] = [await recipeOf(page), await numbers(page)];
  const said = await openRecipe(page, file, "file.json");
  check("a recipe with the file's rows, while others are chosen here: opened, said, and the rows stay", [says(said, /^Opened file\.json/), (await card(page)).notes, (await numbers(page)).key], [true, ["It was made with the calibration and test rows of the file; those chosen in the page stay."], was.key]);
  await context.close();
  context = await newContext();
  page = await go(context, "/?lv=5");
  const before = (await numbers(page)).ids;
  await openRecipe(page, recipe, "split.json");
  check("a recipe with rows chosen in the page: said, offered, and nothing of them applied", [says((await card(page)).notes[0], /^It was made with other calibration and test rows \(.*, 15 test of 60 candidates\)\. Those on screen stay\.$/), (await card(page)).notes.slice(1), await page.isVisible("#recipe-split"), (await numbers(page)).ids], [true, ["Its author had seen the test results."], true, before]);
  await page.click("#recipe-split");
  await page.waitForFunction(() => /is offered below/.test(document.getElementById("split-status")?.textContent));
  if (await page.isVisible("#split-replace")) await page.check("#split-replace");
  await applySplitCard(page, { blind: false });
  check("... shown and applied: its rows, with its settings and numbers, and no more offer; nothing is left to open", [await numbers(page), await page.isVisible("#recipe-split"), says(await text(page, "split-status"), /^Split applied: (?!.* Now open )/)], [was, false, true]);
  await context.close();
});

section("batches", async () => {
  const weeks = csv({ columns: { batch: (i, role) => (role === "test" ? `F${i % 3}` : "ABCDEFGH"[i % 8]) } });
  let context = await newContext();
  let page = await go(context);
  await openCsv(page, weeks, "weeks.csv");
  await choose(page, "cv-method", "loo");
  const whole = [await recipeOf(page), await numbers(page)];
  await context.close();
  context = await newContext();
  page = await go(context);
  const beers = await recipeOf(page);
  await openCsv(page, weeks, "weeks.csv");
  await openRecipe(page, whole[0], "whole.json");
  check("its own study: the whole-batch design and its numbers", [(await numbers(page)).rmsecv, (await numbers(page)).batch.foldIds, (await card(page)).notes], [whole[1].rmsecv, whole[1].batch.foldIds, []]);
  await openRecipe(page, foreign(beers), "rows.json");
  check("a recipe by row, on a study with batches: they are kept whole, and said", [(await numbers(page)).batch.whole, (await numbers(page)).batch.leaked ?? null, says((await card(page)).notes.join(" "), /It leaves out single rows\. weeks\.csv has batches, so whole batches are left out here/)], [true, null, true]);
  // A design by row with its reason.
  const split = plain(whole[0]);
  Object.assign(split.validation, { method: "venetian", folds: 5, seed: 0, blockSize: 1, split: "rows", design: "venetian", designFolds: 5, designSeed: 0, reason: "repeat scans" });
  for (const key of ["foldIds", "groups", "groupColumn"]) delete split.validation[key];
  await openRecipe(page, split, "split.json");
  check("its own study, split across folds with a reason: as it says, with the reason", [(await numbers(page)).batch.whole, (await numbers(page)).batch.reason, says((await card(page)).notes.join(" "), /Its cross-validation splits batches across folds\. Its reason: repeat scans\./)], [false, "repeat scans", true]);
  const before = await everything(page);
  delete split.validation.reason;
  await openRecipe(page, whole[0], "whole.json");
  const said = await openRecipe(page, split, "none.json");
  check("... without a reason: refused", says(said, /^none\.json was not opened: its cross-validation puts \d+ of 8 batches in both training and test, and it gives no reason\. Nothing changed\.$/));
  check("... and the design from before is on screen", [(await numbers(page)).rmsecv, await page.isVisible("#batch-refusal"), before.length > 0], [whole[1].rmsecv, false, true]);
  await click(page, "study-beer");
  await openRecipe(page, whole[0], "whole.json");
  check("a whole-batch design on beer: by row, and said", [(await numbers(page)).batch ?? null, says((await card(page)).notes.join(" "), /It keeps batches whole, and beer has no batches here: single rows are left out instead/), says((await card(page)).notes.join(" "), /its batches/)], [null, true, true]);
  await context.close();
});

section("classes", async () => {
  const context = await newContext();
  const page = await go(context);
  await openCsv(page, csv({ columns: { class: (i, role) => (beer[role].y[i] > 11 ? "strong" : "light") } }), "classes.csv");
  await choose(page, "model", "plsda").catch(() => {});
  await page.waitForFunction(() => globalThis.patworksPage.state().model === "plsda");
  await idle(page);
  await choose(page, "lv", "3");
  const [recipe, was] = [await recipeOf(page), await numbers(page)];
  await choose(page, "lv", "5");
  await openRecipe(page, recipe, "classes.json");
  check("PLS-DA on the class column: its numbers again", [await numbers(page), (await card(page)).notes], [was, []]);
  await openRecipe(page, foreign(recipe, (r) => (r.input.classes = { name: "variety", order: ["a", "b", "c"] })), "variety.json");
  check("... other classes: said", says((await card(page)).notes.join(" "), /Its classes were "a","b","c"; here they are "light","strong", from the column “class”\./));
  await openCsv(page, csv({ columns: { class: (i) => (i % 2 ? "a" : "b") }, response: null }), "only-classes.csv");
  const said = await openRecipe(page, foreign(recipe, (r) => { r.steps = plain(pw.pipeline(pw.snv(), modelOf.pls(3)).describe()); Object.assign(r.input, { response: "protein", responseUnit: "%", classes: undefined }); delete r.classDefinition; delete r.validation.scoring; }), "protein.json");
  check("a recipe for a number, where there are classes only: refused", says(said, /^protein\.json was not opened: it predicts a number, and only-classes\.csv has no numeric reference values\. Nothing changed\.$/));
  await context.close();
});

section("presses", async () => {
  const source = await newContext();
  const recipe = await recipeOf(await go(source, "/?pre=msc&lv=3"));
  await source.close();
  const context = await newContext();
  const page = await go(context, "/?lv=4");
  const slow = (values) => page.evaluate((v) => globalThis.patworksPage.slowWorker(v), values);
  await slow({ hold: true });
  await give(page, recipe, "pressed.json");
  await page.waitForFunction(() => globalThis.patworksPage.recipe()?.fitting && globalThis.patworksPage.engine().busy);
  const [still, during] = await pressWhile(page, "#view-raw", () => slow({}));
  check("its result comes while a button is pressed: nothing moves, nothing is drawn until the release", [still, during], [true, 0]);
  check("... then it is open", says(await settled(page), /^Opened pressed\.json/));
  await slow({ hold: true });
  await give(page, { ...plain(recipe), steps: plain(pw.pipeline(pw.snv(), modelOf.pls(5)).describe()) }, "overtaken.json");
  await page.waitForFunction(() => globalThis.patworksPage.recipe()?.fitting && globalThis.patworksPage.engine().busy);
  await page.selectOption("#lv", "2");
  await slow({});
  check("a setting changed before it is fitted: said, and that setting is in use", [await settled(page), await page.evaluate(() => globalThis.patworksPage.state().lv), (await numbers(page)).lv, (await card(page)).undo], ["Opened overtaken.json, but the settings were changed before it was fitted.", 2, 2, false]);
  // Two files straight after each other.
  await give(page, recipe, "a.json");
  await give(page, { ...plain(recipe), steps: plain(pw.pipeline(pw.snv(), modelOf.pls(5)).describe()) }, "b.json");
  await page.waitForFunction(() => /^Opened b\.json/.test(document.getElementById("file-status").textContent), null, { timeout: 60000 });
  await idle(page);
  await undo(page);
  check("two recipes in a row: one after the other, and Undo goes back to the first", await page.evaluate(() => [globalThis.patworksPage.state().preprocess, globalThis.patworksPage.state().lv]), ["msc", 3]);
  // The press it waits for leaves something out itself: that decision comes while the recipe is fitted.
  for (const [button, change] of [["#exclude-id-button", "C9"], ["#exclude-range-button", "1100–1200 nm"]]) {
    const own = await newContext();
    const other = await go(own, "/?lv=4");
    await other.evaluate(() => {
      document.getElementById("curation-form-panel").open = true;
      ["exclude-id", "range-from", "range-to"].forEach((id, k) => (document.getElementById(id).value = ["C9", "1100", "1200"][k]));
    });
    await pressWhile(other, button, () => give(other, recipe, "restores.json").then(() => other.waitForTimeout(700)));
    await settled(other);
    const { excluded, excludedRanges } = await other.evaluate(() => globalThis.patworksPage.state());
    const undone = await text(other, "curation-status");
    check(`${change} left out with the very press that a recipe waits for: the recipe restores it, as logged and said, and the line under Curation does not say that it is left out`, [(await other.evaluate(() => globalThis.patworksPage.logLines("curation"))).map((line) => line.split(",")[0]), (await card(other)).notes, excluded.length + excludedRanges.length, undone], [[`${change} excluded`, `${change} restored by opening restores.json`], [`Opening it changed what is left out, as logged: restored ${change}.`], 0, ""]);
    await own.close();
  }
  await context.close();

  // What comes from a file waits for the release, also when the part of the page that reads recipes is still on its way.
  const saved = (name) => JSON.parse(readFileSync(new URL(`fixtures/saved/${name}.json`, import.meta.url), "utf8"));
  const giveAnalysis = (target, file, name) => target.setInputFiles("#analysis-open", { name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  const opened = (target, name) => target.waitForFunction((file) => document.getElementById("file-status").textContent.includes(file) && !document.body.dataset.busy, name, { timeout: 60000 }).then(() => status(target));
  /** Press `selector` while recipe-card.js is on its way for a saved analysis, and let it come under the press. */
  const whileItLoads = async (selector, options, prepare = () => {}) => {
    const own = await newContext();
    const target = await go(own, "/?lv=3");
    await target.addStyleTag({ content: "* { overflow-anchor: none !important; }" }); // (which Safari lacks)
    await prepare(target);
    let let_;
    const gate = new Promise((resolve) => (let_ = resolve));
    const asked = target.waitForRequest(/recipe-card\.js/);
    await target.route(/recipe-card\.js/, async (route) => (await gate, route.continue()));
    await giveAnalysis(target, saved("v4-steps-recipe-blind"), "theirs.json");
    await asked;
    const look = () => target.evaluate(() => JSON.stringify([globalThis.patworksPage.state(), document.getElementById("file-status").textContent]));
    const before = await look();
    let during;
    const [stays, , atClick] = await pressWhile(target, selector, async () => {
      const came = target.waitForResponse(/recipe-card\.js/);
      let_();
      await (await came).finished();
      await target.waitForTimeout(600);
      during = await look();
    }, options);
    const line = await opened(target, "theirs.json");
    await idle(target);
    return { target, press: [stays, during === before, atClick !== null], line, end: () => own.close() };
  };
  for (const how of ["mouse", "space"]) {
    const { target, press, line, end } = await whileItLoads("#blind", { how, x: 6, y: 6 });
    check(`Blind pressed by ${how} to switch blind mode on while the module loads for a saved analysis in blind mode: nothing is written until the click, blind mode is on, the test result stays hidden and nothing is logged`,
      [press, await target.isChecked("#blind"), await target.evaluate(() => globalThis.patworksPage.state().blind), await rmsep(target), await target.evaluate(() => globalThis.patworksPage.logLines("blind")), says(line, /^Opened theirs\.json: all 60/)], [[true, true, true], true, true, "hidden", [], true]);
    await end();
  }
  {
    const { target, press, end } = await whileItLoads("#exclude-id-button", {}, async (target) => {
      await target.evaluate(() => {
        for (let panel = document.getElementById("exclude-id-button").closest("details"); panel; panel = panel.parentElement.closest("details")) panel.open = true;
      });
      await target.selectOption("#exclude-id", "C9");
    });
    check("... Exclude sample gets its click, and the decision is in the log", [press, (await target.evaluate(() => globalThis.patworksPage.logLines("curation"))).some((entry) => /C9/.test(entry))], [[true, true, true], true]);
    await end();
  }

  // Other spectra, or another recipe, that waited for a press on something of the recipe before them.
  const other = csv({ letter: "W" });
  const giveCsv = (target) => target.setInputFiles("#spectra-open", { name: "other.csv", mimeType: "text/csv", buffer: Buffer.from(other) });
  const rows = plain(recipe);
  rows.selection.split = { method: "kennard-stone", space: "file", count: 45, testIds: Array.from({ length: 15 }, (_, i) => `C${2 * i + 2}`), notCandidates: [], scale: false };
  for (const [what, button] of [["Undo", "#recipe-undo"], ["Show its calibration and test rows", "#recipe-split"]]) for (const next of ["other spectra", "another recipe"]) {
    const own = await newContext();
    const target = await go(own, "/?lv=4");
    await openRecipe(target, rows, "first.json");
    const seen = errors.length;
    const [, , atClick] = await pressWhile(target, button, async () => {
      await (next === "other spectra" ? giveCsv(target) : give(target, recipe, "second.json"));
      await target.waitForTimeout(500);
    });
    const line = await opened(target, next === "other spectra" ? "Opened other.csv" : "Opened second.json");
    check(`${what} pressed while ${next} opened: that is open, and nothing fails`, [atClick !== null, says(line, /^Opened (other\.csv|second\.json)/), errors.slice(seen), (await card(target))?.name ?? null], [true, true, [], next === "other spectra" ? null : "second.json"]);
    await own.close();
  }
  {
    // The same button while the next recipe is fitted: it was of the one before.
    const own = await newContext();
    const target = await go(own, "/?lv=4");
    await openRecipe(target, rows, "first.json");
    const shown = await target.isVisible("#recipe-split");
    await target.evaluate(() => globalThis.patworksPage.slowWorker({ hold: true }));
    await give(target, recipe, "second.json");
    await target.waitForFunction(() => globalThis.patworksPage.recipe()?.fitting && globalThis.patworksPage.engine().busy);
    check("the rows of a recipe are not offered while the next one is fitted", [shown, await target.isVisible("#recipe-split")], [true, false]);
    await target.evaluate(() => globalThis.patworksPage.slowWorker({}));
    await settled(target);
    await own.close();
  }
  for (const [what, next] of [["a saved analysis with another recipe", (target) => giveAnalysis(target, saved("v4-steps-classes-recipe"), "second.json")], ["another recipe", (target) => give(target, scripted([pw.snv(), pw.snv(), pw.pcr({ components: 5 })]), "second.json")]]) {
    const own = await newContext();
    const target = await go(own, "/?lv=4");
    await openRecipe(target, scripted([...DS2, pw.pls({ components: 5, scale: false })]), "first.json");
    const [, , atClick] = await pressWhile(target, "#recipe-leave", async () => {
      await next(target);
      await target.waitForTimeout(500);
    });
    const line = await opened(target, "Opened second.json");
    const inUse = await target.evaluate(() => globalThis.patworksPage.state().recipe?.name ?? null);
    if (inUse) await click(target, "recipe-leave");
    check(`"Use the controls instead" pressed while ${what} opened: the recipe the person saw is gone, that of the file stays, and pressed again it goes`, [atClick !== null, /but the settings were changed/.test(line) ? line : true, Boolean(inUse), await target.evaluate(() => globalThis.patworksPage.state().recipe ?? null)], [true, true, true, null]);
    await own.close();
  }
});

section("layout", async () => {
  const source = await newContext();
  const recipe = foreign(await recipeOf(await go(source, "/?pre=msc&lv=3")), (r) => {
    r.study.name = "A study with averyveryveryverylongnamewithoutanyspacesinitwhichmustwrapsomewhereonaphone";
    Object.assign(r.input, { response: "protein", responseUnit: "%", channels: 1850 });
  });
  await source.close();
  for (const [width, height, colorScheme] of [[390, 844, "light"], [768, 1024, "dark"], [820, 1180, "light"], [1024, 768, "dark"], [1194, 834, "light"]]) {
    const context = await newContext({ viewport: { width, height }, colorScheme, ...(option("browser") ? {} : { hasTouch: true }) });
    const page = await go(context);
    const small = (list) => page.evaluate((ids) => ids.map((q) => [q, document.querySelector(q).getBoundingClientRect()]).filter(([, b]) => b.height < 44 || b.width < 44).map(([q]) => q), list);
    await openRecipe(page, recipe, "a-long-file-name-of-a-recipe-that-was-written-by-a-script-on-2026-11-03-at-noon.json");
    const seen = await page.evaluate(() => {
      const box = document.getElementById("recipe-card").getBoundingClientRect();
      const luminance = (colour) => colour.match(/[\d.]+/g).slice(0, 3).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const back = luminance(getComputedStyle(document.getElementById("recipe-card")).backgroundColor);
      const contrast = ["recipe-title", "recipe-text", "recipe-notes", "recipe-state"].map((id) => luminance(getComputedStyle(document.getElementById(id)).color)).map((v) => (Math.max(v, back) + 0.05) / (Math.min(v, back) + 0.05));
      return {
        sideways: document.documentElement.scrollWidth > innerWidth,
        outside: [...document.querySelectorAll("#recipe-card *")].filter((e) => e.offsetParent && (e.getBoundingClientRect().right > box.right + 0.5 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline")).map((e) => e.id || e.tagName),
        readable: Math.min(...contrast) >= 4.5,
      };
    });
    check(`${width} px, ${colorScheme}: no sideways scroll, nothing out of the card, readable, targets of 44 px`, [seen, await small(["label[for=recipe-open]", "#recipe-undo", "#recipe-close"])], [{ sideways: false, outside: [], readable: true }, []]);
    // A recipe that the controls cannot show, with a long list of steps.
    const long = foreign(scripted([pw.spectralBandFeatures({ bands: [[1100, 1200], [1300, 1500], [1600, 1700]], bandNames: ["averyveryveryverylongnameofabandwithoutanyspacesinit", "b", "c"], measures: ["area", "height", "position"] }), pw.pls({ components: 3 })]));
    await openRecipe(page, long, "a-long-file-name-of-a-recipe-that-was-written-by-a-script-on-2026-11-03-at-noon.json");
    await click(page, "view-model");
    check("... with steps the controls cannot show: the same of the list of steps", [await page.evaluate(() => {
      const box = document.getElementById("prep-card").getBoundingClientRect();
      return [document.documentElement.scrollWidth > innerWidth, [...document.querySelectorAll("#recipe-steps, #recipe-steps *")].filter((e) => e.getBoundingClientRect().right > box.right + 0.5 || e.scrollWidth > e.clientWidth + 1).map((e) => e.id || e.tagName), document.getElementById("pre-scatter").offsetParent === null];
    }), await small(["#recipe-leave"])], [[false, [], true], []]);
    if (option("pictures")) await page.screenshot({ path: join(option("pictures"), `recipe-${width}.png`), fullPage: true });
    // Models that the controls do not have.
    for (const name of ["locally weighted PLS", "SIMCA"]) {
      await openRecipe(page, scripted(OTHERS[name], NEAR), "other.json");
      check(`... ${name}: no sideways scroll, no tile or reason cut off`, await page.evaluate(() => {
        const cut = (e) => e.offsetParent && (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > e.closest(".card, .tile").getBoundingClientRect().right + 0.5);
        const oneLine = (e) => e.getBoundingClientRect().height < 1.6 * parseFloat(getComputedStyle(e).fontSize);
        const tiles = [...document.querySelectorAll(".tile-value")].filter((e) => e.offsetParent);
        return [document.documentElement.scrollWidth > innerWidth, [...document.querySelectorAll(".no-view h2, .no-view p, .tile-value, .tile-note")].filter(cut).map((e) => e.textContent), tiles.filter((e) => !oneLine(e)).map((e) => e.textContent)];
      }), [false, [], []]);
      if (option("pictures")) await page.screenshot({ path: join(option("pictures"), `${name.split(" ")[0]}-${width}.png`), fullPage: true });
    }
    await openRecipe(page, recipe, "a-long-file-name-of-a-recipe-that-was-written-by-a-script-on-2026-11-03-at-noon.json");
    const place = () => page.evaluate(() => Math.round(document.getElementById("controls").getBoundingClientRect().top + scrollY));
    const at = await place();
    await choose(page, "lv", "5");
    check("... the card changes its words, and nothing below it moves", (await place()) - at, 0);
    await context.close();
  }
});

section("without a recipe", async () => {
  const context = await newContext();
  const asked = [];
  context.on("request", (request) => asked.push(new URL(request.url()).pathname));
  const page = await go(context);
  await choose(page, "lv", "4");
  check("the module is not loaded and the card not shown", [asked.some((path) => /recipe-(card|fit|views)/.test(path)), await page.isVisible("#recipe-card"), await card(page), (await numbers(page)).rmsep.toFixed(10)], [false, false, null, "0.7921665930"]);
  await context.route(/recipe-card\.js/, (route) => route.abort());
  const before = await everything(page);
  const said = await openRecipe(page, await recipeOf(page), "offline.json");
  check("the module does not load: said, and nothing changed", [says(said, /^offline\.json was not opened: the part of the page that reads recipes could not load .*Reload the page while online\.$/), alike(await everything(page), before)], [true, true]);
  const analysis = readFileSync(new URL("fixtures/saved/v4-steps-recipe.json", import.meta.url));
  await page.setInputFiles("#analysis-open", { name: "saved.json", mimeType: "application/json", buffer: analysis });
  await page.waitForFunction(() => /^saved\.json/.test(document.getElementById("file-status").textContent));
  check("... nor for a saved analysis of a recipe: said, and nothing changed", [says(await status(page), /^saved\.json was not opened: the part of the page that reads recipes could not load .*Reload the page while online\. Nothing changed\.$/), alike(await everything(page), before)], [true, true]);
  errors.splice(0, errors.length, ...errors.filter((message) => !/ERR_FAILED|Failed to load resource|access control|could not load/i.test(message)));
  await context.close();
});

for (const [name, run] of sections) {
  if (option("only") && !option("only").split(",").includes(name)) continue;
  console.log(`\n${name}`);
  await run();
}
console.log("");
check("no page logged an error", errors, []);
await browser.close();
close();
if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("Recipe page checks passed.");

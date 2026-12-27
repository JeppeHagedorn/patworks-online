#!/usr/bin/env node
// How a family of methods is hooked into patworks.js (docs/ADDING_A_FAMILY.md),
// tried with a family that exists only here: tools/fixtures/trial-family.js, a
// step that centres (as meanCenter() does), one that keeps every k-th column
// (as selectFeatures() can), one that computes two features, one that chooses
// columns by the reference values, one that reads a column about the samples,
// one that fails with new rows, and a classifier.
//
//   node tools/check_families.mjs
//
// A copy of web/ gets its registrations at the places seeded for them, by the
// same few lines a real family takes. Then the trial steps must give what the
// built-in ones give in every place of a chain and every route, a route that
// cannot take them must say so, and a file that is missing must be named.
//
// It also holds the seeded places themselves: every family of the list has its
// line in each file, and branches that each write under their own merge without
// a conflict (tried with git merge-file, one family after another).

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { familyChecks } from "./family_checks.mjs";
import { sized } from "./module_size.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const FAMILIES = ["envelope", "robust", "explain", "impute", "svm", "projection", "maps", "multiway", "imaging", "trees", "regression"];

const folder = mkdtempSync(`${tmpdir()}/patworks-families-`);
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
cpSync(`${root}web`, folder, { recursive: true });
writeFileSync(`${folder}/package.json`, `{ "type": "module" }`);
cpSync(`${root}tools/fixtures/trial-family.js`, `${folder}/trial-family.js`);
/** Put `lines` under the line of a family; `nth` of the lines like it. */
const seed = (file, mark, lines, nth = 0) => {
  const text = readFileSync(`${folder}/${file}`, "utf8").split("\n");
  const at = text.flatMap((line, i) => (line === mark ? [i] : []))[nth];
  if (at === undefined) throw new Error(`${file} has no line ${JSON.stringify(mark)}`);
  text.splice(at + 1, 0, ...lines);
  writeFileSync(`${folder}/${file}`, text.join("\n"));
};
seed("contract.js", "  // ---- maps", ["  TrialCenter: laterStep,", '  TrialSubset: { ...laterStep, learns: "none", output: "subset" },', '  TrialHalves: { ...laterStep, learns: "none", output: "features", axis: "gone" },',
  '  TrialTop: { ...laterStep, learns: "y", response: "numeric", output: "chosen" },', '  TrialTopUnsaid: { ...laterStep, learns: "y", output: "chosen" },', '  TrialLift: { ...laterStep, rows: [{ field: "group", at: "fit+predict" }] },', '  TrialFault: { ...laterStep, learns: "none" },'], 0);
seed("contract.js", "  // ---- maps", ["  TrialNearestMean: laterClassifier,", "  TrialMean: laterRegressor,"], 1);
seed("patworks.js", "// ---- maps", [
  'const trialPart = familyPart("The trial family", () => import("./trial-family.js"));',
  'export const trialCenter = later(trialPart, "trialCenter()", "TrialCenter", {});',
  'export const trialSubset = later(trialPart, "trialSubset()", "TrialSubset", { every: [2, whole(1), "Every"] });',
  'export const trialHalves = later(trialPart, "trialHalves()", "TrialHalves", {});',
  'export const trialNearestMean = later(trialPart, "trialNearestMean()", "TrialNearestMean", { farthest: [1e6, number({ positive: true })], penalties: [null], least: [1, whole(1)], gives: ["all", choice("all", "gap", "short")] });',
  'export const trialMean = later(trialPart, "trialMean()", "TrialMean", { least: [1, whole(1)], gives: ["all", choice("all", "gap", "short")] });',
  'export const trialTop = later(trialPart, "trialTop()", "TrialTop", { top: [10, whole(1)] });',
  'export const trialTopUnsaid = later(trialPart, "trialTopUnsaid()", "TrialTopUnsaid", { top: [10, whole(1)] });',
  'export const trialLift = later(trialPart, "trialLift()", "TrialLift", { column: ["temperature"] });',
  'export const trialFault = later(trialPart, "trialFault()", "TrialFault", { gives: ["all", choice("all", "gap", "short", "few")] });',
  "export const trialAlive = () => trialPart.now.alive();",
  'export async function trialMeans(...args) {\n  return viaPart(trialPart, "trialMeans", args, false);\n}',
]);

const load = async (at, tag) => {
  const pw = await import(`${pathToFileURL(`${at}/patworks.js`)}${tag ? `?${tag}` : ""}`);
  await pw.load({ module: readFileSync(`${folder}/pkg/patworks_wasm_bg.wasm`), prefetch: false });
  return pw;
};
const pw = await load(folder, "families");
const { check, refusal, finish, model, step, called } = familyChecks(pw, pathToFileURL(`${folder}/`));

const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(`${root}web/data/beer.json`, "utf8"))).role("calibration");
// 40 rows, 60 columns, groups of five and three classes.
const data = new pw.Dataset({
  ...beer, X: Float64Array.from({ length: beer.rows * 60 }, (_, k) => beer.X[Math.floor(k / 60) * beer.cols + (k % 60) * 15]), axis: Float64Array.from({ length: 60 }, (_, j) => beer.axis[j * 15]),
  groups: beer.ids.map((_, i) => `g${Math.floor(i / 5)}`), groupName: "batch", classes: Array.from(beer.y, (v) => (v < 10.5 ? "low" : v < 11.8 ? "middle" : "high")), className: "strength",
});
const foldIds = Array.from({ length: data.rows }, (_, i) => i % 4);
const values = async (template, d = data) => {
  const fitted = await template.fit(data);
  const p = await fitted.predict(d);
  fitted.dispose();
  return p.values ?? p.labels;
};
const near = (a, b) => (a.length === b.length && a.length ? a.reduce((w, v, i) => (Object.is(v, b[i]) ? w : typeof v !== "number" ? Infinity : Math.max(w, Math.abs(v - b[i]) / Math.max(1, Math.abs(b[i])))), 0) : Infinity);
const equal = (what, a, b) => check(what, near(a, b) <= 1e-9, `differs by ${near(a, b)}`);

console.log("\nThe seeded places\n");
{
  const places = {
    "web/patworks.js": (f) => `// ---- ${f}`,
    "web/contract.js": (f) => `  // ---- ${f}`,
    "web/sw.js": (f) => `  // ---- ${f}`,
    ".github/workflows/pages.yml": (f) => `      # ---- ${f}`,
    "README.md": (f) => `<!-- ---- ${f} -->`,
    "tools/check_long_data.mjs": (f) => `  // ---- ${f}`,
    "crates/patworks-core/src/lib.rs": (f) => `// ---- ${f}`,
  };
  for (const [file, mark] of Object.entries(places)) {
    const lines = readFileSync(root + file, "utf8").split("\n");
    const without = FAMILIES.filter((f) => !lines.includes(mark(f)) && !(file === "web/contract.js" && f === "envelope" && lines.includes("  // ---- envelope")));
    check(`${file} has a line for each of the ${FAMILIES.length} families`, !without.length, without.join(", "));
  }
  const bindings = readFileSync(`${root}crates/patworks-wasm/src/more/mod.rs`, "utf8");
  check("crates/patworks-wasm/src/more/mod.rs too", FAMILIES.every((f) => bindings.includes(`// ---- ${f}: `)));

  // (The mode a file has in git. A copy without git has none to look at.)
  const listed = spawnSync("git", ["-C", root, "ls-files", "-s"], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout ?? "";
  const programs = listed.split("\n").flatMap((line) => (line.startsWith("100755") ? [line.split("\t")[1]] : []));
  check("of the files in git only tools/build.sh is marked as a program", !listed || programs.join() === "tools/build.sh", programs.join(", "));

  // Every family writes two lines under its marks, from one start, and their branches are merged one after another.
  const isMark = (line, f) => new RegExp(`^\\s*(//|#|<!--) ---- ${f}(:| -->|$)`).test(line);
  const three = ["ours", "base", "theirs"].map((name) => `${folder}/merge-${name}`);
  const conflicts = [];
  for (const file of [...Object.keys(places), "crates/patworks-wasm/src/more/mod.rs"]) {
    const base = readFileSync(root + file, "utf8");
    const branch = (f) => base.split("\n").flatMap((line) => (isMark(line, f) ? [line, `new line of ${f}`, `another of ${f}`] : [line])).join("\n");
    for (const order of [FAMILIES, [...FAMILIES].reverse()]) {
      let merged = base;
      for (const f of order) {
        [merged, base, branch(f)].forEach((text, k) => writeFileSync(three[k], text));
        const { status, stdout } = spawnSync("git", ["merge-file", "-p", ...three], { encoding: "utf8", maxBuffer: 1 << 28 });
        if (status !== 0) conflicts.push(`${file}: ${f}`);
        merged = stdout;
      }
      if (!FAMILIES.every((f) => merged.includes(`another of ${f}\n`))) conflicts.push(`${file}: a line is lost`);
    }
  }
  check("branches of all families, each writing under its own marks, merge without a conflict", !conflicts.length, conflicts.join(", "));
  const { settled } = await import("./after_merge.mjs");
  const conflict = (ours, theirs) => ["<<<<<<< HEAD", ...ours, "=======", ...theirs, ">>>>>>> other"];
  const table = ["<!-- refusals: written by", "| a |", "<!-- end of refusals -->"];
  const merged = [...conflict(["Summary: 5 ported (of 9)."], ["Summary: 6 ported (of 9)."]), "text", table[0], ...conflict(["| a |"], ["| b |"]), table[2], ...conflict(["| row | ported |"], ["| row | planned |"])];
  const counts = (n, rows) => [`Summary: ${n} ported (of ${rows}).`, "", `The ${rows} rows name 4 of the 5 public functions.`];
  check("after_merge.mjs: ... also with an empty line between the lines that count", settled(["<<<<<<< HEAD", ...counts(5, 9), "=======", ...counts(4, 8), ">>>>>>> robust", "text"].join("\n")) === [...counts(5, 9), "text"].join("\n"));
  check("after_merge.mjs: conflict marks around what tools write in PORTING.md go, those around a person's lines stay",
    settled(merged.join("\n")) === ["Summary: 5 ported (of 9).", "text", ...table, ...merged.slice(-5)].join("\n") && settled(readFileSync(`${root}docs/PORTING.md`, "utf8")) === readFileSync(`${root}docs/PORTING.md`, "utf8"));
  // Two families were built, so tools/build.sh wrote two sizes of the third module into README.md.
  const readme = readFileSync(`${root}README.md`, "utf8");
  const built = (family, module) => sized(readme, { module, gzipped: module / 2, bindings: 2e4 }).replace(`<!-- ---- ${family} -->\n`, `<!-- ---- ${family} -->\nThe section of ${family}\n`);
  [built("robust", 4e5), readme, built("trees", 5e5)].forEach((text, k) => writeFileSync(three[k], text));
  const both = spawnSync("git", ["merge-file", "-p", ...three], { encoding: "utf8", maxBuffer: 1 << 28 });
  check("and those around the size of the third module in README.md, where two families give the only conflict",
    both.status === 1 && settled(both.stdout) === built("robust", 4e5).replace("<!-- ---- trees -->\n", "<!-- ---- trees -->\nThe section of trees\n"), `${both.status} conflicts`);
}

await step("TrialCenter", pw.trialCenter, { data, settings: [{}], steps: () => [pw.standardScale()], before: pw.pls({ components: 2 }) });
await step("TrialSubset", pw.trialSubset, { data, settings: [{ every: 3 }, { every: 7 }, { every: 1 }], before: pw.pls({ components: 3 }) });
await step("TrialHalves", pw.trialHalves, { data, settings: [{}], before: pw.plsda({ components: 1 }) });
await step("TrialTop", pw.trialTop, { data, settings: [{ top: 12 }, { top: 30 }], before: pw.pls({ components: 2 }) });
const warm = data.withSamples([{ name: "temperature", values: Array.from({ length: data.rows }, (_, i) => 20 + ((i * 7) % 11)), unit: "°C" }]);
await step("TrialLift", pw.trialLift, { data: warm, settings: [{}, { column: "" }], before: pw.pls({ components: 2 }) });
await model("TrialNearestMean", pw.trialNearestMean, { data, settings: [{ penalties: [1, 1.2, 0.9] }, { farthest: 1, penalties: Float64Array.of(1, 1, 1) }] });
{
  const { means } = await called("trialMeans(), a function that is no model and no step", (d) => pw.trialMeans(d, { shift: 1 }), { data });
  check("its numbers", means.length === data.cols && Math.abs(means[7] - 1 - Array.from({ length: data.rows }, (_, i) => data.X[i * data.cols + 7]).reduce((sum, v) => sum + v, 0) / data.rows) < 1e-12, means[7]);
  const wrong = [await refusal(() => pw.trialMeans(data, { shfit: 1 })), await refusal(() => pw.trialMeans(data, { shift: Infinity }))];
  check("its options are checked", wrong.every((text) => text.startsWith("INVALID_OPTION")) && /shfit/.test(wrong[0]), wrong.join(" / "));
  const alone = await load(folder, "alone"); // (nothing loaded yet: the first call holds its arguments too, and needs no extras module)
  const given = new alone.Dataset({ ...data, X: Float64Array.from(data.X) });
  const coming = alone.trialMeans(given, { shift: 1 });
  given.X.fill(0);
  check("the first call too, which loads its file, reads the data as they were", JSON.stringify(Array.from((await coming).means)) === JSON.stringify(means));
}

console.log("\nIn a chain, as the built-in steps\n");
{
  const third = { features: Array.from({ length: 20 }, (_, k) => 3 * k) };
  const pls = () => pw.pls({ components: 2 });
  const pairs = {
    "first": [[pw.trialCenter(), pw.snv()], [pw.meanCenter(), pw.snv()]],
    "last": [[pw.snv(), pw.trialCenter()], [pw.snv(), pw.meanCenter()]],
    "between two of the engine": [[pw.savgol({ window: 5, polyOrder: 2, derivative: 1 }), pw.trialCenter(), pw.standardScale()], [pw.savgol({ window: 5, polyOrder: 2, derivative: 1 }), pw.meanCenter(), pw.standardScale()]],
    "two together": [[pw.trialSubset({ every: 3 }), pw.trialCenter(), pw.snv()], [pw.selectFeatures(third), pw.meanCenter(), pw.snv()]],
    "before a selector that learns y": [[pw.trialSubset({ every: 3 }), pw.foldPLSSelector({ topK: 8 })], [pw.selectFeatures(third), pw.foldPLSSelector({ topK: 8 })]],
    "after a filter": [[pw.osc({ numComponents: 1 }), pw.trialCenter()], [pw.osc({ numComponents: 1 }), pw.meanCenter()]],
    "with a step that reads the groups": [[pw.trialCenter(), pw.groupCenterStep()], [pw.meanCenter(), pw.groupCenterStep()]],
  };
  for (const [where, [ours, theirs]] of Object.entries(pairs)) {
    equal(`${where}: the same predictions`, await values(pw.pipeline(...ours, pls())), await values(pw.pipeline(...theirs, pls())));
    const cv = async (steps) => (await pw.crossValidate(pw.pipeline(...steps, pls()), data, { foldIds })).predictions.values;
    equal(`${where}: the same cross-validation`, await cv(ours), await cv(theirs));
  }
  const kept = async (steps) => {
    const fitted = await pw.pipeline(...steps, pls()).fit(data);
    return JSON.stringify(fitted.selectors);
  };
  const [ours, theirs] = [await kept(pairs["before a selector that learns y"][0]), await kept(pairs["before a selector that learns y"][1])];
  check("what a selector behind a subset kept is told in the data's own columns", ours === theirs && /"columns":\[\d+,/.test(ours) && JSON.parse(ours)[0].columns.every((j) => j % 3 === 0), `${ours.slice(0, 200)}\n      -> ${theirs.slice(0, 200)}`);

  for (const [name, last] of [["pcr", pw.pcr({ components: 2 })], ["mlr", pw.mlr()], ["knnRegression", pw.knnRegression({ neighbors: 3 })], ["lssvm", pw.lssvm()], ["predictorEnvelope", pw.predictorEnvelope({ dimension: 2, numBasis: 8 })], ["plsda", pw.plsda({ components: 2 })], ["knn", pw.knn({ neighbors: 3 })], ["discriminantAnalysis", pw.discriminantAnalysis({ regularization: 0.1 })]]) {
    equal(`before ${name}: as with the built-in steps`, await values(pw.pipeline(pw.trialSubset({ every: 6 }), pw.trialCenter(), last)), await values(pw.pipeline(pw.selectFeatures({ features: Array.from({ length: 10 }, (_, k) => 6 * k) }), pw.meanCenter(), last)));
  }
  const members = (steps) => pw.predictionEnsemble([1, 2].map((components) => pw.pipeline(...steps, pw.pls({ components }))));
  equal("in the pipelines of an ensemble", await values(members([pw.trialCenter()])), await values(members([pw.meanCenter()])));
  const ends = async (steps) => {
    const fitted = await pw.splitConformal(pw.pipeline(...steps, pls()), { coverage: 0.6 }).fit(data);
    const p = await fitted.predict(data);
    const both = [p.lower, p.upper].flatMap((list) => Array.from(list));
    return both.every(Number.isFinite) ? both : [];
  };
  equal("in splitConformal()", await ends([pw.trialCenter()]), await ends([pw.meanCenter()]));
}

console.log("\nWhat a step learns from, and what it sees of the rows\n");
{
  const pls = () => pw.pls({ components: 2 });
  const fitted = await pw.pipeline(pw.trialTop({ top: 12 }), pls()).fit(data);
  const { r } = fitted.stepDetails[0];
  const best = pw.selectFeatures({ features: r.map((_, j) => j).sort((a, b) => r[b] - r[a]).slice(0, 12).sort((a, b) => a - b) });
  equal("a step that learns from the reference values gets them: as with the columns chosen by hand", (await fitted.predict(data)).values, await values(pw.pipeline(best, pls())));
  const unsaid = await refusal(() => pw.pipeline(pw.trialTopUnsaid(), pls()).fit(data));
  check(`one that contract.js does not declare so is told what is missing: ${unsaid.slice(0, 170)}`, /^INVALID_STEP: TrialTopUnsaid .*response: "numeric"/.test(unsaid), unsaid);

  // Behind an engine step that cuts the axis and moves the values: what the step sees is what reached it.
  const chain = () => [pw.selectRange({ ranges: [[data.axis[10], data.axis[49]]] }), pw.meanCenter(), pw.trialLift()];
  const lifted = await pw.pipeline(...chain(), pls()).fit(warm);
  const some = warm.take([4, 9, 30]);
  const p = await lifted.predict(some);
  const [atFit, , atPredict] = lifted.stepDetails[0].seen;
  const own = warm.X[4 * 60 + 10] - Array.from({ length: warm.rows }, (_, i) => warm.X[i * 60 + 10]).reduce((sum, v) => sum + v, 0) / warm.rows;
  check("it sees the rows of the call as they reach it: values, axis, groups, classes and columns, and no reference values",
    atFit.rows === warm.rows && atPredict.rows === 3 && atPredict.axis === warm.axis[10] && Math.abs(atPredict.x - own) < 1e-12 && JSON.stringify(atPredict.groups) === JSON.stringify(some.groups) && !atFit.references && !atPredict.references && atFit.classes && atPredict.classes, JSON.stringify([atFit, atPredict]));
  // Before a classifier the classes are what is predicted: they are there in the fit alone, also under their name in the table of the samples.
  const labelled = warm.withSamples([{ name: "strength", values: warm.classes }]);
  const sorts = await pw.pipeline(...chain(), pw.knn({ neighbors: 3 })).fit(labelled);
  await sorts.predict(some);
  check("before a classifier the classes reach the fit, and neither the rows it is applied to there nor new ones", JSON.stringify(sorts.stepDetails[0].seen.map((s) => s.classes)) === "[true,false,false]", JSON.stringify(sorts.stepDetails[0].seen));
  for (const [what, d] of Object.entries({ "as classes": warm, "and in the table too": labelled, "and as groups": warm.withGroups("strength") })) {
    const said = await refusal(() => pw.pipeline(pw.trialLift({ column: "strength" }), pw.knn({ neighbors: 3 })).fit(d));
    check(`a step that asks for them by name then is refused in the fit (${what})`, /^INVALID_STEP: TrialLift reads the column "strength" of every row, and these are the classes that the model is to predict/.test(said), said);
  }
  const t = warm.column("temperature").values;
  const moved = (d, at) => new pw.Dataset({ ...d, X: d.X.map((v, k) => v + 0.01 * (t[at[Math.floor(k / 60)]] - t.reduce((sum, x) => sum + x, 0) / t.length)) });
  const cut = [pw.selectRange({ ranges: [[data.axis[10], data.axis[49]]] }), pw.meanCenter()];
  equal("... so a step can use a column of the samples, in predict too", p.values, (await (await pw.pipeline(...cut, pls()).fit(moved(warm, warm.ids.map((_, i) => i)))).predict(moved(some, [4, 9, 30]))).values);
  const without = await refusal(() => lifted.predict(data));
  check(`new rows without that column are refused by its name: ${without.slice(0, 120)}`, !without.startsWith("no error") && /temperature/.test(without), without);

  // The page fits a recipe with such a step through recipe-fit.js, which has a chain of its own around it.
  await load(folder); // (the patworks.js that the page's modules import)
  const inPage = async (name) => import(pathToFileURL(`${folder}/${name}`).href);
  const [{ analyzeRecipe }, { studyFromDataset }, wasm] = [await inPage("recipe-fit.js"), await inPage("analysis.js"), await inPage("pkg/patworks_wasm.js")];
  const whole = new pw.Dataset({ ...data, roles: data.ids.map((_, i) => (i % 5 === 4 ? "test" : "calibration")) });
  const fit = (step, d = whole) => analyzeRecipe(wasm, studyFromDataset(d), { first: 0, last: 60, preprocess: "none", model: "knnRegression", cv: { method: "venetian", folds: 4, blockSize: 1, seed: 0 }, excluded: [2], maxComponents: 1, numComponents: 1, pcaComponents: 2, recipe: { steps: [step], model: pw.knnRegression({ neighbors: 3 }) } });
  const batch = whole.groups.map((name) => Number(name.slice(1)));
  const used = batch.filter((_, i) => whole.roles[i] === "calibration" && i !== 2);
  const middle = used.reduce((sum, v) => sum + v, 0) / used.length;
  const byBatch = await fit(pw.trialLift({ column: "" }));
  const byHand = await fit(pw.trialFault(), new pw.Dataset({ ...whole, X: whole.X.map((v, k) => v + 0.01 * (batch[Math.floor(k / 60)] - middle)) }));
  const shown = ({ pca, pls }) => [...pca.testScores, ...pca.scores, ...pls.predicted[0]];
  equal("the page fits a recipe with a step that reads the batches, for its scores too", shown(byBatch), shown(byHand));
}

console.log("\nA step that fails with new rows\n");
{
  const fold = { foldIds };
  const faults = {
    gap: /^NON_FINITE_OUTPUT: TrialFault gave a value that is no finite number for (\w+)\./,
    short: /^ENGINE_FAILED: TrialFault gave \d+ values for \d+ rows of 60 columns/,
    few: /^SHAPE_MISMATCH patworks:trial:TooFew: Too few rows here/,
  };
  const one = data.take([1, 2, 3]);
  for (const [gives, wanted] of Object.entries(faults)) {
    const routes = {
      "predict()": async () => (await pw.pipeline(pw.trialFault({ gives }), pw.pls({ components: 1 })).fit(data)).predict(one),
      "predict() behind and before engine steps": async () => (await pw.pipeline(pw.standardScale(), pw.trialFault({ gives }), pw.snv(), pw.pls({ components: 1 })).fit(data)).predict(one),
      "predict() of a classifier": async () => (await pw.pipeline(pw.trialFault({ gives }), pw.trialNearestMean()).fit(data)).predict(one),
      "transform() of fitSteps()": async () => (await pw.fitSteps([pw.trialFault({ gives })], data)).transform(one),
      "with a step that reads groups": async () => (await pw.pipeline(pw.trialFault({ gives }), pw.groupCenterStep(), pw.pls({ components: 1 })).fit(data)).predict(one),
      "crossValidate()": () => pw.crossValidate(pw.pipeline(pw.trialFault({ gives }), pw.pls({ components: 1 })), data, fold),
    };
    const wrong = [];
    for (const [what, run] of Object.entries(routes)) {
      const said = await refusal(run);
      // (crossValidate says first in which fold.)
      if (!wanted.test(what === "crossValidate()" ? said.replace(/^(\S+(?: patworks:\S+)?: ).*?: (?=TrialFault|Too few)/, "$1") : said)) wrong.push(`${what}: ${said}`);
    }
    check(`gives "${gives}": refused in every route, with its code (${Object.keys(routes).length} routes)`, !wrong.length, wrong.join("\n         "));
  }
  const fitted = await pw.pipeline(pw.trialFault({ gives: "gap" }), pw.pls({ components: 1 })).fit(data);
  const named = await fitted.predict(one).then(() => null, (error) => error.details?.ids);
  const few = [pw.trialMean({ least: 5 }), pw.trialNearestMean({ least: 5 })];
  const models = [];
  for (const last of few) models.push(await refusal(async () => (await pw.pipeline(last).fit(data)).predict(one)));
  check("an error of the family's engine in predict() of its regressor or classifier has its code and id too", models.every((said) => faults.few.test(said)), models.join(" / "));
  const unusable = [];
  for (const made of [pw.trialMean, pw.trialNearestMean]) {
    for (const [gives, wanted] of [["gap", /^NON_FINITE_OUTPUT: Trial\w+ gave no prediction that can be used for (\w+): /], ["short", /^ENGINE_FAILED: Trial\w+ gave \d+ predictions for \d+ rows\./]]) {
      const template = pw.pipeline(made({ gives }));
      const said = [await refusal(async () => (await template.fit(data)).predict(one)), (await refusal(() => pw.crossValidate(template, data, fold))).replace(/^(\S+: ).*?: (?=Trial)/, "$1")];
      if (!said.every((text) => wanted.test(text)) || (gives === "gap" && wanted.exec(said[0])[1] !== one.ids[2])) unusable.push(...said);
    }
  }
  check("a prediction that is no number or no class, or one too few, is refused, also in crossValidate(), and the sample is named", !unusable.length, unusable.join("\n         "));
  check("the sample is named", JSON.stringify(named) === JSON.stringify([one.ids[2]]), JSON.stringify(named));
}

console.log("\nWritten as a plain object\n");
{
  const nothing = await Promise.all([null, undefined].map((step) => refusal(async () => pw.resolveSteps([step]))));
  check("nothing in place of a step is refused with a code", nothing.every((said) => /^INVALID_STEP: /.test(said)), nothing.join(" / "));
  const pls = () => pw.pls({ components: 1 });
  const bare = { op: "TrialSubset", version: 1 };
  equal("a step without its options is fitted with the defaults", await values(pw.pipeline(bare, pls())), await values(pw.pipeline(pw.trialSubset(), pls())));
  const saved = pw.openRecipe(JSON.stringify(pw.recipe({ study: data, window: [data.axis[0], data.axis[59]], template: pw.pipeline(bare, pls()) })));
  equal("... which is what its recipe says", await values(saved.template), await values(pw.pipeline(bare, pls())));
  equal("another spelling of the name and of the options", await values(pw.pipeline({ op: "patworks.preprocessing.trialsubset", Every: 5 }, pls())), await values(pw.pipeline(pw.trialSubset({ every: 5 }), pls())));
  const alone = await pw.fitSteps([bare], data);
  check("fitSteps() too", alone.transformed.cols === 30 && alone.stepDetails[0].op === "TrialSubset", String(alone.transformed.cols));
  const wrong = {};
  for (const [what, step] of Object.entries({ "a value out of range": { ...bare, every: -1 }, "an option it does not have": { ...bare, evry: 3 }, "another version": { ...bare, version: 2 } })) {
    for (const [route, run] of Object.entries({ pipeline: () => pw.pipeline(step, pls()).fit(data), fitSteps: () => pw.fitSteps([step], data) })) {
      const said = await refusal(run);
      if (!/^INVALID_OPTION/.test(said)) wrong[`${what}, ${route}`] = said;
    }
  }
  check("a value out of range, an unknown option and another version are refused", !Object.keys(wrong).length, JSON.stringify(wrong));
  equal("a model without its options is fitted with the defaults", await values(pw.pipeline({ op: "PredictorEnvelope", version: 1 })), await values(pw.pipeline(pw.predictorEnvelope())));
  const given = { op: "TrialSubset", version: 1, every: 3 };
  const template = pw.pipeline(given, pls());
  given.every = 7;
  equal("a pipeline keeps the step as it was given", await values(template), await values(pw.pipeline(pw.trialSubset({ every: 3 }), pls())));
}

console.log("\nFeatures, and what a fitted chain says\n");
{
  const fitted = await pw.pipeline(pw.trialHalves(), pw.standardScale(), pw.pls({ components: 1 })).fit(data);
  check("the features have their names and no wavelength", JSON.stringify(fitted.features?.map(({ name, axis }) => [name, axis])) === '[["first",null],["second",null]]', JSON.stringify(fitted.features));
  const half = (i, from) => data.X.subarray(i * 60 + from, i * 60 + from + 30).reduce((s, v) => s + v, 0) / 30;
  const table = new pw.Dataset({ ...data, X: Float64Array.from({ length: 80 }, (_, k) => half(Math.floor(k / 2), k % 2 ? 30 : 0)), axis: Float64Array.of(1, 2) });
  const byHand = await pw.pipeline(pw.standardScale(), pw.pls({ components: 1 })).fit(table);
  equal("the steps behind them see the features", (await fitted.predict(data)).values, (await byHand.predict(table)).values);
  const lost = await refusal(() => pw.pipeline(pw.trialHalves(), pw.selectRange({ ranges: [[1000, 1300]] }), pw.pls({ components: 1 })).fit(data));
  check("a step behind them that needs wavelengths says which step took them", /TrialHalves and stand at no wavelength: put it before that step/.test(lost), lost);
  const centred = await pw.pipeline(pw.trialCenter(), pw.pls({ components: 1 })).fit(data.take([...Array(10).keys()]));
  const { step: at, op, mean } = centred.stepDetails[0];
  check("what a step learned is in stepDetails, and what it warns of in warnings", at === 0 && op === "TrialCenter" && mean.length === 60 && centred.warnings.includes("the means are of 10 rows only"), JSON.stringify(centred.warnings));
  const unnamed = await (await pw.pipeline(pw.trialNearestMean({ farthest: 1e-9 })).fit(data)).predict(data);
  check("a row of no class has the label null, and distances come as numbers", unnamed.labels.every((l) => l === null) && unnamed.distances instanceof Float64Array && unnamed.distances.length === 120, String(unnamed.labels[0]));
}

console.log("\nWhat is refused, and why\n");
{
  const values = [await refusal(() => pw.trialNearestMean({ farthest: 0 })), await refusal(() => pw.trialSubset({ every: 1.5 }))];
  check("an option outside its range, by its name", values.every((text) => text.startsWith("INVALID_OPTION")) && /farthest/.test(values[0]) && /every/.test(values[1]), values.join(" / "));
  const chain = () => [pw.trialCenter()];
  const cases = {
    "a branch of featureUnion()": [() => pw.pipeline(pw.featureUnion([["a", chain()[0]]]), pw.pls({ components: 1 })).fit(data), /^UNSUPPORTED_PIPELINE.*TrialCenter|^UNSUPPORTED_PIPELINE.*trialCenter/],
    "preprocess()": [() => pw.preprocess(data, chain()), /^UNSUPPORTED_PIPELINE/],
    "bootstrapPLS()": [() => pw.bootstrapPLS(pw.pipeline(...chain(), pw.pls({ components: 1 })), data, { numBootstraps: 3 }), /^UNSUPPORTED_PIPELINE/],
    "intervalPLSSearch()": [() => pw.intervalPLSSearch(data, { width: 10, components: [1], steps: chain(), foldIds }), /^UNSUPPORTED_PIPELINE/],
    "screenPLS()": [() => pw.screenPLS({ centre: [null, chain()[0]] }, [1], data, { foldIds, errorAction: "error" }), /^UNSUPPORTED_PIPELINE/],
    "exportModel()": [async () => pw.exportModel(await pw.pipeline(...chain(), pw.pls({ components: 1 })).fit(data)), /^UNSUPPORTED_EXPORT: A pipeline with TrialCenter/],
    "an error of the family's own": [() => pw.pipeline(pw.trialNearestMean()).fit(new pw.Dataset({ ...data, classes: data.ids.map(() => "one") })), /^SHAPE_MISMATCH patworks:trial:TooFew: Two classes at least/],
  };
  for (const [what, [run, wanted]] of Object.entries(cases)) {
    const said = await refusal(run);
    check(`${what}: ${said.slice(0, 150)}`, wanted.test(said), "that is not the refusal wanted");
  }
}

console.log("\nLoading\n");
{
  const alive = pw.trialAlive();
  await pw.crossValidate(pw.pipeline(pw.trialCenter(), pw.trialNearestMean()), data, { foldIds });
  check("the models of the folds are freed", pw.trialAlive() === alive, `${pw.trialAlive() - alive} are left`);
  rmSync(`${folder}/trial-family.js`);
  const gone = await load(folder, "gone");
  const said = await refusal(() => gone.pipeline(gone.trialCenter(), gone.pls({ components: 1 })).fit(data));
  const other = await refusal(() => gone.pipeline(gone.snv(), gone.predictorEnvelope({ numBasis: 8 })).fit(new gone.Dataset({ ...data })));
  check("the file of a family that is not there: it is named, and the rest works", /The trial family/.test(said) && other === "no error", `${said} / ${other}`);
}

finish("The hooks for later families hold.");

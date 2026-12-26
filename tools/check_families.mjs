#!/usr/bin/env node
// How a family of methods is hooked into patworks.js (docs/ADDING_A_FAMILY.md),
// tried with a family that exists only here: tools/fixtures/trial-family.js, a
// step that centres (as meanCenter() does), one that keeps every k-th column
// (as selectFeatures() can), one that computes two features, and a classifier.
//
//   node tools/check_families.mjs
//
// A copy of web/ gets its registrations at the places seeded for them, by the
// same few lines a real family takes. Then the trial steps must give what the
// built-in ones give in every place of a chain and every route, a route that
// cannot take them must say so, and a file that is missing must be named.
//
// It also holds the seeded places themselves: every family of the list has its
// line in each file, so that the branches of two families change other lines.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { familyChecks } from "./family_checks.mjs";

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
seed("contract.js", "  // ---- maps", ["  TrialCenter: laterStep,", '  TrialSubset: { ...laterStep, learns: "none", output: "subset" },', '  TrialHalves: { ...laterStep, learns: "none", output: "features", axis: "gone" },'], 0);
seed("contract.js", "  // ---- maps", ["  TrialNearestMean: laterClassifier,"], 1);
seed("patworks.js", "// ---- maps", [
  'const trialPart = familyPart("The trial family", () => import("./trial-family.js"));',
  'export const trialCenter = later(trialPart, "trialCenter()", "TrialCenter", {});',
  'export const trialSubset = later(trialPart, "trialSubset()", "TrialSubset", { every: [2, whole(1), "Every"] });',
  'export const trialHalves = later(trialPart, "trialHalves()", "TrialHalves", {});',
  'export const trialNearestMean = later(trialPart, "trialNearestMean()", "TrialNearestMean", { farthest: [1e6, number({ positive: true })] });',
  "export const trialAlive = () => trialPart.now.alive();",
  'export async function trialMeans(...args) {\n  return viaPart(trialPart, "trialMeans", args, false);\n}',
]);

const load = async (at, tag) => {
  const pw = await import(`${pathToFileURL(`${at}/patworks.js`)}?${tag}`);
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
  };
  for (const [file, mark] of Object.entries(places)) {
    const lines = readFileSync(root + file, "utf8").split("\n");
    const without = FAMILIES.filter((f) => !lines.includes(mark(f)) && !(file === "web/contract.js" && f === "envelope" && lines.includes("  // ---- envelope")));
    check(`${file} has a line for each of the ${FAMILIES.length} families`, !without.length, without.join(", "));
  }
  const bindings = readFileSync(`${root}crates/patworks-wasm/src/more/mod.rs`, "utf8");
  check("crates/patworks-wasm/src/more/mod.rs too", FAMILIES.every((f) => bindings.includes(`// ---- ${f}: `)));
  const { settled } = await import("./after_merge.mjs");
  const conflict = (ours, theirs) => ["<<<<<<< HEAD", ...ours, "=======", ...theirs, ">>>>>>> other"];
  const table = ["<!-- refusals: written by", "| a |", "<!-- end of refusals -->"];
  const merged = [...conflict(["Summary: 5 ported (of 9)."], ["Summary: 6 ported (of 9)."]), "text", table[0], ...conflict(["| a |"], ["| b |"]), table[2], ...conflict(["| row | ported |"], ["| row | planned |"])];
  check("after_merge.mjs: conflict marks around what tools write in PORTING.md go, those around a person's lines stay",
    settled(merged.join("\n")) === ["Summary: 5 ported (of 9).", "text", ...table, ...merged.slice(-5)].join("\n") && settled(readFileSync(`${root}docs/PORTING.md`, "utf8")) === readFileSync(`${root}docs/PORTING.md`, "utf8"));
}

await step("TrialCenter", pw.trialCenter, { data, settings: [{}], steps: () => [pw.standardScale()], before: pw.pls({ components: 2 }) });
await step("TrialSubset", pw.trialSubset, { data, settings: [{ every: 3 }, { every: 7 }, { every: 1 }], before: pw.pls({ components: 3 }) });
await step("TrialHalves", pw.trialHalves, { data, settings: [{}], before: pw.plsda({ components: 1 }) });
await model("TrialNearestMean", pw.trialNearestMean, { data, settings: [{}, { farthest: 1 }] });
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

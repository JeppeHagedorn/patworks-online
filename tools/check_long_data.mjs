#!/usr/bin/env node
// Data with many rows: every way through the API that spread an array as long
// as the data into the arguments of a function (Math.max(...foldIds),
// order.push(...rows)) ended in "Maximum call stack size exceeded" from about
// 1.2e5 rows here, and from 65,536 in Safari.
//
// 1. The calls themselves with 150,000 rows of three variables, and one with
//    150,000 variables. Where the number is known without the call, it is
//    compared; the others have their own checks on data of ordinary size.
// 2. The source of web/: Math.max, Math.min and push with a spread of
//    anything not listed here as short. A new one fails until it is a loop
//    (greatest() and least() of web/fit-core.js) or is listed with its bound.
//
//   node tools/check_long_data.mjs
//
// Exits non-zero on any failure.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { componentLimit } from "../web/analysis.js";
import { mapLayout } from "../web/batch-card.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
let count = 0;
const check = (what, ok, detail = "") => {
  count++;
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
/** The call ends in a result for which `right` holds. */
const runs = async (what, call, right) => {
  try {
    const got = await call();
    check(what, right(got), "a wrong result");
  } catch (error) {
    check(what, false, `${error.name}: ${error.message}`.slice(0, 200));
  }
};

// ------------------------------------------------------- many rows, then many variables

console.log("\nCalls with 150,000 rows");
const n = 150000;
const p = 3;
let state = 1;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const X = Float64Array.from({ length: n * p }, (_, i) => 1 + random() + (i % p) * 0.3);
const y = Float64Array.from({ length: n }, (_, i) => 2 * X[i * p] + X[i * p + 1] + 0.01 * random());
const all = Array.from({ length: n }, (_, i) => i);
const rows = (X, y, cols, more = {}) =>
  new pw.Dataset({
    name: "long", X, y, axis: Float64Array.from({ length: cols }, (_, k) => k + 1), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    ids: Array.from(y, (_, i) => `r${i}`), roles: Array(y.length).fill("calibration"), sourceRows: Array.from(y, (_, i) => i), ...more,
  });
const data = rows(X, y, p);
const labelled = rows(X, y, p, { classes: all.map((i) => (X[i * p] > 1.5 ? "high" : "low")), groups: all.map((i) => `g${i % 5}`) });
const pls = (components = 1) => pw.pipeline(pw.pls({ components }));
const two = { folds: 2 };
const good = (v) => Number.isFinite(v) && v >= 0 && v < 1;

/** The model fitted on the first thousand rows. */
const first = all.slice(0, 1000);
const early = await pls().fit(rows(X.slice(0, 1000 * p), y.slice(0, 1000), p));
const answer = await early.predict(data);
const predicted = answer.values ?? answer;
const cv = await pw.crossValidate(pls(), data, two);
await runs("crossValidate with one split: the RMSE of the rows held out", () => pw.crossValidate(pls(), data, { splits: [{ trainIndices: first, testIndices: all.slice(1000) }] }), (r) => {
  const rmse = Math.sqrt(all.slice(1000).reduce((sum, i) => sum + (predicted[i] - y[i]) ** 2, 0) / (n - 1000));
  return Math.abs((r.rmse ?? r.score) - rmse) <= 1e-12;
});
await runs("crossValidate: CLS", () => pw.crossValidate(pw.pipeline(pw.cls({ algorithm: "ls" })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: Huber PLS", () => pw.crossValidate(pw.pipeline(pw.huberPls({ components: 1 })), data, two), (r) => r.numFolds === 2);
await runs("crossValidate: LDA", () => pw.crossValidate(pw.pipeline(pw.discriminantAnalysis()), labelled, two), (r) => r.numFolds === 2);
const grid = (template, study, options) => pw.gridSearch(({ k }) => template(k), [{ k: 1 }], study, { ...two, ...options });
await runs("gridSearch: the RMSE of crossValidate", () => grid(pls, data), (r) => Math.abs(r.bestScore - cv.rmse) <= 1e-12);
await runs("gridSearch, the mean of the folds", () => grid(pls, data, { scoring: "mae", aggregation: "mean-fold" }), (r) => good(r.bestScore));
await runs("nestedValidate", () => pw.nestedValidate((train, inner) => pw.gridSearch(({ k }) => pls(k), [{ k: 1 }], train, inner), data, { folds: 2, numInnerFolds: 2 }), () => true);
await runs("plsPathSearch", () => pw.plsPathSearch([[]], [1], data, two), () => true);
await runs("plsdaPathSearch", () => pw.plsdaPathSearch([[]], [1], labelled, two), () => true);
await runs("permutationTest", () => pw.permutationTest(pls(), data, { numPermutations: 1, cv: two }), (r) => r.nullStatistics.length === 1);
await runs("screenPLS", () => pw.screenPLS({ a: [null] }, [1], data, two), () => true);
await runs("screenPLSDA", () => pw.screenPLSDA({ a: [null] }, [1], labelled, two), () => true);
const fitted = await pls().fit(data);
await runs("sampleDiagnostics with rows outside the training rows", () => early.sampleDiagnostics(data, { trainingRows: data.ids.slice(0, 1000) }), (r) => (r.rows?.length ?? r.ids?.length) === n);
await runs("challengeModel with a channel declared not required", async () => {
  const model = await pw.pipeline(pw.selectFeatures({ features: [1, 2] }), pw.pls({ components: 1 })).fit(data);
  return pw.challengeModel(model, data, "offset", [0, 1], { limit: 10, requiredChannels: [1, 2] });
}, () => true);
await runs("stack: every row keeps its own record", () => {
  const source = (name) => ({ spectra: all.map((i) => ({ file: `${name}${i}` })) });
  const part = (name, more) => rows(X, y, p, { ids: all.map((i) => `${name}${i}`), ...more });
  return pw.datasets.stack([part("a", { source: source("a") }), part("b", {})]);
}, (d) => d.rows === 2 * n && d.source.spectra[d.sourceRows[n - 1]].file === `a${n - 1}` && d.source.spectra[d.sourceRows[2 * n - 1]] === null);

console.log("\nCalls with 150,000 variables");
const wide = rows(Float64Array.from({ length: 4 * n }, random), Float64Array.of(1, 2, 3, 4), n);
await runs("summarizeWorkflow: the span of the axis", async () => pw.summarizeWorkflow(await pls().fit(wide), wide), (r) => JSON.stringify(r).includes(`[1,${n}]`));

console.log("\nThe page");
await runs("the component limit of 150,000 folds of a row each", () => componentLimit(all, p), (limit) => limit === p);
await runs("the map of 150,000 batches", () => mapLayout(all.map((i) => ({ set: i % 2 ? "test" : "cal", rows: 1, excluded: 0, parts: [[i % 5, 1]] })), 600), (map) => map.columns.length + map.tests.length === n);

// ------------------------------------------------------------------------- the source

console.log("\nThe source of web/");
/** Spreads that stay short whatever the data: by file, what is spread, and what bounds it. */
const SHORT = {
  "app.js": {
    'logList(state.exposures, blindLogText, "blind")': "the lines of one page of a log",
    a: "a range: two ends", b: "a range: two ends", r: "a range: two ends", "entry.range": "a range: two ends",
    "engine.waiting.keys()": "the calls sent to the worker and not answered",
    "(given?.spelling ?? [])": "warnings about names",
    "pw.groupSpellingWarnings({ groupName: name }, all.sizes.map(([label]) => label))": "warnings about names",
    "(unit ? [`rmse_every_batch_equal${tag}`, `rmse_mean_of_batches${tag}`] : [])": "two column names",
    "extent(outcomes.map((set) => residuals[set].y)).map(Math.abs)": "a range: two ends",
    "files.map((file) => file.name)": "at most two files",
  },
  "contract.js": { "steps.map((s) => order.indexOf(s[key]))": "the steps of a pipeline" },
  "model-checks-worker.js": { counts: "numbers of components", "job.components": "numbers of components" },
  "model-checks.js": {
    counts: "the bars of a histogram, at most 40",
    "best.map((b) => (Number.isFinite(b.value) ? b.value : 0))": "the intervals of a chart",
    curve: "a value per number of components", rmsecv: "a value per number of components",
    "Array.from(ipls.rmsecv[k]).filter(Number.isFinite)": "a value per number of components",
    values: "two ends per interval chosen", "w.span": "a range: two ends",
    "all.flatMap((row) => row.result.rmsecv)": "a value per candidate and number of components",
    "all.map((row) => row.choice.rmsecv)": "a value per candidate",
  },
  "recipe-card.js": {
    "design.notes": "sentences about a recipe", "design.unused": "sentences about a recipe",
    "r.notes.filter((note) => !/^(It names no window|It records no folds|Its author had seen)/.test(note))": "sentences about a recipe",
  },
  "recipe-fit.js": { "p.classes.map((_, j) => (j === k ? -Infinity : at(p.probabilities, j)))": "a value per class" },
  "patworks.js": {
    'emStages(this, model).flatMap((stage) => stage.warning(""))': "a warning per step", "em.warnings": "a warning per step and fold",
    "em.warnings.map((text) => `Candidate ${k}: ${text}`)": "a warning per step and fold",
    'emWarnings(bestEstimator, "the refit on all rows")': "a warning per step",
    "emWarnings(result.bestEstimator, `outer fold ${k + 1} of ${plan.numFolds}`)": "a warning per step",
    "warning(`cross-validation fold ${k + 1} of ${numFolds}`)": "a warning per step",
    "texts.map((text) => `Cross-validation fold ${k + 1} of ${numFolds}: ${text}`)": "the warnings of one prediction",
    "groupSpellingWarnings(dataset, names)": "warnings about names", "groupSpellingWarnings(dataset, plan.names)": "warnings about names",
    window: "a range: two ends", pair: "a range: two ends",
    components: "numbers of components", "this.appliedRegularization": "a number per class",
    links: "the files of a report", w: "a weight per member of an ensemble", cvErrors: "an error per member of an ensemble",
    "step.steps": "the steps of a chain",
  },
};
const spreads = [];
for (const file of readdirSync(root + "web").filter((name) => name.endsWith(".js")).sort()) {
  const text = readFileSync(root + "web/" + file, "utf8").replace(/^[ \t]*(\/\/|\*|\/\*).*$/gm, "");
  for (const m of text.matchAll(/(?:\bMath\.(?:max|min)|\.(?:push|unshift))\(/g)) {
    // The arguments, to the bracket that closes the call.
    const start = m.index + m[0].length;
    const at = [];
    let depth = 1;
    let end = start;
    for (; end < text.length && depth; end++) {
      if (depth === 1 && text.startsWith("...", end)) at.push(end + 3);
      if ("([{".includes(text[end])) depth++;
      else if (")]}".includes(text[end])) depth--;
    }
    for (const from of at) {
      let to = from;
      for (let d = 0; to < end - 1 && !(d === 0 && text[to] === ","); to++) d += "([{".includes(text[to]) ? 1 : ")]}".includes(text[to]) ? -1 : 0;
      spreads.push({ file, line: text.slice(0, m.index).split("\n").length, of: text.slice(from, to).trim() });
    }
  }
}
const unknown = spreads.filter(({ file, of }) => !Object.hasOwn(SHORT[file] ?? {}, of));
check(`each of the ${spreads.length} spreads into Math.max, Math.min and push is of something short`, spreads.length > 0 && !unknown.length, unknown.map((s) => `web/${s.file}:${s.line} ...${s.of}`).join("\n         "));
const gone = Object.entries(SHORT).flatMap(([file, list]) => Object.keys(list).filter((of) => !spreads.some((s) => s.file === file && s.of === of)).map((of) => `${file}: ${of}`));
check("and the list names nothing that is gone", !gone.length, gone.join("\n         "));

console.log(`\n${count - failures} of ${count} checks passed${failures ? `, ${failures} FAILED` : ""}.`);
process.exit(failures ? 1 : 0);

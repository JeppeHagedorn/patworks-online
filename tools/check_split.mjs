#!/usr/bin/env node
// The engine's modules (start, and extras and the module of the later
// families, each loaded on first use) behave as one module did:
//
// 1. Diagnostics describe the fitted model, whatever the caller changes
//    afterwards (the steps it fitted from, fitted.calibration.X): the
//    extras module rebuilds the model from its state, it does not refit.
// 2. An API call reads its arguments when it is made: a fitted pipeline
//    disposed right after a diagnostics call, or data the caller overwrites
//    right after any call, do not change its result, while the extras module
//    is still loading as when it has loaded (a route that refits, or scores
//    with a callback, looks at the rows again after an await).
// 3. Extras from another build are refused with a message that says what
//    to do.
// 4. What the start module computes needs no extras: crossValidate of pls()
//    with any algorithm (the engine's loop fits IKPLS 1), pcr() and mlr() runs
//    where the extras cannot load, and so does nestedValidate() with a search of
//    one's own that uses no more.
// 5. The module of the later families (docs/ADDING_A_FAMILY.md) comes with the
//    first call of one of them and not before, once however many calls wait
//    for it, needs no extras, is tried again after a failed download, says
//    what is missing offline, and is refused from another build. README.md
//    gives its size to within a tenth (it grows with every family;
//    tools/build.sh writes it there, by module_size.mjs).
//
// Every case runs on a fresh copy of patworks.js (its own extras state), so
// the first call of each finds the extras module not yet loaded.
//
//   node tools/check_split.mjs

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { SIZE_LINE, sized } from "./module_size.mjs";

const root = new URL("..", import.meta.url);
const startBytes = readFileSync(new URL("web/pkg/patworks_wasm_bg.wasm", root));
const extraBytes = readFileSync(new URL("web/pkg/patworks_extra_bg.wasm", root));
let failures = 0;
let instances = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

/** A fresh patworks.js (its own extras state), loaded. */
async function fresh(options = {}) {
  const pw = await import(new URL(`web/patworks.js?split-check=${instances++}`, root));
  await pw.load({ module: startBytes, ...options });
  return pw;
}

const json = JSON.parse(readFileSync(new URL("web/data/beer.json", root), "utf8"));
const hash = (value) =>
  createHash("sha256")
    .update(JSON.stringify(value, (key, x) => (ArrayBuffer.isView(x) ? Array.from(x, (v) => (Object.is(v, -0) ? "-0" : Number.isNaN(v) ? "NaN" : v)) : typeof x === "number" && !Number.isFinite(x) ? String(x) : x)))
    .digest("hex")
    .slice(0, 16);
/** A result without engine handles, for hashing. */
const plain = (r) => {
  if (r === null || typeof r !== "object" || ArrayBuffer.isView(r)) return r;
  if (Array.isArray(r)) return r.map(plain);
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    if (["model", "preprocessor", "handle", "bestEstimator", "estimator"].includes(k) || typeof v === "function") continue;
    out[k] = plain(v);
  }
  return out;
};

// ---------------------------------------------------------------- 1
console.log("Diagnostics describe the fitted model:");
{
  const pw = await fresh();
  const beer = pw.datasets.fromJSON(json);
  const cal = beer.role("calibration");
  const test = beer.role("test");
  const diagnose = async (f) => ({
    influence: hash(await f.regressionInfluence(cal)),
    studentized: f.modelType === "pls1" ? hash(await f.studentizedResiduals(cal, { dataset: test })) : null,
    latent: f.modelType === "mlr" ? null : hash(await f.latentDiagnostics(undefined, { test })),
    samples: f.modelType === "mlr" ? null : hash(await f.sampleDiagnostics(beer)),
  });
  for (const model of [pw.pls({ components: 4 }), pw.pcr({ components: 4 }), pw.mlr()]) {
    const select = model.op === "mlr" ? [pw.selectFeatures({ features: [10, 200, 400, 600, 800] })] : [];
    // Steps as a recipe gives them: plain objects the caller may reuse.
    const steps = JSON.parse(JSON.stringify([pw.snv(), ...select, model]));
    const fitted = await pw.pipeline(...steps).fit(cal);
    const twin = await pw.pipeline(...JSON.parse(JSON.stringify(steps))).fit(cal);
    const reference = await diagnose(twin);
    // The caller tries another variant with the same objects.
    if (model.op !== "mlr") steps[steps.length - 1].components = 2;
    steps[steps.length - 1].scale = true;
    const after = await diagnose(fitted);
    check(`${model.op}: diagnostics after the caller changed the steps equal those of the model as fitted`, JSON.stringify(after) === JSON.stringify(reference), JSON.stringify(after));
    // fitted.calibration.X is the pipeline's public copy of its preprocessed
    // rows (latentDiagnostics() of its own rows and outliers() read it); the
    // model's diagnostics of given rows do not.
    fitted.calibration.X.fill(0.5, 0, 50);
    const written = { ...(await diagnose(fitted)), latent: reference.latent };
    check(`${model.op}: regressionInfluence, studentizedResiduals and sampleDiagnostics after a write into calibration.X are unchanged`, JSON.stringify(written) === JSON.stringify(reference), JSON.stringify(written));
  }
}

// ---------------------------------------------------------------- 2
console.log("\nCalls read their arguments when made:");
{
  // a. dispose() right after a diagnostics call (the try/finally pattern).
  for (const [name, call] of [
    ["regressionInfluence", (f, cal) => f.regressionInfluence(cal)],
    ["cooksDistance", (f, cal) => f.cooksDistance(cal)],
    ["studentizedResiduals", (f, cal) => f.studentizedResiduals(cal)],
    ["latentDiagnostics", (f) => f.latentDiagnostics()],
    ["sampleDiagnostics", (f, cal) => f.sampleDiagnostics(cal)],
  ]) {
    const pw = await fresh();
    const cal = pw.datasets.fromJSON(json).role("calibration");
    const reference = hash(await call(await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal), cal));
    const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
    let outcome;
    try {
      const pending = (() => {
        try {
          return call(fitted, cal);
        } finally {
          fitted.dispose();
        }
      })();
      outcome = hash(await pending);
    } catch (error) {
      outcome = `${error.code}: ${error.message}`;
    }
    check(`${name}, then dispose() at once: the result of the model as it was`, outcome === reference, outcome);
  }

  // b. The caller overwrites its data right after the call.
  const cases = [
    ["Pipeline.fit with a FoldPLS selector", (pw, ds) => pw.pipeline(pw.snv(), pw.foldPLSSelector({ supportModel: pw.pls({ components: 3 }) }), pw.pls({ components: 2 })).fit(ds)],
    ["crossValidate with a FoldPLS selector", (pw, ds) => pw.crossValidate(pw.pipeline(pw.snv(), pw.foldPLSSelector({ supportModel: pw.pls({ components: 3 }) }), pw.pls({ components: 2 })), ds, { method: "venetian", folds: 5 })],
    ["selectSamples", (pw, ds) => pw.selectSamples(ds, { count: 10 })],
    ["regressionStatistics", (pw, ds) => pw.regressionStatistics(ds.y, ds.X.subarray(0, ds.rows))],
    ["gridSearch", (pw, ds) => pw.gridSearch((p) => pw.pipeline(pw.snv(), pw.pls({ components: p.components })), { components: [2, 3] }, ds, { method: "venetian", folds: 4 })],
    ["permutationTest", (pw, ds) => pw.permutationTest(pw.pipeline(pw.snv(), pw.pls({ components: 2 })), ds, { numPermutations: 5, cv: { method: "venetian", folds: 4 } })],
    ["randomizationTest", (pw, ds) => pw.randomizationTest(ds.y, ds.X.subarray(0, ds.rows), ds.X.subarray(ds.rows, 2 * ds.rows), { numPermutations: 99 })],
    ["intervalPLSSearch", (pw, ds) => pw.intervalPLSSearch(ds, { width: 200, components: [1, 2, 3], steps: [pw.snv()], folds: 4 })],
    ["multiIntervalPLSSearch", (pw, ds) => pw.multiIntervalPLSSearch(ds, { width: 200, components: [1, 2, 3], steps: [pw.snv()], folds: 4, maxIntervals: 2 })],
    ["carsSelect", (pw, ds) => pw.carsSelect(ds, { numIterations: 10 })],
    ["mcuveSelect", (pw, ds) => pw.mcuveSelect(ds, { topK: 10, numResamples: 10 })],
    ["crossValidate with a CARS selector", (pw, ds) => pw.crossValidate(pw.pipeline(pw.carsSelector({ numIterations: 10 }), pw.pls({ components: 1 })), ds, { method: "venetian", folds: 4 })],
    ["scoreEllipse", (pw, ds) => pw.scoreEllipse({ X: ds.X.subarray(0, 2 * ds.rows), rows: ds.rows, cols: 2 })],
    ["movingBlockSD", (pw, ds) => pw.movingBlockSD({ X: ds.X, rows: ds.rows, cols: ds.cols }, { blockSize: 5, threshold: 0.002, consecutive: 3 })],
    ["batchMonitor fit", (pw, ds) => pw.batchMonitor({ numComponents: 2, confidence: 0.99, preprocessing: [pw.msc()] }).fit(ds)],
    ["directStandardization fit", (pw, ds, other) => pw.directStandardization().fit({ primary: ds, secondary: other })],
    ["plsda fit", (pw, ds) => pw.pipeline(pw.snv(), pw.plsda({ components: 2 })).fit(new pw.Dataset({ ...ds, classes: Array.from(ds.y, (v) => (v > 12 ? "high" : "low")) }))],
  ];
  // Routes that refit in JavaScript, or await a scoring function.
  const folds = { method: "venetian", folds: 4 };
  const gapped = (pw, ds) => new pw.Dataset({ ...ds, X: Object.assign(ds.X, { 5: NaN, 1234: NaN, [7 * ds.cols + 60]: NaN }) });
  const em = (pw, components = 2) => pw.pipeline(pw.pls({ components, missingX: "em" }));
  const knn = (pw, neighbors = 3) => pw.pipeline(pw.snv(), pw.knnRegression({ neighbors }));
  const both = (pw) => pw.predictionEnsemble([pw.pipeline(pw.pls({ components: 2 })), pw.pipeline(pw.snv(), pw.pls({ components: 2 }))], { cvWeighting: true });
  const mse = (truth, predicted) => truth.reduce((t, v, i) => t + (v - predicted[i]) ** 2, 0) / truth.length;
  const classed = (pw, ds) => Object.assign(ds.classes, Array.from(ds.y, (v) => (v > 12 ? "high" : "low"))) && ds;
  const holdout = [{ trainIndices: Array.from({ length: 30 }, (_, i) => i), testIndices: [30, 31, 32, 33, 34, 35] }];
  const refitting = [
    ['crossValidate of pls() with missingX "em", spectra with gaps', (pw, ds) => pw.crossValidate(em(pw), gapped(pw, ds), folds)],
    ['crossValidate of plsda() with missingX "em", spectra with gaps', (pw, ds) => pw.crossValidate(pw.pipeline(pw.plsda({ components: 2, missingX: "em" })), gapped(pw, classed(pw, ds)), folds)],
    ['crossValidate of pls() with missingX "em" by a holdout split', (pw, ds) => pw.crossValidate(em(pw), gapped(pw, ds), { splits: holdout })],
    ["crossValidate of pls() by a holdout split", (pw, ds) => pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), ds, { splits: holdout })],
    ["crossValidate of pls() scored by a function", (pw, ds) => pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), ds, { ...folds, scoring: mse })],
    ["crossValidate of pls() with weights and nothing else", (pw, ds, other) => pw.crossValidate(pw.pipeline(pw.pls({ components: 2 })), ds, { ...folds, weights: other.y })],
    ["crossValidate of plsda() with weights and nothing else", (pw, ds, other) => pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), classed(pw, ds), { ...folds, weights: other.y })],
    ["crossValidate of knnRegression()", (pw, ds) => pw.crossValidate(knn(pw), ds, folds)],
    ["crossValidate of kernelPls()", (pw, ds) => pw.crossValidate(pw.pipeline(pw.kernelPls({ components: 2 })), ds, folds)],
    ["crossValidate of an ensemble", (pw, ds) => pw.crossValidate(both(pw), ds, folds)],
    ["crossValidate of knn()", (pw, ds) => pw.crossValidate(pw.pipeline(pw.knn({ neighbors: 3 })), classed(pw, ds), folds)],
    ['gridSearch of pls() with missingX "em", spectra with gaps', (pw, ds) => pw.gridSearch((p) => em(pw, p.components), { components: [1, 2] }, gapped(pw, ds), folds)],
    ["randomSearch of knnRegression()", (pw, ds) => pw.randomSearch((p) => knn(pw, p.neighbors), { neighbors: [2, 3, 4] }, ds, { ...folds, numCandidates: 2 })],
    ["plsPathSearch", (pw, ds) => pw.plsPathSearch([[], [pw.snv()]], [1, 2], ds, folds)],
    ["plsdaPathSearch with a smoother", (pw, ds) => pw.plsdaPathSearch([[pw.gaussianSmoother()]], [1, 2], classed(pw, ds), folds)],
    ["screenPLS", (pw, ds) => pw.screenPLS({ scatter: [null, pw.snv()] }, [1, 2], ds, folds)],
    ["nestedValidate", (pw, ds) => pw.nestedValidate((train, inner) => pw.gridSearch((p) => em(pw, p.components), { components: [1, 2] }, train, inner), gapped(pw, ds), folds)],
    ["permutationTest of knnRegression()", (pw, ds) => pw.permutationTest(knn(pw), ds, { numPermutations: 3, cv: folds })],
    ["splitConformal fit", (pw, ds) => pw.splitConformal(pw.pipeline(pw.pls({ components: 2 }))).fit(ds)],
    ["predictionEnsemble fit", (pw, ds) => both(pw).fit(ds)],
  ];
  // Calls on something fitted before (the fourth element); the row names are overwritten too.
  const trio = (pw, cal) => pw.predictionEnsemble([1, 2, 3].map((components) => pw.pipeline(pw.snv(), pw.pls({ components }))), { method: "median" }).fit(cal);
  const single = (pw, cal) => pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal);
  const corrected = async (pw, cal) => pw.biasCorrected(await trio(pw, cal)).fit(cal);
  const fittedBefore = [
    ["predictionEnsemble predict", (pw, ds, other, f) => f.predict(ds), trio],
    ["predictionEnsemble predictMembers", (pw, ds, other, f) => f.predictMembers(ds), trio],
    ["correctBias", (pw, ds, other, f) => pw.correctBias(f, ds).then(({ model, statistics }) => [model.slope, model.intercept, statistics]), single],
    ["correctBias of an ensemble", (pw, ds, other, f) => pw.correctBias(f, ds).then(({ model, statistics }) => [model.slope, model.intercept, statistics]), trio],
    ["predict of a bias correction", (pw, ds, other, f) => f.predict(ds), corrected],
    ["score of a bias correction", (pw, ds, other, f) => f.score(ds), corrected],
  ];
  for (const [name, call, loaded, prepare] of [...cases.map((c) => [...c, false]), ...[...cases, ...refitting].map((c) => [...c, true]), ...fittedBefore.flatMap(([name, call, prepare]) => [false, true].map((loaded) => [name, call, loaded, prepare]))]) {
    const outcome = async (overwrite) => {
      const pw = await fresh();
      const cal = pw.datasets.fromJSON(json).role("calibration");
      if (loaded) await pw.selectSamples(cal, { count: 10 });
      const ds = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X), y: Float64Array.from(cal.y), ids: cal.ids.slice(), classes: cal.ids.map(() => "x"), className: "class" });
      const other = new pw.Dataset({ ...cal, X: Float64Array.from(cal.X, (v, k) => v * 1.01 + 1e-3 * (k % 7)), y: Float64Array.from(cal.y) });
      const pending = call(pw, ds, other, await prepare?.(pw, cal));
      if (overwrite) {
        if (prepare) ds.ids.reverse();
        for (const d of [ds, other]) {
          d.X.reverse();
          d.y.reverse();
          d.classes?.reverse();
        }
      }
      try {
        const result = await pending;
        // A search's bestEstimator is fitted last, on the rows read once more: what it predicts counts too.
        const best = result?.bestEstimator ? await result.bestEstimator.predict(pw.datasets.fromJSON(json)) : null;
        return hash([plain(result), plain(best)]);
      } catch (error) {
        return `${error.code}: ${error.message}`;
      }
    };
    const [calm, overwritten] = [await outcome(false), await outcome(true)];
    check(`${name}${loaded ? ", extras loaded" : ""}: the same result when the caller overwrites its data right after the call`, calm === overwritten && !calm.includes(":"), `${calm} / ${overwritten}`);
  }

  // c. The caller changes the steps a pipeline was built from, or the
  //    predictions it passed, right after the call.
  const later = [
    [
      "Pipeline.fit with a FoldPLS selector, steps changed after the call",
      (pw, cal) => {
        const steps = JSON.parse(JSON.stringify([pw.snv(), pw.foldPLSSelector({ topK: 50 }), pw.pls({ components: 3 })]));
        const pending = pw.pipeline(...steps).fit(cal);
        return [pending, () => ((steps[1].topK = 10), (steps[2].components = 1))];
      },
      (f) => ({ components: f.components, coef: f.coef }),
    ],
    [
      "plsda fit, steps changed after the call",
      (pw, cal) => {
        const steps = JSON.parse(JSON.stringify([pw.snv(), pw.plsda({ components: 3 })]));
        const pending = pw.pipeline(...steps).fit(new pw.Dataset({ ...cal, classes: Array.from(cal.y, (v) => (v > 12 ? "high" : "low")) }));
        return [pending, () => (steps[1].components = 1)];
      },
      (f) => ({ components: f.components }),
    ],
    [
      "regressionStatistics of predictions overwritten after the call",
      async (pw, cal, test) => {
        const predicted = await (await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal)).predict(test);
        return [pw.regressionStatistics(test, predicted), () => predicted.values.fill(0)];
      },
      (r) => r,
    ],
    [
      "randomizationTest of predictions overwritten after the call",
      async (pw, cal, test) => {
        const a = await (await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(cal)).predict(test);
        const b = await (await pw.pipeline(pw.msc(), pw.pls({ components: 2 })).fit(cal)).predict(test);
        return [pw.randomizationTest(test, a, b, { numPermutations: 99 }), () => a.values.reverse()];
      },
      (r) => r,
    ],
  ];
  for (const [name, start, read] of later) {
    const outcome = async (change) => {
      const pw = await fresh();
      const beer = pw.datasets.fromJSON(json);
      const [pending, mutate] = await start(pw, beer.role("calibration"), beer.role("test"));
      if (change) mutate();
      try {
        return hash(plain(read(await pending)));
      } catch (error) {
        return `${error.code}: ${error.message}`;
      }
    };
    const [calm, changed] = [await outcome(false), await outcome(true)];
    check(`${name}: the same result`, calm === changed && !calm.includes(":"), `${calm} / ${changed}`);
  }
  {
    // Variants of one recipe, fitted concurrently while the extras load.
    const pw = await fresh();
    const cal = pw.datasets.fromJSON(json).role("calibration");
    const steps = JSON.parse(JSON.stringify([pw.snv(), pw.foldPLSSelector({ topK: 50 }), pw.pls({ components: 1 })]));
    const fits = [];
    for (const components of [1, 2, 3]) {
      steps[2].components = components;
      fits.push(pw.pipeline(...steps).fit(cal));
    }
    const fitted = (await Promise.all(fits)).map((f) => f.components).join(",");
    check("three variants of one recipe fitted concurrently keep their component counts", fitted === "1,2,3", fitted);
  }
}

// ---------------------------------------------------------------- 3
console.log("\nModules of two builds:");
{
  // The extras module with another source id: the id is a 16-digit literal
  // in its data, replaced here by another.
  const sourceId = (await import(new URL("web/pkg/patworks_wasm.js", root))).sourceId();
  const other = Buffer.from(extraBytes);
  const at = other.indexOf(Buffer.from(sourceId));
  check("the extras module carries the start module's source id", at >= 0);
  other.write("0123456789abcdef".split("").reverse().join(""), at, "latin1");
  // The bindings of a module load once per process, so the mixed pair is
  // checked in a child process.
  const { execFileSync } = await import("node:child_process");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(`${tmpdir()}/patworks-split-`);
  writeFileSync(`${dir}/extra.wasm`, other);
  const probe = `const pw = await import(${JSON.stringify(new URL("web/patworks.js", root).href)});
const { readFileSync } = await import("node:fs");
await pw.load({ module: readFileSync(${JSON.stringify(new URL("web/pkg/patworks_wasm_bg.wasm", root).pathname)}), extra: readFileSync(${JSON.stringify(`${dir}/extra.wasm`)}) });
try { await pw.regressionStatistics([1, 2, 3, 4], [1.5, 1.8, 3.3, 4.6]); console.log("no error"); } catch (e) { console.log(e.code + " " + e.message); }
console.log(pw.metricDefinition("rmse").direction);`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8" }).trim().split("\n");
  check("an extras module of another build is refused, saying it is another build and to reload while online", /^ENGINE_FAILED .*another build.*Reload the page while online/.test(out[0]), out[0]);
  check("…and the start module keeps working", out[1] === "minimize", out[1]);
}

// ---------------------------------------------------------------- 4
console.log("\nWithout the extras module:");
{
  // In a child process of its own: here, the extras' bindings are loaded.
  const { execFileSync } = await import("node:child_process");
  const probe = `const pw = await import(${JSON.stringify(new URL("web/patworks.js", root).href)});
const { readFileSync } = await import("node:fs");
await pw.load({ module: readFileSync(${JSON.stringify(new URL("web/pkg/patworks_wasm_bg.wasm", root).pathname)}), extra: Uint8Array.of(0, 1, 2) });
const cal = pw.datasets.fromJSON(JSON.parse(readFileSync(${JSON.stringify(new URL("web/data/beer.json", root).pathname)}, "utf8"))).role("calibration");
const foldIds = cal.ids.map((_, i) => 1 + (i % 5));
const rows = (test) => [...foldIds.keys()].filter(test);
const splits = [1, 2, 3, 4, 5].map((k) => ({ trainIndices: rows((i) => foldIds[i] !== k), testIndices: rows((i) => foldIds[i] === k) }));
const out = {};
const cross = async (name, options, ...steps) => {
  try {
    const r = await pw.crossValidate(pw.pipeline(...steps), cal, options);
    out[name] = [r.rmse, ...r.rmsecv, ...r.predictions.values].join();
  } catch (error) {
    out[name] = error.code + ": " + error.message;
  }
};
for (const [design, options] of [["foldIds", { foldIds }], ["a partition as splits", { splits }]]) {
  for (const algorithm of [undefined, "ikpls1", "ikpls2", "simpls", "dspls"]) await cross("pls(" + (algorithm ?? "") + "), " + design, options, pw.snv(), pw.msc(), pw.pls({ components: 4, ...(algorithm ? { algorithm } : {}) }));
}
for (const model of [pw.pcr({ components: 4 }), pw.mlr()]) await cross(model.op, { foldIds }, pw.selectFeatures({ features: [10, 100, 200, 300] }), model);
await cross("a scaler step", { foldIds }, pw.minMaxScale(), pw.pls({ components: 4 }));
try {
  const template = pw.pipeline(pw.snv(), pw.pls({ components: 4 }));
  const r = await pw.nestedValidate(async (train, inner) => ({ bestScore: (await pw.crossValidate(template, train, inner)).rmse, bestEstimator: await template.fit(train) }), cal, { foldIds });
  const direct = await pw.crossValidate(template, cal, { foldIds });
  out.nested = [r.score, r.score === direct.rmse].join();
} catch (error) {
  out.nested = error.code + ": " + error.message;
}
console.log(JSON.stringify(out));`;
  const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8" }));
  const { "a scaler step": refused, nested, ...ran } = out;
  check("a scaler step needs the extras, which did not load", refused.startsWith("ENGINE_FAILED: The engine's extras module did not load"), refused);
  check("nestedValidate with a search of one's own needs none", /^[\d.]+,true$/.test(nested), nested);
  for (const [name, got] of Object.entries(ran)) {
    const same = name.startsWith("pls(") ? got === ran["pls(), foldIds"] : true;
    check(`crossValidate of ${name} runs${name.startsWith("pls(") ? ", with the numbers of pls()" : ""}`, /^[\d.]+,/.test(got) && same, got.slice(0, 120));
  }
}

// ---------------------------------------------------------------- 5
console.log("\nThe module of the later families:");
{
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  /** `code` in a process of its own, with pw loaded by `given`, the data in `cal` and what it reads and fetches counted; what `out` holds at the end. */
  const alone = (given, code, before = "") =>
    JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", `import { readFileSync } from "node:fs";
const web = ${JSON.stringify(new URL("web/", root).pathname)};
const bytes = (name) => readFileSync(web + "pkg/" + name + "_bg.wasm");
const instances = [];
const { instantiate } = WebAssembly;
WebAssembly.instantiate = (source, ...rest) => (instances.push(source.byteLength ?? "module"), instantiate(source, ...rest));
const { Instance } = WebAssembly;
WebAssembly.Instance = class extends Instance { constructor(module, imports) { super(module, imports); instances.push(WebAssembly.Module.exports(module).length); } };
${before}
const pw = await import(web + "patworks.js");
await pw.load(${given});
const cal = pw.datasets.fromJSON(JSON.parse(readFileSync(web + "data/beer.json", "utf8"))).role("calibration");
const out = {};
const envelope = () => pw.pipeline(pw.predictorEnvelope({ numBasis: 5 })).fit(cal);
const said = (promise) => promise.then(() => "done", (error) => error.code + ": " + error.message);
${code}
console.log(JSON.stringify(out));`], { encoding: "utf8" }),
    );
  const ours = '{ module: bytes("patworks_wasm"), extra: Uint8Array.of(0, 1, 2), more: bytes("patworks_more") }';
  const once = alone(ours, `const refused = said(pw.pipeline(pw.minMaxScale(), pw.pls({ components: 1 })).fit(cal));
await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(cal);
out.before = instances.length;
const three = await Promise.all([envelope(), envelope(), envelope()]);
out.after = instances.length;
await envelope();
out.again = instances.length;
out.same = three.every((f) => f.details.coef.length === cal.cols && String(f.details.coef) === String(three[0].details.coef));
out.extras = await refused;`);
  check("it starts with the first call of one of its families, not before", once.before === 1 && once.after === 2, `instances: ${once.before}, then ${once.after}`);
  check("three calls at once and one after them share it", once.again === once.after && once.same, String(once.again));
  check("it needs no extras (these cannot load here)", once.extras.startsWith("ENGINE_FAILED: The engine's extras module did not load"), once.extras);

  // In Node the bytes are read from beside patworks.js where load() was not given them.
  const beside = alone('{ module: bytes("patworks_wasm") }', "out.said = await said(envelope());");
  check("without its bytes, Node reads them from beside patworks.js", beside.said === "done", beside.said);

  // As in a browser (a window, no Node files): the download fails once, then answers.
  const browser = `globalThis.window = globalThis;
let answers = 0;
globalThis.fetch = async (url) => {
  if (!/patworks_more_bg/.test(url)) return new Response(null, { status: 404 });
  if (++answers === 1) return new Response(null, { status: 503 });
  return new Response(bytes("patworks_more"), { headers: { "content-type": "application/wasm" } });
};`;
  const retried = alone('{ module: bytes("patworks_wasm"), prefetch: false }', "out.first = await said(envelope()); out.second = await said(envelope()); out.answers = answers;", browser);
  check("a failed download is said, and the next call tries again", /^ENGINE_FAILED: The engine's module of the later families did not load \(.*HTTP 503\)\.$/.test(retried.first) && retried.second === "done" && retried.answers === 2, `${retried.first} / ${retried.second}`);
  const offline = alone('{ module: bytes("patworks_wasm"), prefetch: false }', "out.said = await said(envelope());", `globalThis.window = globalThis;
Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };`);
  check("offline, without it in the copy, the message says so and what to do", /^ENGINE_FAILED: The engine's module of the later families is not available offline here: .*Open the page once with a network to update the copy; until then their models and steps do not work offline/.test(offline.said), offline.said);

  const sourceId = (await import(new URL("web/pkg/patworks_wasm.js", root))).sourceId();
  const other = readFileSync(new URL("web/pkg/patworks_more_bg.wasm", root));
  const at = other.indexOf(Buffer.from(sourceId));
  check("it carries the start module's source id", at >= 0);
  other.write("fedcba9876543210", at, "latin1");
  const folder = mkdtempSync(`${tmpdir()}/patworks-split-`);
  try {
    writeFileSync(`${folder}/more.wasm`, other);
    const mixed = alone(`{ module: bytes("patworks_wasm"), more: readFileSync(${JSON.stringify(`${folder}/more.wasm`)}) }`, "out.said = await said(envelope()); out.pls = await said(pw.pipeline(pw.pls({ components: 2 })).fit(cal));");
    check("one of another build is refused, saying to reload while online; the start module keeps working", /^ENGINE_FAILED: .*another build.*Reload the page while online/.test(mixed.said) && mixed.pls === "done", mixed.said);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

{
  const bytes = readFileSync(new URL("web/pkg/patworks_more_bg.wasm", root));
  const readme = readFileSync(new URL("README.md", root), "utf8");
  const inIt = (text) => Number(SIZE_LINE.exec(text)?.[1]);
  check("README.md gives its size to within a tenth", Math.abs(inIt(readme) * 1000 - bytes.length) <= bytes.length / 10, `it says ${inIt(readme)} kB; it is ${Math.round(bytes.length / 1000)} kB. tools/build.sh writes the line, or node tools/module_size.mjs; commit README.md with web/pkg`);
  const grown = sized(readme, { module: 3 * bytes.length, gzipped: 98765, bindings: 43210 });
  const others = (text) => text.split("\n").filter((line) => !SIZE_LINE.test(line)).join("\n");
  check("tools/build.sh writes the size of a module that grew, and nothing else in README.md", inIt(grown) === Math.round((3 * bytes.length) / 1000) && /\(99 kB gzipped\) and 43 kB of bindings/.test(SIZE_LINE.exec(grown)[0]) && others(grown) === others(readme) && /^node tools\/module_size\.mjs$/m.test(readFileSync(new URL("tools/build.sh", root), "utf8")), SIZE_LINE.exec(grown)[0]);
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nSplit checks passed.");
process.exit(failures ? 1 : 0);

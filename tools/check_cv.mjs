#!/usr/bin/env node
// The options of pw.crossValidate on every route, and spectra with gaps
// (NaN) in pw.gridSearch, pw.randomSearch and pw.nestedValidate, end to end
// through the built WebAssembly modules, against
//   - the cases of PATworks' MATLAB tests (tools/extract_cv_fixtures.py ->
//     crates/patworks-core/tests/fixtures/cv_patworks.json), and
//   - an independent NumPy / ikpls / scikit-learn recomputation
//     (tools/make_cv_reference.py -> cv_reference.json);
// then every kind of pipeline crossed with every option: no option may be
// dropped, whichever route the pipeline takes.
//
//   node tools/check_cv.mjs
//
// Tolerances: PATworks' own cases at their tests' AbsTol. Against ikpls and
// scikit-learn (other PLS code, other summation order), 1e-9 relative, as
// check_modelsel.mjs. Scores recomputed here from the port's own
// predictions (same numbers, another summation order): 1e-12. An imputer
// candidate of a search takes the route crossValidate takes, so its
// predictions are compared exactly; its RMSE is added up in fold order by
// the search and in row order by crossValidate, which may differ in the
// last bits: 1e-14 relative (N eps / 2 = 4e-15 for 40 rows).
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("cv_patworks.json");
const reference = fixture("cv_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rel = (a, b) => Math.abs(a - b) / Math.max(1e-300, Math.abs(b));
// Infinity (a FAIL line, not a crash) when a route returns no such field.
const worst = (a, b, d = rel) => (a && b && a.length === b.length ? Array.from(a).reduce((m, v, i) => Math.max(m, Number.isNaN(v) && (b[i] === null || Number.isNaN(b[i])) ? 0 : (d(v, b[i]) >= 0 ? d(v, b[i]) : Infinity)), 0) : Infinity);
const abs = (a, b) => Math.abs(a - b);
const sci = (v) => v.toExponential(1);
const thrown = async (run) => {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
};
const idOf = (error) => error?.details?.id ?? error?.code ?? "nothing thrown";
const dataset = (rows, y, extra = {}) =>
  new pw.Dataset({
    name: "fixture",
    axis: Float64Array.from({ length: rows[0].length }, (_, j) => j + 1),
    axisName: "variable",
    axisUnit: "",
    responseName: "y",
    responseUnit: "",
    X: Float64Array.from(rows.flat(), (v) => (v === null ? NaN : v)),
    y: Float64Array.from(y),
    ids: rows.map((_, i) => `R${i + 1}`),
    roles: rows.map(() => "calibration"),
    sourceRows: rows.map((_, i) => i),
    source: {},
    groups: null,
    ...extra,
  });
const P = pw.pipeline;
const imputed = (a, options = {}) => P(pw.fittedImputerStep(options), pw.pls({ components: a }));
const wrmse = (t, p, w) => Math.sqrt(t.reduce((s, v, i) => s + (w ? w[i] : 1) * (p[i] - v) ** 2, 0) / (w ? w.reduce((s, v) => s + v, 0) : t.length));
const t0 = performance.now();

console.log(`PATworks' own cases (${upstream.source})`);
for (const c of upstream.cases) {
  const want = reference.upstream[c.name];
  const data = c.X && dataset(c.X, c.y ?? c.X.map(() => 0), c.classes ? { classes: c.classes } : {});
  const plain = c.components && P(pw.pls({ components: c.components }));
  const o = { ...(c.foldIds ? { foldIds: c.foldIds } : {}), ...c.options };
  if (c.kind === "imputedLoo") {
    const r = await pw.imputedCrossValidate(plain, data, o);
    check(c.name, worst(r.predictions.values, want.predictions, abs) <= c.absTol && abs(r.score, want.pooled) <= c.absTol && r.score === r.pooledScore && Number.isNaN(r.meanScore) && r.foldScores.every(Number.isNaN), `${r.score} ${want.pooled}`);
  } else if (c.kind === "repeatedCallback") {
    const r = await pw.imputedCrossValidate(plain, data, { ...o, splits: c.splits, scoring: wrmse });
    check(c.name, same(r.pooledSampleIndices, c.appearances) && r.predictions === null && abs(r.score, want.score) <= c.absTol && worst(r.pooledPredictions.values, want.predictions, abs) <= c.absTol, `${r.score} ${want.score}`);
  } else if (c.kind === "zeroWeightFold") {
    for (const run of [pw.crossValidate, pw.imputedCrossValidate]) {
      const r = await run(plain, data, o);
      const error = await thrown(() => run(plain, data, { ...o, aggregation: "mean-fold" }));
      check(`${c.name}, ${run.name}: left out when pooled, ${c.id} under mean-fold`, abs(r.score, want.pooled) <= c.absTol && Number.isNaN(r.foldScores[0]) && idOf(error) === c.id, `${r.score} ${want.pooled} ${idOf(error)}`);
    }
  } else if (c.kind === "defaults" || c.kind === "meanFold") {
    const r = await pw.crossValidate(plain, data, o);
    const pooled = c.kind === "defaults";
    check(c.name, r.scoring === "rmse" && r.aggregation === (pooled ? "pooled" : "mean-fold") && r.score === (pooled ? r.pooledScore : r.meanScore) && abs(r.pooledScore, want.pooled) <= c.absTol && abs(r.meanScore, want.mean) <= c.absTol && worst(r.foldScores, want.folds, abs) <= c.absTol, `${r.score} ${JSON.stringify(want)}`);
  } else if (c.kind === "classDefault") {
    // The port's default for plsda() is balanced accuracy (README): PATworks' is asked for by name.
    const r = await pw.crossValidate(P(pw.standardScale(), pw.plsda({ components: c.components })), data, { ...o, scoring: "accuracy", aggregation: "auto" });
    check(c.name, r.scoring === "accuracy" && r.aggregation === "pooled" && abs(r.score, r.predictions.labels.filter((v, i) => v === c.classes[i]).length / c.classes.length) <= c.absTol, String(r.score));
  } else if (c.kind === "looR2") {
    const r = await pw.crossValidate(plain, data, o);
    const g = await pw.gridSearch(() => plain, [{ A: 1 }], data, o);
    check(c.name, r.foldScores.every(Number.isNaN) && abs(r.score, c.score) <= c.absTol && worst(r.predictions.values, c.y, abs) <= c.predictionAbsTol && Number.isNaN(g.results[0].meanScore) && g.bestScore === r.score, `${r.score} ${g.bestScore}`);
  } else if (c.kind === "error") {
    const error = await thrown(() => pw.crossValidate(plain, data, o));
    check(`${c.name}: ${c.id}`, idOf(error) === c.id, String(error?.message));
  } else if (c.kind === "namedAndCallback") {
    const template = P(pw.meanCenter(), plain.steps[0]);
    const named = await pw.crossValidate(template, data, { ...o, scoring: "rmse" });
    const callback = await pw.crossValidate(template, data, { ...o, scoring: wrmse });
    check(c.name, worst(named.foldScores, callback.foldScores, abs) <= c.absTol && worst(named.foldScores, want.folds, abs) <= c.absTol && callback.scoring === "custom", `${named.foldScores} ${want.folds}`);
  } else if (c.kind === "nanCallback") {
    const error = await thrown(() => pw.crossValidate(plain, data, { ...o, scoring: () => NaN }));
    check(`${c.name}: ${c.id}`, idOf(error) === c.id, String(error?.message));
  } else if (c.kind === "gappedGrid" || c.kind === "gappedMix") {
    const gapped = dataset(reference.lowRank.X, reference.lowRank.y);
    const split = { method: "venetian", folds: c.numFolds, scoring: "rmse" };
    const candidates = c.candidates ? c.candidates.map(([imputation, components]) => ({ imputation, components })) : c.imputation.map((imputation) => ({ imputation, components: c.components }));
    const factory = (p) => (p.imputation === "mean" ? imputed(p.components) : P(pw.pls({ components: p.components })));
    const r = await pw.gridSearch(factory, candidates, gapped, split);
    const strict = await thrown(() => pw.gridSearch(factory, candidates, gapped, { ...split, errorAction: "error" }));
    check(`${c.name}: ${c.status.join(", ")}; ${c.failureId} recorded and thrown`, same(r.results.map((row) => row.status), c.status) && r.results.every((row) => row.errorId === (row.status === "failed" ? c.failureId : null)) && r.bestEstimator && idOf(strict) === c.failureId, JSON.stringify(r.results.map((row) => [row.status, row.errorId])));
    for (const row of r.results.filter((v) => v.status === "passed")) {
      const cv = await pw.crossValidate(factory(candidates[row.candidate]), gapped, split);
      check(`    candidate ${row.candidate + 1} = crossValidate, ${sci(rel(row.score, cv.score))} (1e-14)`, rel(row.score, cv.score) <= 1e-14);
    }
    if (c.allFailedId) {
      const all = await thrown(() => pw.gridSearch(factory, candidates.filter((p) => p.imputation === "plain"), gapped, split));
      check(`    every candidate without an imputer: ${c.allFailedId} naming ${c.failureId}`, idOf(all) === c.allFailedId && all.message.includes(c.failureId), all?.message);
      for (const seed of c.seeds) {
        const d = await pw.randomSearch(factory, candidates, gapped, { method: "venetian", folds: c.numFolds, numCandidates: candidates.length, seed, refit: false });
        const status = [];
        d.candidateIndices.forEach((k, j) => (status[k] = d.results[j].status));
        check(`    randomSearch, seed ${seed}: the same statuses, candidate ${d.bestOriginalIndex + 1} best`, same(status, c.status) && d.bestOriginalIndex === c.status.indexOf("passed"));
      }
    } else {
      const complete = await pw.gridSearch(factory, candidates, dataset(reference.lowRank.complete, reference.lowRank.y), split);
      check("    on complete spectra every candidate passes", complete.results.every((row) => row.status === "passed"));
    }
  } else if (c.kind === "rpdInfinite") {
    const template = P(pw.knnRegression({ neighbors: 1 }));
    const plainFit = await pw.crossValidate(template, data, o);
    check(`${c.name}: RMSE ${c.rmse}`, plainFit.rmse === c.rmse);
    for (const aggregation of ["pooled", "mean-fold"]) {
      const error = await thrown(() => pw.crossValidate(template, data, { ...o, scoring: "rpd", aggregation }));
      check(`    scoring "rpd", ${aggregation}: ${c.id} naming the ${c.message}`, idOf(error) === c.id && error.message.includes(c.message), error?.message);
      // The searches: the exact candidate fails with that message, and the inexact one is chosen (RPDSEP too).
      for (const scoring of ["rpd", "rpdsep"]) {
        const s = await pw.gridSearch((p) => P(pw.knnRegression(p)), [{ neighbors: 1 }, { neighbors: 3 }], data, { ...o, scoring, aggregation, refit: false });
        check(`    gridSearch by "${scoring}", ${aggregation}: the exact candidate recorded as ${c.id}, the other chosen`, s.results[0].errorId === c.id && s.results[0].errorMessage.includes(c.message) && s.bestIndex === 1 && s.direction === "maximize", s.results[0].errorMessage);
      }
    }
    const mean = cal.y.reduce((s, v) => s + v, 0) / cal.rows;
    const sd = Math.sqrt(cal.y.reduce((s, v) => s + (v - mean) ** 2, 0) / (cal.rows - 1));
    for (const name of ["rpdc", "RPDCV", "rpdp"]) {
      const r = await pw.crossValidate(P(pw.snv(), pw.pls({ components: 4 })), cal, { folds: 5, scoring: name });
      check(`    scoring "${name}" on beer: SD / RMSECV, ${sci(rel(r.score, sd / r.rmse))} (1e-12)`, r.scoring === "rpd" && rel(r.score, sd / r.rmse) <= 1e-12);
    }
  } else check(`unknown case kind ${c.kind}`, false);
}

console.log("beer, SNV + PLS with 1-4 components, five venetian folds, against NumPy / ikpls");
const w = reference.weights;
const folds = Array.from({ length: 5 }, (_, k) => cal.ids.flatMap((_, i) => (i % 5 === k ? [i] : [])));
const split5 = { method: "venetian", folds: 5 };
const direction = { rmse: 1, mse: 1, mae: 1, r2: -1, sep: 1, slope: 0, syx: 1, rpd: -1, rpdsep: -1 };
{
  const template = P(pw.snv(), pw.pls({ components: 4 }));
  const plain = await pw.crossValidate(template, cal, split5);
  check(`out-of-fold predictions, ${sci(worst(plain.predictions.values, reference.beer.predictions[3]))} (1e-9)`, worst(plain.predictions.values, reference.beer.predictions[3]) <= 1e-9);
  for (const [metric, byWeight] of Object.entries(reference.beer.curves)) {
    for (const [weighting, curve] of Object.entries(byWeight)) {
      for (const [aggregation, key] of [["pooled", "pooled"], ["mean-fold", "mean"]]) {
        const r = await pw.crossValidate(template, cal, { ...split5, scoring: metric, aggregation, ...(weighting === "weighted" ? { sampleWeights: w } : {}) });
        const want = curve.map((v) => v[key]);
        const off = Math.max(worst(r.scores, want), rel(r.score, want[3]), rel(r.pooledScore, curve[3].pooled), rel(r.meanScore, curve[3].mean), worst(r.foldScores, curve[3].folds));
        const best = direction[metric] ? want.map((v, a) => [direction[metric] * v, a]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0][1] + 1 : null;
        const rmse = reference.beer.curves.rmse[weighting].map((v) => v.pooled);
        const curves = Math.max(worst(r.rmsecv, rmse), rel(r.rmse, rmse[3]));
        check(`${metric}, ${aggregation}, ${weighting}: ${sci(off)} (1e-9); RMSECV ${sci(curves)}; best ${best ?? "none"}`, off <= 1e-9 && curves <= 1e-9 && r.bestComponents === best && r.scoring === metric && r.aggregation === aggregation, `${Array.from(r.scores)} want ${want}; best ${r.bestComponents}`);
      }
    }
  }
}

console.log("beer in three classes, SNV + 3-NN, against scikit-learn");
const [low, high] = reference.knn.cuts;
const classed = pw.datasets.withClasses(cal, (row) => (cal.y[cal.ids.indexOf(row.id)] < low ? "low" : cal.y[cal.ids.indexOf(row.id)] < high ? "mid" : "high"));
{
  const template = P(pw.snv(), pw.knn({ neighbors: 3 }));
  for (const [metric, byWeight] of Object.entries(reference.knn.scores)) {
    for (const [weighting, want] of Object.entries(byWeight)) {
      const extra = weighting === "weighted" ? { weights: w } : {};
      const r = await pw.crossValidate(template, classed, { ...split5, scoring: metric, aggregation: "pooled", ...extra });
      const m = await pw.crossValidate(template, classed, { ...split5, scoring: metric, aggregation: "mean-fold", ...extra });
      const mean = want.folds.reduce((s, v) => s + v, 0) / 5;
      const off = Math.max(abs(r.score, want.pooled), worst(r.foldScores, want.folds, abs), abs(m.score, mean), abs(m.metrics[metric], want.pooled));
      check(`${metric}, ${weighting}: pooled, folds and mean-fold, ${sci(off)} (1e-12)`, off <= 1e-12 && same(r.predictions.labels, reference.knn.predictions), `${r.score} ${want.pooled}`);
    }
  }
}

console.log("every kind of pipeline x every option: honoured or refused");
{
  const grouped = new pw.Dataset({ ...cal, groups: cal.ids.map((_, i) => `lot${i % 3}`), groupName: "lot" });
  const external = [0, 5, 9, 14].map((i) => Array.from(cal.X.slice(i * cal.cols, (i + 1) * cal.cols), (v, j) => v * (1 + 1e-3 * Math.sin(j / 50 + i))));
  const pls = pw.pls({ components: 2 });
  const regression = {
    "pls (start module)": [P(pw.snv(), pls)],
    "pcr": [P(pw.snv(), pw.pcr({ components: 2 }))],
    "mlr": [P(pw.selectFeatures({ features: [100, 300, 500] }), pw.mlr())],
    "pls after a scaler": [P(pw.minMaxScale(), pls)],
    "pls after a selector": [P(pw.spaSelector({ numVariables: 8 }), pls)],
    "pls after OSC": [P(pw.osc({ numComponents: 1 }), pls)],
    "pls after a smoother": [P(pw.gaussianSmoother({ sigma: 2 }), pls)],
    "pls after GroupCenter": [P(pw.groupCenterStep(), pls), grouped],
    "pls after FittedImputer": [P(pw.fittedImputerStep(), pls)],
    "a fitted pls pipeline": [await P(pw.snv(), pls).fit(cal)],
    "huberPls": [P(pw.huberPls({ components: 2 }))],
    "kernelPls": [P(pw.kernelPls({ components: 2 }))],
    "locallyWeightedPls": [P(pw.locallyWeightedPls({ components: 2 }))],
    "lssvm": [P(pw.lssvm())],
    "sport": [P(pw.sport({ views: [[], [pw.snv()]], components: [1, 1] }))],
    "predictionEnsemble": [pw.predictionEnsemble([P(pls), P(pw.snv(), pls)])],
    "knnRegression": [P(pw.knnRegression({ neighbors: 3 }))],
    "cls": [P(pw.cls())],
    "pacls": [P(pw.pacls({ numResidualComponents: 2 }))],
  };
  const classifiers = {
    "plsda": [P(pw.snv(), pw.plsda({ components: 2 }))],
    "plsda after a smoother": [P(pw.gaussianSmoother({ sigma: 2 }), pw.plsda({ components: 2 }))],
    "plsda after EPO": [P(pw.epo({ xExternal: external }), pw.plsda({ components: 2 }))],
    "simca (strict, some rows not assigned)": [P(pw.simca({ components: 2 }))],
    "knn": [P(pw.knn({ neighbors: 3 }))],
    "discriminantAnalysis": [P(pw.discriminantAnalysis())],
  };
  const design = await pw.makeSplits(cal.rows, { method: "venetian", numFolds: 5 });
  const total = w.reduce((s, v) => s + v, 0);
  const all = cal.ids.map((_, i) => i);
  const weightIn = (rows) => rows.reduce((s, i) => s + w[i], 0);
  const mean = (v) => v.reduce((s, x) => s + x, 0) / v.length;
  // Unknown names, PATworks' names without a counterpart, bad values: refused on every route, before anything is fitted.
  const refused = [
    [{ bogus: 1 }, "INVALID_OPTION"],
    [{ fold: 5 }, "INVALID_OPTION"],
    [{ groups: [1, 2] }, "patworks:modelSelection:InvalidSplitSettings"],
    [{ Metadata: {} }, "INVALID_OPTION"],
    [{ ReturnModels: true }, "INVALID_OPTION"],
    [{ allowNonconvergedEM: true }, "INVALID_OPTION"],
    [{ weights: w, sampleWeights: w }, "INVALID_OPTION"],
    [{ weights: [1, 2] }, "patworks:modelSelection:InvalidWeights"],
    [{ weights: w.map(() => 0) }, "patworks:modelSelection:InvalidWeights"],
    [{ aggregation: "median" }, "INVALID_OPTION"],
    [{ scoring: "model" }, "INVALID_OPTION"],
    [{ scoring: 3 }, "INVALID_OPTION"],
    [{ scoring: "nonsense" }, "patworks:metrics:UnknownMetric"],
    ["venetian", "INVALID_OPTION"],
  ];
  const refusals = async (template, data, extra) => {
    const wrong = [];
    for (const [o, want] of [...refused, ...extra]) {
      const got = idOf(await thrown(() => pw.crossValidate(template, data, o)));
      if (got !== want) wrong.push(`${JSON.stringify(o).slice(0, 60)}: ${got}, want ${want}`);
    }
    return wrong;
  };
  const strip = ({ predictions, warnings, ...r }) => JSON.stringify([r, predictions.values ?? predictions.labels, warnings]);
  const kept = (plain, r) => Object.entries(plain).every(([k, v]) => k === "predictions" || same(r[k], v));

  for (const [name, [template, data = cal]] of Object.entries(regression)) {
    const plain = await pw.crossValidate(template, data, split5);
    const again = await pw.crossValidate(template, data, { ...split5, scoring: undefined, weights: null });
    const auto = await pw.crossValidate(template, data, { ...split5, Scoring: "auto", Aggregation: "auto" });
    const e = plain.predictions.values.map((p, i) => p - cal.y[i]);
    const wMae = (rows) => rows.reduce((s, i) => s + w[i] * Math.abs(e[i]), 0) / weightIn(rows);
    const wRmse = Math.sqrt(all.reduce((s, i) => s + w[i] * e[i] ** 2, 0) / total);
    const mae = await pw.crossValidate(template, data, { ...split5, scoring: "MAE" });
    const full = await pw.crossValidate(template, data, { ...split5, SampleWeights: w, scoring: "mae", aggregation: "mean-fold" });
    const weighted = await pw.crossValidate(template, data, { ...split5, weights: w });
    const custom = await pw.crossValidate(template, data, { ...split5, sampleWeights: w, scoring: (t, p, v) => t.reduce((s, x, i) => s + v[i] * Math.abs(p[i] - x), 0) / v.reduce((s, x) => s + x, 0) });
    const partition = await pw.crossValidate(template, data, { splits: design, sampleWeights: w, scoring: "mae", aggregation: "mean-fold" });
    const off = Math.max(
      rel(mae.score, mean(Array.from(e, Math.abs))),
      rel(full.score, mean(folds.map(wMae))),
      rel(full.pooledScore, wMae(all)),
      worst(full.foldScores, folds.map(wMae)),
      rel(full.rmse, wRmse),
      rel(weighted.score, wRmse),
      rel(weighted.rmse, wRmse),
      rel(custom.score, wMae(all)),
    );
    const viaSplits = rel(partition.score, full.score);
    check(`${name}: MAE, weights, mean-fold, a callback, ${sci(off)} (1e-12); the same through splits, ${sci(viaSplits)} (1e-9)`, off <= 1e-12 && viaSplits <= 1e-9 && custom.scoring === "custom" && custom.bestComponents == null, `${full.score} ${partition.score}`);
    check(`${name}: without those options, or "auto", the plain result`, strip(plain) === strip(again) && kept(plain, auto) && auto.score === plain.rmse && !("score" in plain));
    // The partition as fold ids: every field of that result, to the bit, whatever the metric.
    const asFolds = await pw.crossValidate(template, data, { foldIds: design.foldIds, sampleWeights: w, scoring: "mae", aggregation: "mean-fold" });
    const asSplits = Object.fromEntries(Object.keys(asFolds).map((k) => [k, partition[k]]));
    const pooled = design.splits.flatMap((s) => s.testIndices);
    check(
      `${name}: a partition as splits gives the result of its fold ids (scores, rmse, bestComponents, rmsecv), and the split predictions`,
      strip(asSplits) === strip(asFolds) && rel(partition.rmse, wRmse) <= 1e-9 && (!plain.rmsecv || partition.scores?.length === plain.rmsecv.length) && partition.splitPredictions?.length === design.splits.length && same(partition.pooledSampleIndices, pooled) && same(Array.from(partition.pooledPredictions.values), pooled.map((i) => partition.predictions.values[i])),
      Object.keys(asFolds).filter((k) => !same(asFolds[k], partition[k])).join(", "),
    );
    const none = await pw.crossValidate(template, data, { ...split5, weights: [] }).catch((error) => error);
    check(`${name}: an empty weights list is none (PATworks' SampleWeights = [])`, !(none instanceof Error) && strip(none) === strip(plain), String(none?.message));
    // RPD (larger is better): from the route's own predictions, by folds and through splits.
    const sum = (rows, f) => rows.reduce((s, i) => s + w[i] * f(i), 0) / weightIn(rows);
    const ratio = (rows, metric) => {
      const m = weightIn(rows) ** 2 / rows.reduce((s, i) => s + w[i] ** 2, 0);
      const [ybar, bias] = [sum(rows, (i) => cal.y[i]), metric === "rpdsep" ? sum(rows, (i) => e[i]) : 0];
      const error = sum(rows, (i) => (e[i] - bias) ** 2) * (metric === "rpdsep" ? m / (m - 1) : 1);
      return Math.sqrt((sum(rows, (i) => (cal.y[i] - ybar) ** 2) * (m / (m - 1))) / error);
    };
    let rpdOff = 0;
    let rpdBest = true;
    for (const [alias, metric] of [["RPDCV", "rpd"], ["rpdsep", "rpdsep"]]) {
      for (const where of [split5, { splits: design }]) {
        const r = await pw.crossValidate(template, data, { ...where, scoring: alias, aggregation: "mean-fold", weights: w });
        rpdOff = Math.max(rpdOff, rel(r.score, mean(folds.map((rows) => ratio(rows, metric)))), rel(r.pooledScore, ratio(all, metric)), worst(r.foldScores, folds.map((rows) => ratio(rows, metric))));
        rpdBest &&= r.scoring === metric && (r.bestComponents == null || r.scores[r.bestComponents - 1] === Math.max(...r.scores));
      }
    }
    check(`${name}: RPD and RPDSEP, weighted, pooled and mean-fold, by folds and splits, ${sci(rpdOff)} (1e-12); bestComponents has the largest`, rpdOff <= 1e-12 && rpdBest);
    const wrong = await refusals(template, data, [[{ scoring: "accuracy" }, "INVALID_OPTION"]]);
    check(`${name}: unknown names and bad values refused (${refused.length + 1})`, !wrong.length, wrong.join("; "));
  }

  for (const [name, [template]] of Object.entries(classifiers)) {
    const plain = await pw.crossValidate(template, classed, split5);
    const again = await pw.crossValidate(template, classed, { ...split5, scoring: "auto" });
    const hit = plain.predictions.labels.map((l, i) => Number(l === classed.classes[i]));
    const wAcc = (rows) => rows.reduce((s, i) => s + w[i] * hit[i], 0) / weightIn(rows);
    const full = await pw.crossValidate(template, classed, { ...split5, sampleWeights: w, scoring: "accuracy", aggregation: "mean-fold" });
    const custom = await pw.crossValidate(template, classed, { ...split5, weights: w, scoring: (t, p, v) => t.reduce((s, x, i) => s + v[i] * (p[i] === x), 0) / v.reduce((s, x) => s + x, 0) });
    const unweighted = await pw.crossValidate(template, classed, { ...split5, scoring: "balancedAccuracy", aggregation: "pooled" });
    const byName = await pw.crossValidate(template, classed, { ...split5, scoring: "balancedAccuracy" });
    const partition = await pw.crossValidate(template, classed, { splits: design, weights: w, scoring: "accuracy", aggregation: "mean-fold" });
    const off = Math.max(abs(full.score, mean(folds.map(wAcc))), abs(full.pooledScore, wAcc(all)), worst(full.foldScores, folds.map(wAcc), abs), abs(custom.score, wAcc(all)), abs(unweighted.score, byName.score), abs(partition.score, full.score), abs((full.metrics ?? { accuracy: full.curve?.accuracy[1] }).accuracy, wAcc(all)));
    check(`${name}: accuracy, weights, mean-fold, a callback, splits, ${sci(off)} (1e-12)`, off <= 1e-12 && custom.scoring === "custom" && same(Array.from(unweighted.scores ?? []), Array.from(byName.scores ?? [])) && unweighted.bestComponents === byName.bestComponents, `${full.score} ${mean(folds.map(wAcc))}`);
    check(`${name}: scoring "auto" is the plain result`, strip(plain) === strip(again));
    const wrong = await refusals(template, classed, [[{ scoring: "rmse" }, "INVALID_OPTION"], [{ scoring: "rpd" }, "INVALID_OPTION"]]);
    check(`${name}: unknown names and bad values refused (${refused.length + 2})`, !wrong.length, wrong.join("; "));
  }
  // Every row tested once, but not trained on all others: the split loop, with the out-of-fold predictions PATworks gives.
  const thinned = design.splits.map((s) => ({ trainIndices: s.trainIndices.slice(1), testIndices: s.testIndices }));
  const thin = await pw.crossValidate(P(pls), cal, { splits: thinned, scoring: "rpd" });
  const byHand = new Float64Array(cal.rows);
  for (const s of thinned) {
    const values = (await (await P(pls).fit(cal.take(s.trainIndices))).predict(cal.take(s.testIndices))).values;
    s.testIndices.forEach((i, j) => (byHand[i] = values[j]));
  }
  const thinClass = await pw.crossValidate(P(pw.plsda({ components: 2 })), classed, { splits: thinned });
  const classByHand = [];
  for (const s of thinned) {
    const { labels } = await (await P(pw.plsda({ components: 2 })).fit(classed.take(s.trainIndices))).predict(classed.take(s.testIndices));
    s.testIndices.forEach((i, j) => (classByHand[i] = labels[j]));
  }
  check("splits that test every row once without training on all others: isPartition, predictions in row order, of a classifier too", thin.isPartition && same(Array.from(thin.predictions.values), Array.from(byHand)) && same(thin.predictions.ids, Array.from(cal.ids)) && thinClass.isPartition && same(thinClass.predictions.labels, classByHand) && same(thinClass.predictions.ids, Array.from(cal.ids)));
  // The searches and permutationTest by RPD: the same choices and scores as crossValidate, larger being better.
  const counts = [1, 2, 3, 4].map((components) => ({ components }));
  const byRpd = { ...split5, scoring: "rpdcv", aggregation: "mean-fold", weights: w };
  const kindsOf = {
    "a shared component path": (p) => P(pw.snv(), pw.pls(p)),
    "a selector, refitted per fold": (p) => P(pw.spaSelector({ numVariables: 8 }), pw.pls(p)),
    "a filter, refitted per fold": (p) => P(pw.osc({ numComponents: 1 }), pw.pls(p)),
    "huberPls": (p) => P(pw.huberPls(p)),
  };
  for (const [name, factory] of Object.entries(kindsOf)) {
    const s = await pw.gridSearch(factory, counts, cal, { ...byRpd, refit: false });
    const want = [];
    for (const p of counts) want.push((await pw.crossValidate(factory(p), cal, byRpd)).score);
    const gap = worst(s.results.map((r) => r.score), want);
    check(`gridSearch by RPD, ${name}: crossValidate's scores, ${sci(gap)} (1e-12), the largest chosen`, gap <= 1e-12 && s.scoring === "rpd" && s.direction === "maximize" && s.bestIndex === want.indexOf(Math.max(...want)) && s.results[s.bestIndex].rank === 1);
  }
  const grid = await pw.gridSearch(kindsOf["a shared component path"], counts, cal, { ...byRpd, refit: false });
  const drawn = await pw.randomSearch(kindsOf["a shared component path"], counts, cal, { ...byRpd, numCandidates: 4, refit: false });
  check("randomSearch by RPD: the same scores and choice", drawn.bestOriginalIndex === grid.bestIndex && drawn.results.every((r, j) => r.score === grid.results[drawn.candidateIndices[j]].score));
  const path = await pw.plsPathSearch([[pw.snv()]], [1, 2, 3, 4], cal, byRpd);
  const tolerant = await pw.plsPathSearch([[pw.snv()]], [1, 2, 3, 4], cal, { ...byRpd, scoreTolerance: path.optimalScore - path.results[0].score });
  check("plsPathSearch by RPD: the same scores and choice; scoreTolerance as wide as the 1-LV gap gives 1 LV", same(path.results.map((r) => r.score), grid.results.map((r) => r.score)) && path.bestIndex === grid.bestIndex && path.direction === "maximize" && tolerant.bestNumComponents === 1 && tolerant.optimalIndex === grid.bestIndex);
  const backward = await pw.gridSearch(kindsOf["a shared component path"], counts, cal, { ...byRpd, direction: "minimize", refit: false });
  check('direction "minimize" given with RPD is followed, as PATworks follows an explicit Direction', backward.bestScore === Math.min(...grid.results.map((r) => r.score)));
  // The SD of shuffled references is one number, so RPD and RMSE count the same shuffles.
  for (const [name, template] of [["pls", P(pw.snv(), pls)], ["huberPls", P(pw.huberPls({ components: 2 }))]]) {
    const test = (scoring) => pw.permutationTest(template, cal, { numPermutations: 19, cv: { ...split5, scoring } });
    const [rmse, rpd] = [await test("rmse"), await test("rpd")];
    check(`permutationTest by RPD, ${name}: maximized, the p-value of the RMSE`, rpd.pValue === rmse.pValue && rpd.direction === "maximize" && rmse.direction === "minimize", `${rpd.pValue} ${rmse.pValue} ${rpd.direction}`);
  }
  // A callback sees a split's rows in the split's own order (runCVFolds), weights with them.
  const backwards = design.splits.map((s) => ({ trainIndices: s.trainIndices, testIndices: s.testIndices.slice().reverse() }));
  const seen = [];
  await pw.crossValidate(P(pls), cal, { splits: backwards, weights: w, scoring: (t, p, v) => (seen.push([Array.from(t), Array.from(v)]), 1) });
  check("splits: a callback gets every split's rows in their own order", backwards.every((s, k) => same(seen[k], [s.testIndices.map((i) => cal.y[i]), s.testIndices.map((i) => w[i])])));
  // An empty list is none in the searches too.
  const two = [{ components: 1 }, { components: 2 }];
  const make = (p) => P(pw.pls(p));
  const empties = {
    gridSearch: (o) => pw.gridSearch(make, two, cal, { ...split5, ...o }).then((r) => r.results),
    randomSearch: (o) => pw.randomSearch(make, two, cal, { ...split5, numCandidates: 2, ...o }).then((r) => r.results),
    nestedValidate: (o) => pw.nestedValidate((train, inner) => pw.gridSearch(make, two, train, inner), cal, { ...split5, ...o }).then((r) => [r.score, r.foldScores]),
    plsPathSearch: (o) => pw.plsPathSearch([[]], [1, 2], cal, { ...split5, ...o }).then((r) => r.results),
  };
  for (const [name, run] of Object.entries(empties)) {
    const want = await run({});
    const got = await run({ weights: new Float64Array(0) }).catch((error) => error);
    check(`${name}: an empty weights list is none`, same(got, want), String(got?.message));
  }
  // "auto" is what each classifier route scores by; a metric undefined at some counts leaves those out.
  const allSame = pw.datasets.withClasses(cal, (row) => (row.position < 3 ? "a" : "b"));
  const undefinedMcc = await thrown(() => pw.crossValidate(P(pw.knn({ neighbors: 9 })), allSame, { ...split5, scoring: "mcc", weights: w }));
  check("an undefined pooled MCC with weights: patworks:modelSelection:InvalidScore, not NaN", idOf(undefinedMcc) === "patworks:modelSelection:InvalidScore", String(undefinedMcc?.message));
  const imputer = await thrown(() => pw.imputedCrossValidate(P(pls), cal, { ...split5, bogus: 1 }));
  const capital = await pw.imputedCrossValidate(P(pls), cal, { ...split5, Imputer: pw.fittedImputer({ strategy: "median" }) });
  check("imputedCrossValidate: unknown names refused, imputer among those it names, Imputer in any case", idOf(imputer) === "INVALID_OPTION" && /^"bogus" is not an option of imputedCrossValidate \(imputer, method, folds, /.test(imputer.message) && capital.imputer.strategy === "median", String(imputer?.message));
}

console.log("gaps in gridSearch, randomSearch and nestedValidate (beer, 1 % of the values missing)");
{
  const { start, step, grid, nested, nestedRpd } = reference.gapped;
  const X = Float64Array.from(cal.X, (v, k) => ((k - start) % step === 0 && k >= start ? NaN : v));
  const gapped = new pw.Dataset({ ...cal, X });
  const candidates = pw.parameterGrid({ components: [1, 2, 3, 4], strategy: ["mean", "median"] });
  const factory = (p) => imputed(p.components, { strategy: p.strategy });
  const counts4 = () => pw.parameterGrid({ components: [1, 2, 3, 4], strategy: ["mean"] });
  const search = await pw.gridSearch(factory, candidates, gapped, split5);
  const want = candidates.map((p) => grid[p.strategy].rmse[p.components - 1]);
  check(`gridSearch: 8 scores, ${sci(worst(search.results.map((r) => r.score), want))} from NumPy (1e-9); best ${JSON.stringify(search.bestParameters)}`, worst(search.results.map((r) => r.score), want) <= 1e-9 && search.bestIndex === want.indexOf(Math.min(...want)));
  const mae = await pw.gridSearch(factory, candidates, gapped, { ...split5, scoring: "mae", sampleWeights: w, refit: false });
  const wantMae = candidates.map((p) => grid[p.strategy].weightedMae[p.components - 1]);
  check(`gridSearch by the weighted MAE, ${sci(worst(mae.results.map((r) => r.score), wantMae))} (1e-9)`, worst(mae.results.map((r) => r.score), wantMae) <= 1e-9);
  for (const [scoring, key, extra] of [["rpd", "rpd", {}], ["rpdsep", "weightedRpdsep", { weights: w }], ["rpdcv", "meanFoldRpd", { aggregation: "mean-fold" }]]) {
    const s = await pw.gridSearch(factory, candidates, gapped, { ...split5, scoring, ...extra, refit: false });
    const wantRpd = candidates.map((p) => grid[p.strategy][key][p.components - 1]);
    const off = worst(s.results.map((r) => r.score), wantRpd);
    check(`gridSearch by ${key}, ${sci(off)} from NumPy (1e-9), the largest chosen`, off <= 1e-9 && s.bestIndex === wantRpd.indexOf(Math.max(...wantRpd)) && s.direction === "maximize");
  }
  let exact = true;
  let score = 0;
  for (const [k, p] of candidates.entries()) {
    const one = await pw.gridSearch(factory, [p], gapped, { ...split5, refit: false });
    const cv = await pw.crossValidate(factory(p), gapped, split5);
    exact &&= same(Array.from(one.bestCV.predictions.values), Array.from(cv.predictions.values));
    score = Math.max(score, rel(search.results[k].score, cv.rmse));
  }
  check(`every candidate: crossValidate's predictions to the bit, its RMSECV to ${sci(score)} (1e-14)`, exact && score <= 1e-14);
  const direct = await factory(search.bestParameters).fit(gapped);
  check("bestEstimator is the best candidate fitted on all rows, gaps and all", same(Array.from((await search.bestEstimator.predict(gapped)).values), Array.from((await direct.predict(gapped)).values)));
  // Other imputer-first chains and candidates that cannot take gaps, in one grid.
  const kinds = {
    "imputer, SNV, pls": () => P(pw.fittedImputerStep(), pw.snv(), pw.pls({ components: 2 })),
    "imputer, pcr": () => P(pw.fittedImputerStep(), pw.pcr({ components: 2 })),
    "imputer, SPA, pls": () => P(pw.fittedImputerStep(), pw.spaSelector({ numVariables: 8 }), pw.pls({ components: 2 })),
    "imputer, OSC, pls": () => P(pw.fittedImputerStep(), pw.osc({ numComponents: 1 }), pw.pls({ components: 2 })),
    "SNV, imputer, pls": () => P(pw.snv(), pw.fittedImputerStep(), pw.pls({ components: 2 })),
    "huberPls": () => P(pw.huberPls({ components: 2 })),
    "knnRegression": () => P(pw.knnRegression()),
    "cls": () => P(pw.cls()),
    "imputer, huberPls": () => P(pw.fittedImputerStep(), pw.huberPls({ components: 2 })),
    "imputer, knnRegression": () => P(pw.fittedImputerStep(), pw.knnRegression()),
    "imputer, cls": () => P(pw.fittedImputerStep(), pw.cls()),
    "imputer in every member, predictionEnsemble": () => pw.predictionEnsemble([imputed(2), imputed(3)]),
    "predictionEnsemble with a member that fills none": () => pw.predictionEnsemble([imputed(2), P(pw.pls({ components: 3 }))]),
  };
  const mixed = await pw.gridSearch((p) => kinds[p.kind](), Object.keys(kinds).map((kind) => ({ kind })), gapped, split5);
  for (const row of mixed.results) {
    const cv = await pw.crossValidate(kinds[row.parameters.kind](), gapped, split5).catch((e) => e);
    if (row.parameters.kind.startsWith("imputer")) check(`${row.parameters.kind}: = crossValidate, ${sci(rel(row.score, cv.rmse))} (1e-14)`, row.status === "passed" && rel(row.score, cv.rmse) <= 1e-14);
    else check(`${row.parameters.kind}: failed (MATLAB:validators:mustBeFinite), as crossValidate refuses it`, row.status === "failed" && row.errorCode === "NON_FINITE" && row.errorId === "MATLAB:validators:mustBeFinite" && cv.code === "NON_FINITE", row.errorMessage);
  }
  const random = await pw.randomSearch(factory, candidates, gapped, { ...split5, numCandidates: 5, seed: 1, allowNonconvergedEM: true });
  check("randomSearch: the drawn candidates' gridSearch scores", random.results.every((r, j) => r.score === search.results[random.candidateIndices[j]].score));

  // A variable with no value left in one training fold fails that candidate, not the search.
  const hole = Float64Array.from(cal.X);
  for (let i = 0; i < cal.rows; i++) if (i % 5 !== 0) hole[i * cal.cols + 7] = NaN;
  const holed = new pw.Dataset({ ...cal, X: hole });
  const fill = await pw.gridSearch((p) => imputed(2, p), [{ allMissing: "error" }, { allMissing: "constant" }], holed, split5);
  check(`a variable missing in a whole training fold: ${fill.results[0].errorCode} alone, allMissing "constant" passes`, same(fill.results.map((r) => r.status), ["failed", "passed"]), fill.results[0].errorMessage);

  // Nested validation: the gaps reach the search and the inner design.
  let seen = 0;
  const outer = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, candidates.slice(0, 4), train, inner, 0), gapped, {
    method: "venetian",
    folds: 4,
    innerSplits: (train) => {
      seen += train.X.some(Number.isNaN) ? 1 : 0;
      return Array.from({ length: train.rows }, (_, i) => i % 3);
    },
  });
  const chosen = outer.outerFolds.map((f) => f.bestParameters.components);
  const off = Math.max(worst(outer.predictions.values, nested.predictions), rel(outer.score, nested.score), worst(outer.foldScores, nested.folds));
  check(`nestedValidate: ${chosen.join(", ")} components chosen, ${sci(off)} from NumPy (1e-9); the gaps reach innerSplits`, same(chosen, nested.components) && off <= 1e-9 && seen === 4);
  const byInner = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, candidates.slice(0, 4), train, inner), gapped, { method: "venetian", folds: 4, inner: { method: "venetian", folds: 3 }, sampleWeights: w });
  check("... the same choices with inner: venetian, and sampleWeights honoured", same(byInner.outerFolds.map((f) => f.bestParameters.components), chosen) && rel(byInner.score, wrmse(cal.y, byInner.predictions.values, w)) <= 1e-12);

  const outerRpd = await pw.nestedValidate((train, inner) => pw.gridSearch(factory, counts4(), train, { ...inner, scoring: "rpd", aggregation: "mean-fold" }), gapped, { method: "venetian", folds: 4, inner: { method: "venetian", folds: 3 } });
  const chosenRpd = outerRpd.outerFolds.map((f) => f.bestParameters.components);
  const offRpd = Math.max(worst(outerRpd.predictions.values, nestedRpd.predictions), rel(outerRpd.score, nestedRpd.score), worst(outerRpd.foldScores, nestedRpd.folds));
  check(`nestedValidate of a search by mean-fold RPD: ${chosenRpd.join(", ")} components, scored by RPD too ("auto"), ${sci(offRpd)} from NumPy (1e-9)`, same(chosenRpd, nestedRpd.components) && offRpd <= 1e-9 && outerRpd.scoring === "rpd");

  // Refused up front, by every search.
  const bad = { infinite: new pw.Dataset({ ...gapped, X: X.map((v, k) => (k === 11 ? Infinity : v)) }), reference: new pw.Dataset({ ...gapped, y: cal.y.map((v, i) => (i === 2 ? NaN : v)) }) };
  const runs = {
    gridSearch: (d, o = {}) => pw.gridSearch(factory, candidates, d, { ...split5, ...o }),
    randomSearch: (d, o = {}) => pw.randomSearch(factory, candidates, d, { ...split5, ...o }),
    nestedValidate: (d, o = {}) => pw.nestedValidate((train, inner) => pw.gridSearch(factory, candidates, train, inner), d, { ...split5, ...o }),
  };
  for (const [name, run] of Object.entries(runs)) {
    const infinite = await thrown(() => run(bad.infinite));
    const y = await thrown(() => run(bad.reference));
    const em = await thrown(() => run(gapped, { allowNonconvergedEM: 1 }));
    const twice = await thrown(() => run(gapped, { weights: w, sampleWeights: w }));
    check(`${name}: infinite spectra and missing references NON_FINITE up front, allowNonconvergedEM: 1 refused`, infinite?.code === "NON_FINITE" && infinite.details.id === "patworks:preprocessing:InvalidMissingData" && y?.code === "NON_FINITE" && em?.code === "INVALID_OPTION" && twice?.code === "INVALID_OPTION", `${idOf(infinite)} ${idOf(y)} ${idOf(em)}`);
  }
  const complete = await pw.gridSearch(factory, candidates, cal, split5);
  const allowed = await pw.gridSearch(factory, candidates, cal, { ...split5, AllowNonconvergedEM: true });
  const nestedEM = await thrown(() => runs.nestedValidate(cal, { allowNonconvergedEM: true }));
  check("allowNonconvergedEM: checked, and changes nothing; not an option of nestedValidate (as in PATworks)", same(complete.results, allowed.results) && nestedEM?.code === "INVALID_OPTION");
  // An extension: PATworks' plsPathSearch takes complete spectra only.
  const path = await pw.plsPathSearch([[pw.fittedImputerStep()], []], [1, 2], gapped, split5);
  const ones = [];
  for (const components of [1, 2]) ones.push((await pw.crossValidate(P(pw.fittedImputerStep(), pw.pls({ components })), gapped, split5)).rmse);
  check("plsPathSearch takes gaps for the recipe that starts with an imputer, scored as crossValidate; the other fails alone", path.results.map((r) => r.status).join() === "passed,passed,failed,failed" && path.results.slice(0, 2).every((r, k) => rel(r.score, ones[k]) <= 1e-14) && path.results[2].errorId === "MATLAB:validators:mustBeFinite", path.results.map((r) => `${r.status} ${r.score}`).join());
}

// outOfFold: the predictions with every count, beside `predictions` (the template's count), and kept when a score is asked for.
{
  const make = (model, components) => P(pw.snv(), pw[model]({ components }));
  for (const model of ["pls", "pcr"]) {
    const cv = await pw.crossValidate(make(model, 4), cal, split5);
    const alone = [];
    for (let a = 1; a <= 4; a++) alone.push((await pw.crossValidate(make(model, a), cal, split5)).predictions.values);
    const scored = await pw.crossValidate(make(model, 4), cal, { ...split5, scoring: "mae", aggregation: "mean-fold", sampleWeights: cal.y.map((v) => (v > 12 ? 2 : 1)) });
    const off = Math.max(...alone.map((values, k) => worst(cv.outOfFold[k], values, abs)));
    check(`${model}: outOfFold holds the predictions of 1-4 components (= one run per count, worst ${sci(off)}), the last are \`predictions\`, and scoring, weights and aggregation leave both alone`,
      cv.outOfFold.length === 4 && off <= 1e-10 && same(cv.outOfFold[3], cv.predictions.values) && same(scored.outOfFold, cv.outOfFold) && same(scored.predictions.values, cv.predictions.values));
  }
}

console.log(`${failures ? `${failures} FAILED` : "all passed"} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failures ? 1 : 0);

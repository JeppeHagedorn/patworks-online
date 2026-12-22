#!/usr/bin/env node
// The page's comparison (Model checks: Compare preprocessing and models) and
// the van der Voet rule for the number of components, as the page computes
// them (web/analysis.js: compareCandidate, leaderboard, vanDerVoetChoice and
// analyze), against
//   - PATworks' Compare and Model windows (tools/extract_compare_fixtures.py
//     -> crates/patworks-core/tests/fixtures/compare_patworks.json): default
//     recipes, rule constants, the definition of every leaderboard column with
//     the tolerance their tests give it, and randomizationTest's own cases; and
//   - an independent NumPy / SciPy / ikpls recomputation
//     (tools/make_compare_reference.py -> compare_reference.json), including
//     GROUPED one-sided tests on random sign patterns (20 pairs of rows) and
//     on all patterns (10 specimens), which check_workflows.mjs does not have.
//
//   node tools/check_compare.mjs
//
// Tolerances. Columns from one set of predictions: PATworks' own (1e-12, RPDCV
// 1e-10). Against the reference: RMSECV, RMSEC, R2CV, bias and RPDCV to 1e-9
// relative (another PLS algorithm; check_modelsel's and PATworks' RelTol for
// RMSEs against NumPy), or 1e-12 absolute where the fit leaves rounding only.
// Component counts and p-values are exact: p counts sign patterns, so it is
// the same number or a different draw.
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as wasm from "../web/pkg/patworks_wasm.js";
import { VAN_DER_VOET, analyze, candidateCurve, compareCandidate, leaderboard, preprocessCalls, studyFromDataset, vanDerVoetChoice } from "../web/analysis.js";
import { extra } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm") });
const fixture = (name) => JSON.parse(readFileSync(root + `crates/patworks-core/tests/fixtures/${name}`, "utf8"));
const upstream = fixture("compare_patworks.json");
const reference = fixture("compare_reference.json");
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));
const cal = beer.role("calibration");

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
const near = (a, b) => Math.abs(a - b) <= Math.max(1e-9 * Math.abs(b), 1e-12);
const worst = (a, b) => Math.max(...a.map((v, k) => rel(v, b[k])));
const steps = (token) => preprocessCalls(token, null).map(({ fn, options }) => (options ? pw[fn](options) : pw[fn]()));
const model = (kind, components) => (kind === "pcr" ? pw.pcr({ components, scale: false, fitIntercept: true }) : pw.pls({ components, scale: false }));
const venetian = { method: "venetian", folds: 5 };
/** The same rows with a group per row. */
const grouped = (data, groups) => new pw.Dataset({ ...data, groups, groupName: "batch" });
const COLUMNS = ["rmsecv", "rmsec", "r2cv", "biasCv", "referenceSD", "rpdcv"];

console.log("PATworks' rule, recipes and randomizationTest cases (exact, or the test's AbsTol)");
{
  const { alpha, tail, numPermutations, seed } = upstream.rule;
  check("alpha 0.05, Tail left, 1999 patterns, seed 2300", same({ alpha, tail, numPermutations, seed }, { ...VAN_DER_VOET }));
  const page = readFileSync(root + "web/app.js", "utf8");
  const offered = JSON.parse(/const CHECK_CANDIDATES = (\[.*?\]);/.exec(page)[1]);
  check("the page's first five chains are Compare's default recipes", same(offered.slice(0, 5), upstream.recipes.tokens), offered.join(" "));
  for (const { y, a, b, cases, source } of upstream.randomization) {
    for (const c of cases) {
      const t = await pw.randomizationTest(y, c.swap ? b : a, c.swap ? a : b, c.options);
      check(`${source.matlab[0].replace("function ", "")} ${JSON.stringify(c.options)}: p = ${c.pValue}`, Math.abs(t.pValue - c.pValue) <= c.absTol && (!c.numUnits || t.numUnits === c.numUnits), `${t.pValue}, ${t.numUnits} units`);
    }
  }
}

/** One candidate against the reference: curves, both choices, every p-value. */
async function compareWith(name, data, cv, want, groups) {
  const got = await compareCandidate(pw, data, steps(want.token), model(want.model, want.count), cv);
  const curves = Math.max(...["rmsecv", "rmsec"].flatMap((key) => want[key].map((v, k) => (near(got[key][k], v) ? 0 : rel(got[key][k], v)))));
  const { auto, vandervoet } = got.choices;
  const values = (g, w) => g.components === w.components && COLUMNS.every((key) => near(g[key], w[key]));
  // Every p-value below the lowest RMSECV (the rule stops at the first it accepts).
  const raw = (await candidateCurve(pw, data, steps(want.token), model(want.model, want.count), cv)).cv;
  const p = [];
  for (let k = 1; k < raw.bestComponents; k++) {
    p.push((await pw.randomizationTest(data.y, raw.outOfFold[k - 1], raw.outOfFold[raw.bestComponents - 1], { tail: "left", ...(groups ? { groups } : {}) })).pValue);
  }
  const t = vandervoet.test;
  check(
    `${name} ${want.token}, ${want.model.toUpperCase()}: curves and columns; lowest ${auto.components}, van der Voet ${vandervoet.components}; ${p.length} p-values equal${groups ? ` (${t.units} groups)` : ""}`,
    curves === 0 && values(auto, want.auto) && values(vandervoet, want.vandervoet) && same(p, want.pValues) && same(t.pValues, want.pValues.slice(0, t.pValues.length)) && t.grouped === Boolean(groups) && (!want.numUnits || t.units === want.numUnits),
    JSON.stringify({ curves, auto, want: want.auto, vandervoet, wanted: want.vandervoet, p, pWant: want.pValues }),
  );
  return got;
}

console.log("\nBeer, PATworks' default recipes x PLS and PCR, 1-10 components, against the reference (values 1e-9, counts and p exact)");
const compared = [];
for (const want of reference.beer) compared.push(await compareWith("beer", cal, venetian, want, null));

console.log("\nGrouped tests, one-sided");
for (const want of reference.beerPairs.candidates) await compareWith("20 pairs (random patterns)", grouped(cal, reference.beerPairs.groups), venetian, want, reference.beerPairs.groups);
for (const want of reference.beerFourGroups.candidates) await compareWith("4 groups (p cannot reach 0.05)", grouped(cal, reference.beerFourGroups.groups), venetian, want, reference.beerFourGroups.groups);
const { X, axis, y } = upstream.exampleData;
const { ids, foldIds } = upstream.replicates;
const example = new pw.Dataset({ X: Float64Array.from(X.flat()), y: Float64Array.from(y), axis: Float64Array.from(axis), ids: y.map((_, i) => `s${i + 1}`), roles: y.map(() => "calibration"), groups: ids, groupName: "specimen" });
for (const want of reference.replicates.candidates) await compareWith("AppModelTest's replicate scans (all patterns)", example, { foldIds }, want, ids);

console.log("\nThe leaderboard: AppCompareTest's statements, with its tolerances");
{
  const tol = upstream.columns.tolerances;
  for (const rule of ["auto", "vandervoet"]) {
    const board = leaderboard(compared, rule);
    check(`${rule}: ranks 1-10 in order of RMSECV`, same(board.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) && board.every((r, k) => k === 0 || board[k - 1].choice.rmsecv <= r.choice.rmsecv));
  }
  const sd = Math.sqrt(cal.y.reduce((s, v) => s + (v - cal.y.reduce((a, b) => a + b, 0) / 40) ** 2, 0) / 39);
  const worstOf = { rmsecv: 0, biasCv: 0, r2cv: 0, sd: 0, rpd: 0 };
  const mean = cal.y.reduce((a, b) => a + b, 0) / 40;
  for (const [k, want] of reference.beer.entries()) {
    for (const rule of ["auto", "vandervoet"]) {
      const c = compared[k].choices[rule];
      // The row is the public API's cross-validation of that one model.
      const one = await pw.crossValidate(pw.pipeline(...steps(want.token), model(want.model, c.components)), cal, venetian);
      const p = one.predictions.values;
      const sum = (f) => p.reduce((s, v, i) => s + f(v, cal.y[i]), 0);
      worstOf.rmsecv = Math.max(worstOf.rmsecv, rel(c.rmsecv, one.rmse));
      worstOf.biasCv = Math.max(worstOf.biasCv, Math.abs(c.biasCv - sum((v, t) => v - t) / 40));
      worstOf.r2cv = Math.max(worstOf.r2cv, Math.abs(c.r2cv - (1 - sum((v, t) => (t - v) ** 2) / sum((_, t) => (t - mean) ** 2))));
      worstOf.sd = Math.max(worstOf.sd, rel(c.referenceSD, sd));
      worstOf.rpd = Math.max(worstOf.rpd, rel(c.rpdcv, sd / c.rmsecv));
    }
  }
  check(`RMSECV = crossValidate of that count (RelTol ${tol.rmsecvRel}; worst ${worstOf.rmsecv.toExponential(1)})`, worstOf.rmsecv <= tol.rmsecvRel);
  check(`BiasCV = mean(p - y) (AbsTol ${tol.biasCvAbs}; worst ${worstOf.biasCv.toExponential(1)})`, worstOf.biasCv <= tol.biasCvAbs);
  check(`R2CV = 1 - SSE/SST (AbsTol ${tol.r2cvAbs}; worst ${worstOf.r2cv.toExponential(1)})`, worstOf.r2cv <= tol.r2cvAbs);
  check(`ReferenceSD = std(y) (RelTol ${tol.referenceSDRel}; worst ${worstOf.sd.toExponential(1)})`, worstOf.sd <= tol.referenceSDRel);
  check(`RPDCV = std(y)/RMSECV (RelTol ${tol.rpdcvRel}; worst ${worstOf.rpd.toExponential(1)})`, worstOf.rpd <= tol.rpdcvRel);
  const mixed = leaderboard([null, { status: "failed", message: "no" }, compared[0], null, compared[3]], "auto");
  check("failed and not-run candidates come last, without a rank", same(mixed.map((r) => [r.rank, r.index, r.status]), [[1, 4, "done"], [2, 2, "done"], [null, 1, "failed"], [null, 0, "not run"], [null, 3, "not run"]]), JSON.stringify(mixed.map((r) => [r.rank, r.index, r.status])));
}

console.log("\nThe page's own fit (analyze) chooses what the comparison lists, so Use candidate gives the listed row");
{
  const page = (data, token, kind, numComponents) =>
    analyze(wasm, studyFromDataset(data), { first: 0, last: data.cols, preprocess: token, model: kind, cv: { ...venetian, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents, pcaComponents: 2 }, extra);
  let bad = [];
  for (const [k, want] of reference.beer.entries()) {
    for (const rule of ["auto", "vandervoet"]) {
      const r = page(beer, want.token, want.model, rule);
      const c = compared[k].choices[rule];
      const s = r.pls.stats.crossValidation;
      const ok = r.pls.numComponents === c.components && rel(r.cv.rmsecv[c.components - 1], c.rmsecv) < 1e-12 && rel(s.rpd, c.rpdcv) < 1e-12 && Math.abs(s.bias - c.biasCv) < 1e-12 && Math.abs(s.r2 - c.r2cv) < 1e-12 && rel(r.pls.stats.calibration.rmse, c.rmsec) < 1e-9;
      if (!ok) bad.push([want.token, want.model, rule, r.pls.numComponents, c.components]);
    }
  }
  check("10 candidates x 2 rules: same count, RMSECV, RMSEC, R2CV, bias and RPDCV (1e-12; RMSEC 1e-9)", !bad.length, JSON.stringify(bad));
  const pairs = grouped(beer, beer.roles.map((role, i) => (role === "calibration" ? reference.beerPairs.groups[i] : `t${i}`)));
  const byPair = page(pairs, "none", "pls", "vandervoet");
  const want = reference.beerPairs.candidates[0];
  check("with groups the page's rule flips whole groups (20 pairs)", byPair.pls.numComponents === want.vandervoet.components && byPair.cv.vanDerVoet.grouped && byPair.cv.vanDerVoet.units === 20 && same(byPair.cv.vanDerVoet.pValues, want.pValues.slice(0, 1)), JSON.stringify(byPair.cv.vanDerVoet));
  const t = page(beer, "snv", "pls", 4).pls.stats.test;
  const test = beer.role("test");
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4, scale: false })).fit(cal);
  const e = await pw.evaluate(test, await fitted.predict(test));
  fitted.dispose();
  check("the tiles' RMSEP, SEP and RPDP are pw.evaluate's (1e-12), RMSEP 0.7921665930", rel(t.rmse, e.rmse) < 1e-12 && rel(t.sep, e.sep) < 1e-12 && rel(t.rpd, e.rpd) < 1e-12 && t.rmse.toFixed(10) === "0.7921665930", JSON.stringify([t, e.rmse, e.sep, e.rpd]));
}

console.log("\nEdges");
{
  // The example spectra have four sources of variance: PCR in a fold cannot have more components.
  const pcr = await compareCandidate(pw, new pw.Dataset({ ...example, groups: null }), [], model("pcr", 8), venetian);
  check("PCR is compared up to the rank of its training folds", pcr.maxComponents === 4 && pcr.rmsecv.length === 4, String(pcr.maxComponents));
  const one = await compareCandidate(pw, grouped(cal, cal.ids.map(() => "one")), [pw.snv()], model("pls", 10), venetian);
  check("one group: no test, the lowest RMSECV is kept and the rule says so", one.choices.vandervoet.components === one.choices.auto.components && one.choices.vandervoet.test.rule === "lowest");
  check("ties: the lowest RMSECV is the first of equals; p at alpha is accepted", same(vanDerVoetChoice([3, 1, 1], 9, () => 0.05).index, 0) && vanDerVoetChoice([3, 1, 1], 9, () => 0.0499).index === 1);
  const infinite = await pw.regressionStatistics([1, 2, 4], [1, 2, 4]);
  check("a zero error gives RPD infinity", infinite.summary[0].rpd === Infinity);
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll compare checks passed.");
process.exit(failures ? 1 : 0);

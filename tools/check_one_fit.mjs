#!/usr/bin/env node
// The page and a script fit with the same code (web/fit-core.js), and moving
// it there changed no number and no message of the page:
//
// 1. analyze() of web/analysis.js against the analyze() before fit-core.js,
//    which calls the engine itself (page_fit_reference.mjs): every field of the
//    result bit for bit, and every refusal word for word, over random studies
//    and settings (all models, preprocessing, designs, whole batches and
//    units, excluded rows and ranges, splits, classes, gaps, flat spectra).
// 2. The same numbers from the public API: crossValidate, fit, predictPath,
//    evaluate, confusionMatrix, diagnostics and vip() of web/patworks.js, bit for bit; the
//    confusion matrix cell by cell.
// 3. Where the page decides otherwise than a script would (it lowers a count,
//    leaves out a spectrum, refuses one class): both, as they were.
//
// Each comparison is first shown to find one last digit that is changed.
//
//   node tools/check_one_fit.mjs [cases] [seed]
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import * as A from "../web/analysis.js";
import { batchCodes, wholeBatchFolds } from "../web/batches.js";
import { planOf } from "../web/contract.js";
import { analyze as before } from "./page_fit_reference.mjs";
import { extra, start } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();
const beer = pw.datasets.fromJSON(JSON.parse(readFileSync(root + "web/data/beer.json", "utf8")));

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);

let values = 0;
/** Where a and b first differ, or null: the same bits (-0 is not 0), the same kinds of lists, the same fields in the same order. */
function apart(a, b, path = "result") {
  if (Object.is(a, b)) {
    values++;
    return null;
  }
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return `${path}: ${a} against ${b}`;
  if (a.constructor !== b.constructor) return `${path}: ${a.constructor.name} against ${b.constructor.name}`;
  if (ArrayBuffer.isView(a)) {
    const k = a.length === b.length ? a.findIndex((v, i) => !Object.is(v, b[i])) : -2;
    if (k !== -1) return k < 0 ? `${path}: ${a.length} values against ${b.length}` : `${path}[${k}]: ${a[k]} against ${b[k]}`;
    values += a.length;
    return null;
  }
  const keys = Object.keys(a);
  if (keys.join() !== Object.keys(b).join()) return `${path}: fields ${keys} against ${Object.keys(b)}`;
  for (const key of keys) {
    const found = key === "timings" ? null : apart(a[key], b[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}
/** The next double after x: one last digit. */
const nextDigit = (x) => {
  const bits = new BigInt64Array(Float64Array.of(x).buffer);
  bits[0] += 1n;
  return new Float64Array(bits.buffer)[0];
};
/** What a route does: { result } or { error }. */
const outcome = (run) => {
  try {
    return { result: run() };
  } catch (error) {
    return { error: `${error.constructor.name}: ${error.message}` };
  }
};

// ------------------------------------------------------------ 1. against the fit before

section("The page's fit against the one before fit-core.js");
let seed = Number(process.argv[3] ?? 1);
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const whole = (a, b) => a + Math.floor(random() * (b - a + 1));
const pick = (list) => list[whole(0, list.length - 1)];
const odd = ([a, b]) => (whole(a, b) | 1);
/** A study made of `rank` spectra: fewer or more variables than rows, on a falling axis. */
function made(n, p, rank, nTest) {
  const pure = Array.from({ length: rank }, () => Array.from({ length: p }, random));
  const rows = n + nTest;
  const parts = Array.from({ length: rows }, () => pure.map(random));
  return new pw.Dataset({
    name: `${n} rows, ${p} variables, rank ${rank}`, axis: Float64Array.from({ length: p }, (_, j) => 4000 - 7.3 * j), axisName: "wavenumber", axisUnit: "cm-1", responseName: "y", responseUnit: "",
    X: Float64Array.from({ length: rows * p }, (_, i) => 1 + parts[Math.floor(i / p)].reduce((sum, v, k) => sum + v * pure[k][i % p], 0)), y: Float64Array.from(parts, (t) => 3 * t[0] + (t[1] ?? 0) + 0.05 * random()),
    ids: parts.map((_, i) => `s${i}`), roles: parts.map((_, i) => (i < n ? "calibration" : "test")), sourceRows: parts.map((_, i) => i),
  });
}
const studies = [beer, beer, made(60, 12, 12, 15), made(24, 200, 4, 9), made(200, 30, 30, 40), made(14, 80, 3, 5), made(7, 9, 5, 2)];
const C = A.PREPROCESS_CHOICES;
/** A random preprocessing token, each slot with some probability, positions inside `axis`. */
function randomToken(axis) {
  const at = () => Number((Math.min(...axis) + random() * (Math.max(...axis) - Math.min(...axis))).toFixed(4));
  const band = () => [at(), at()].sort((a, b) => a - b).join(",");
  const slots = [
    [0.15, [() => `hampel(${odd([3, 20])},${pick(C.hampelThresholds)})`, () => `median(${odd([3, 20])})`]],
    [0.3, [() => `detrend(${pick(C.detrendOrders)})`, () => `asls(1e${pick(C.lambdaExponents)},${pick(C.aslsP)})`, () => `arpls(1e${pick(C.lambdaExponents)})`, () => `airpls(1e${pick(C.lambdaExponents)})`, () => "rubberband", () => "linear"]],
    [0.6, [() => "snv", () => "msc", () => "snv", () => "msc", () => `emsc(${pick(C.emscOrders)})`, () => `rnv(${pick(C.rnvPercentiles)})`, () => `band(${band()})`, () => `peak(${at()})`, () => `vector(${pick(C.vectorNorms)})`, () => `range(${pick(["minmax", "max"])})`]],
    [0.4, [() => `sg(${odd([5, 50])},${pick(C.sgOrders)},${whole(0, 2)})`, () => `nw(${odd([3, 30])},${odd([3, 30])},${whole(1, 2)})`, () => `whittaker(1e${pick(C.whittakerExponents)})`, () => `whittaker(${pick(["gcv", "cv"])}${pick(["", ",cal"])})`, () => `mean(${odd([3, 50])})`]],
    [0.3, [() => "autoscale", () => "pareto"]],
  ];
  return slots.flatMap(([share, choices]) => (random() < share ? [pick(choices)()] : [])).join(">") || "none";
}
/** One random study with random settings, and in `seen` what is special about them. */
function randomCase() {
  let data = pick(studies);
  const seen = [];
  const sometimes = (share, name, run) => random() < share && (run(), seen.push(name));
  const { rows, cols } = data;
  const [X, y] = [Float64Array.from(data.X), Float64Array.from(data.y)];
  let { roles } = data;
  const [spot, length] = [whole(0, rows - 1) * cols, whole(1, 5)];
  sometimes(0.08, "a flat spectrum", () => X.fill(1, spot, spot + cols));
  sometimes(0.08, "a gap in a spectrum", () => X.fill(NaN, spot + cols - 6, spot + cols - 6 + length));
  sometimes(0.05, "a missing reference", () => (y[whole(0, rows - 1)] = NaN));
  sometimes(0.03, "a constant response", () => y.fill(3));
  sometimes(0.25, "another split", () => (roles = roles.map(() => (random() < 0.7 ? "calibration" : "test"))));
  sometimes(0.08, "no test rows", () => (roles = roles.map(() => "calibration")));
  const count = pick([null, null, 1, 2, 3, 6, 9]);
  const groups = count && Array.from({ length: rows }, (_, i) => `b${random() < 0.3 ? i % count : Math.floor((i / rows) * count)}`);
  const names = pick([["2", "10", "b", "A"], ["ja", "nej"], ["low", 'a,"b', "æ"], [3, 11, -2]]);
  const classes = random() < 0.4 ? Array.from(y, (v) => names[(Number.isFinite(v) ? Math.floor(Math.abs(v) * 3) + (random() < 0.2) : 0) % names.length]) : null;
  data = new pw.Dataset({ ...data, X, y, roles, groups, groupName: groups ? "batch" : null, classes, className: classes ? "kind" : null });
  const study = A.studyFromDataset(data);
  const n = study.cal.X.rows;
  const [first, last] = random() < 0.4 ? (() => { const from = whole(0, cols - 4); return [from, whole(from + 3, cols)]; })() : [0, cols];
  const axis = study.axis.slice(first, last);
  const out = random() < 0.35 ? Array.from({ length: whole(1, 3) }, () => { const a = whole(0, axis.length - 1); return [axis[a], axis[Math.min(axis.length - 1, a + whole(0, axis.length >> 2))]]; }) : null;
  const excluded = random() < 0.4 ? [...new Set(Array.from({ length: whole(1, 5) }, () => whole(0, n - 1)))].sort((a, b) => a - b) : [];
  const model = pick(["pls", "pcr", "plsda", undefined]);
  const method = pick(["venetian", "venetian", "contiguous", "kfold", "loo"]);
  let cv = { method, folds: whole(2, 6), blockSize: random() < 0.9 ? 1 : 2, seed: whole(0, 9999) };
  let batches = {};
  if (groups) {
    const { codes } = batchCodes([...study.cal.groups, ...study.test.groups]);
    if (random() < 0.8) batches = { batches: { cal: codes.slice(0, n), test: codes.slice(n) }, unit: pick(["batch", "row", "mean"]) };
    const of = study.cal.groups.filter((_, i) => !excluded.includes(i));
    const many = new Set(of).size;
    const folds = whole(2, Math.max(2, many));
    if (many > 1 && random() < 0.7) cv = { foldIds: method === "kfold" ? Array.from(batchCodes(of).codes, (code) => code % folds) : wholeBatchFolds(start, of, method, folds) };
  }
  const known = Array.from(y).filter(Number.isFinite).sort((a, b) => a - b);
  const cuts = () => `cut:${[...new Set(Array.from({ length: whole(1, 4) }, () => Number(known[Math.floor((0.1 + 0.8 * random()) * (known.length - 1))].toFixed(3))))].sort((a, b) => a - b).join(",")}`;
  const token = random() < 0.05 ? pick(["cut:1", "column", "x"]) : classes && random() < 0.5 ? "column" : cuts();
  const rule = pick(["auto", "auto", "vandervoet", whole(1, 12)]);
  const settings = {
    model, first, last, preprocess: randomToken(axis), ranges: A.keptRanges(axis, out), excluded, cv, ...batches, maxComponents: pick([10, 10, 5, 3, 1, 20]),
    numComponents: rule === "vandervoet" && (model === "plsda" || (batches.unit === "mean" && random() < 0.8)) ? "auto" : rule, pcaComponents: pick([6, 6, 2, 10]), axisUnit: data.axisUnit, classes: model === "plsda" ? token : null,
  };
  return { study, settings, seen };
}
{
  const cases = Number(process.argv[2] ?? 900);
  const met = {};
  const wrong = [];
  const messages = new Set();
  let found = 0;
  let spoiled = 0;
  const note = (name) => (met[name] = (met[name] ?? 0) + 1);
  for (let i = 0; i < cases; i++) {
    const { study, settings, seen } = randomCase();
    const [now, then] = [A.analyze, before].map((run) => outcome(() => run(start, structuredClone(study), structuredClone(settings), extra)));
    const difference = apart(now, then);
    if (difference) wrong.push(`case ${i}: ${difference}; ${JSON.stringify({ ...settings, batches: undefined })}`);
    if (!then.result) {
      note("refused");
      messages.add(then.error.replace(/[\d.]+/g, "#"));
      continue;
    }
    const { result } = then;
    for (const name of [
      ...seen, `model ${settings.model ?? "by default"}`, settings.cv.foldIds ? "whole batches" : settings.cv.method, ...(settings.batches ? [`unit ${settings.unit}`] : []), ...(settings.ranges ? ["excluded ranges"] : []), ...(result.nIncluded < result.n ? ["excluded rows"] : []),
      ...(result.excludedNotes.length ? ["an excluded row without prediction"] : []), ...(result.pls.rankLimit ? ["a rank below the count"] : []), ...(settings.numComponents === "vandervoet" ? ["van der Voet"] : []), ...(settings.classes === "column" ? ["a class column"] : []),
    ]) note(name);
    // One last digit of one number, anywhere the page shows: found?
    if (i % 5 === 0 && !difference) {
      const { pls, cv, pca } = now.result;
      const list = pick([pca.scores, pls.fitted?.[0] ?? pca.mean, pls.coef ?? pca.components, cv.rmsecv ?? cv.accuracy, pls.explainedX]);
      const k = whole(0, list.length - 1);
      list[k] = Number.isNaN(list[k]) ? 0 : nextDigit(list[k]);
      spoiled++;
      if (apart(now, then)) found++;
    }
  }
  check(`one last digit changed in a result is found, ${found} of ${spoiled} times`, spoiled > cases / 10 && found === spoiled);
  check(`${cases} random studies and settings: ${values.toLocaleString("en")} values the same bits, ${met.refused} refusals the same words (${messages.size} different ones)`, !wrong.length, wrong.slice(0, 5).join("\n         "));
  const wanted = [
    "model pls", "model pcr", "model plsda", "model by default", "venetian", "contiguous", "kfold", "loo", "whole batches", "unit batch", "unit row", "unit mean", "excluded ranges", "excluded rows", "an excluded row without prediction", "a rank below the count",
    "van der Voet", "a class column", "a flat spectrum", "a gap in a spectrum", "a missing reference", "a constant response", "another split", "no test rows",
  ];
  check(`among those fitted: ${wanted.map((name) => `${name} ${met[name] ?? 0}`).join(", ")}`, wanted.every((name) => met[name] > 0));
}

// ------------------------------------------------------------ 2. against the public API

section("The page's fit against web/patworks.js");
const stepsOf = (token, ranges) => A.preprocessCalls(token, ranges).map(({ fn, options }) => pw[fn](...(options ? [options] : [])));
const MODEL = { pls: pw.pls, pcr: pw.pcr, plsda: pw.plsda };
const venetian = { method: "venetian", folds: 5, blockSize: 1, seed: 0 };
/** The page's settings for `data`, and the same for a script: { page, cal, test, out, template(count), split }. */
function bothWays(data, { model = "pls", token = "snv", window = null, ranges = null, excluded = [], cv = venetian, classes = null, components = 10, numComponents = "auto" } = {}) {
  const study = A.studyFromDataset(data);
  const [first, last] = window ? [A.nearestIndex(study.axis, window[0]), A.nearestIndex(study.axis, window[1]) + 1] : [0, data.cols];
  const kept = A.keptRanges(study.axis.slice(first, last), ranges);
  const settings = { first, last, preprocess: token, model, classes, ranges: kept, excluded, cv, maxComponents: components, numComponents, pcaComponents: 6 };
  let rows = window ? data.window(...window) : data;
  const definition = classes && A.parseClasses(classes);
  if (definition) rows = new pw.Dataset({ ...rows, className: "class", classes: A.classLabelsOf(definition, rows.y, rows.classes) });
  const all = rows.role("calibration");
  return {
    page: () => A.analyze(start, study, settings, extra),
    cal: all.take([...all.ids.keys()].filter((i) => !excluded.includes(i))),
    out: excluded.length ? all.take(excluded) : null,
    test: rows.roles.includes("test") ? rows.role("test") : null,
    template: (count = components) => pw.pipeline(...stepsOf(token, kept), MODEL[model]({ components: count })),
    split: cv.foldIds ? { foldIds: cv.foldIds } : cv.method === "loo" ? { method: "loo" } : cv.method === "kfold" ? { method: "kfold", folds: cv.folds, seed: cv.seed } : { method: cv.method, folds: cv.folds, blockSize: cv.blockSize },
  };
}
/** The first difference between the page's result and the public functions' of one case, or null. */
async function againstApi(data, options, spoil = null) {
  const ways = bothWays(data, options);
  const page = ways.page();
  spoil?.(page);
  const { cal, test, out, split } = ways;
  const lv = page.pls.numComponents;
  const plsda = page.pls.model === "plsda";
  const included = (list) => list.filter((_, i) => !page.excluded[i]);
  const excluded = (list) => (options.excluded ?? []).map((i) => list[i]);
  const found = [];
  const same = (what, mine, theirs) => {
    const difference = apart(Array.isArray(mine) ? mine : Array.from(mine), Array.isArray(theirs) ? theirs : Array.from(theirs), what);
    if (difference) found.push(difference);
  };
  const cv = await pw.crossValidate(ways.template(page.pls.maxComponents), cal, split);
  same("folds", included(Array.from(page.cv.foldIds)), cv.foldIds);
  same("best count", [page.cv.best, page.cv.numFolds], [cv.bestComponents, cv.numFolds]);
  const fitted = await ways.template(page.pls.maxComponents).fit(cal);
  const chosen = await ways.template(lv).fit(cal);
  same("explainedX", page.pls.explainedX, fitted.explainedX ?? fitted.explainedVarianceRatio);
  same("axis", page.axis, chosen.outputAxis);
  same("kept", page.kept ?? page.axis.map((_, j) => j), chosen.keptColumns);
  const prepared = stepsOf(options.token ?? "snv", null).length || page.kept ? (await pw.preprocess(cal, chosen.steps.slice(0, -1))).X : cal.X;
  same("spectra", included(Array.from({ length: page.n }, (_, i) => page.X.slice(i * page.p, (i + 1) * page.p))).flatMap((row) => Array.from(row)), prepared);
  if (plsda) {
    const { classes } = page;
    same("curves", [page.cv.accuracy, page.cv.balancedAccuracy, page.cv.mcc, page.cv.scores], [cv.curve.accuracy, cv.curve.balancedAccuracy, cv.curve.mcc, cv.scores]);
    same("held-out classes", classes.calibration.map(included), cv.outOfFold);
    same("classes", classes.model, fitted.classes);
    same("centroids", classes.centroids, fitted.centroids);
    if (test) {
      const path = await fitted.predictPath(test);
      same("test classes", classes.test, path.labels);
      const given = await chosen.predict(test);
      const score = await pw.evaluate(test, given);
      same("test scores", [classes.testCurve.accuracy[lv - 1], classes.testCurve.balancedAccuracy[lv - 1], classes.testCurve.mcc[lv - 1]], [score.accuracy, score.balancedAccuracy, score.mcc]);
      const { counts, classes: order } = pw.confusionMatrix(test.classes, given.labels);
      const shown = classes.testScore;
      for (const [r, truth] of shown.classes.entries()) for (const [c, called] of shown.classes.entries()) same(`confusion ${truth} as ${called}`, [shown.confusion[r][c]], [counts[order.indexOf(truth)][order.indexOf(called)]]);
      same("confusion classes", shown.classes.slice().sort(), order.slice().sort());
    }
    if (out) same("excluded classes", classes.calibration.map(excluded), (await fitted.predictPath(out, { onError: "row" })).labels);
  } else {
    same("RMSECV, RMSEC", [page.cv.rmsecv, page.cv.rmsec], [cv.rmsecv, cv.rmsec]);
    same("held-out predictions", page.cv.outOfFold.map((held) => included(Array.from(held))), cv.outOfFold.map((held) => Array.from(held)));
    same("coefficients", [...page.pls.coef, page.pls.intercept], [...chosen.coef, chosen.intercept]);
    if (page.pls.model === "pls") same("explainedY, VIP", [page.pls.explainedY, page.pls.vip], [fitted.explainedY, (await chosen.vip()).scores]);
    const own = await chosen.diagnostics();
    const o = page.outliers;
    const { t2, t2Calibration, q, qChiSquare, qPercentile, dmodx } = own.limits;
    same("limits", o.limits, { t2, t2Calibration, q, qChiSquare, qPercentile, dmodx });
    same("T², Q, DModX", [o.t2, o.q, o.dmodx].map((list) => included(Array.from(list))), ["t2", "q", "dmodx"].map((name) => own.rows.map((row) => row[name])));
    if (test) {
      const path = await fitted.predictPath(test);
      same("test predictions", page.pls.predicted.map((p) => Array.from(p)), path.values.map((p) => Array.from(p)));
      const score = await pw.evaluate(test, await chosen.predict(test));
      same("RMSEP, R², bias", [page.pls.rmsep[lv - 1], page.pls.r2Test[lv - 1], page.pls.biasTest[lv - 1]], [score.rmse, score.r2, score.bias]);
      const rows = (await chosen.diagnostics(test)).rows;
      same("T², Q, DModX of the test rows", [o.t2Test, o.qTest, o.dmodxTest].map((list) => Array.from(list)), ["t2", "q", "dmodx"].map((name) => rows.map((row) => row[name])));
    }
    if (out) same("excluded predictions", page.pls.excludedPredicted.map((p) => excluded(Array.from(p))), (await fitted.predictPath(out, { onError: "row" })).values.map((p) => Array.from(p)));
  }
  fitted.dispose();
  chosen.dispose();
  return found[0] ?? null;
}
{
  const names = ["2", "10", "b", "A"];
  const kinds = new pw.Dataset({ ...beer, className: "kind", classes: Array.from(beer.y, (v) => names[(v > 9.9) + (v > 11.2) + (v > 12)]) });
  const tokens = ["none", "snv", "msc", "snv>sg(15,2,1)", "asls(1e5,0.01)>snv>sg(15,2,1)>autoscale", "hampel(7,3)>linear>range(minmax)>whittaker(gcv,cal)>pareto", "emsc(2)>nw(5,3,1)>autoscale", "detrend(1)>rnv(25)>mean(5)"];
  const cuts = [[[1330, 1400]], [[400, 700], [1330, 1400], [1900, 1950]], [[402, 402], [406, 1500], [1504, 2000]]];
  const designs = [{ method: "contiguous", folds: 4, blockSize: 1, seed: 0 }, { method: "kfold", folds: 5, blockSize: 1, seed: 7201 }, { method: "loo", folds: 5, blockSize: 1, seed: 0 }];
  const cases = [];
  for (const model of ["pls", "pcr", "plsda"]) {
    const classes = model === "plsda" ? "cut:11.5" : null;
    tokens.forEach((token, k) => cases.push([beer, { model, token, classes, ranges: k % 2 ? cuts[(k >> 1) % 3] : null, excluded: k % 3 === 1 ? [3, 17] : [] }]));
    for (const cv of designs) cases.push([beer, { model, token: "msc>autoscale", classes, cv, window: [1100, 1800], excluded: [3], ranges: cuts[0] }]);
    // Whole batches: folds given row by row.
    cases.push([beer, { model, classes, cv: { foldIds: wholeBatchFolds(start, Array.from({ length: 40 }, (_, i) => `b${Math.floor(i / 6)}`), "contiguous", 4) } }]);
    for (const data of studies.slice(2, 6)) cases.push([data, { model, token: "none", classes: classes && `cut:${Array.from(data.y).sort((a, b) => a - b)[data.rows >> 1]}`, components: 3 }]);
  }
  for (const classes of ["column", "cut:11,11.5,12", "cut:9.9,11.5"]) for (const excluded of [[], [0, 5, 39]]) cases.push([kinds, { model: "plsda", classes, token: excluded.length ? "msc>autoscale" : "snv", excluded }]);
  const from = values;
  const wrong = [];
  for (const [data, options] of cases) {
    const difference = await againstApi(data, options);
    if (difference) wrong.push(`${JSON.stringify(options).slice(0, 160)}: ${difference}`);
  }
  check(`${cases.length} cases of PLS, PCR and PLS-DA: ${(values - from).toLocaleString("en")} values the same bits as from crossValidate, fit, predictPath, evaluate, confusionMatrix, diagnostics and vip()`, !wrong.length, wrong.slice(0, 5).join("\n         "));
  const spoils = {
    "a coefficient": (page) => (page.pls.coef[7] = nextDigit(page.pls.coef[7])),
    "a held-out prediction": (page) => (page.cv.outOfFold[2][5] = nextDigit(page.cv.outOfFold[2][5])),
    "T² of a test row": (page) => (page.outliers.t2Test[0] = nextDigit(page.outliers.t2Test[0])),
  };
  for (const [what, spoil] of Object.entries(spoils)) check(`one last digit changed in ${what} is found`, Boolean(await againstApi(beer, {}, spoil)));
  check("a row counted in the wrong cell of the confusion matrix is found", Boolean(await againstApi(beer, { model: "plsda", classes: "cut:11,12" }, ({ classes: { testScore } }) => ([testScore.confusion[0][0], testScore.confusion[0][1]] = [testScore.confusion[0][0] - 1, testScore.confusion[0][1] + 1]))));
  // The steps the page runs once, before the folds, are those the contract lets run once.
  const unlike = [...tokens, ...Array.from({ length: 300 }, () => randomToken(beer.axis))].filter((token) => {
    const steps = A.preprocessSteps(token);
    const flags = steps.length ? Array.from(start.rowwiseSteps(JSON.stringify(steps))) : [];
    const lead = flags.includes(0) ? flags.indexOf(0) : flags.length;
    return planOf({ steps: [...stepsOf(token, null), pw.pls({ components: 2 })] }, "crossValidate").prefix !== lead;
  });
  check("the leading steps the page runs once are the contract's prefix, for 308 chains", !unlike.length, unlike.slice(0, 3).join("; "));
}

// ------------------------------------------------------------ 3. where the page decides otherwise

section("Where the page has rules of its own: the page, then a script");
const edit = (change, more = {}) => {
  const [X, y] = [Float64Array.from(beer.X), Float64Array.from(beer.y)];
  change(X, y);
  return new pw.Dataset({ ...beer, X, y, ...more });
};
const row = (id) => beer.ids.indexOf(id);
const flat = (id) => (X) => X.fill(1, row(id) * beer.cols, (row(id) + 1) * beer.cols);
const some = (pattern) => beer.take([...beer.ids.keys()].filter((i) => pattern.test(beer.ids[i])));
/** `page`: a refusal's words, or a test of the result; `script`: what the calls of a script do. */
async function decides(what, data, options, page, script) {
  const ways = bothWays(data, options);
  const mine = outcome(ways.page);
  const asked = typeof page === "string" ? mine.error === `Error: ${page}` : Boolean(mine.result) && page(mine.result);
  check(`${what}: the page ${typeof page === "string" ? "refuses" : "fits"}`, asked, mine.error ?? "another result");
  for (const [call, wanted] of Object.entries(script)) {
    const run = { crossValidate: () => pw.crossValidate(ways.template(), ways.cal, ways.split), fit: () => ways.template().fit(ways.cal), predict: async () => (await ways.template().fit(ways.cal)).predict(ways.test), excluded: async () => (await ways.template().fit(ways.cal)).predict(ways.out), test: async () => data.role("test") }[call];
    const got = await run().then((result) => ({ result }), (error) => ({ error: `${error.code}: ${error.message}` }));
    const ok = typeof wanted === "string" ? got.error?.startsWith(wanted) : Boolean(got.result) && wanted(got.result);
    check(`    a script's ${call} ${typeof wanted === "string" ? `refuses, ${wanted.split(":")[0]}` : "runs"}`, ok, got.error ?? "another result");
  }
}
const quiet = (result) => !result.warnings?.length;
const warns = (words) => (result) => result.warnings.some((text) => words.test(text));
const FLAT = (what) => `SNV is undefined for a flat spectrum: ${what}. (patworks:preprocessing:FlatSpectrum)`;
const grouped = new pw.Dataset({ ...beer, groupName: "batch", groups: beer.ids.map((_, i) => `b${i % 7}`) });
await decides("1. one class", beer, { model: "plsda", classes: "cut:1" }, 'PLS-DA needs at least two classes among the calibration rows of the model; they are all "high". Move the cut points inside the range of the calibration references.', {
  crossValidate: (cv) => quiet(cv) && Number.isNaN(cv.curve.mcc[0]),
  fit: warns(/^No component could be extracted/),
});
await decides("2. PCR with a rank below the count", beer, { model: "pcr", token: "msc", window: [400, 418] }, (r) => r.pls.maxComponents === 9 && r.pls.rankLimit === 9, { crossValidate: "COMPONENTS_UNAVAILABLE: NumComponents (10) exceeds the numerical rank (9)", fit: "COMPONENTS_UNAVAILABLE: NumComponents (10) exceeds the numerical rank (9)" });
await decides("3. fewer training rows than components", some(/^C[1-6]$|^T[12]$/), { cv: { ...venetian, folds: 3 } }, (r) => r.pls.maxComponents === 3 && r.componentLimit === 3 && r.pls.rankLimit === null, { crossValidate: "COMPONENTS_UNAVAILABLE: ", fit: "COMPONENTS_UNAVAILABLE: pls() with 10 components" });
await decides("4. a flat test spectrum", edit(flat("T3")), {}, FLAT("test sample T3"), { crossValidate: quiet, fit: quiet, predict: "FLAT_SPECTRUM: SNV is undefined for flat spectra: T3." });
await decides("5. a flat excluded spectrum", edit(flat("C5")), { excluded: [4, 9] }, (r) => r.excludedNotes.length === 1 && r.excludedNotes[0].message === FLAT("excluded sample C5") && Number.isNaN(r.pls.excludedPredicted[0][4]) && Number.isFinite(r.pls.excludedPredicted[0][9]), { excluded: "FLAT_SPECTRUM: SNV is undefined for flat spectra: C5." });
await decides("6. a gap outside the kept ranges, no step before the model", edit((X) => (X[row("C3") * beer.cols + 900] = NaN)), { token: "none", ranges: [[1500, 2250]] }, (r) => Number.isFinite(r.pls.rmsep[0]), { crossValidate: "NON_FINITE: These rows have missing or infinite spectra or reference values: C3.", fit: "NON_FINITE: These rows" });
{
  // The same from a CSV file, where the gap is a blank cell.
  const cells = pw.datasets.toCSV(beer).split("\n");
  const at = cells.findIndex((line) => line.startsWith("C3,"));
  cells[at] = cells[at].replace(/,[^,]+$/, ",");
  const read = pw.datasets.fromCSV(cells.join("\n"));
  const blank = read.X.findIndex(Number.isNaN);
  await decides("6. the same as a blank cell of a CSV file", read, { token: "none", ranges: [[1500, 2250]] }, (r) => blank === row("C3") * beer.cols + beer.cols - 1 && Number.isFinite(r.pls.rmsep[0]), { fit: "NON_FINITE: These rows" });
}
await decides("7. a gap in a calibration spectrum", edit((X) => (X[row("C3") * beer.cols + 5] = NaN)), {}, "SNV gave NaN or infinite values in calibration sample C3, for example from a flat spectrum or a zero norm. (patworks:preprocessing:NonFiniteOutput)", { fit: "NON_FINITE: These rows have missing or infinite spectra or reference values: C3." });
await decides("7. a missing calibration reference", edit((_, y) => (y[row("C3")] = NaN)), {}, "Training rows of fold 0 (0-based): Spectra and responses must be finite (no NaN or Inf). (MATLAB:validators:mustBeFinite)", { fit: "NON_FINITE: These rows have missing or infinite spectra or reference values: C3." });
await decides("8. a flat calibration spectrum", edit(flat("C5")), {}, FLAT("calibration sample C5"), { crossValidate: "FLAT_SPECTRUM: SNV is undefined for flat spectra: C5.", fit: "FLAT_SPECTRUM: SNV" });
await decides("8. more folds than rows", some(/^C[1-4]$|^T[12]$/), { components: 2 }, "NumFolds cannot exceed the number of samples or distinct groups. (patworks:modelSelection:InvalidSplitSettings)", { crossValidate: "INVALID_SPLIT: folds must be a whole number from 2 to 4; got 5." });
await decides("9. a constant response", edit((_, y) => y.fill(3)), {}, (r) => r.pls.maxStableComponents === 0 && r.cv.rmsecv[0] === 0, { crossValidate: quiet, fit: warns(/^No component could be extracted/) });
await decides("9. PLS-DA with a rank below the count", beer, { model: "plsda", classes: "cut:11.5", window: [400, 408], components: 5 }, (r) => r.pls.maxComponents === 5 && r.pls.maxStableComponents === 4, { fit: warns(/^Only 4 of 5 components are numerically stable/) });
await decides("10. batches in several folds", grouped, {}, (r) => !JSON.stringify(Object.keys(r)).includes("warn"), { crossValidate: warns(/^7 of 7 groups \(batch\) have rows in more than one fold/) });
await decides("11. the order of the classes", beer, { model: "plsda", classes: "cut:11,12" }, (r) => r.classes.testScore.classes.join() === "low,medium,high" && r.classes.model.join() === "high,low,medium", { fit: (f) => f.classes.join() === "high,low,medium" });
await decides("12. no test rows", beer.role("calibration"), { model: "plsda", classes: "cut:11.5" }, (r) => r.nTest === 0 && r.classes.testScore === null && r.classes.test.every((labels) => !labels.length), { test: "UNKNOWN_ROLE: " });

if (failures) {
  console.error(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nThe page and patworks.js fit alike.");

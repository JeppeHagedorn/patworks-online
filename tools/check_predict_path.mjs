#!/usr/bin/env node
// What the page's fit needs of a fitted pipeline, through web/patworks.js:
//
// 1. predictPath(): every number of components from one fit. Against PATworks'
//    predictAllComponents (patworks_reference.json) and the independent PLS-DA
//    (plsda_reference.json); bit for bit against a fit of its own for every
//    count, behind every step that takes pls(), pcr() and plsda(); and against
//    what the page shows (web/analysis.js).
// 2. explainedX and explainedY of a fitted pls(): PATworks, NumPy, the page.
// 3. onError: "row" of predict() and predictPath(): a row that cannot be
//    predicted leaves the others as they are without it, bit for bit, in every
//    model, and is named with its own reason.
//
//   node tools/check_predict_path.mjs
//
// Exits non-zero on any failure.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pw from "../web/patworks.js";
import { analyze, prepareStudy, studyFromDataset } from "../web/analysis.js";
import { extra, start } from "./wasm_modules.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (path) => JSON.parse(readFileSync(root + path, "utf8"));
const fixture = (name) => json(`crates/patworks-core/tests/fixtures/${name}`);
await pw.load({ module: readFileSync(root + "web/pkg/patworks_wasm_bg.wasm"), extra: readFileSync(root + "web/pkg/patworks_extra_bg.wasm") });
await pw.loadExtras();

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`    ${ok ? "ok  " : "FAIL"} ${what}${!ok && detail ? `\n         ${detail}` : ""}`);
};
const section = (title) => console.log(`\n${title}\n`);
const refused = async (what, run, code, words = null) => {
  const error = await run().then(() => null, (e) => e);
  check(`refused: ${what} (${code})`, error instanceof pw.PatworksError && error.code === code && (!words || words.test(error.message)), error ? `${error.code}: ${error.message}` : "it ran");
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** The same bits, NaN and null too. */
const bits = (a, b) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));
/** The largest difference in units of what PATworks' `verifyEqual` allows, absolute or relative to the reference (null in a fixture is NaN). */
const beyond = (a, b, abs, rel) => (a.length !== b.length ? Infinity : Math.max(...Array.from(a, (v, i) => (b[i] === null || Number.isNaN(b[i]) ? (Number.isNaN(v) ? 0 : Infinity) : Math.abs(v - b[i]) / Math.max(abs, rel * Math.abs(b[i]))))));
const apart = (a, b) => (a.length !== b.length ? Infinity : Math.max(...Array.from(a, (v, i) => Math.abs(v - b[i]))));

const beer = pw.datasets.fromJSON(json("web/data/beer.json"));
const cal = beer.role("calibration");
const test = beer.role("test");
const matrix = (name, X, y = X.map(() => 0), more = {}) =>
  new pw.Dataset({
    name, X: Float64Array.from(X.flat()), y: Float64Array.from(y.flat()), axis: Float64Array.from(X[0], (_, j) => j + 1), axisName: "x", axisUnit: "", responseName: "y", responseUnit: "",
    ids: X.map((_, i) => `r${i}`), roles: X.map(() => "calibration"), sourceRows: X.map((_, i) => i), ...more,
  });
const data = json("tools/fixtures/contract_data.json");
const n = data.y.length;
const study = matrix("contract", data.X, data.y, { axis: Float64Array.from(data.axis), axisUnit: "nm", groups: data.y.map((_, i) => "g" + Math.floor(i / 6)), groupName: "GroupLabels", classes: data.y.map((_, i) => (i % 2 ? "b" : "a")), className: "class" });
const part = [...study.ids.keys()].filter((i) => i % 5);
const train = study.take(part);

// ------------------------------------------------------------ references

section("Against PATworks and the independent references");
{
  const { cases, absoluteTolerance: abs, relativeTolerance: rel } = fixture("patworks_reference.json").pls;
  for (const c of cases) {
    const algorithm = /alg2/.test(c.name) ? 2 : 1;
    const fitted = await pw.pipeline(pw.pls({ components: c.numComponents, scale: c.scale, algorithm })).fit(matrix(c.name, c.Xtrain, c.Ytrain));
    const path = await fitted.predictPath(matrix("test", c.Xtest));
    const worst = Math.max(...c.allPredictions.map((row, k) => beyond(path.values[k], row.flat(), abs, rel)), beyond(fitted.explainedX, c.explainedX, abs, rel), beyond(fitted.explainedY, c.explainedY, abs, rel));
    check(`${c.name}: predictAllComponents, ExplainedXVarianceRatio, ExplainedYVarianceRatio at ${worst.toExponential(1)} of PATworks' tolerance`, worst <= 1 && path.values.length === c.numComponents && path.components === c.numComponents);
    fitted.dispose();
  }
  const m = fixture("models_reference.json").pls;
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
  const d = Math.max(apart(fitted.explainedX, m.explainedX), apart(fitted.explainedY, m.explainedY));
  const e = apart((await fitted.predictPath(test)).values[3], m.testPredictions);
  check(`beer, SNV and 4 LV, NumPy: explained variances within ${d.toExponential(1)} (limit ${m.tolerances.explained}), predictions within ${e.toExponential(1)} (limit ${m.tolerances.predictions})`, d <= m.tolerances.explained && e <= m.tolerances.predictions);
  const { iris, models } = fixture("plsda_reference.json");
  for (const c of models.filter((c) => c.name.startsWith("iris"))) {
    const flowers = matrix("iris", iris.X, iris.X.map(() => 0), { classes: iris.labels, className: "species" });
    const f = await pw.pipeline(pw.plsda({ components: c.numComponents, scale: c.scale })).fit(flowers);
    const step = Math.round(flowers.rows / c.path[0].labels.length);
    const path = await f.predictPath(flowers.take(c.path[0].labels.map((_, i) => i * step)));
    check(`${c.name}: the labels of every count, as Python's`, same(path.labels, c.path.map((p) => p.labels)) && same(path.classes, c.classes), JSON.stringify(path.labels.map((l) => l.length)));
  }
}

// ------------------------------------------------------------ one fit is every fit

section("One fit against a fit for every count, bit for bit");
const STEPS = {
  "(none)": null, snv: () => pw.snv(), MSC: () => pw.msc(), SavGol: () => pw.savgol({ window: 7, polyOrder: 2, derivative: 1 }), StandardScaler: () => pw.standardScale(), RangeSelector: () => pw.selectRange({ start: 1050, end: 1300 }), AsLS: () => pw.asls(), EMSC: () => pw.emsc(),
  SNIPBaseline: () => pw.snipBaseline(), "SavGol(samples)": () => pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }), CARSSelector: () => pw.carsSelector({ numIterations: 8, numComponents: 2 }), OSC: () => pw.osc(), EPO: () => pw.epo({ xExternal: data.external }), GroupCenter: () => pw.groupCenterStep(), PCA: () => pw.pca({ numComponents: 6 }),
  FeatureUnion: () => pw.featureUnion([["spectra", pw.snv()], ["scores", pw.pca({ numComponents: 3 })]]),
};
const MODELS = {
  pls: (components) => pw.pls({ components }), "pls(scale)": (components) => pw.pls({ components, scale: true }), "pls(ikpls2)": (components) => pw.pls({ components, algorithm: "ikpls2" }), "pls(simpls)": (components) => pw.pls({ components, algorithm: "simpls" }), "pls(dspls)": (components) => pw.pls({ components, algorithm: "dspls" }),
  pcr: (components) => pw.pcr({ components }), "pcr(no intercept)": (components) => pw.pcr({ components, fitIntercept: false }), plsda: (components) => pw.plsda({ components }), "plsda(2)": (components) => pw.plsda({ components, scale: true, algorithm: 2 }),
};
{
  let count = 0;
  const refusals = new Set();
  const wrong = [];
  for (const [step, make] of Object.entries(STEPS)) {
    for (const [model, of] of Object.entries(MODELS)) {
      let fitted;
      try {
        fitted = await pw.pipeline(...(make ? [make()] : []), of(5)).fit(train);
      } catch (error) {
        refusals.add(`${step} > ${model}: ${error.code}`);
        continue;
      }
      const path = await fitted.predictPath(study);
      const field = path.labels ? "labels" : "values";
      const last = await fitted.predict(study);
      if (path[field].length !== 5 || !bits(path[field][4], last[field]) || !same(path.ids, last.ids)) wrong.push(`${step} > ${model}: the last count is not predict()`);
      for (let k = 1; k <= 5; k++) {
        const alone = await pw.pipeline(...(make ? [make()] : []), of(k)).fit(train);
        count++;
        if (!bits(path[field][k - 1], (await alone.predict(study))[field])) wrong.push(`${step} > ${model}, ${k}: ${field === "values" ? apart(path.values[k - 1], (await alone.predict(study)).values) : "labels differ"}`);
        if (alone.explainedX && !bits(alone.explainedX, fitted.explainedX.subarray(0, k))) wrong.push(`${step} > ${model}, ${k}: explainedX is not the leading part`);
        alone.dispose();
      }
      fitted.dispose();
    }
  }
  check(`${count} models of 1 to 5 components, each from its own fit and from one path`, count > 500 && !wrong.length, `${wrong.length}: ${wrong.slice(0, 8).join("\n         ")}`);
  console.log(`         refused before a fit: ${[...refusals].join("; ") || "none"}`);
}
{
  // Control: the comparison sees a count that is one off.
  const [five, three] = [await pw.pipeline(pw.snv(), pw.pls({ components: 5 })).fit(train), await pw.pipeline(pw.snv(), pw.pls({ components: 3 })).fit(train)];
  check("control: three components are not the path's fourth", !bits((await five.predictPath(study)).values[3], (await three.predict(study)).values) && bits((await five.predictPath(study)).values[2], (await three.predict(study)).values));
  // Fewer stable components than asked: five columns of rank 2.
  const flat = matrix("rank 2", data.y.slice(0, 12).map((y, i) => [y, i, y + i, 2 * y - i, 1]), data.y.slice(0, 12));
  const fitted = await pw.pipeline(pw.pls({ components: 4 })).fit(flat);
  const path = await fitted.predictPath(flat);
  check(`counts beyond the ${fitted.maxStableComponents} stable ones repeat the last`, fitted.maxStableComponents < 4 && bits(path.values[3], path.values[fitted.maxStableComponents - 1]) && fitted.explainedX.length === 4);
  // Gaps: the counts share one completed calibration; the last is predict().
  const X = study.X.slice();
  for (const [i, j] of data.gaps) X[i * study.cols + j] = NaN;
  const gaps = new pw.Dataset({ ...study, X });
  const em = await pw.pipeline(pw.pls({ components: 3, missingX: "em" })).fit(gaps);
  for (const missingX of [undefined, "tsr", "pmp"]) {
    const options = missingX ? { missingX } : {};
    const p = await em.predictPath(gaps, options);
    const whole = await em.predictPath(study, options);
    const complete = [...study.ids.keys()].filter((i) => !data.gaps.some(([row]) => row === i));
    check(`rows with gaps, missingX ${missingX ?? "left out"}: the last count is predict(), the complete rows are as without gaps`, bits(p.values[2], (await em.predict(gaps, options)).values) && p.values.every((v, k) => v.every(Number.isFinite) && bits(complete.map((i) => v[i]), complete.map((i) => whole.values[k][i]))));
  }
  await refused("predictPath of rows with gaps in plsda()", async () => (await pw.pipeline(pw.plsda({ components: 2, missingX: "em" })).fit(gaps)).predictPath(gaps), "NON_FINITE");
  await refused("predictPath of rows with gaps, without missingX", async () => (await pw.pipeline(pw.pls({ components: 2 })).fit(study)).predictPath(gaps), "NON_FINITE");
  await refused("predictPath of mlr()", async () => (await pw.pipeline(pw.selectFeatures({ features: [2, 11] }), pw.mlr()).fit(study)).predictPath(study), "UNSUPPORTED_MODEL");
  await refused("predictPath on another axis", async () => fitted.predictPath(study), "AXIS_MISMATCH");
  await refused("predictPath with an option it does not have", async () => fitted.predictPath(flat, { components: 2 }), "INVALID_OPTION");
  fitted.dispose();
  await refused("predictPath of a disposed model", async () => fitted.predictPath(flat), "STALE_HANDLE");
}

section("Against the page's fit (web/analysis.js), bit for bit");
{
  const page = prepareStudy(json("web/data/beer.json"));
  const settings = { first: 0, last: 926, cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 10, numComponents: 4, pcaComponents: 6 };
  for (const [preprocess, steps] of [["none", []], ["snv", [pw.snv()]]]) {
    for (const [model, of] of [["pls", pw.pls], ["pcr", pw.pcr]]) {
      const { pls } = analyze(start, page, { ...settings, preprocess, model }, extra);
      const fitted = await pw.pipeline(...steps, of({ components: 10 })).fit(cal);
      const [onTest, onCal] = [await fitted.predictPath(test), await fitted.predictPath(cal)];
      const ok = pls.predicted.every((row, k) => bits(row, onTest.values[k])) && pls.fitted.every((row, k) => bits(row, onCal.values[k]));
      check(`${preprocess}, ${model}: test and calibration predictions of 10 counts, explained variance`, pls.predicted.length === 10 && ok && bits(pls.explainedX, fitted.explainedX ?? fitted.explainedVarianceRatio) && (model === "pcr" || bits(pls.explainedY, fitted.explainedY)));
      fitted.dispose();
    }
  }
}

// ------------------------------------------------------------ row by row

section("onError: \"row\"");
/** The study with row 3 flat, row 8 with a gap and row 20 infinite. */
const broken = (() => {
  const X = study.X.slice();
  X.fill(0.5, 3 * study.cols, 4 * study.cols);
  X[8 * study.cols + 5] = NaN;
  X[20 * study.cols + 1] = Infinity;
  return new pw.Dataset({ ...study, X });
})();
{
  const ALL = {
    pls: () => pw.pls({ components: 3 }), pcr: () => pw.pcr({ components: 3 }), mlr: () => pw.mlr(), plsda: () => pw.plsda({ components: 3 }), simca: () => pw.simca({ components: 2 }), knn: () => pw.knn({ neighbors: 3 }), discriminantAnalysis: () => pw.discriminantAnalysis({ regularization: 0.5 }), knnRegression: () => pw.knnRegression({ neighbors: 3 }),
    cls: () => pw.cls({ algorithm: "ls" }), pacls: () => pw.pacls(), huberPls: () => pw.huberPls({ components: 2 }), kernelPls: () => pw.kernelPls({ components: 2 }), locallyWeightedPls: () => pw.locallyWeightedPls({ components: 2, numNeighbors: 12 }), lssvm: () => pw.lssvm(), sport: () => pw.sport({ views: [[pw.snv()], []], components: [1, 1] }),
  };
  const bad = [3, 8, 20];
  const good = [...study.ids.keys()].filter((i) => !bad.includes(i));
  for (const [name, make] of Object.entries(ALL)) {
    const fitted = await pw.pipeline(pw.snv(), make()).fit(study);
    const plain = await fitted.predict(broken.take(good));
    const r = await fitted.predict(broken, { onError: "row" });
    const wrong = [];
    for (const [field, values] of Object.entries(plain)) {
      if (["ids", "classes", "qLimits", "t2Limits"].includes(field) || typeof values !== "object" || values === null) {
        if (field !== "ids" && !same(values, r[field])) wrong.push(field);
        continue;
      }
      const width = values.length / good.length;
      const row = (all, i) => Array.from(all).slice(i * width, (i + 1) * width);
      if (r[field].length !== broken.rows * width) wrong.push(`${field}: ${r[field].length} values`);
      good.forEach((i, k) => {
        if (!row(r[field], i).every((v, j) => (typeof v === "object" ? same(v, row(values, k)[j]) : Object.is(v, row(values, k)[j])))) wrong.push(`${field} of ${broken.ids[i]}`);
      });
      if (!bad.every((i) => row(r[field], i).every((v) => v === null || Number.isNaN(v)))) wrong.push(`${field} of a failed row`);
    }
    const reasons = r.failed.map((f) => [f.id, f.row, f.code]);
    if (!same(reasons, [["r3", 3, "FLAT_SPECTRUM"], ["r8", 8, "NON_FINITE"], ["r20", 20, "NON_FINITE"]]) || !r.failed.every((f) => f.message.includes(`${f.id}.`))) wrong.push(JSON.stringify(r.failed));
    const whole = await fitted.predict(study, { onError: "row" });
    const { failed, ...rest } = whole;
    if (!same(failed, []) || !same(rest, { ...(await fitted.predict(study)) }) || whole.constructor !== plain.constructor) wrong.push("a call without failures is not predict()");
    const none = await fitted.predict(broken.take(bad), { onError: "row" });
    if (none.failed.length !== 3 || !Array.from(none.values ?? none.labels).every((v) => v === null || Number.isNaN(v)) || none.ids.length !== 3) wrong.push("no row left");
    if (!same(r.ids, broken.ids) || !same((await fitted.predict(study, { onError: "error" })), await fitted.predict(study))) wrong.push("ids, or onError error");
    check(`${name}: the other ${good.length} rows as without the three, and why each failed`, !wrong.length, wrong.slice(0, 6).join("; "));
    fitted.dispose();
  }
  for (const make of [() => pw.pls({ components: 3 }), () => pw.pcr({ components: 3 }), () => pw.plsda({ components: 3 })]) {
    const fitted = await pw.pipeline(pw.snv(), make()).fit(study);
    const [r, plain] = [await fitted.predictPath(broken, { onError: "row" }), await fitted.predictPath(broken.take(good))];
    const field = plain.labels ? "labels" : "values";
    check(`predictPath of ${fitted.modelType}`, r[field].length === 3 && r.failed.length === 3 && r[field].every((all, k) => all.length === n && bits(good.map((i) => all[i]), plain[field][k]) && bad.every((i) => all[i] === null || Number.isNaN(all[i]))), JSON.stringify(r.failed));
  }
  // The page's rule for excluded samples (difference 5 of the design): a flat
  // one is noted and the others are predicted.
  const X = beer.X.slice();
  X.fill(1, 6 * beer.cols, 7 * beer.cols);
  const flat = new pw.Dataset({ ...beer, X });
  const excluded = [2, 6, 11];
  const shown = analyze(start, studyFromDataset(flat), { first: 0, last: 926, preprocess: "snv", cv: { method: "venetian", folds: 5, blockSize: 1, seed: 0 }, maxComponents: 5, numComponents: 4, pcaComponents: 6, excluded }, extra);
  const kept = cal.ids.map((_, i) => i).filter((i) => !excluded.includes(i));
  const fitted = await pw.pipeline(pw.snv(), pw.pls({ components: 5 })).fit(flat.role("calibration").take(kept));
  const path = await fitted.predictPath(flat.role("calibration").take(excluded), { onError: "row" });
  check("excluded samples of the page, one of them flat: the same numbers for every count", path.failed.length === 1 && path.failed[0].row === 1 && path.values.length === 5 && path.values.every((v, k) => bits(v, excluded.map((i) => shown.pls.excludedPredicted[k][i]))), JSON.stringify([path.failed, path.values[0], excluded.map((i) => shown.pls.excludedPredicted[0][i])]));

  // Rows that fail behind other steps, or in the model's own way.
  const zero = new pw.Dataset({ ...study, X: study.X.slice().fill(0, 4 * study.cols, 5 * study.cols) });
  const norm = await pw.pipeline(pw.asls(), pw.savgol({ window: 7, polyOrder: 2 }), pw.snv(), pw.pls({ components: 2 })).fit(study);
  const later = await norm.predict(zero, { onError: "row" });
  check("a spectrum that is flat only for a later step", same(later.failed.map((f) => [f.id, f.code]), [["r4", "FLAT_SPECTRUM"]]) && Number.isNaN(later.values[4]) && later.values.filter(Number.isNaN).length === 1, JSON.stringify(later.failed));
  const groups = await pw.pipeline(pw.groupCenterStep(), pw.pls({ components: 2 })).fit(train);
  const stranger = new pw.Dataset({ ...study, groups: study.groups.map((g, i) => (i === 7 ? "new" : g)) });
  const unseen = await groups.predict(stranger, { onError: "row" });
  check("a row of a group the fit did not see", same(unseen.failed.map((f) => [f.id, f.code]), [["r7", "INVALID_STEP"]]), JSON.stringify(unseen.failed));
  const branch = await pw.pipeline(pw.featureUnion([["a", pw.stepChain(pw.meanFilter(), pw.snv())], ["b", pw.spectralBandFeatures({ bands: [[1050, 1150], [1200, 1300]], measures: ["position"] })]]), pw.pls({ components: 2 })).fit(study);
  const level = study.X.slice();
  for (let j = 0; j < study.cols; j++) {
    level[5 * study.cols + j] = 1; // flat: no SNV
    if (study.axis[j] >= 1050 && study.axis[j] <= 1150) level[9 * study.cols + j] = 1; // no peak in the first band
  }
  const inside = await branch.predict(new pw.Dataset({ ...study, X: level }), { onError: "row" });
  check("spectra that one branch of a composite cannot take", same(inside.failed.map((f) => [f.id, f.code]), [["r5", "FLAT_SPECTRUM"], ["r9", "TRANSFORM_FAILED"]]) && inside.values.filter(Number.isNaN).length === 2, JSON.stringify(inside.failed));
  // EISC takes a flat spectrum alone and refuses it beside others (its limit
  // is relative to the strongest); arPLS has no weights for values near 1e300.
  const spoiled = (change) => new pw.Dataset({ ...study, X: (() => { const Z = study.X.slice(); for (const i of [3, 30]) change(Z.subarray(i * study.cols, (i + 1) * study.cols)); return Z; })() });
  const flatRows = spoiled((r) => r.fill(0.5));
  const huge = spoiled((r) => r.forEach((v, j) => (r[j] = v * 1e300)));
  const others = [...study.ids.keys()].filter((i) => i !== 3 && i !== 30);
  for (const [name, step, spectra] of [
    ["eisc() and flat spectra", pw.eisc(), flatRows],
    ["eisc() in a branch", pw.featureUnion([["a", pw.eisc({ constituentSpectra: data.pure })], ["b", "passthrough"]]), flatRows],
    ["arpls() and spectra near 1e300", pw.arpls(), huge],
    ["arpls() in a branch", pw.featureUnion([["a", pw.arpls()], ["b", "passthrough"]]), huge],
  ]) {
    // eisc() without constituentSpectra learns from numbers, so it stands before no classifier.
    for (const model of [pw.pls({ components: 2 }), pw.knnRegression({ neighbors: 3 }), ...(name === "eisc() and flat spectra" ? [] : [pw.plsda({ components: 2 })])]) {
      const fitted = await pw.pipeline(step, model).fit(study);
      for (const call of fitted.predictPath ? ["predict", "predictPath"] : ["predict"]) {
        const [r, plain, single] = [await fitted[call](spectra, { onError: "row" }).catch((e) => e), await fitted[call](spectra.take(others)), await fitted.predict(huge.take([3]), { onError: "row" }).catch((e) => e)];
        const columns = (p) => (call === "predict" ? [p.labels ?? p.values] : p.labels ?? p.values);
        const ok = r.failed && same(r.failed.map((f) => [f.id, f.row, f.message.includes(`row ${f.id}.`)]), [["r3", 3, true], ["r30", 30, true]]) && columns(r).every((all, k) => all.length === n && bits(others.map((i) => all[i]), columns(plain)[k]) && [3, 30].every((i) => all[i] === null || Number.isNaN(all[i])));
        check(`${name}, ${call} of ${fitted.modelType ?? model.op}: the other ${others.length} rows as without the two`, ok && (spectra !== huge || single.failed?.length === 1), r.failed ? JSON.stringify(r.failed) : `${r.code}: ${r.message}`);
      }
      fitted.dispose();
    }
  }
  // A spectrum 1e7 times stronger than the others makes EISC refuse every one
  // of them beside it: each is predicted all the same, with the bits it has
  // alone, the strong and a weak one too, and only a flat one fails.
  for (const [name, ...steps] of [["eisc()", pw.eisc()], ["eisc() behind savgol()", pw.savgol({ window: 5, polyOrder: 2 }), pw.eisc()], ["eisc() in a branch", pw.featureUnion([["a", pw.eisc()], ["b", "passthrough"]])]]) {
    const fitted = await pw.pipeline(...steps, pw.pls({ components: 2 })).fit(study);
    const levels = new Map([[7, 1e7], [12, 1e-7], [21, 1e15]]);
    const flat = [3, 30, 31];
    const X = study.X.slice();
    for (const [i, factor] of levels) for (let j = 0; j < study.cols; j++) X[i * study.cols + j] *= factor;
    flat.forEach((i, k) => X.fill([0.5, 0.5e7, 3e-7][k], i * study.cols, (i + 1) * study.cols));
    const mixed = new pw.Dataset({ ...study, X });
    const good = [...study.ids.keys()].filter((i) => !flat.includes(i));
    for (const call of ["predict", "predictPath"]) {
      const r = await fitted[call](mixed, { onError: "row" });
      const columns = (p) => (call === "predict" ? [p.values] : p.values);
      const wrong = [];
      for (const i of good) {
        const alone = columns(await fitted[call](mixed.take([i])));
        if (!columns(r).every((all, k) => Object.is(all[i], alone[k][0]))) wrong.push(study.ids[i]);
      }
      check(`${name}, ${call}: spectra 1e7, 1e15 and 1e-7 times as strong, and three flat ones: only the flat ones fail`, same(r.failed.map((f) => f.row), flat) && !wrong.length && columns(r).every((all) => flat.every((i) => Number.isNaN(all[i]))), `failed ${r.failed.map((f) => f.id)}; other values for ${wrong}`);
    }
    fitted.dispose();
  }
  {
    // Hundreds of flat spectra: the predictions behind one call, counted (each was one more pass over all that were left).
    const fitted = await pw.pipeline(pw.eisc(), pw.pls({ components: 2 })).fit(study);
    const calls = [];
    for (const count of [100, 400]) {
      const rows = Array.from({ length: count + n }, (_, i) => i % n);
      const X = new Float64Array(rows.length * study.cols);
      rows.forEach((from, i) => (i < n ? X.set(study.X.subarray(from * study.cols, (from + 1) * study.cols), i * study.cols) : X.fill(0.5 + i / 1000, i * study.cols, (i + 1) * study.cols)));
      const many = new pw.Dataset({ ...study, X, y: new Float64Array(rows.length), ids: rows.map((_, i) => `m${i}`), roles: rows.map(() => "test"), sourceRows: rows.map((_, i) => i), groups: null, classes: null });
      let rowsSeen = 0;
      const { predict } = Object.getPrototypeOf(fitted);
      Object.defineProperty(fitted, "predict", { configurable: true, value(data, options) { rowsSeen += data.rows; return predict.call(this, data, options); } });
      const r = await fitted.predict(many, { onError: "row" });
      delete fitted.predict;
      check(`eisc() and ${count} flat spectra: they fail, the other ${n} are predicted`, r.failed.length === count && r.failed.every((f) => f.row >= n) && bits(r.values.subarray(0, n), (await fitted.predict(study)).values));
      calls.push(rowsSeen / rows.length);
    }
    check(`four times the flat spectra take about four times the work (${calls.map((v) => v.toFixed(1)).join(" and ")} passes over the rows)`, calls[1] < 1.2 * calls[0], calls.join());
    fitted.dispose();
  }
  const em = await pw.pipeline(pw.pls({ components: 2, missingX: "em" })).fit(study);
  const empty = new pw.Dataset({ ...study, X: (() => { const Z = study.X.slice(); Z.fill(NaN, 0, study.cols); Z[study.cols + 3] = NaN; return Z; })() });
  const filled = await em.predict(empty, { onError: "row", missingX: "tsr" });
  check("with missingX: a row with a gap is predicted, one with every value missing is not", same(filled.failed.map((f) => [f.id, f.code]), [["r0", "ALL_MISSING"]]) && Number.isFinite(filled.values[1]), JSON.stringify(filled.failed));
  const before = broken.take([0, 1, 2, 3]);
  const waiting = (await pw.pipeline(pw.snv(), pw.pls({ components: 2 })).fit(study)).predict(before, { onError: "row" });
  before.X.fill(NaN);
  check("the rows are those of the call, though the caller changes them", (await waiting).failed.length === 1);
  const scored = await pw.evaluate(study, await norm.predict(study, { onError: "row" }));
  check("pw.evaluate takes the result", Number.isFinite(scored.rmse));

  await refused("steps that work across the rows", async () => (await pw.pipeline(pw.savgol({ window: 5, polyOrder: 2, dimension: 1 }), pw.pls({ components: 2 })).fit(study)).predict(study, { onError: "row" }), "INVALID_OPTION", /across the rows/);
  await refused("onError of another kind", async () => norm.predict(study, { onError: "skip" }), "INVALID_OPTION");
  await refused("another axis, also with onError: \"row\"", async () => norm.predict(cal, { onError: "row" }), "AXIS_MISMATCH");
  await refused("an option of the call, also with onError: \"row\"", async () => norm.predict(broken, { onError: "row", missingX: "pmp" }), "INVALID_OPTION");
  await refused("\"tsr\" without the covariance", async () => (await pw.pipeline(pw.pls({ components: 2 })).fit(study)).predict(empty, { onError: "row", missingX: "tsr" }), "INVALID_OPTION", /covariance/);
  await refused("rows that fail, without the option", async () => norm.predict(broken), "NON_FINITE");
}

console.log(failures ? `\n${failures} failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);

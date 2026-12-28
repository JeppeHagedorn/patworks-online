#!/usr/bin/env node
// The Library (docs/library/*.md) agrees with the engine, and its examples
// run. Needs no browser:
//   - the two built files are what tools/build_library.mjs builds now. The
//     build refuses a method without an entry or with two, an entry of
//     something that is not here, an option the engine does not take or that
//     nobody describes, evidence that leads nowhere, a place the page has not,
//     an entry without its advice, or without an example where the page has no
//     control for it;
//   - defaults: what the engine prints, or a person wrote where it prints
//     none, is the value in PATworks' source (tools/fixtures/
//     library_defaults.json); and one that was written is shown by behaviour:
//     leaving the option out gives the same to the last bit, another value
//     changes the result or is refused;
//   - every choice is accepted and "__x" is not; the lowest value is accepted
//     and one below it is not;
//   - every example runs on every study it says it fits, on every design of
//     cross-validation the page writes, with batches kept whole (many and few,
//     equal and not), and with the models it says it takes and no other; it
//     prints what it says, no NaN, and draws no gap. On beer it prints the
//     numbers written below. Three channels and raw counts are among the
//     studies;
//   - what it calls is watched: each cross-validation is given the design on
//     screen, and with batches kept whole each function that can keep them
//     together is told to, or the example says why not. A part of the study
//     splits no batch that is kept whole, and an error is that of the spectra
//     as measured, not of copies made from them;
//   - the advice is short enough for the drawer, and where a run of the
//     engine can show a sentence of it, it does;
//   - the search of the page's drawer finds what a person types: each of the
//     words in tools/fixtures/library_queries.json has one of its methods
//     among the first three, each of library_searches.json and of the files
//     that the later families have in library_searches/ (typed in the
//     review of the drawer; words were added for those that missed) among
//     the first five; and a word that no entry has does not empty the list;
//   - an example uses the names it is given and no others: not the study
//     itself (`data`), whose test rows hold the test results, no file, no
//     network, no folds of its own. Only the entries of the functions that
//     open a study of the page use that study (HOSTED in library_engine.mjs).
// Deliberate faults, put into copies, must all be found.
//
//   node tools/check_library.mjs
//   node tools/check_library.mjs SNIPBaseline   the runs of one entry, with what it prints on each study; of several,
//                                               one after the other, when more names are given ("KNN classification" is one)
//   node tools/check_library.mjs --time         how long each example takes on 786 spectra of 2729 points, and
//                                               with 100 batches left out one at a time

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { planOf } from "../web/contract.js";
import { faultOf } from "../web/figure.js";
import { STUDIES } from "../web/example-studies.js";
import { searchOf } from "../web/library.js";
import { MIN_GROUPS_EXCHANGED } from "../web/model-checks.js";
import { BUILT, build, context, literal, readSources, rowsOf } from "./build_library.mjs";
import { CALLS, HOSTED, about, asker, asNew, namesOf, nothing, optionsIn, run, runSeen, runWith, setting, studies, synthetic, toldBy } from "./library_engine.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(`${root}${path}`, "utf8");

let failures = 0;
/** One line of the report: `faults` is a list of what is wrong. */
function check(what, faults) {
  if (faults.length) failures++;
  console.log(`${faults.length ? "FAIL" : "ok  "} ${what}${faults.map((fault) => `\n       ${fault}`).join("")}`);
}

const ctx = await context();
const { pw } = ctx;
const sources = readSources();
const now = await build(sources, ctx);
const upstream = JSON.parse(read("tools/fixtures/library_defaults.json")).functions;

/** The entries with an example, each with its options as they were built. */
const withExample = (built) => {
  const { e } = JSON.parse(built.data);
  return built.entries.filter(({ name, code }) => code !== null && name in e).map((entry) => ({ ...entry, options: e[entry.name].o ?? [], models: e[entry.name].m, seconds: e[entry.name].sec }));
};

// ---------------------------------------------------------- the built files

const staleFaults = (built, committed) => ["list", "data"].filter((file) => built[file] !== committed[file]).map((file) => `${BUILT[file]} is not what its sources give: run node tools/build_library.mjs`);

// ----------------------------------------------------------------- defaults

/** A default as MATLAB writes it, as a value; undefined for an expression this does not read. */
function fromMatlab(text) {
  if (text === null) return undefined;
  if (/^(?:\[\]|""|''|\{\}|NaN|table\(\)|struct\(\)|strings\([01], ?[01]\)|zeros\([01], ?[0-9]\))$/.test(text)) return null;
  if (text === "Inf") return "Infinity";
  const [, from, to] = /^(\d+):(\d+)$/.exec(text) ?? [];
  if (from) return Array.from({ length: to - from + 1 }, (_, k) => Number(from) + k);
  if (/^\[.*\]$/.test(text)) {
    const list = text.slice(1, -1).split(/[\s,]+/).map(literal);
    return list.includes(undefined) ? undefined : list;
  }
  return literal(text);
}
/** Options with another name in PATworks. */
const RENAMED = { components: "NumComponents", neighbors: "NumNeighbors", constraint: "ConstraintFcn", test: "XTest", xexternal: "XExternal" };
/** Defaults that are not PATworks', each with the reason. */
const DIFFERS = {
  "predicted+PredictedVsActualPlot.response": "none stands for the first, which is 1 there; places count from 0 here",
  "writePairedModelReport.includePlots": "with them the report is a promise, and scripts of before read it at once",
  "writeSpectralPrecisionReport.includePlots": "the same",
  "SPORT.components": "one component per view, as PATworks fills in when none are given",
  "GLSW.numComponents": "none stands for all, as Inf there",
  "CanonicalCorrelationTransfer.numCanonical": "none stands for all, as Inf there",
  "SpectralBandFeatures.bandNames": "the names Band1, Band2, ... are filled in, which PATworks does later",
  "FoldPLSSelector.threshold": "filled in for the method, which PATworks does later",
  "MCUVESelector.threshold": "filled in, which PATworks does later",
  "FoldPLSSelector.supportModel": "the model PATworks makes when none is given",
  "IntervalPLSSelector.modelOptions": "{ scale }, at its default",
  "estimateDetectorNoise.saturationLevel": "none stands for no such level, as Inf there",
  "removeCosmicRays.saturationLevel": "none stands for no such level, as Inf there",
  "checkMetadataFunction.metadata": "no values, an empty struct there",
  "imputedCrossValidate.scoring": "left out, there is no score beside the RMSE",
  "imputedCrossValidate.aggregation": "as for scoring",
  "pairedModelComparison.responseNames": "the names Response 1, Response 2, ... are filled in, which PATworks does later",
  ...Object.fromEntries(["spectra+SpectraPlot", "scores+ScoresPlot+addConfidenceEllipse", "predicted+PredictedVsActualPlot", "correlation", "loadings+LoadingsPlot", "loadingsHeatmap", "scree+ExplainedVariancePlot", "biplot", "correlationLoadings", "coefficients", "importance", "contributions", "stability", "regions+FeatureSelectionPlot", "bootstrap+plotBootstrapCI", "splits+plotCVSplits", "cvSchemes", "cvCurve", "candidates+plotPLSComponentSelection", "searchPath", "tuning", "screening+ScreeningRatioPlot+ScreeningInspector", "preprocessing+PreprocessingInspector", "pipeline", "shapley+plotImportance", "effects", "embedding", "multiwayLoadings", "plotTargetDetection", "plotMethodPerformance", "residuals+YResidualsPlot+plotRegressionResiduals", "blandAltman", "QQPlot", "ResidualDistributionPlot", "intervals", "innerRelation+InnerRelationsPlot", "outlierMap", "distances+DistancesPlot", "LatentDiagnosticsPlot", "RegressionInfluencePlot", "OutlierTriagePlot", "InfluenceExplorer", "plotMCCVOutliers", "comparison+plotPairedModelComparison", "permutation", "classScores", "confusion", "DetectionPerformancePlot", "trajectory", "plotResidualControlChart", "transfer", "plotSpectralRegistration", "designSpace+plotDesignSpace", "landscape", "plotChallenge", "plotSpectralPrecision"].map((name) => [`${name}.title`, "none stands for the title of the figure, which is that of PATworks (tools/check_plots.mjs)"])),
  "loadings+LoadingsPlot.components": "none stands for the first three, as in plot.loadings; LoadingsPlot draws one",
  "scree+ExplainedVariancePlot.threshold": "off unless it is given, as plot.scree has none",
  "shapley+plotImportance.sample": "the first of them, as plot.shapley fills in later",
  "coefficients.response": "a name; none stands for the only response, and of several one must be named",
  "screening+ScreeningRatioPlot+ScreeningInspector.colorBy": "the name of the column, as in plot.screening; \"components\" of ScreeningRatioPlot is taken too",
  "correlation.response": "as for coefficients",
  "residuals+YResidualsPlot+plotRegressionResiduals.response": "as for coefficients",
  "blandAltman.response": "as for coefficients",
  "QQPlot.response": "as for coefficients",
  "ResidualDistributionPlot.response": "as for coefficients",
  "intervals.response": "as for coefficients",
  "distances+DistancesPlot.response": "as for coefficients",
  "RegressionInfluencePlot.response": "as for coefficients",
  "OutlierTriagePlot.response": "as for coefficients",
  "trajectory.response": "as for coefficients",
  "plotResidualControlChart.response": "a number from 1; none stands for the only response, and of several one must be given",
  "designSpace+plotDesignSpace.response": "as for plotResidualControlChart",
  "bootstrap+plotBootstrapCI.threshold": "none stands for 1 with the VIP; plot.bootstrap takes no notice of it for the others, as plotBootstrapCI does",
  "residuals+YResidualsPlot+plotRegressionResiduals.addConfidenceBand": "false draws none, as the empty default there",
  "QQPlot.addConfidenceBand": "the same",
  "innerRelation+InnerRelationsPlot.components": "the first, as Component of plot.innerRelation; InnerRelationsPlot draws all",
  "plsdaPathSearch.seed": "the random folds of the port start from 0, as those of its crossValidate()",
  ...Object.fromEntries(["RandomForest regression.maxDepth", "RandomForest regression.maxNumSplits", "RandomForest classification.maxDepth", "RandomForest classification.maxNumSplits", "GradientBoosting regression.maxNumSplits", "GradientBoosting classification.maxNumSplits"].map((option) => [option, "null stands for no limit, as Inf there"])),
  "StreamingRX.updateLimit": "none stands for no such limit, as Inf there",
  "partialDependence.feature": "the first variable, counted from 0",
  "calibration.response": "the first response, counted from 0",
  "calibration.sections": "none stands for all",
  "classification.sections": "none stands for all",
  "accumulatedLocalEffects.feature": "the same",
  ...Object.fromEntries(["screeningPlan", "screenPLS", "screenPLSDA"].flatMap((name) => ["maxPipelines", "numPipelines"].map((option) => [`${name}.${option}`, "filled in, which PATworks does later"]))),
};
/** Compare every known default with PATworks' source. Returns { same, faults }. */
function sourceFaults(built, only = null) {
  let same = 0;
  const faults = [];
  for (const [name, { o = [] }] of Object.entries(JSON.parse(built.data).e)) {
    if (only && name !== only) continue;
    const theirs = new Map(rowsOf(name, ctx.rows).flatMap((row) => row.names.flatMap((n) => Object.entries(upstream[[row.section, n].filter(Boolean).join(".")] ?? {}))).map(([key, value]) => [key.toLowerCase(), value]));
    for (const { n, d } of o) {
      const text = theirs.get(n.toLowerCase()) ?? theirs.get(RENAMED[n]?.toLowerCase());
      const value = text === undefined ? undefined : fromMatlab(text);
      if (d === undefined || value === undefined) continue;
      const alone = (v) => JSON.stringify(Array.isArray(v) && v.length === 1 ? v[0] : v); // MATLAB knows no difference
      if (alone(value) === alone(d)) same++;
      else if (!(`${name}.${n}` in DIFFERS)) faults.push(`${name}.${n}: ${JSON.stringify(d)} here, ${text} in PATworks`);
    }
  }
  return { same, faults };
}

/** Everything an example gave: what it printed, listed and drew, and what the call it is about gave back. Numbers to the last bit; no addresses in the engine's memory, no times taken, and not when a report was made: two of them can lie on both sides of a second. */
const STARTED = Date.now() - 1000;
function outcome(done) {
  const seen = new Set();
  // (what a result repeats of its options, as a step or a template does, says nothing of what they do)
  return JSON.stringify([done.text, done.tables, done.plots, done.figures, done.calls.map(({ result }) => (result?.op ? null : result))], (key, value) => {
    if (/ptr|handle|^_|^(?:options|seconds)$/.test(key) || typeof value === "function") return undefined;
    if (typeof value === "number") return Object.is(value, -0) ? "-0" : Number.isFinite(value) ? value : String(value);
    if (typeof value === "string") return value.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g, (time) => (Date.parse(time) >= STARTED ? "now" : time));
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return "seen";
    seen.add(value);
    return ArrayBuffer.isView(value) ? Array.from(value) : value;
  });
}
/**
 * Whether two runs of an example gave another outcome, `option` being `from`
 * in the first and `to` in the second. What only repeats the option shows
 * nothing: a field of its name, or one that holds `from` in the first and
 * `to` in the second (limitOfDetection gives back alpha whether it used it or
 * not, a plan its numStarts as numTries). Yes and no are too common for that:
 * there the name decides.
 */
function changed(first, second, { option, from, to }) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const differ = (a, b) => {
    if (same(a, b) || (typeof from !== "boolean" && same(a, from) && same(b, to))) return false;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return true;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].some((key) => key.toLowerCase() !== option.toLowerCase() && differ(a[key], b[key]));
  };
  return differ(JSON.parse(outcome(first)), JSON.parse(outcome(second)));
}
/** Values other than the default, of the same kind. */
function otherValues({ d, c, k }) {
  if (c) return c.filter((choice) => choice !== d);
  if (typeof d === "boolean" || k === "flag") return [!d];
  if (typeof d === "string") return [`${d}2`];
  if (typeof d === "number") return Number.isInteger(d) ? [d + 1, 2 * d + 1, Math.max(1, Math.floor(d / 2))] : [d / 2, d < 1 ? (1 + d) / 2 : 2 * d];
  if (Array.isArray(d) && d.every((v) => typeof v === "string")) return [d.map((v) => `${v}2`), d.slice(1)]; // names, or choices
  if (Array.isArray(d) && d.every((v) => typeof v === "number")) return [d.map((v) => v + 1), d.slice(1)];
  if (d && typeof d === "object" && !Array.isArray(d)) return Object.entries(d).filter(([, value]) => typeof value === "number").map(([key, value]) => ({ ...d, [key]: value - 1 }));
  return [];
}
/** Written defaults no call can show, each with the reason. PATworks' source stands for them. */
const NOT_SHOWN = {
  "replayReferenceRun.spectralWindow": "1 is the only value that is taken",
  "design.mixtureDegree": "needs factors that are parts of a mixture",
  "permutationTest.direction": "of an error only a low score is good: minimize is what auto finds, and maximize is refused",
  "GaussianProcess.maxIterations": "a limit on the steps of a search, which ends sooner on a small study (tools/check_regression.mjs tries fewer)",
  "correctBias.maxIterations": "the weights settle in fewer than 50 rounds on a small study",
  "BiasCorrectedRegressor.maxIterations": "as for correctBias",
  "design.maxCandidates": "a limit on the size of a list, which no small study reaches",
  "exportModel.filename": "free text, of which this check knows no other value; tools/check_export.mjs tries names",
  "exportModel.language": "it has one choice",
  "exportModel.allowTrainingData": "no model of this port needs it (tools/check_export.mjs)",
  "bootstrapPCA.maxMemoryMB": "a limit on memory, which no small study reaches (tools/check_uncertainty.mjs)",
  "bootstrapPLS.maxMemoryMB": "as for bootstrapPCA",
  "permutationImportance.maxEvaluations": "a limit on the number of predictions, which no small study reaches (tools/check_explain.mjs)",
  "permutationShapley.maxEvaluations": "the same",
  "partialDependence.maxEvaluations": "the same",
  "accumulatedLocalEffects.maxEvaluations": "the same",
  "orthomax.maxIterations": "the search ends in fewer than 500 rounds on a small study (tools/check_projection.mjs)",
  "TSNE.maxMemoryMB": "as for bootstrapPCA (tools/check_maps.mjs)",
  "kernelTwoSampleTest.maxKernelBytes": "as for bootstrapPCA (tools/check_adaptation.mjs)",
  "challengeModel.response": "of the one response of the study there is but the first (tools/check_wrapped_responses.mjs has several)",
  "challengeModel.minCoverage": "a share, of which this check tries only whole numbers, and 1 is all",
  "pairedClassifierComparison.modelNames": "names, which the result gives back and uses nowhere else",
  "pairedModelComparison.modelNames": "as for pairedClassifierComparison",
  "iterativeTargetDetection.maxIterations": "a limit on the passes, which the example stays below (tools/check_imaging.mjs tries fewer)",
  "unmixSuccessiveProjection.tileSize": "how many pixels are worked on at a time, more than an example has (tools/check_imaging.mjs tries fewer)",
  "propagateSpectralUncertainty.maxBatchRows": "how many spectra are predicted at a time, not what comes out",
  "MetadataFunctionTransformer.validate": "it has no effect in a pipeline, as the entry says",
  "exportModel.allowNonconvergedEM": "needs a model whose gaps were filled and did not converge (tools/check_missing.mjs)",
  "randomSearch.allowNonconvergedEM": "the same",
  "screenPLS.maxPipelines": "shown for screeningPlan; so many models take hours",
  "screenPLSDA.maxPipelines": "the same",
};
/** What else an option needs before it can be shown, beside its "only with". */
const SHOWN_WITH = { "design.numStarts": { numRuns: 14 }, "design.avoidDuplicates": { numRuns: 14 }, "ConsistencyRegressor.ganEpochs": { method: "teacher" }, "ConsistencyRegressor.seed": { method: "teacher" } };
/** For such a script: the spectra at about 60 channels. */
const FEWER = "const spectra = pw.preprocess(cal, [pw.selectFeatures({ features: Array.from(cal.axis, (_, j) => j).filter((j) => j % Math.ceil(cal.cols / 60) === 0) })]);";
/** A script that shows a default where the example cannot, or takes long: it calls the function twice, and the options of the second call are refused with the default. */
const SHOWN_BY = {
  // Only a refit that comes out mirrored shows it, as with more components than the example has.
  "bootstrapPCA.allowReflection": 'await pw.bootstrapPCA({ components: 6 }, cal, { alignment: "procrustes", numBootstraps: 200 });',
  // The screens of the examples are large, and run once more on parts of the samples: a small one shows the same.
  ...Object.fromEntries(
    ["screenPLS", "screenPLSDA"].flatMap((name) =>
      ["choose", "rmsecvTolerance", "errorTolerance", "maxRatio", "topK", "method", "folds", "blockSize", "splitSeed", "refit"].map((option) => [
        `${name}.${option}`,
        `${FEWER}
        const { models } = await pw.${name}({ derivative: [null, pw.savgol({ window: 5, polyOrder: 2, derivative: 1 }), pw.savgol({ window: 9, polyOrder: 2, derivative: 2 })], scatter: [null, pw.snv(), pw.msc()], scaling: [null, pw.standardScale()] }, [1, 2, 3, 4], spectra, {});
        print(models.map(({ rank }) => rank).join());`,
      ]),
    ),
  ),
  // The example prints what every start comes to.
  "MetadataFunctionTransformer.preserveFeatures": "const fitted = await pw.fitSteps([pw.metadataFunctionStep({ func: (spectra) => spectra })], cal); print(fitted.features ? `${fitted.features.length} computed features` : `the channels of ${fitted.axis[0]} to ${fitted.axis.at(-1)}`);",
  "PARAFAC.seed": "const fitted = await pw.parafac({ numComponents: 2, maxIterations: 3 }).fit({ data: Float64Array.from({ length: 120 }, (_, i) => Math.sin(i * i)), shape: [5, 6, 4] }); print(JSON.stringify(fitted.factors));",
  // (The model of the example has one component.)
  "writeModelReport.maxPlotComponents": "const report = await pw.writeModelReport(await pw.pipeline(pw.pls({ components: 9 })).fit(cal), cal, null, {}); print(`${report.figures[1].figure.panels.length} components`);",
  "estimateDetectorNoise.method": "await pw.estimateDetectorNoise(cal);",
  // The model of the example loses no channel in a shift, and gets no noise.
  "challengeModel.edgePolicy": 'await pw.challengeModel(await template.fit(cal), cal, "shift", [0, 1], { limit: 1 });',
  "challengeModel.repeatQuantile": 'await pw.challengeModel(await template.fit(cal), cal, "noise", [0, 0.01], { limit: 1, numRepeats: 9 });',
  // The cohorts of the example are the two halves, and its bootstrap needs both options.
  "detectionPerformance.cohort": "await pw.detectionPerformance([true, false], [1, 0]);",
  // The distance of the default method needs neither calibration spectra nor this.
  "spectralDistance.regularization": "const rows = [[1, 2], [2, 1], [3, 3], [4, 5], [1, 5]]; await pw.spectralDistance(rows, rows, { calibration: rows });",
  "scoreEllipse.components": "await pw.scoreEllipse([[1, 2, 4], [2, 1, 3], [3, 3, 1], [4, 5, 2], [1, 5, 5]]);",
  "kernelTwoSampleTest.numPermutations": "await pw.kernelTwoSampleTest([[1], [2], [3]], [[4], [5], [7]]);", // the example prints its p-value
  "pairedModelComparison.numBootstraps": "const cv = await pw.crossValidate(template, cal, folds); await pw.pairedModelComparison(cal, cv, cv, {});",
  // A limit on the lines of a figure, which no small study reaches.
  "spectra+SpectraPlot.maxLines": 'const rows = Array.from({ length: 500 }, (_, i) => i % cal.rows); await pw.plots.spectra(new pw.Dataset({ name: "many", axis: cal.axis.slice(0, 3), X: Float64Array.from(rows.flatMap((i) => Array.from(cal.X.subarray(i * cal.cols, i * cal.cols + 3)))), y: new Float64Array(500), ids: rows.map((_, i) => `S${i}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, i) => i) }), {});',
  "candidates+plotPLSComponentSelection.topK": `const results = Array.from({ length: 60 }, (_, k) => ({ candidate: k, parameters: { window: Math.floor(k / 2), components: (k % 2) + 1 }, score: 1 + ((k * 7) % 60) / 60, status: "passed" }));
    plot(await pw.plots.candidates({ results, bestIndex: 0, scoring: "rmse", direction: "minimize" }, undefined, {}));`,
  "searchPath.topK": `const results = Array.from({ length: 60 }, (_, k) => ({ candidate: k, parameters: { window: Math.floor(k / 2), components: (k % 2) + 1 }, score: 1 + ((k * 7) % 60) / 60, status: "passed" }));
    plot(await pw.plots.searchPath({ results, bestIndex: 0, scoring: "rmse", direction: "minimize" }, {}));`,
  "searchPath.maxNodes": `const results = Array.from({ length: 60 }, (_, k) => ({ candidate: k, parameters: { window: Math.floor(k / 2), components: (k % 2) + 1 }, score: 1 + ((k * 7) % 60) / 60, status: "passed" }));
    plot(await pw.plots.searchPath({ results, bestIndex: 0, scoring: "rmse", direction: "minimize" }, {}));`,
  // The example has fewer samples than lines may be drawn, and none that is new to its map.
  "effects.maxICE": "const ice = Array.from({ length: 300 }, (_, i) => [i, i + 1]); plot(await pw.plots.effects({ grid: [1, 2], partialDependence: [150, 151], ice, feature: 0, referenceCount: 300 }, undefined, {}));",
  "embedding.showReference": "const half = cal.ids.map((_, i) => i).filter((i) => i % 2); const map = await pw.umap({ numNeighbors: 3, maxIterations: 20 }).fit(cal.take(half)); plot(await pw.plots.embedding(map, cal, {}));",
  // Four runs, of which one is measured twice.
  "joinSpectra.replicates": `const plan = await pw.doe.design(pw.doe.factorSchema(["a", "b"]), {});
    const ids = pw.doe.planRunSheet(plan).runs.map(({ RunID }) => RunID);
    print(await pw.doe.joinSpectra(plan, [...ids, ids[0]], [[1], [2], [3], [4], [5]], {}).then(({ X }) => X.join(), (error) => error.message));`,
  // Dates: the unit of the lag is that of plain numbers when the times are numbers.
  "alignMeasurements.timeUnit": `const at = (second) => new Date(1000 * second);
    const run = Array.from({ length: 200 }, (_, k) => ({ runId: "r", scanId: k, scanTime: at(k) }));
    print(JSON.stringify((await pw.alignMeasurements(run, [{ runId: "r", sampleId: 1, sampleTime: at(100) }], 2, {})).matched));`,
  // The example lists moments, which need causal.
  "alignMeasurements.causal": `const run = [1, 2, 3].map((time) => ({ runId: "r", scanId: time, scanTime: time }));
    print(JSON.stringify((await pw.alignMeasurements(run, [{ runId: "r", sampleId: 1, sampleTime: 2, availableTime: 3 }], 1, {})).matched));`,
  "kalmanFilter.tolerance": "print(await pw.kalmanFilter([[1, 2]], { F: [[1, 0], [0, 1]], H: [[1, 0], [0, 1]], R: [[1, 0.5], [0.4, 1]], x0: [0, 0], P0: [[1, 0], [0, 1]], Q: [[1, 0], [0, 1]] }).then(({ state }) => state.join(), (error) => error.message));",
  "selectionStability.errorAction": "print(await pw.selectionStability((_, { resampleIndex }) => (resampleIndex ? [0] : [cal.cols]), cal, {}).then(({ failedResamples }) => failedResamples, (error) => error.message));",
  // Of two numbers of components one is more than the samples allow.
  "plsdaPathSearch.errorAction": "print(await pw.plsdaPathSearch([[]], [1, cal.rows], cal, {}).then(({ results }) => results.length, () => 'stopped'));",
  "randomSearch.errorAction": "print(await pw.randomSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1, cal.rows] }, cal, {}).then(({ results }) => results.length, () => 'stopped'));",
  "randomSearch.direction": "print((await pw.randomSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1, 2, 3] }, cal, { scoring: 'r2' })).bestScore);",
  "screeningPlan.maxPipelines": "const windows = (from, count) => Array.from({ length: count }, (_, k) => pw.meanFilter({ window: 2 * (from + k) + 1 })); print(await Promise.resolve().then(() => pw.screeningPlan({ a: windows(1, 60), b: windows(70, 60), c: windows(140, 60) }, {}).length).catch(() => 'refused'));",
  ...Object.fromEntries(["screenPLS", "screenPLSDA"].map((name) => [`${name}.errorAction`, `print(await pw.${name}({ scatter: [pw.snv()] }, [1, cal.rows], cal, {}).then(({ models }) => models.length, () => "stopped"));`])),
  // 625 recipes, of which a random plan takes 500.
  ...Object.fromEntries(
    ["screeningPlan", "screenPLS", "screenPLSDA"].flatMap((name) =>
      ["mode", "numPipelines", "seed"].map((option) => [
        `${name}.${option}`,
        `await pw.loadExtras();
        ${FEWER}
        const stages = { a: Array.from({ length: 25 }, (_, k) => pw.meanFilter({ window: 2 * k + 3 })), b: Array.from({ length: 25 }, (_, k) => pw.medianFilter({ window: 2 * k + 3 })) };
        const plan = ${name === "screeningPlan" ? "pw.screeningPlan(stages, {})" : `(await pw.${name}(stages, [1], spectra, { refit: false })).models`};
        print(plan.map(({ recipe }) => recipe).join());`,
      ]),
    ),
  ),
  // The example has a mean and a median too, which take no weights from a cross-validation.
  ...Object.fromEntries(
    ["numWeightFolds", "seed", "groups"].map((option) => [
      `PredictionEnsemble.${option}`,
      "print((await pw.predictionEnsemble([pw.pipeline(pw.pls({ components: 1 })), pw.pipeline(pw.snv(), pw.pls({ components: 2 }))], {}).fit(cal.groups ? cal : cal.withSamples([{ name: 'Batch', values: cal.ids.map((_, i) => `B${i % 5}`) }]).withGroups('Batch'))).memberWeights.join());",
    ]),
  ),
  // The example prints no probabilities.
  "SVMDA.seed": "print((await (await pw.pipeline(pw.svmda({ probability: true })).fit(cal)).predict(cal)).probabilities.join());",
  "correctBias.minSamples": "print((await pw.correctBias(await pw.pipeline(pw.pls({ components: 2 })).fit(cal), cal.take([0, 1, 2]))).model.warnings.length);",
  // Two bands of 100 points on an axis in mm, each with a small neighbour, and a window around each.
  ...Object.fromEntries(
    ["maxShift", "polarity", "minProminence"].map((option) => [
      `PiecewiseSpectralRegistration.${option}`,
      `const axis = Float64Array.from({ length: 100 }, (_, j) => j / 4);
      const shape = (x) => Math.exp(-((x - 6) ** 2)) + Math.exp(-((x - 18) ** 2)) + 0.4 * Math.exp(-(((x - 8) / 0.3) ** 2));
      const rows = (moves) => new pw.Dataset({ name: "bands", axis, axisUnit: "mm", X: Float64Array.from(moves.flatMap((move) => Array.from(axis, (x) => shape(x + move)))), y: new Float64Array(moves.length).fill(NaN), ids: moves.map(String), roles: moves.map(() => "calibration"), sourceRows: moves.map((_, i) => i) });
      const registration = await pw.piecewiseSpectralRegistration({ anchorWindows: [[4, 9], [15, 21]], reference: Array.from(axis, (x) => shape(x) - 0.4 * Math.exp(-(((x - 8) / 0.3) ** 2))) }).fit(rows([0]));
      print(JSON.stringify((await registration.register(rows([0, 0.4, 1.4]))).anchorStatus));`,
    ]),
  ),
};
/** The defaults a person wrote, by behaviour, and each "only with". Returns { shown, faults }. */
async function behaviourFaults(entry, given) {
  const faults = [];
  let shown = 0;
  const written = new Set((entry.table ?? []).filter((row) => row.written).map((row) => row.name));
  for (const option of entry.options) {
    const name = `${entry.name}.${option.n}`;
    if (!(written.has(option.n) || option.only) || nothing(option.d) || name in NOT_SHOWN) continue;
    const partner = { ...(option.only && { [option.only[0]]: option.only[1] }), ...(option.only && SHOWN_WITH[name]) };
    const result = async (options) => runWith(pw, SHOWN_BY[name] ?? entry.code, given, entry.js, { ...partner, ...options });
    // (the example itself may give the option: left out means given as undefined, which every function reads so)
    const without = await result({ [option.n]: undefined });
    if (without.error) {
      faults.push(`${name}: the example does not run without it: ${without.error.message}`);
      continue;
    }
    const same = await result({ [option.n]: option.d });
    if (same.error || outcome(same) !== outcome(without)) faults.push(`${name}: ${JSON.stringify(option.d)} is not its default: ${same.error?.message ?? "the result is another than without it"}`);
    let [changes, refused, taken] = [false, 0, 0];
    for (const value of otherValues(option)) {
      const other = await result({ [option.n]: value });
      if (other.error) refused++;
      else taken++;
      changes ||= !other.error && changed(without, other, { option: option.n, from: option.d, to: value });
      if (changes) break;
    }
    if (!changes && (taken || !refused)) faults.push(`${name}: another value has no effect; write what it needs: "${option.n} (only with otherOption: value)"`);
    else shown++;
  }
  return { shown, faults };
}

// ------------------------------------------------------- choices and limits

/** Every choice is taken and "__x" is not; the lowest value is taken and one below is not. Returns { choices, limits, faults }. */
async function valueFaults(name, js, code, options, given) {
  const faults = [];
  const count = { choices: 0, limits: 0 };
  if (!options.some(({ c, low }) => c || low)) return { ...count, faults };
  const ask = asker(pw, js, code, given);
  for (const { n, c, low, d } of options) {
    // What the engine says of a value, alone or as a list of one ("one per view", "one or two"), or of two where it asks for so many,
    // or as a list as long as the default where that is one (BEADS: three weights).
    const wrong = async (value) => {
      const told = await ask({ [n]: value });
      if (told === null || !about(told, n)) return {};
      const listed = await ask({ [n]: [value] });
      if (listed === null || !about(listed, n)) return {};
      if (/list of two or more/.test(told.message ?? told)) {
        const paired = await ask({ [n]: [value, value] });
        if (paired === null || !about(paired, n)) return {};
      }
      if (Array.isArray(d) && d.length > 1) {
        const filled = await ask({ [n]: d.map(() => value) });
        if (filled === null || !about(filled, n)) return {};
      }
      return toldBy([told]);
    };
    if (c) {
      count.choices++;
      if (!(await wrong("__x")).choices) faults.push(`${name}.${n}: "__x" is taken`);
      for (const choice of c) if ((await wrong(choice)).choices) faults.push(`${name}.${n}: ${JSON.stringify(choice)} is refused`);
    }
    if (low) {
      count.limits++;
      const [value, open] = low;
      if (Boolean((await wrong(value)).low) !== open) faults.push(`${name}.${n}: ${value} is ${open ? "taken" : "refused"}`);
      if (!(await wrong(value - 1)).low) faults.push(`${name}.${n}: ${value - 1} is taken`);
    }
  }
  return { ...count, faults };
}

// --------------------------------------------------------------- the example

/** The code without its comments and texts; the code inside a template's ${...} stays. */
export function bare(code) {
  let out = "";
  const inside = []; // open braces of each ${ we are in
  for (let k = 0; k < code.length; k++) {
    const two = code.slice(k, k + 2);
    const text = (quote) => {
      for (k++; k < code.length && code[k] !== quote; k++) {
        if (code[k] === "\\") k++;
        else if (quote === "`" && code.startsWith("${", k)) {
          inside.push(0);
          k++;
          return;
        }
      }
      out += '""';
    };
    if (two === "//") {
      while (k + 1 < code.length && code[k + 1] !== "\n") k++;
    } else if (two === "/*") k = code.indexOf("*/", k + 2) + 1 || code.length;
    else if (`"'\``.includes(code[k])) text(code[k]);
    else if (code[k] === "}" && inside.at(-1) === 0) {
      inside.pop();
      out += " ";
      text("`");
    } else {
      if (inside.length && code[k] === "{") inside[inside.length - 1]++;
      if (inside.length && code[k] === "}") inside[inside.length - 1]--;
      out += code[k];
    }
  }
  return out;
}

const FOLDED = "crossValidate|imputedCrossValidate|permutationTest|gridSearch|randomSearch|nestedValidate|plsPathSearch|plsdaPathSearch|screenPLS|screenPLSDA|intervalPLSSearch|multiIntervalPLSSearch";
/** What an example may not say. */
function wordFaults({ name, code, fields, file }) {
  const text = bare(code);
  const faults = [];
  // (`data:` in an object and `.data` are a field of a matrix, not the study)
  if (/(?<![.\w$])data(?![\w$])(?!\s*:)|\?\s*data\b/.test(text)) faults.push("it uses `data`, the study with its test rows; use cal, or fresh for the test spectra");
  if (/\brole\s*\(/.test(text)) faults.push("it asks for the rows of a role; use cal, or fresh for the test spectra");
  for (const [, called] of text.matchAll(/\bdatasets\.(load\w*)/g)) if (![name, called].every((one) => HOSTED.includes(one))) faults.push(`it calls ${called}(): only the entry of a function that opens a study of the page may use such a study (${HOSTED.join(", ")})`);
  for (const word of ["files", "import", "fetch"]) if (new RegExp(`(?<![.\\w$])${word}\\b`).test(text)) faults.push(`it uses \`${word}\`: an example needs no file and no network`);
  if (/(?<!folds )on screen/.test(code)) faults.push("it speaks of the model on screen: it can get another one, or built-in data, and the lines before it say which; say the model");
  // Whole batches left out are always fair; any other design must be the one on screen.
  const whole = /method: "groups"/.test(code) && !/method: "(?!groups")/.test(code);
  if (new RegExp(`\\bpw\\.(?:${FOLDED})\\(`).test(text) && !/(?<![.\w$])folds(?![\w$:])/.test(text) && !whole && fields.Stage !== "splits") faults.push("it cross-validates with folds of its own, which can split a batch; use `folds`, the design on screen");
  // A window of a fixed number of points is a good one for one study only, and the errors would tell of the window.
  if (new RegExp(`\\bpw\\.(?:${FOLDED})\\(`).test(text) && /\bwindow: \d+\s*[,}]/.test(text)) faults.push("it judges a window of a fixed number of points; take the window from cal.cols");
  const unused = [...code.matchAll(/for \(const \[([\w, ]+)\] of (\[\[.*\]\])\) \{/g)].filter(([, , rows]) => rows.split(/\], \[(?=")/).every((row) => /, \[\]\]*$/.test(row)));
  if (unused.length) faults.push(`its loop carries an empty list in every row: ${unused[0][1].split(", ").at(-1)}`);
  const lines = code.split("\n").filter((line) => !/^\s*\/\//.test(line)).length;
  if (MARKED.includes(file) && lines > MOST_LINES && !/^\s*\/\/ Change /m.test(code)) faults.push(`${lines} lines, and no comment that begins with "Change" above those a person adapts`);
  if (SLOW_IN_BATCHES.includes(name) && !MANY_BATCHES.test(code)) faults.push("it takes long with many batches left out one at a time, and does not say so");
  for (const line of code.split("\n")) if (line.length > LONGEST_LINE) faults.push(`a line of ${line.length} characters, more than ${LONGEST_LINE}: ${line.slice(0, 60)}...`);
  return faults;
}
/** Entries of a study that no offline copy has, and that do not say so. `text`: the entry of a name. */
const networkFaults = (text) =>
  Object.values(STUDIES).filter(({ by, here }) => HOSTED.includes(by) && here.some(({ url }) => url.pathname.includes("/on-demand/")) && !/needs a network/.test(text(by))).map(({ by }) => `${by}: its study is fetched when it is asked for, and the entry does not say that it needs a network`);
/** What the drawer (440 px) holds without a long scroll: words of "Use it when" or "Not when", characters of a line of code. */
const MOST_WORDS = 90;
const LONGEST_LINE = 280;
/** In these files a longer example marks the lines a person adapts. */
const MARKED = ["regression", "classification", "selection", "model-selection"];
const MOST_LINES = 25;
/** The examples that take long with many whole batches left out one at a time, and what they say of it. --time finds another one: with 100 batches it may take 30 s without these words. */
const SLOW_IN_BATCHES = ["permutationTest", "HuberPLS", "KernelPLS", "KernelPCA", "LSSVM", "MultiBlockRegressor", "PredictionEnsemble", "DiscriminantAnalysis", "KNN classification", "SVR", "SVMDA", "RandomForest regression", "RandomForest classification", "GradientBoosting regression", "GradientBoosting classification", "MCUVESelector", "screenPLS", "screenPLSDA"];
const MANY_BATCHES = /^\/\/ Many batches left out one at a time can take minutes: choose 5 to 10 folds on the page first\.$/m;
/** The search words of an entry stand apart: "drift shift new spectra" is no phrase anybody looks for. */
const commaFaults = ({ name, fields }) => (/\s/.test(fields["Also called"] ?? "") && !fields["Also called"].includes(",") ? [`${name}: "Also called" has no commas between its words`] : []);
const lengthFaults = ({ name, fields }) =>
  ["Use it when", "Not when"].map((field) => [field, (fields[field] ?? "").split(/\s+/).length]).filter(([, words]) => words > MOST_WORDS).map(([field, words]) => `${name}: "${field}" has ${words} words, more than ${MOST_WORDS}`);

/** What an example calls of an engine whose options are asked for once. */
const known = new Map();
/** The names of the options of the function `name`, which the example calls. */
async function optionsOf(entry, given, name) {
  if (!known.has(name)) known.set(name, await namesOf(pw, entry.code, given, name));
  return known.get(name);
}
const SPLIT = ["method", "folds", "blockSize", "foldIds", "splits"];
const folded = new RegExp(`^(?:${FOLDED})$`);
/** Whether the spread of a sample in an outlier map is only rounding. */
const onlyRounding = (row) => row.errorSD < 1e-9 * row.meanAbsError;

/**
 * What is wrong with the calls of an example (`done`, a run of runSeen()),
 * which no word in it can tell:
 *   - a cross-validation of the rows on screen is given the design on screen,
 *     or leaves whole batches out; one of other rows (inside another, as
 *     nestedValidate asks for) must not split batches that are kept whole;
 *   - with batches kept whole, a function that has a `groups` or `groupField`
 *     of its own, because it draws or shuffles samples, is given the batches
 *     (groupCenterStep() draws none: without groupField it reads the batches).
 *     Without them only where the engine refuses them for this study, or
 *     where so few batches are shuffled that no low p can come out; then the
 *     example must print that it took samples "one by one". A permutation
 *     test does so whatever the folds are, as the page's does;
 *   - an outlier map leaves at least two samples or batches out: with one,
 *     each sample always meets the same model, and rounding is its spread.
 * An entry about a way of splitting is about splits of its own.
 */
async function callFaults(entry, given, done) {
  if (entry.fields.Stage === "splits") return [];
  const faults = new Set();
  const { cal, folds, whole } = given;
  const same = (a, b) => a === b || (a?.length > 0 && a.length === b?.length && typeof a !== "string" && Array.from(a).every((v, i) => v === b[i]));
  const alone = [];
  // The folds on screen as the first cross-validation of all samples made them. Several of them joined to one fold split no batch either.
  const onScreen = done.seen.find(({ name, args, result }) => name === "crossValidate" && args.find((arg) => arg instanceof pw.Dataset)?.rows === cal.rows && result?.foldIds)?.result.foldIds;
  const joins = (foldIds) => {
    const place = new Map();
    return Boolean(onScreen && foldIds?.length === onScreen.length) && Array.from(foldIds).every((fold, i) => (place.has(onScreen[i]) || place.set(onScreen[i], fold)) && place.get(onScreen[i]) === fold);
  };
  // Scans of one sample have one reference value, also when the references are changed or dealt out on purpose. (Made-up spectra have an axis of their own.)
  // (A scan may lack a value that another has: pls() leaves such rows out with missingY: "omit".)
  const steady = ({ responseNames: names, Y, groups }) => Y && names.every((_, j) => {
    const values = groups.map((name, i) => [name, Y[i * names.length + j]]).filter(([, v]) => !Number.isNaN(v));
    const found = new Map(values);
    return values.length > 0 && values.every(([name, v]) => found.get(name) === v);
  });
  if (whole && steady(cal)) {
    for (const { name, args } of done.seen) for (const rows of args.filter((arg) => arg instanceof pw.Dataset && arg.groups && arg.rows === cal.rows && arg.cols === cal.cols)) if (!steady(rows)) faults.add(`pw.${name}() is given references that differ between the scans of one batch, which are one sample`);
  }
  // Copies made from the spectra may train a model. What it is judged by are the spectra as measured.
  for (const { name, args, result } of done.seen) {
    const rows = args.find((arg) => arg instanceof pw.Dataset);
    if (name !== "crossValidate" || !rows || rows.rows <= cal.rows || !cal.ids.every((id, i) => rows.ids[i] === id)) continue;
    const errors = result.outOfFold.map((column) => Math.sqrt(cal.y.reduce((sum, y, i) => sum + (column[i] - y) ** 2, 0) / cal.rows));
    if (!done.text.includes(Math.min(...errors).toFixed(4))) faults.add(`pw.crossValidate() on ${rows.rows} rows: the example does not print the error of the ${cal.rows} spectra as measured (${Math.min(...errors).toFixed(4)})`);
  }
  // (an example may try whole batches first; what it shows is its last outlier map)
  const map = done.seen.filter(({ name }) => name === "mccvOutlierMap").at(-1);
  const still = map ? map.result.rows.filter(onlyRounding).length : 0;
  if (still) faults.add(`pw.mccvOutlierMap() gives ${still} samples a spread that is only rounding: each always meets the same model; leave at least 2 out`);
  const inBatches = cal.groups ? cal.groupNames().length > 1 : false;
  for (const { name, args } of done.seen) {
    const options = optionsIn(args);
    const rows = args.find((arg) => arg instanceof pw.Dataset);
    if (folded.test(name) && !(name === "permutationTest" && typeof args[0] === "function")) {
      const design = (name === "permutationTest" ? options.cv : options) ?? {};
      if (rows && rows.rows !== cal.rows) {
        if (whole && !design.foldIds && !design.splits && design.method !== "groups") faults.add(`pw.${name}() inside another cross-validation is given folds that can split a batch`);
        const parts = whole && (design.foldIds ? new Set(design.foldIds).size : design.method === "groups" ? rows.groupNames().length : 0);
        if (SEARCHES.includes(entry.name) && parts > MOST_FOLDS) faults.add(`pw.${name}() on a part of the study leaves out one batch at a time, ${parts} times for each model; divide the batches into about 5 folds`);
        if (whole && design.foldIds && rows.rows < cal.rows && !/one by one/.test(done.text) && new Set(rows.groups.map((group, i) => `${group}|${design.foldIds[i]}`)).size > new Set(rows.groups).size) faults.add(`pw.${name}() on a part of the study is given folds that split a batch`);
      } else if (design.method !== "groups") {
        const other = SPLIT.some((key) => (design[key] !== undefined || folds[key] !== undefined) && !same(design[key], folds[key])) || (folds.seed !== undefined && (design.splitSeed ?? design.seed) !== folds.seed);
        if (other && !joins(design.foldIds)) faults.add(`pw.${name}() is given folds of its own, which can split a batch; give it \`folds\`, the design on screen`);
      }
      if (name !== "permutationTest") continue;
    }
    if (!(name === "permutationTest" ? inBatches : whole) || name.startsWith("datasets.") || name === "groupCenterStep") continue;
    const key = (await optionsOf(entry, given, name)).find((option) => option === "groups" || option === "groupField");
    if (!key) continue;
    const value = options[key];
    const right = key === "groupField" ? value === cal.groupName : value === true || same(value, (rows ?? cal).groups);
    if (!value) alone.push([name, key]);
    else if (!right) faults.add(`pw.${name}() is given other batches in "${key}" than those on screen`);
    else if (name === "permutationTest" && cal.groupNames().length < MIN_GROUPS_EXCHANGED) faults.add(`pw.permutationTest() shuffles ${cal.groupNames().length} whole batches: they have too few orders for the p it prints (the page asks for ${MIN_GROUPS_EXCHANGED})`);
  }
  if (alone.length) {
    const extra = Object.fromEntries(alone.map(([name, key]) => [name, { [key]: key === "groups" ? true : cal.groupName }]));
    const few = cal.groupNames().length < MIN_GROUPS_EXCHANGED;
    const rest = alone.filter(([name]) => !(name === "permutationTest" && few));
    // (an outlier map skips a split that is too small for the model; then some samples are never judged, or always
    // by the same model. That is no reason where only one batch was left out)
    const batches = cal.groupNames().length;
    const twoOut = (args) => batches - Math.round(batches * (optionsIn(args).sampleFraction ?? 0.8)) >= 2;
    const cannot = ({ error, seen }) => error !== null || seen.some(({ name, args, result }) => name === "mccvOutlierMap" && result.rows.some((row) => row.testCount < 2 || (twoOut(args) && onlyRounding(row))));
    const refused = rest.length > 0 && cannot(await runSeen(pw, entry.code, given, (name) => extra[name]));
    const names = [...new Set((refused ? [] : rest).map(([name, key]) => `pw.${name}() is not told in "${key}" that batches are kept whole`))];
    for (const fault of names) faults.add(fault);
    if (!names.length && !/one by one/.test(done.text)) faults.add(`it takes single samples of batches that are kept whole and does not print so ("one by one")`);
  }
  return [...faults];
}

/** Examples whose parts of the study may share a batch, each with the reason. */
const SHARED = {
  MinMaxScaler: "it asks how far later readings leave the range of the first ones, in the order of the file, and judges no error",
  GLSW: "the filter learns the difference between two instruments, not the samples; the example says that the standards had better be others",
  PiecewiseDirectStandardization: "the same: it learns the way from one instrument to the other",
  stack: "the halves stand for two days with batches of their own; it joins them again and fits nothing",
};
/**
 * Run an example as runSeen() does, and note in `split` the batches of which
 * two parts of `cal`'s rows without a row in common, as one to fit and one to
 * judge, both hold scans. A single row, as for a plot, is no part.
 */
async function runParted(entry, given) {
  const { prototype } = pw.Dataset;
  const { take } = prototype;
  const { cal } = given;
  const parts = [];
  prototype.take = function (indices, ...more) {
    const list = Array.from(indices);
    if (cal.groups && this.rows === cal.rows && list.length > 1) parts.push(list);
    return take.call(this, indices, ...more);
  };
  try {
    const done = await runSeen(pw, entry.code, given);
    const split = new Set();
    for (const [k, one] of parts.entries()) {
      const batches = new Set(one.map((i) => cal.groups[i]));
      for (const other of parts.slice(k + 1)) if (!other.some((i) => one.includes(i))) for (const i of other) if (batches.has(cal.groups[i])) split.add(cal.groups[i]);
    }
    return { ...done, split: [...split] };
  } finally {
    prototype.take = take;
  }
}

/** Whether a study has what an entry needs. */
function fits({ fields }, given) {
  const { cal, fresh } = given;
  const needs = fields.Needs.split(", ");
  const has = {
    response: () => cal.y?.every(Number.isFinite),
    classes: () => Boolean(cal.classes),
    "something to predict": () => cal.y?.every(Number.isFinite) || Boolean(cal.classes),
    batches: () => Boolean(cal.groups),
    "new spectra": () => Boolean(fresh?.rows),
    "no negative values": () => cal.X.every((v) => v >= 0),
  };
  return needs.every((need) => has[need]?.() ?? true);
}

const NOT_A_VALUE = /\b(?:NaN|undefined|Infinity)\b/;
/** What is wrong with a run of an example. */
function runFaults({ expect }, done) {
  if (done.error) return [`${done.error.code ?? done.error.name}: ${done.error.message}`];
  const faults = expect.filter((pattern) => !pattern.test(done.text)).map((pattern) => `it does not print ${pattern}, but: ${done.text}`);
  if (NOT_A_VALUE.test(done.text)) faults.push(`it prints ${NOT_A_VALUE.exec(done.text)[0]}: ${done.text}`);
  for (const rows of done.tables) if (!rows?.length || rows.some((row) => Object.values(row).some((v) => v === undefined || Number.isNaN(v)))) faults.push("a table is empty or has an empty cell");
  for (const { x, y, ys = [y] } of done.plots) if (!x?.length || !ys.every((line) => line?.length === x.length && Array.from(line).every(Number.isFinite))) faults.push("a plot has a gap");
  for (const figure of done.figures) if (faultOf(figure)) faults.push(`the figure "${figure.title}" cannot be drawn: ${faultOf(figure)}`);
  const texts = done.saved.map(([, content]) => content);
  if (new Set(texts).size < texts.length) faults.push(`it saves one text under two names: ${done.saved.map(([name]) => name).join(", ")}`);
  return faults;
}

/** What the design measured on beer, SNV and 4 components: the numbers an example must print there, at the printed digits. */
const ON_BEER = {
  CLS: ["path 10 % longer: fractions off by up to 0.108, Q x 4270; with estimateScale 0.001, Q x 1", "5 % of something else: fractions off by up to 0.067, Q x 833; with estimateScale 0.015, Q x 122"],
  PACLS: ["0 shapes: RMSECV 2.5115", "1 shape: RMSECV 10.4799", "4 shapes: RMSECV 1.0774", "with a band of something new 15.8783; with its shape in augmentation 0.8845"],
  SBC: ["regularization 0: error 0.638", "regularization 0.0001: error 0.048, stated 0.0000", "analyte varies in the noise spectra: error 3.925"],
  asca: ["Temperature: 23.0 % of the variation", "Supplier: 0.7 % of the variation"],
  designSpaceMC: ["at 53 % of the settings; a future run does with 90 % probability at 39 %", "with only 43 %", '"mean" instead of "predictive": 46 %'],
  desirability: ["equal importance: Temperature 42, pH 6.6: yield 90.1, impurity 1.01, score 0.64", "impurity counts three times: Temperature 34, pH 6.8"],
  fitResponseSurface: ["Temperature 55, pH 6.4: 91.8; the mean lies between 91.2 and 92.4, one new run between 90.3 and 93.3"],
  joinSpectra: ["joined by RunID: 0.302 per half range of Temperature, 0.003 of pH; as measured: -0.150 and -0.001"],
  MultiwayPCA: ["half as fast: T² x 20.0, Q x 7.7", "a pause of 4 steps: T² x 0.3, Q x 3.6", "a new band at the end: T² x 0.0, Q x 2.7"],
  alignMeasurements: ["lag 0, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0.67", "lag 10, window 5: 7 of 10 samples adequate; scans and laboratory differ by 0.06", "lag 10, window 40: 8 of 10 samples adequate; scans and laboratory differ by 0.36"],
  kalmanFilter: ["Q 0.0001: error 0.08 while nothing changes, stated 0.06; 77 values", "Q 0.01: error 0.15 while nothing changes, stated 0.16; 7 values to follow the step; innovations² x 1.31", "0.16 before the gap, 0.35 at its end", "every value 0.5 too high: error 0.43, stated 0.16"],
  kalmanModel: ["randomWalk: at hour 12 17.1 (true 17); forecast for hour 21 17.1 +- 6.0", "constantVelocity: at hour 12 17.0 (true 17); forecast for hour 21 26.7 +- 4.0"],
  replayReferenceRun: ["your line only: error of the 6 judging samples 2.51", "results after 6 hours: error of the 6 judging samples 1.34; slope 1.00 from hour 0, 0.85 from hour 27.5", "as if known at once: error of the 6 judging samples 0.70"],
  variogram: ["values vary by 3.9 % of the mean", "the nugget says 1.2 %, with 2 distances 1.7 %", "every 12 minutes: error 2.3 %", "every 24 minutes: error 3.9 %", "neighbours differ by 23 %"],
  CanonicalCorrelationTransfer: ["0.0569 before", "3 components: error 0.0168, of which 0.0168 is lost"],
  TransferOrthogonalProjection: ['"means": the second instrument moves a prediction by 0.0115; RMSECV 1.1376', "by 0.0082; RMSECV 0.8406"],
  DynamicOrthogonalProjection: ["without DOP: error 5.3182", "2 directions: error 0.7152"],
  correctBias: ["their bias -5.4621; what chance alone explains: up to 1.03", "their slope 0.68; on the first instrument 0.68", "bias corrected 0.6958; slope and bias corrected 1.0358"],
  BiasCorrectedRegressor: ["bias only, robust: error of the others 0.6552; weight of the wrong one 0.00", "slope and bias, robust: error of the others 15.6137; weight of the wrong one 1.00"],
  DomainInvariantPLS: ["PLS as it is: error 3.8519", "regularization 0: error 0.7071", "regularization 1000: error 0.6573"],
  SpectralRegistration: ["where there are none: typically 0.551 points, 3 of 40 at the limit"],
  PiecewiseSpectralRegistration: ["peaks at 976 and 1194", "by the stretch: 0.00733; once aligned 0.00562"],
  LoadingSpaceStandardization: ["by 0.0528 against 30 degrees", "3 components: 0.0172; if the thermometer reads 5 degrees too low, 0.0255"],
  CARSSelector: ["kept 6 of 926", "RMSECV 0.4789 with 2 components; full spectrum 1.3014 with 3, at best 1.0892 with 7"],
  SplitConformalRegressor: ["+- 2.542 at 90 % coverage"],
  SIMCA: ["8 of 40 in the right class only"],
  permutationTest: ["observed RMSECV 1.1864, p = 0.010", "choosing it again in every shuffle is the honest test"],
  limitOfDetection: ["detection limit 3.076 to 4.321"],
  mccvOutlierMap: ["9 of 40 samples stand out"],
  design: ["18 runs, 10 effects"],
  // The filter takes away nearly all of a difference between two instruments; with the mean difference left in, 0.8046 stays.
  GLSW: ["without GLSW: the second instrument moves a prediction by 1.3922", "alpha 0.005: the second instrument moves a prediction by 0.0118"],
  // A window that suits 926 points: with 3 points the branches gave 1.9509, and the derivative alone with 5 gave 1.9970.
  ColumnTransformer: ["SNV alone: RMSECV 1.4463", "in the second half: RMSECV 0.8061"],
  FeatureUnion: ["derivative alone: RMSECV 0.5163"],
  Augmenter: ["copies kept with their original: RMSECV 1.1415"],
  bootstrapPCA: ["agrees with it by 0.99", "agrees with it by 0.51"],
  bootstrapPLS: ["as measured: 513 of 926 coefficients clear of zero one by one, 228 all together", "values of other samples: 426 of 926 coefficients clear of zero one by one, 8 all together", "all together 8 still are: so few prove nothing"],
  nestedValidate: ["best of 32 settings: RMSECV 0.7078 with derivative, components 6", "on samples it did not use: RMSECV 0.7540"],
  imputedCrossValidate: ["nothing missing: RMSECV 1.1864; the samples without a gap 1.3273", "filled with interpolate: RMSECV 1.6670; the samples without a gap 1.6758", "without that stretch in any sample: RMSECV 2.3648"],
  challengeModel: ["shift: downwards passes to -0.2, fails at -0.4; upwards passes to 0.2, fails at 0.4; at 0.8: 20 of 20 predictions too far off, 18 of them without an alarm; undisturbed, 4 of 20 raise one"],
  compareChallenges: ["RMSEP as measured: without preprocessing 0.8114, with it 0.9272", "without preprocessing is disqualified"],
  propagateSpectralUncertainty: ["predictions scatter by 0.3634: noise 0.0126, shift 0.3276, baseline 0.1609, gain 0.0000; RMSECV 1.1864"],
  pairedModelComparison: ["with a derivative: RMSECV 0.9310 instead of 1.1864; difference -0.2554, between -0.4344 and -0.1461"],
  pairedClassifierComparison: ["only PLS-DA right: 5; only k-NN right: 6; both 14, none 15 of 40 samples"],
  detectionPerformance: ["Youden's J, threshold 0.483: 5 of 7 found, 1 false alarm in 14", "the others: 5 of 6 found, 0 false alarms in 13", "at most 5 % false alarms, here 0 of 14, threshold 0.525: 3 of 7 found"],
  summarizeWorkflow: ["RMSEC 0.1379, RMSECV 1.1864; warnings: InfluentialAssaySuspects, GoodLeverageAnchorsPresent"],
  assessSpectralPrecision: ["Scan: SD 0.11, between 0.08 and 0.13", "Preparation: SD 0.49, between 0.27 and 0.69", "4 preparation(s) x 1 scan(s)"],
  fitNetAnalyteSignal: ["5 % of it: signal 0.052, 71.2 x the noise", "nothing in it, but something new: signal 0.052, 71.6 x the noise"],
  spectralDistance: ["as measured, euclidean: 7 of 40 find their own sample; 40 of 40 others are inside the limit", "as measured, spectral-angle: 16 of 40 find their own sample", "as measured, correlation: 40 of 40 find their own sample; 0 of 40 others are inside the limit"],
  scoreEllipse: ["components 1 and 2: 2 of 40 outside: C7, C32", "components 3 and 4: 4 of 40 outside: C1, C7, C29, C40", "not in the PCA: 2 of 40 outside the ellipse of components 1 and 2; 5 % would be 2.0"],
  latentDiagnostics: ["4 components: Q above the limit for 6 % of the samples in the fit and 15 of 40 left out, T² for 2; RMSECV 1.1864; a limit from the samples left out is 4.9 x as high", "10 components: Q above the limit for 6 % of the samples in the fit and 31 of 40 left out"],
  SpectralData: ["119 scans of 40 samples, averaged to 40 spectra; noise 0.58 % of the range of the data before, 0.34 % after"],
  "scores+ScoresPlot+addConfidenceEllipse": ["2 of 40 samples are outside the limit; 5 % would be 2.0", "the centres of lower half and upper half are 0.08 times the length of an ellipse apart"],
  "predicted+PredictedVsActualPlot": ["RMSEC 0.138, RMSECV 1.19: 8.6 times as large; slopes 1.00 and 0.78", "C7 is farthest off in cross-validation: 5.16 in place of 10.4"],
  "spectra+SpectraPlot": ["as measured: C7 lies farthest from the mean, 6.3 times as far as usual", "after SNV: C7 lies farthest from the mean, 6.3 times as far as usual"],
  subtractReference: ["dark forgotten, a white for each sample: absorbance off by up to 0.307, after SNV 0.113", "dark subtracted, only the first white: absorbance off by up to 0.097, after SNV 0.000"],
  FeatureSchema: ["tolerance 0.05 step refused; tolerance 0.45 step passes, spectra off by 1.8 %"],
  kernelTwoSampleTest: ["two halves of the calibration: p = 0.635", "moved by one point: p = 0.075 (20 against 20 samples", "the new spectra: p = 0.950 (40 against 20 samples"],
  MLR: ["4: 1.1864, 0.4234, 0.5409", "6 wavelengths: chosen in every fold 3.5956, once with all samples 2.1977; their SD 2.4383"],
  HuberPLS: ["4 of 40 samples given a wrong reference", "2 components, references as they are: PLS 3.0764, Huber PLS 4.0032; with the wrong ones: PLS 3.0961, Huber PLS 4.2694", "4 components, references as they are: PLS 1.1864, Huber PLS 1.3446; with the wrong ones: PLS 1.5977, Huber PLS 1.3124", "weight below 0.5: 3 of the 4 spectra with a wrong reference, 2 of the 36 others"],
  PLS: ["Original extract: RMSECV 0.5707 SD with 8 components in one model of both, from 28 of 40 samples; 0.5189 SD with 7 in one of its own, from 34", "made up: RMSECV 0.0974 SD with 1 component in one model of both, from 28 of 40 samples; 0.0976 SD with 1 in one of its own, from 33"],
  KernelPLS: ["PLS: RMSECV 1.0892 with 7 components; references bent on purpose 1.9229", "rbf, automatic width: RMSECV 1.2753", "rbf, 10 times as wide: RMSECV 0.6744 with 6; bent 1.1538"],
  "KNN regression": ["PLS: RMSECV 1.0892", "3 nearest: RMSECV 2.0394; predictions from 9.22 to 14.17", "references from 4.23 to 18.76"],
  LocallyWeightedPLS: ["references bent on purpose 1.9229", "localization 3: RMSECV 1.1091 with 4", "localization 0.3: RMSECV 1.2537 with 4; bent 1.5138"],
  LSSVM: ["linear, scale false: gamma 100 1.1681", "rbf, scale true: gamma 100 1.5500", "rbf 10 times as wide, scale false: gamma 100 1.5296, 10000 0.6828, 1000000 0.6650"],
  MultiBlockRegressor: ["second block alone: RMSECV 1.2914 and 1.2269", 'both, "unit-variance": RMSECV 1.4152 and 1.2231'],
  PredictionEnsemble: ["derivative: RMSECV 0.8328", "mean: RMSECV 1.0630", "weighted: RMSECV 0.9110; weights with all samples: raw 0.16, SNV 0.15, derivative 0.69"],
  SPORT: ["derivative alone: RMSECV 0.8328 with 4 components, 0.5163 at best of 6", "SNV 1 + derivative 3: RMSECV 0.5639"],
  modelContributions: ["put at 1016", "a band of 1 % of the height of the spectrum: T² 2.38 (limit 11.70), Q 0.0832 (limit 0.0970): no alarm", "a band of 2 % of the height of the spectrum: T² 2.05 (limit 11.70), Q 0.129 (limit 0.0970): Q above the limit", "43 % of Q lies within the band, its largest share at 2250", "compared with the usual share at each wavelength, the largest is at 1014"],
  DiscriminantAnalysis: ["40 spectra; the largest class for all of them: 14 right", "4 components: PLS-DA 18 right, LDA on PCA scores 26, QDA on PCA scores 24", "LDA on whole spectra (926 of 926 channels): 40 right in the calibration, 24 in cross-validation"],
  "RandomForest regression": ["random forest on 6 PCA scores: RMSECV 1.8454", "random forest on whole spectra: RMSECV 1.7443", "out-of-bag error 1.7096, from one fit; most useful at 1328 nm"],
  "RandomForest classification": ["40 spectra; the largest class for all of them: 14 right; PLS-DA: 19 at best with 1 to 6 components", "random forest: 20 right on whole spectra, 21 on 6 PCA scores", "17 of 40 right; the surest wrong one: C7, low, which 58 % of the votes call high"],
  "GradientBoosting regression": ["PLS: RMSECV 1.0892 with 7 components, at best of 10", "boosted trees on 6 PCA scores: RMSECV 1.3170 with 200 trees of depth 1", "on whole spectra: RMSECV 1.7386", "79 % of what the trees explain is by PC3"],
  "GradientBoosting classification": ["PLS-DA: 19 at best with 1 to 6 components", "boosted trees on 6 PCA scores: 19 right with depth 1, 19 with 2, 17 with 3; on whole spectra 19", "54 % after 10 stages, 89 % after 50"],
  SVMDA: ["40 spectra; the largest class for all of them: 14 right; PLS-DA: 19 at best with 1 to 5 components", "On 5 PCA scores: LDA 26 right", "linear: price 1 26, price 10 27, price 100 28 right", "rbf: price 1 24, price 10 29, price 100 28 right", "31 of 40 spectra draw the boundaries"],
  "KNN classification": ["PLS-DA: 19 at best with 1 to 4 components", "1 nearest: 17 right on whole spectra, 25 on 4 PCA scores", "9 nearest: 14 right on whole spectra, 22 on 4 PCA scores"],
  IndexSelector: ["40 spectra, reference values with an SD of 2.4383", "1 channel, at 1326: MLR 0.4424", "4 channels, at 630, 1094, 1556, 2020: MLR 2.5308", "all 926: PLS 1.3141 at best, with 9 components"],
  intervalSteps: ["all 400 to 2250: 1.1864 with SNV, 1.3557 without", "1144 to 1328: 0.1805 with SNV, 0.2110 without", "1330 to 1514: 0.9606 with SNV, 0.3040 without", "the lowest of 20 numbers"],
  plsSelectionWorkflow: ["vip: kept 93 of 926; stability 0.86, with references dealt out at random 0.60", "sr: kept 93 of 926; stability 0.69, with references dealt out at random 0.44"],
  selectionStability: ["1 wavelength: stability 0.19; its part of the spectrum 1.00; with references dealt out at random 0.12 and 0.67", "4 wavelengths: stability 0.37; its part of the spectrum 0.92", "chosen most often of 6: 2220 (82 %), 1322 (74 %)", "6 wavelengths: stability 0.33; its part of the spectrum 0.73; with references dealt out at random 0.20 and 0.82"],
  SRSelector: ["ratio above 1: 11 of 926", "PLS on all 926 wavelengths: 1.0892 at best of 10", "4 components: all 926 wavelengths 1.1864, the 93 with the highest ratio 0.8150"],
  CovSelSelector: ["the first 8, chosen with all samples: 440, 532, 1322, 2220", "4: 0.4234, 1.1864", "PLS at best 1.0892, with 7 components"],
  FoldPLSSelector: ["PLS on all 926 wavelengths: 1.0892 at best of 10", "4 components: all 1.1864; 93 chosen in every fold 0.7148, once with all samples 0.7707", "references dealt out at random: chosen in every fold 3.5479, once with all samples 2.5341; their SD 2.4383"],
  IntervalPLSSelector: ["PLS on all 926 wavelengths: 1.0892 at best of 10", "5 components: all 1.1034, intervals chosen in every fold 0.2099", "with all samples it keeps 1144 to 1514"],
  MCUVESelector: ["all 926 wavelengths: 1.0892 at best of 10, with 7 components", "mean above 1 SD (655 with all samples): 1.1581 at best", "the 93 most stable: 0.3099 at best"],
  RecursivePLSSelector: ["1.0892 at best of 10, with 7 components", "3 components in each round, 2 rounds: keeps 323 with all samples", "3 components in each round, 4 rounds: keeps 53 with all samples; chosen in every fold 0.6220 at best", "6 components in each round, 8 rounds: keeps 14 with all samples; chosen in every fold 0.8104 at best"],
  SPASelector: ["SNV, 4 wavelengths: SPA 2.4855, CovSel 0.4234; PLS on all 1.1864", "smoothed, then SNV, 6 wavelengths: SPA 0.4381, CovSel 0.3705; PLS on all 0.3750"],
  nextReferenceSample: ["6 with a reference: RMSEP 2.3889; 8 more at random 2.0483, chosen one by one 1.4583 (3 components)", "of the 20 new samples analyse T2 first"],
  parameterGrid: ["54 combinations, 48 after the filter", "SNV and PLS alone: RMSECV 1.0921 with 6 components; the best of the 48: 0.2497", "Its window and its number of components stand at an end of the list"],
  plsdaPathSearch: ["the largest class for all of them: 14 right", "no preprocessing: balanced accuracy 0.45 at best", "the best of these 30 tries: 24 right", "on the folds on screen: balanced accuracy 0.45 at best without preprocessing, 0.60 for the best of the tries", "the search as a whole, on samples it did not see: 22 right, balanced accuracy 0.55"],
  randomSearch: ["SNV and PLS alone: RMSECV 1.0921 at best", "seed 2300: 0.4682", "seed 1: 0.2499", "seed 2: 0.2943", "on the folds on screen: SNV and PLS alone 1.0921 at best; the winner of seed 2300 0.4682; the search as a whole, on samples it did not see: 0.4682", "Every part of the samples chose the winner too"],
  sampleParameters: ["SNV and PLS alone: RMSECV 1.0921 at best; smoothed first, the best of 20: 0.2961 with lambda 1e+3 and 6 components"],
  screeningPlan: ["18 recipes in all, 17 without autoscaling alone", "SavGol(W=47,P=2,D=1) -> SNV -> AutoScale", "102 models to compare"],
  screenPLS: ["SNV and PLS alone: RMSECV 1.0921 at best", "252 models; chosen: SavGol(W=93,P=2,D=1) -> SNV -> AutoScale, 5 components: RMSECV 0.1964, 1.74 times RMSEC", "on the folds on screen: SNV and PLS alone 1.0921 at best; the chosen model 0.1964; the screen as a whole, on samples it did not see: 0.2193"],
  screenPLSDA: ["the largest class for all of them: 14 right; SNV and PLS-DA alone: 19 at best", "252 models; chosen: AutoScale, 1 component: 29 right, balanced error 0.28", "on the folds on screen: SNV and PLS-DA alone 19 right at best; the chosen model 29; the screen as a whole, on samples it did not see: 26 right"],
  selectAssayBatch: ["6 with a reference: RMSEP 2.3889; 8 more at random 2.0483, by Kennard-Stone 1.4330, as a batch 1.3668 (3 components)"],
  stepGrid: ["18 combinations, 12 steps", "SNV alone: RMSECV 1.0921 with 6 components", "then window 93, polynomial order 2, derivative 0: 0.2497 with 6 components", "Its window and its number of components stand at an end of the list"],
  plsInnerRelations: ["component 3: r 0.99, a curve explains 0 % of the rest; references bent on purpose: r 0.93, a curve explains 72 % of the rest", "by chance a curve explains about 3 % of the rest, with 40 samples"],
};
/** What each example that judges classes says of a class that lies whole in one fold; `unit` is what it takes two of. */
const UNSEEN = "all spectra of such a class lie in one fold, and the model that judges them has never seen it, so none can be right. It takes at least two";
const unseen = (names, unit) => ({
  ...Object.fromEntries(["DiscriminantAnalysis", "KNN classification", "SVMDA", "RandomForest classification", "GradientBoosting classification", "SIMCA", "plsdaPathSearch", "pairedClassifierComparison"].map((name) => [name, [`${names}: ${UNSEEN} ${unit} of a class`]])),
  screenPLSDA: [`no screen. ${names}: ${UNSEEN} ${unit} of a class`],
});
/** What an example must print on a study that leaves it little to show, so that it says so. */
const ON_LITTLE = {
  "beer, one class of a single sample": { ...unseen("special", "samples"), SIMCA: [`special: ${UNSEEN} samples of a class`, "these folds cannot judge it"] },
  // (here the question is whether a sample is of class A; the others are in two batches)
  "whole: each class one batch": { ...unseen("class A, class B, class C", "batches"), confusion: [`class A, class B, class C: ${UNSEEN} batches of a class`], DetectionPerformancePlot: [`no curve. class A, class B, class C: ${UNSEEN} batches of a class`], detectionPerformance: [`no threshold. class A: ${UNSEEN} batches of a class`] },
  "whole: each of two classes one batch": { ...unseen("class A, class B", "batches"), confusion: [`class A, class B: ${UNSEEN} batches of a class`], DetectionPerformancePlot: [`no curve. class A, class B: ${UNSEEN} batches of a class`], detectionPerformance: [`no threshold. class A, class B: ${UNSEEN} batches of a class`], DiscriminantAnalysis: [`class A, class B: ${UNSEEN} batches of a class`, "one of the training sets holds a single class", "20 right in the calibration, unknown in cross-validation"], SVMDA: [`class A, class B: ${UNSEEN} batches of a class`, "one of the training sets holds a single class"], "GradientBoosting classification": [`class A, class B: ${UNSEEN} batches of a class`, "cannot be judged on these folds"] },
  "24x3 filter instrument": { ColumnTransformer: ["whose derivative is 0"] },
  "24x4 filter instrument": { ColumnTransformer: ["whose derivative is 0"], modelContributions: ["Q is 0: the model has as many components"] },
  "24x5 filter instrument": { ColumnTransformer: ["a derivative in the second half"] },
  "24x40 a single batch": { GroupCenter: ["all samples are of one batch, batch 1"] },
  "6x40, 3 test": { correctBias: ["what chance alone explains: unknown, fewer than 3"], BiasCorrectedRegressor: ["of 2 new values nobody can tell which one is wrong"] },
  "24x6 filter instrument": { SpectralRegistration: ["shifts found where there are none"] },
  "24x5 uneven axis": { SpectralRegistration: ["5 channels are too few"] },
  "whole: 4 samples scanned 6 times": { OSC: ["is unknown in the samples of the fit and unknown in the others"], correctBias: ["with reference values: 1; others that judge: 1", "explains: unknown, fewer than 3"], MLR: ["4 batches are too few to deal out"], bootstrapPLS: ["values of other samples: 4 batches are too few to deal out"], selectionStability: ["at random unknown, too few batches"] },
  "whole: 7 samples scanned 4 times": { correctBias: ["with reference values: 2; others that judge: 2", "explains: unknown, fewer than 3"], DynamicOrthogonalProjection: ["batches: 3 for the calibration, 2 new with reference values, 2 that judge"], plsInnerRelations: ["by chance a curve explains about 20 % of the rest, with 7 batches"], HuberPLS: ["1 of 7 batches given a wrong reference", "of the 4 spectra with a wrong reference"] },
  "whole: 6 equal batches": { kernelTwoSampleTest: ["(3 against 3 batches, the largest difference there can be gives about 0.100)"] },
  "beer 1100-1328 nm": { challengeModel: ["the smallest shift fails already"] },
  "30x60 two classes in turn": { detectionPerformance: ["8 of 8 found, 0 false alarms in 8 among the samples that chose it", "the others: 7 of 7 found"] },
  "one sample of the first class": { detectionPerformance: ["too few: 1 of the first class and 29 of the others"] },
  "one sample of the others": { detectionPerformance: ["too few: 29 of the first class and 1 of the others"] },
  "two samples of the others": { detectionPerformance: ["0 false alarms in 1 among the samples that chose it"] },
  "two samples of the first class": { detectionPerformance: ["no threshold with so few finds one: 0 of 1 found"] },
  "two samples of the first class in one fold": { detectionPerformance: [`no threshold. good: ${UNSEEN} samples of a class`] },
  "two samples of the others in one fold": { detectionPerformance: [`no threshold. bad: ${UNSEEN} samples of a class`] },
  "classes that the spectra do not tell": { detectionPerformance: ["Youden's J, no threshold does better than never raising an alarm, so this score does not tell the two kinds apart: 0 of "] },
  "whole: 3 batches": { correctBias: ["samples of the second instrument with reference values: 7 from 3 batches; others that judge: 7 from 3 batches"], DynamicOrthogonalProjection: ["samples: 16 from 3 batches for the calibration, 7 from 3 batches new with reference values, 7 from 3 batches that judge"] },
  "whole: 2 batches": { plsInnerRelations: ["an unknown share: fewer than 3 batches"], PACLS: ["divided one by one to choose the number of shapes"] },
  "whole: 2 samples scanned 6 and 2 times": { correctBias: ["; slope and bias corrected unknown"], BiasCorrectedRegressor: ["only its bias can be corrected"] },
  "whole: a single scan first": { CanonicalCorrelationTransfer: ["one by one"], TransferOrthogonalProjection: ["one by one"], LoadingSpaceStandardization: ["one by one"] },
};

/** An example that cross-validates classes and is not asked above what it says of a class that a training set lacks. */
const unseenFaults = ({ name, fields, code }) =>
  /\bclasses\b/.test(fields.Needs) && /(?<![.\w$])folds(?![\w$:])/.test(bare(code)) ? ["whole: each class one batch", "whole: each of two classes one batch"].filter((study) => !ON_LITTLE[study][name]?.some((text) => text.includes(UNSEEN))).map((study) => `${name}: nothing holds what it says on "${study.slice(7)}"`) : [];

const all = studies(pw);
/** Beer without its references: for what says it needs none. */
all["beer without references"] = asNew(pw, all.beer);
/** Instruments with a few filters, and a study in raw counts. */
for (const cols of [3, 4, 5, 6, 7]) all[`24x${cols} filter instrument`] = synthetic(pw, { cols, test: 4 });
all["24x40 counts"] = ((study) => new pw.Dataset({ ...study, X: study.X.map((v) => Math.max(1, Math.round(1e4 * v + 500))) }))(synthetic(pw, { test: 4 }));
/** Five filters at uneven distances. */
all["24x5 uneven axis"] = new pw.Dataset({ ...synthetic(pw, { cols: 5, test: 4, falling: false }), axis: Float64Array.of(1445, 1680, 1722, 1759, 1818) });
/** The fewest calibration samples the page takes. */
all["6x40, 3 test"] = synthetic(pw, { rows: 6, test: 3 });
/** A batch column in which every sample has the same batch. */
all["24x40 a single batch"] = synthetic(pw, { batches: 1, test: 4 });
/** Two classes that follow each other in turn, as good and bad samples in a file: no division by odd and even rows holds both. */
all["30x60 two classes in turn"] = synthetic(pw, { rows: 30, cols: 60, classes: 2, test: 4 });
/** Studies for one entry only, which others refuse for good reason: classes of one or two samples. */
const rare = (hit) => new pw.Dataset({ ...synthetic(pw, { rows: 30, cols: 60, classes: 2 }), classes: Array.from({ length: 30 }, (_, i) => (hit(i) ? "good" : "bad")) });
const ODD = {
  detectionPerformance: {
    "one sample of the first class": rare((i) => i === 0),
    "one sample of the others": rare((i) => i !== 7),
    "two samples of the first class": rare((i) => i === 0 || i === 6),
    "two samples of the others": rare((i) => i !== 1 && i !== 7),
    // (the folds are every fifth sample)
    "two samples of the first class in one fold": rare((i) => i === 0 || i === 5),
    "two samples of the others in one fold": rare((i) => i !== 1 && i !== 6),
    // (every third sample: the score puts none of them above the others)
    "classes that the spectra do not tell": rare((i) => i % 3 === 0),
  },
  challengeModel: {
    // The channels lie 125 cm-1 apart at one end and 4 at the other.
    "beer over wavenumbers": new pw.Dataset({ ...all.beer, axis: all.beer.axis.map((nm) => 1e7 / nm), axisUnit: "cm-1" }),
  },
};
/** Classes without references: one class is a single sample, which only one fold can show. */
all["beer, one class of a single sample"] = ((study) => new pw.Dataset({ ...study, y: new Float64Array(study.rows).fill(NaN), classes: study.classes.map((name, i) => (i === study.roles.indexOf("calibration") ? "special" : name)) }))(all["beer classes"]);
/** The model on screen with that many components, or as many as the channels allow. */
const upTo = (study, components) => ({ model: pw.pls({ components: Math.min(components, study.cols - 1) }) });
/** Every study an entry fits, as [name, study]: one for an entry that uses none of the study. */
const studiesFor = (entry, given = (study) => setting(pw, study, upTo(study, 4))) => {
  const fitting = Object.entries({ ...all, ...ODD[entry.name] }).filter(([, study]) => fits(entry, given(study)));
  return /\b(?:cal|fresh|template)\b/.test(bare(entry.code)) ? fitting : fitting.slice(0, 1);
};

/** Run an entry's example on every study it fits. Returns { runs, faults }. */
async function studyFaults(entry, told = null) {
  const faults = [];
  const fitting = studiesFor(entry);
  if (!fitting.length) faults.push(`${entry.name}: it fits none of the studies`);
  for (const [name, study] of fitting) {
    const done = await run(pw, entry.code, setting(pw, study, upTo(study, 4)));
    const wrong = runFaults(entry, done);
    if (study === all.beer || (/\bclasses\b/.test(entry.fields.Needs) && study === all["beer classes"])) for (const text of ON_BEER[entry.name] ?? []) if (!done.text.includes(text)) wrong.push(`on beer it prints not "${text}", but: ${done.text}`);
    for (const text of ON_LITTLE[name]?.[entry.name] ?? []) if (!done.text.includes(text)) wrong.push(`it prints not "${text}", but: ${done.text}`);
    faults.push(...wrong.map((what) => `${entry.name} on ${name}: ${what}`));
    told?.(`${wrong.length ? "FAIL" : "ok  "} ${name}, ${done.ms.toFixed(0)} ms\n       ${wrong.concat(done.text).join("\n").replace(/\n/g, "\n       ")}`);
  }
  return { runs: fitting.length, faults };
}

/** The designs of cross-validation the page writes. */
async function pageDesigns(cal) {
  const { foldIds } = await pw.makeSplits(cal, { method: "group", groups: true, numFolds: 4, seed: 7201 });
  return {
    "whole batches": [{ foldIds }, true],
    "one batch at a time": [{ method: "groups" }, true],
    venetian: [{ method: "venetian", folds: 5, blockSize: 1 }, false],
    "venetian with 2 folds": [{ method: "venetian", folds: 2, blockSize: 1 }, false], // every second sample is one fold
    "at random": [{ method: "kfold", folds: 5, seed: 7201 }, false],
    "one at a time": [{ method: "loo" }, false],
  };
}

/**
 * Examples on each of those designs, and on studies with few batches, or of
 * unequal size, that are kept whole; with what they call. One that uses
 * neither the design nor `whole` nor the batches, nor takes a part of the
 * rows, runs once, with batches kept whole.
 * Returns { runs, faults }.
 */
async function designFaults(entry, inBatches) {
  const faults = [];
  let runs = 0;
  if (!/\b(?:cal|fresh|template)\b/.test(bare(entry.code))) return { runs, faults };
  const uses = /(?<![.\w$])(?:folds|whole|cal\.groups)(?![\w$:])|\.(?:take|select)\(cal\./.test(bare(entry.code));
  const kind = /\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response";
  const cases = Object.entries(await pageDesigns(inBatches[kind].role("calibration"))).map(([name, design]) => [name, inBatches[kind], ...design]);
  for (const [name, sizes] of Object.entries(kind === "classes" ? FEW : { ...FEW, ...REPEATS })) {
    const study = few[kind][name];
    const { foldIds } = await pw.makeSplits(study.role("calibration"), { method: "group", groups: true, numFolds: 2, seed: 7201 });
    // (without one of two samples a single content is left, which CARS and others refuse; only what divides the batches itself has another way)
    if (name === TWO && !ALONE.includes(entry.name)) continue;
    cases.push([`one batch at a time, ${name} (${sizes})`, study, { method: "groups" }, true], [`2 folds of whole batches, ${name} (${sizes})`, study, { foldIds }, true], [`venetian, ${name} (${sizes})`, study, { method: "venetian", folds: 5, blockSize: 1 }, false]);
  }
  if (kind === "classes") cases.push(["one batch at a time, each class one batch (10,10,10)", oneBatchEach(3), { method: "groups" }, true], ["one batch at a time, each of two classes one batch (10,10)", oneBatchEach(2), { method: "groups" }, true]);
  // (a search that is repeated on parts of the samples: with many batches it may not leave out one at a time there)
  if (SEARCHES.includes(entry.name)) cases.push(["one batch at a time, many batches (24 x 2)", many[kind], { method: "groups" }, true]);
  for (const [name, study, folds, whole] of uses ? cases : cases.slice(0, 1)) {
    // The model on screen has no more components than the page allows: the rows of the smallest training set.
    const cal = study.role("calibration");
    const parts = folds.foldIds ?? (whole ? cal.groups : null);
    const smallest = parts ? cal.rows - Math.max(...[...new Set(parts)].map((part) => parts.filter((other) => other === part).length)) : cal.rows;
    const sizes = name.split(", ")[1]?.split(" (")[0];
    const given = setting(pw, study, { model: pw.pls({ components: Math.min(LARGER[sizes] ?? 3, smallest) }), folds, whole });
    const done = await runParted(entry, given);
    runs++;
    const parted = whole && done.split.length && !(entry.name in SHARED) && !/one by one/.test(done.text) ? [`it fits on one part and judges on another, and both hold scans of ${done.split[0]}, which is kept whole`] : [];
    const little = (whole ? ON_LITTLE[`whole: ${sizes}`]?.[entry.name] ?? [] : []).filter((text) => !done.text.includes(text)).map((text) => `it prints not "${text}", but: ${done.text}`);
    const silent = !whole && WARNS.includes(entry.name) && !done.error && study.role("calibration").groupNames().length > 1 && !TOO_GOOD.test(done.text) ? ["the folds divide batches, and it does not say that its numbers are then too good"] : [];
    faults.push(...runFaults(entry, done).concat(parted, little, silent, done.error ? [] : await callFaults(entry, given, done)).map((what) => `${entry.name}, cross-validation ${name}: ${what}`));
  }
  // One batch cannot be left out whole. The page refuses that; an example that divides the batches itself still says what it does.
  if (ALONE.includes(entry.name)) {
    const done = await run(pw, entry.code, setting(pw, all["24x40 a single batch"], { model: pw.pls({ components: 3 }), whole: true }));
    runs++;
    faults.push(...runFaults(entry, done).concat(done.error || /one by one/.test(done.text) ? [] : [`it does not print that the samples are divided one by one: ${done.text}`]).map((what) => `${entry.name}, a single batch kept whole: ${what}`));
  }
  return { runs, faults };
}

/** The model on screen: an example that uses it runs with each model it says it takes and is refused with the others. Returns { runs, faults }. */
async function modelFaults(entry, study) {
  const faults = [];
  let runs = 0;
  if (!entry.models) return { runs, faults };
  const classes = /\bclasses\b/.test(entry.fields.Needs);
  const { cal } = setting(pw, study[classes ? "classes" : "response"]);
  const spectra = Array.from({ length: 2 }, (_, i) => Array.from(cal.X.subarray(i * cal.cols, (i + 1) * cal.cols)));
  const models = classes
    ? { plsda: pw.plsda({ components: 2 }), simca: pw.simca(), knn: pw.knn(), discriminantAnalysis: pw.discriminantAnalysis() }
    : { pls: pw.pls({ components: 3 }), pcr: pw.pcr({ components: 3 }), mlr: pw.mlr(), huberPls: pw.huberPls(), kernelPls: pw.kernelPls(), locallyWeightedPls: pw.locallyWeightedPls(), lssvm: pw.lssvm(), knnRegression: pw.knnRegression(), sport: pw.sport({ views: [[]], components: [2] }), cls: pw.cls({ pureSpectra: spectra }) };
  for (const [name, model] of Object.entries(models)) {
    const given = setting(pw, study[classes ? "classes" : "response"], { model });
    const says = Array.isArray(entry.models) ? entry.models.includes(model.op) : planOf(given.template, entry.models, { got: "", what: "", k: 0 }).refusal === null;
    const wrong = runFaults(entry, await run(pw, entry.code, given));
    runs++;
    if (says && wrong.length) faults.push(`${entry.name} with ${name}: ${wrong.join("; ")}`);
    if (!says && !wrong.length) faults.push(`${entry.name} runs with ${name} too, which its "Model" leaves out`);
  }
  return { runs, faults };
}

/**
 * PACLS judges half of the samples: their reference values may not choose the
 * number of its shapes. The example runs with those values as they are and
 * with others; the last three models, which are judged, must be the same.
 */
async function judgedFaults(entry) {
  const faults = [];
  for (let seed = 1; seed <= 6; seed++) {
    const study = synthetic(pw, { rows: 20, seed });
    const other = new pw.Dataset({ ...study, y: study.y.map((v, i) => (i % 2 ? 15 - v : v)) });
    const shapes = [];
    for (const rows of [study, other]) {
      const { seen, error } = await runSeen(pw, entry.code, setting(pw, rows));
      if (error) throw error;
      shapes.push(seen.filter(({ name }) => name === "pacls").slice(-3).map(({ args }) => args[0].numResidualComponents).join());
    }
    if (shapes[0] !== shapes[1]) faults.push(`${entry.name}: the reference values of the half that judges change the model that is judged (${shapes.join(" and ")} shapes, seed ${seed})`);
  }
  return faults;
}

/**
 * ... and what PACLS prints as chosen was chosen: the half that makes the
 * model compared several numbers of shapes, whatever the folds on screen, and
 * the judged models have the best of them. With 2 venetian folds, and with 2
 * batches, that half lies in a single fold on screen.
 */
async function chosenFaults(entry) {
  const faults = [];
  const cases = { "beer, 2 venetian folds": [all.beer, { folds: { method: "venetian", folds: 2, blockSize: 1 } }], "2 whole batches": [few.response["2 batches"], { folds: { method: "groups" }, whole: true }], beer: [all.beer, {}] };
  for (const [name, [study, more]] of Object.entries(cases)) {
    const given = setting(pw, study, more);
    const { seen, error, text } = await runSeen(pw, entry.code, given);
    if (error) {
      faults.push(`${entry.name} on ${name}: ${error.message}`);
      continue;
    }
    const compared = seen.filter(({ name, args }) => name === "crossValidate" && args[1].rows < given.cal.rows).map(({ result }) => result.rmse);
    const used = seen.filter(({ name }) => name === "pacls").slice(-3).map(({ args }) => args[0].numResidualComponents);
    const best = compared.indexOf(Math.min(...compared));
    if (compared.length < 2) faults.push(`${entry.name} on ${name}: the half that makes the model compares no numbers of shapes, and ${used[0]} is taken`);
    else if (used.some((shapes) => shapes !== best) || !text.includes(`chooses ${best} shape`)) faults.push(`${entry.name} on ${name}: ${best} shapes are best on the half that makes the model; the judged models have ${used.join()}`);
  }
  return faults;
}

/**
 * A search that is judged as a whole joins more than 5 folds on screen to 5.
 * What it prints beside that number, plain PLS and the winner, comes from the
 * same joined folds, and it says that they are joined. The random search says
 * that its last two numbers are the same when they are, and only then.
 */
async function joinedFaults(entry) {
  const faults = [];
  const classes = /\bclasses\b/.test(entry.fields.Needs);
  const ten = { method: "venetian", folds: 10, blockSize: 1 };
  const [good, batches] = classes ? ["beer classes", few.classes["7 equal batches"]] : ["beer 1100-1328 nm", inBatches.response];
  const cases = { "10 venetian folds": [all[good], { folds: ten }], "one sample at a time": [all[good], { folds: { method: "loo" } }], "one batch at a time": [batches, { folds: { method: "groups" }, whole: true }] };
  // (here each part of the samples chooses the same settings, but not those of the winner)
  if (entry.name === "randomSearch") Object.assign(cases, { "beer, 10 venetian folds": [all.beer, { folds: ten }], "parts that agree on another winner": [synthetic(pw, { rows: 20, cols: 24, test: 4, seed: 28 }), { folds: ten }] });
  for (const [name, [study, more]] of Object.entries(cases)) {
    const given = setting(pw, study, more);
    const { cal, folds } = given;
    const { seen, error, text } = await runSeen(pw, entry.code, given);
    if (error) {
      faults.push(`${entry.name}, ${name}: ${error.message}`);
      continue;
    }
    if (entry.name === "nestedValidate") {
      // Both of its numbers come from the joined folds, and it says that they are joined.
      const { foldIds } = await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, folds);
      const split = { foldIds: foldIds.map((fold) => fold % 5) };
      const [make, , rows] = seen.find((call) => call.name === "gridSearch").args;
      const { result } = seen.find((call) => call.name === "nestedValidate");
      const lowest = await pw.gridSearch(make, seen.find((call) => call.name === "gridSearch").args[1], rows, split);
      const said = [`the ${new Set(foldIds).size} folds on screen are joined to 5`, `RMSECV ${lowest.bestScore.toFixed(4)} with `, `did not use: RMSECV ${result.score.toFixed(4)}`].filter((one) => !text.includes(one));
      if (said.length || result.outerFolds.length !== 5) faults.push(`${entry.name}, ${name}: with the folds joined it prints not "${said.join('", "')}", and leaves out ${result.outerFolds.length} folds: ${text}`);
      continue;
    }
    const plain = (components) => pw.pipeline(pw.snv(), classes ? pw.plsda({ components }) : pw.pls({ components }));
    const onScreen = (await pw.crossValidate(plain(1), cal, folds)).foldIds;
    const split = { foldIds: onScreen.map((fold) => fold % 5) };
    const { args, result } = seen.find((call) => call.name === entry.name);
    const right = ({ labels }) => labels.filter((label, i) => label === cal.classes[i]).length;
    const best = {
      randomSearch: async () => (await pw.crossValidate(args[0](result.bestParameters), cal, split)).rmse.toFixed(4),
      screenPLS: async () => (await pw.screenPLS(...args.slice(0, 3), { ...split, refit: false })).models[result.bestModelId].rmsecv.toFixed(4),
      plsdaPathSearch: async () => (await pw.plsdaPathSearch(...args.slice(0, 3), { ...split, refit: false })).results[result.bestIndex].selectionScore.toFixed(2),
      screenPLSDA: async () => String(Math.round((await pw.screenPLSDA(...args.slice(0, 3), { ...split, refit: false })).models[result.bestModelId].accuracyCV * cal.rows)),
    };
    const alone = {
      plsdaPathSearch: async () => (await pw.plsdaPathSearch([[]], args[1], cal, { ...split, refit: false })).bestScore.toFixed(2),
      screenPLSDA: async () => String(Math.max(...(await Promise.all(args[1].map(async (k) => right((await pw.crossValidate(plain(k), cal, split)).predictions)))))),
    };
    const lowest = async () => Math.min(...(await pw.crossValidate(plain(6), cal, split)).rmsecv).toFixed(4);
    const line = text.split("\n").find((one) => one.startsWith(`on the ${new Set(onScreen).size} folds on screen, joined to 5: `)) ?? "";
    const [first, second, last] = line.replace(/.*?joined to 5: /, "").replace("seed 2300", "").match(/\d+(?:\.\d+)?/g) ?? [];
    const should = [await (alone[entry.name] ?? lowest)(), await best[entry.name]()];
    if (first !== should[0] || second !== should[1]) faults.push(`${entry.name}, ${name}: beside the search as a whole it prints ${first} and ${second}; on the joined folds they are ${should.join(" and ")}: ${text}`);
    if (entry.name === "randomSearch" && /the last two numbers are the same/.test(text) !== (second === last)) faults.push(`${entry.name}, ${name}: ${second} and ${last} are ${second === last ? "" : "not "}the same, and the example says otherwise: ${text}`);
  }
  if (classes) {
    // Two samples of a class, each alone in its fold, meet in one when the folds are joined.
    const study = synthetic(pw, { rows: 20, cols: 24, classes: 2, test: 4, seed: 2 });
    const first = study.roles.indexOf("calibration");
    const pair = new pw.Dataset({ ...study, classes: study.classes.map((name, i) => (i === first || i === first + 5 ? "special" : name)) });
    const { text, error } = await run(pw, entry.code, setting(pw, pair, { folds: { method: "loo" } }));
    if (error || !/special: once the folds are joined, all spectra of such a class lie in one/.test(text)) faults.push(`${entry.name}: it does not say that the joined folds leave a class out: ${error?.message ?? text}`);
    // In two folds after joining, one sample of the class is left when a fold is taken out: too few for the screen, which divides the rest again. Three are enough.
    if (entry.name === "screenPLSDA") {
      for (const [size, says] of [[2, /special: .*takes at least three samples of a class, in different folds also once many folds are joined to 5/], [3, /the screen as a whole, on samples it did not see: \d+ right/]]) {
        const some = new pw.Dataset({ ...study, classes: study.classes.map((name, i) => (i >= first && i < first + size ? "special" : name)) });
        const done = await run(pw, entry.code, setting(pw, some, { folds: { method: "loo" } }));
        if (done.error || !says.test(done.text)) faults.push(`${entry.name}, ${size} samples of a class: it does not print ${says}: ${done.error?.message ?? done.text}`);
      }
      // Three batches of a class in three of the joined folds: two are left, and they go to different folds, also where every batch holds several classes.
      const twelve = synthetic(pw, { rows: 36, cols: 24, classes: 2, batches: Array(12).fill(3), seed: 2 });
      const inThree = (i) => [0, 1, 7].includes(Math.floor(i / 3));
      for (const [kind, of, says] of [
        ["whole batches", (i) => (inThree(i) ? "special" : `class ${"AB"[Math.floor(i / 3) % 2]}`), /the screen as a whole, on samples it did not see: \d+ right/],
        ["one scan in each of three batches", (i) => (i % 3 === 0 ? "class A" : i % 3 === 2 && inThree(i) ? "special" : "class B"), /the screen as a whole, on samples it did not see: \d+ right/],
      ]) {
        const done = await run(pw, entry.code, setting(pw, new pw.Dataset({ ...twelve, classes: twelve.classes.map((_, i) => of(i)) }), { folds: { method: "groups" }, whole: true }));
        if (done.error || !says.test(done.text)) faults.push(`${entry.name}, a class of ${kind} out of 12: it does not print ${says}: ${done.error?.message ?? done.text}`);
      }
    }
  }
  return faults;
}

/** Whole batches of which one is a single scan, or a single batch: too small to judge, which the example says before the engine does. */
const TOO_SMALL = { nestedValidate: [[[1, 5], [1, 1]], /^too few batches: a search needs/m], detectionPerformance: [[[1, 9], [10]], /^too few: 1 of the first class and 9 of the others/m] };
async function smallFaults(entry) {
  const [layouts, says] = TOO_SMALL[entry.name];
  const faults = [];
  for (const batches of layouts) {
    const study = synthetic(pw, { rows: batches.reduce((a, b) => a + b), batches, classes: 2, test: 4, seed: 2 });
    const { text, error } = await run(pw, entry.code, setting(pw, new pw.Dataset({ ...study, classes: study.ids.map((_, i) => (i ? "bad" : "good")) }), { folds: { method: "groups" }, whole: true }));
    if (error || !says.test(text)) faults.push(`${entry.name}, whole batches of ${batches.join(" and ")}: it does not print ${says}: ${error?.message ?? text}`);
  }
  return faults;
}
/** Where bootstrapPLS shows values of other samples, no sample has its own, also with very few of them. */
async function keptFaults(entry) {
  const faults = [];
  for (const rows of [5, 6, 8]) {
    const given = setting(pw, synthetic(pw, { rows, test: 4, seed: 2 }), { model: pw.pls({ components: 1 }) });
    const { seen, error, text } = await runSeen(pw, entry.code, given);
    const calls = seen.filter(({ name }) => name === "bootstrapPLS").map(({ args }) => args[1].y);
    const kept = calls[1]?.filter((v, i) => v === given.cal.y[i]).length;
    if (error || kept !== 0) faults.push(`${entry.name} on ${rows} samples: ${kept} keep their own value: ${error?.message ?? text}`);
  }
  return faults;
}

/** What is explained was an alarm: the example names a place of T² only when T² is above its limit, and one of Q only when Q is. */
async function explainedFaults(entry) {
  const faults = [];
  for (const [name, study] of [["beer", all.beer], ["beer 1100-1328 nm", all["beer 1100-1328 nm"]], ["24x40", all["24x40 batches, falling axis"]]]) {
    for (const components of [1, 4, 10, 17]) {
      const { text, error } = await run(pw, entry.code, setting(pw, study, { model: pw.pls({ components }) }));
      const above = /: (T²)?(?: and )?(Q)? above the limit$/m.exec(text) ?? [];
      if (error || Boolean(above[1]) !== /largest share of T²/.test(text) || Boolean(above[2]) !== /of Q lies within the band/.test(text)) faults.push(`${entry.name} on ${name}, ${components} components: ${error?.message ?? `it explains something else than what is above its limit: ${text}`}`);
    }
  }
  return faults;
}

const inBatches = { response: synthetic(pw, { rows: 32, batches: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 60, classes: 3, batches: 5, test: 4 }) };
/** Batches kept whole as they come: their sizes. (With this seed CARS keeps a single wavelength in some folds.) */
const FEW = { "7 equal batches": [5, 5, 5, 5, 5, 5, 5], "6 equal batches": [5, 5, 5, 5, 5, 5], "4 equal batches": [6, 6, 6, 6], "3 batches": [10, 10, 10], "2 batches": [12, 12], "batches of unequal size": [5, 4, 6, 3, 7, 5, 4], "one large batch": [20, 3, 3, 3], "a large and a small batch": [20, 3], "a batch of two scans": [9, 2], "four single scans": [20, 1, 1, 1, 1], "one pair for the model": [20, 2, 2, 1], "a single scan first": [1, 5, 5], "3 pairs": [2, 2, 2] };
const SMALL = ["a large and a small batch", "a batch of two scans", "four single scans", "one pair for the model", "a single scan first", "3 pairs"];
/** Examples that give an interval, a p-value or an error from samples drawn or judged one by one. Where the folds on screen divide batches, they say that it is too good. */
const WARNS = ["nestedValidate", "pairedClassifierComparison", "pairedModelComparison", "bootstrapPCA", "bootstrapPLS", "writePairedModelReport", "kernelTwoSampleTest", "detectionPerformance", "SplitConformalRegressor"];
const TOO_GOOD = /batch.*(?:too (?:low|narrow|good))/;
/** Examples that divide the batches into parts themselves, and so must say what they do with a single one. */
const ALONE = ["BiasCorrectedRegressor", "correctBias", "DomainInvariantPLS", "DynamicOrthogonalProjection", "PACLS", "SBC", "CanonicalCorrelationTransfer", "LoadingSpaceStandardization", "TransferOrthogonalProjection", "scoreEllipse", "latentDiagnostics"];
/** Batches that are one sample each, scanned several times: every scan has the same reference value. */
const TWO = "2 samples scanned 6 and 2 times";
const REPEATS = { [TWO]: [6, 2], "4 samples scanned 6 times": [6, 6, 6, 6], "7 samples scanned 4 times": [4, 4, 4, 4, 4, 4, 4] };
/** The components of the model on screen where they are not 3: more than all but 2 of the batches may have rows. */
const LARGER = { "four single scans": 4, "one pair for the model": 4 };
const few = Object.fromEntries([["response", 0], ["classes", 3]].map(([kind, classes]) => [kind, Object.fromEntries(Object.entries(FEW).map(([name, sizes]) => [name, synthetic(pw, { rows: sizes.reduce((a, b) => a + b), batches: sizes, classes, test: 4, seed: 2 })]))]));
for (const [name, sizes] of Object.entries(REPEATS)) few.response[name] = synthetic(pw, { rows: sizes.reduce((a, b) => a + b), batches: sizes, test: 4, seed: 2, repeats: true });
/** That many classes, each a batch of its own, which is left out whole. */
const oneBatchEach = (classes) => {
  const study = synthetic(pw, { rows: 10 * classes, batches: Array(classes).fill(10), classes, test: 4, seed: 2 });
  return new pw.Dataset({ ...study, classes: study.groups.map((name) => `class ${"ABC"[(Number(name.split(" ")[1]) - 1) % classes]}`) });
};
/** Many batches of two scans, and the examples that repeat a whole search on parts of the samples. */
const many = Object.fromEntries([["response", 0], ["classes", 3]].map(([kind, classes]) => [kind, synthetic(pw, { rows: 48, cols: 24, batches: Array(24).fill(2), classes, test: 4, seed: 2 })]));
const SEARCHES = ["randomSearch", "screenPLS", "plsdaPathSearch", "screenPLSDA", "nestedValidate"];
const MOST_FOLDS = 10;
const instrument = { response: synthetic(pw, { cols: 8, test: 4 }), classes: synthetic(pw, { rows: 30, cols: 8, classes: 3, test: 4 }) };
/** The study a written default is shown on: it must fit, and be quick. */
const quick = (entry) => [all["beer 1100-1328 nm"], ...Object.values(all)].map((study) => setting(pw, study, /\bclasses\b/.test(entry.fields.Needs) ? {} : { model: pw.pls({ components: 3 }) })).find((given) => fits(entry, given));

// ---------------------------------------------------------------- the advice

/** What a step makes of a dataset, and the largest size of a value in it. */
const after = async (data, ...steps) => (await pw.fitSteps(steps, data)).transform(data);
const largest = ({ X }) => X.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
/** Rows of numbers as a dataset. */
const rowsAs = (rows) => new pw.Dataset({ ...synthetic(pw, { rows: rows.length, cols: rows[0].length }), X: Float64Array.from(rows.flat()) });
/** What the example of an entry prints on beer; `change` is what is replaced in its code first. */
const printed = async (name, study = "beer", ...change) => {
  const { code } = examples.find((entry) => entry.name === name);
  if (change.some(([from]) => (from instanceof RegExp ? !from.test(code) : !code.includes(from)))) throw new Error(`the example of ${name} has changed`);
  const { text, error } = await run(pw, change.reduce((changed, [from, to]) => changed.replace(from, () => to), code), setting(pw, all[study]));
  if (error) throw error;
  return text;
};
const numberIn = (text, pattern) => Number(pattern.exec(text)[1]);
/**
 * Sentences of the advice a run can show: what the entry must say, what it said
 * before and may not say again, and the run, which gives true when it is so.
 * An entry may have a list of these.
 */
/** Transfer on beer: how much of the Q residual of a new band is left in the spectra a method corrects (1: all of it). */
const leftOfNewBand = async (method) => {
  const { cal } = setting(pw, all.beer);
  const changed = (rows, value) => new pw.Dataset({ ...rows, X: rows.X.map((v, k) => value(v, k % rows.cols)) });
  const second = (rows) => changed(rows, (v, j) => 0.02 + (0.97 + (0.06 * j) / rows.cols) * v);
  const [here, others] = [true, false].map((both) => cal.select(cal.ids.filter((_, i) => (i % 3 === 0) === both)));
  const band = changed(others, (v, j) => v + 0.1 * Math.exp(-(((j - 300) / 4) ** 2)));
  const model = await pw.pipeline(pw.pls({ components: 4 })).fit(cal);
  const added = async (to) => {
    const [plain, more] = await Promise.all([others, band].map(async (rows) => (await model.diagnostics(await to(rows))).rows.reduce((sum, { q }) => sum + q, 0)));
    return more - plain;
  };
  const transfer = await method.fit({ primary: here, secondary: second(here) });
  return (await added((rows) => transfer.transform(second(rows)))) / (await added((rows) => rows));
};
/** Two factors, and a plan for them. */
const twoFactors = async (options) => {
  const factors = pw.doe.factorSchema(["T", "pH"], { bounds: [[20, 80], [4, 8]] });
  return { factors, plan: await pw.doe.design(factors, options) };
};
/** Made-up scans: `rows` of `cols` channels, each of value(row, channel) and noise of SD 0.01; always the same for the same `seed`. */
const noisyRows = (rows, cols, value, seed = 1) => {
  let state = seed;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => value(i, j) + 0.01 * normal()));
};
/** Made-up spectra of batches of one kind: they differ in four bands, their scans a fifth as much; the content is that of the first two. */
const batchesOf = (batches, scans, seed) => {
  const [four, inside] = [batches, batches * scans].map((rows, k) => noisyRows(rows, 4, () => 0, 7919 * seed + k));
  const amounts = inside.map((row, i) => row.map((v, k) => 100 * (four[Math.floor(i / scans)][k] + 0.2 * v)));
  const rows = rowsAs(noisyRows(batches * scans, 60, (i, j) => amounts[i].reduce((sum, v, k) => sum + v * [1, 0.7, 0.5, 0.35][k] * Math.exp(-(((j - 12 * k - 10) / 8) ** 2)), 0), 7919 * seed + 2));
  return new pw.Dataset({ ...rows, y: Float64Array.from(amounts, (v) => v[0] + v[1]), groups: amounts.map((_, i) => `batch ${Math.floor(i / scans)}`), groupName: "batch" });
};
/** The calibration samples of a study after SNV; the RMSECV of a pipeline on them in the folds of the check, one for each number of components; and the SD of a list. */
const snvOf = (study) => pw.preprocess(setting(pw, all[study]).cal, [pw.snv()]);
const errorsOf = async (spectra, steps) => Array.from((await pw.crossValidate(pw.pipeline(...steps), spectra, setting(pw, all.beer).folds)).rmsecv);
const spreadOf = (values) => {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1));
};
/** How many spectra got the class they have. */
const rightIn = ({ labels }, { classes }) => labels.filter((label, i) => label === classes[i]).length;
/** The values of a list in another order; always the same for the same `seed`. */
const dealtOut = (values, seed = 1) => {
  let state = seed;
  return Array.from(values, (value) => [(state = (state * 48271) % 2147483647), value]).sort((a, b) => a[0] - b[0]).map(([, value]) => value);
};
const refused = (call) => call().then(() => false, () => true);
/** A table of three spectra and a last column, as fromCSV() reads it. */
const threeRows = (ids, last = ["fat (%)", 4, 5.5, 6]) => pw.datasets.fromCSV([["id", 1000, 1010, 1020, last[0]], ...ids.map((id, i) => [id, i + 1, i + 2, i + 3, last[i + 1]])].join("\n"));
/** Whether the loadings of a PCA turned by the four methods are the same, and with normalize are not. */
const fourMethods = async (turned) => {
  const base = await pw.pca({ numComponents: 3 }).fit(all.beer);
  const spread = async (normalize) => {
    const [one, ...others] = await Promise.all(["varimax", "quartimax", "equamax", "parsimax"].map((method) => turned(base, method, normalize)));
    return Math.max(...others.map((other) => one.reduce((worst, v, i) => Math.max(worst, Math.abs(v - other[i])), 0)));
  };
  return (await spread(false)) < 1e-6 && (await spread(true)) > 0.01;
};
const SAYS = {
  PLS: [
    {
      says: /Where samples lack a reference value, missingY "omit" leaves them out of the model, not out of the steps before it/,
      was: ["out of the model, not out of the steps before it", "out of the model and of the steps before it"],
      shown: async () => {
        const { cal } = setting(pw, all.beer);
        const some = new pw.Dataset({ ...cal, y: cal.y.map((v, i) => (i % 5 === 2 ? NaN : v)) });
        const [omitted, dropped] = await Promise.all([[some, { missingY: "omit" }], [some.whereReferences(), {}]].map(([rows, more]) => pw.pipeline(pw.msc(), pw.pls({ components: 2, ...more })).fit(rows)));
        // By hand: MSC learns from all 40, PLS from the 32 of them that have a value.
        const byHand = await pw.pipeline(pw.pls({ components: 2 })).fit(await (await pw.fitSteps([pw.msc()], some)).transform(some.whereReferences()));
        const apart = (a, b) => Math.max(...a.coef.map((v, j) => Math.abs(v - b.coef[j]))) / Math.max(...b.coef.map(Math.abs));
        return omitted.calibration.ids.length === 32 && omitted.trainIds.length === 40 && apart(omitted, byHand) < 1e-9 && apart(omitted, dropped) > 1e-6;
      },
    },
    {
      says: /It fits several responses with shared components: compare a model of each/,
      was: ["compare a model of each", "it is always as good as a model of each"],
      shown: async () => {
        const text = await printed("PLS", "beer");
        const [both, alone] = [/Original extract: RMSECV (\S+) SD with \d+ components in one model of both/, /28 of 40 samples; (\S+) SD/].map((words) => Number(words.exec(text)[1]));
        return both > alone; // here a model of each is better
      },
    },
  ],
  SpectralData: [
    {
      says: /withGroups\("SampleID"\) for the data and \{ method: "groups" \} for the folds/,
      was: [' and { method: "groups" } for the folds', ""],
      shown: async () => {
        const { cal, template, folds } = setting(pw, all.beer);
        const pairs = cal.withSamples([{ name: "SampleID", values: cal.ids.map((_, i) => `S${i >> 1}`) }]).withGroups("SampleID");
        const [split, whole] = await Promise.all([folds, { method: "groups" }].map((design) => pw.crossValidate(template, pairs, design)));
        return split.warnings.some((text) => text.startsWith("20 of 20 groups (SampleID) have rows in more than one fold")) && !whole.warnings.length;
      },
    },
    {
      says: /Words such as low and high have no order, so sortBy\(\) refuses them/,
      was: ["so sortBy() refuses them", "so sortBy() takes them by the alphabet"],
      shown: async () => {
        const levels = all.beer.withSamples([{ name: "Level", values: all.beer.ids.map((_, i) => ["low", "high"][i % 2]) }]);
        return refused(async () => levels.sortBy("Level"));
      },
    },
  ],
  orthomax: {
    says: /a PCA's do not, so all four give the same, unless normalize is true/,
    was: [", unless normalize is true", ""],
    shown: () => fourMethods((base, method, normalize) => pw.orthomax(base, { method, normalize, tolerance: 1e-14, maxIterations: 1e4 }).then(({ rotated }) => rotated.loadings)),
  },
  RotatedPCA: {
    says: /there all four give the same, unless normalize is true/,
    was: [", unless normalize is true", ""],
    shown: () => fourMethods((_, method, normalize) => pw.rotatedPca({ numComponents: 3, method, normalize, tolerance: 1e-14, maxIterations: 1e4 }).fit(all.beer).then(({ loadings }) => loadings)),
  },
  TSNE: {
    says: /More than 1, and at most one less than the samples/,
    was: ["at most one less than the samples", "fewer than the samples"],
    shown: async () => {
      const warned = (perplexity) => pw.tsne(all.beer, { perplexity, maxIterations: 2, exaggerationIterations: 0 }).then(({ warnings }) => warnings.length);
      return (await warned(all.beer.rows - 1)) === 0 && (await warned(all.beer.rows - 0.5)) === 1;
    },
  },
  UMAP: {
    says: /Below the logarithm to base 2 of numNeighbors, or the ties cannot be weighed, and a warning says so/,
    was: ["Below the logarithm to base 2 of numNeighbors, or", "Up to numNeighbors, or"],
    shown: async () => {
      const warned = (localConnectivity) => pw.umap({ numNeighbors: 8, localConnectivity, maxIterations: 2 }).fit(all.beer).then(({ warnings }) => warnings.length);
      return (await warned(2.9)) === 0 && (await warned(3.5)) === 1;
    },
  },
  "load+loadStudy": [{
    says: /Beer is 60 samples .* the test beers lie inside the range of the calibration.*Above 1358 nm the mean absorbance is over 3.*almost half of the points/,
    was: ["Above 1358 nm", "Above 1700 nm"],
    shown: async () => {
      const [cal, test] = ["calibration", "test"].map((role) => all.beer.role(role));
      const mean = Array.from(cal.axis, (_, j) => cal.ids.reduce((sum, _, i) => sum + cal.X[i * cal.cols + j], 0) / cal.rows);
      const dark = mean.findIndex((v) => v > 3);
      const [low, high] = [Math.min(...cal.y), Math.max(...cal.y)];
      return cal.axis[dark] === 1358 && mean.slice(dark).every((v) => v > 3) && (cal.cols - dark) / cal.cols > 0.45 && all.beer.rows === 60 && !all.beer.groups && test.y.every((v) => v > low && v < high);
    },
  }, {
    says: /Iris: four measures of 150 flowers of three species[^]*Its flowers stand species by species: no contiguous folds/,
    was: ["stand species by species", "stand in no order"],
    shown: async () => {
      const iris = await pw.datasets.load("iris", { fetch: async (url) => new Response(readFileSync(url)) });
      const score = async (cv) => (await pw.crossValidate(pw.pipeline(pw.plsda({ components: 2 })), iris, cv)).score;
      const three = [0, 50, 100].map((from) => new Set(iris.classes.slice(from, from + 50)));
      return iris.rows === 150 && iris.cols === 4 && three.every((one) => one.size === 1) && new Set(three.flatMap((one) => [...one])).size === 3 && (await score({ method: "contiguous", folds: 3 })) === 0 && (await score({ folds: 5 })) > 0.9;
    },
  }],
  loadCoffee: {
    says: /A model may tell the coffee, the brewing or the order of measuring: the 20 spectra of each stand together in the file/,
    was: ["stand together", "are mixed"],
    shown: async () => {
      const { classes } = await pw.datasets.loadCoffee();
      return classes.length === 60 && [0, 20, 40].every((from) => new Set(classes.slice(from, from + 20)).size === 1) && new Set(classes).size === 3;
    },
  },
  loadFermentationTrain: {
    says: /Between 600 and 800 cm-1 its values fall to -147, and from 1799 cm-1 on they are all 0/,
    was: ["fall to -147", "fall to -14"],
    shown: async () => {
      const train = await pw.datasets.loadFermentationTrain();
      return Math.trunc(Math.min(...train.window(600, 800).X)) === -147 && Math.trunc(Math.min(...train.X)) === -147 && train.window(1799, 1833).X.every((v) => v === 0);
    },
  },
  loadFermentationTest: {
    says: /The last three spectra are empty, with every value 1: leave them out\. The glucose ends at exactly 4 g\/L/,
    was: ["The last three", "The last two"],
    shown: async () => {
      const { spectra, hplc } = await pw.datasets.loadFermentationTest();
      const empty = spectra.ids.filter((_, i) => spectra.X.subarray(i * spectra.cols, (i + 1) * spectra.cols).every((v) => v === 1));
      return empty.join() === "T1627,T1628,T1629" && spectra.rows === 1629 && hplc.columns.glucose.slice(-10).every((v) => v === 4) && hplc.columns.time.at(-1) < 34;
    },
  },
  PredictionGateway: {
    says: /With two classes and one component plsda\(\) gives all samples beyond their class mean the same score, and an explanation finds nothing there: take two components/,
    was: ["With two classes and one component plsda() gives all samples beyond their class mean the same score, and an explanation finds nothing there: take two components. ", ""],
    // The three lowest scores that the example prints for two classes of beer: of its own model three different ones, with one component all the same.
    shown: async () => {
      const two = pw.datasets.withClasses(all.beer, ({ reference }) => (reference > 11 ? "high" : "low"), { name: "strength" });
      const { code } = examples.find(({ name }) => name === "PredictionGateway");
      const different = async (change = (text) => text) => new Set([...(await run(pw, change(code), setting(pw, two))).text.matchAll(/ \((-?\d\S*)\)/g)].map(([, score]) => score)).size;
      return (await different()) === 3 && (await different((text) => text.replace(/plsda\(\{ components: \d+ \}\)/, "plsda({ components: 1 })"))) === 1;
    },
  },
  subtractReference: {
    says: /Subtracting one solvent spectrum from all absorbance spectra does not change a PLS model, unless SNV, MSC or another step/,
    was: ["does not change a PLS model, unless", "changes a PLS model, even when no"],
    shown: async () => {
      const { cal, folds } = setting(pw, all.beer);
      const less = pw.subtractReference(cal, Array.from(cal.axis, (_, j) => 0.3 * Math.exp(-(((j / cal.cols - 0.4) / 0.1) ** 2))));
      const change = async (...steps) => {
        const [before, after] = await Promise.all([cal, less].map(async (rows) => (await pw.crossValidate(pw.pipeline(...steps, pw.pls({ components: 4 })), rows, folds)).rmse));
        return Math.abs(after / before - 1);
      };
      const [plain, scaled, derivative, snv, msc] = [await change(), await change(pw.step("StandardScaler")), await change(pw.savgol({ window: 15, polyOrder: 2, derivative: 1 })), await change(pw.snv()), await change(pw.msc())];
      return Math.max(plain, scaled, derivative) < 1e-9 && Math.min(snv, msc) > 1e-3;
    },
  },
  XAxisInterpolator: {
    says: /nothing is extrapolated, and points outside become gaps.*Beside sharp Raman bands and steps "cubic" can swing over; take "pchip"/,
    was: ['take "pchip"', 'take "cubic"'],
    shown: async () => {
      const rows = { X: Float64Array.of(0, 0, 0, 0, 1, 1, 1, 1), rows: 1, cols: 8, axis: [1, 2, 3, 4, 5, 6, 7, 8] };
      const at = (method, commonXAxis) => pw.interpolateAxis(rows, { commonXAxis, method }).X;
      const fine = Array.from({ length: 71 }, (_, i) => 1 + i / 10);
      const beyond = (method) => at(method, fine).reduce((most, v) => Math.max(most, -v, v - 1), 0);
      const ends = at("cubic", [0.9, 1, 8, 8.1]);
      return beyond("cubic") > 0.05 && beyond("pchip") < 1e-12 && [...ends].map(Number.isNaN).join() === "true,false,false,true";
    },
  },
  FeatureSchema: {
    says: /A fitted model already refuses an axis with other values\. This also looks at the unit, forgives values that were rounded in the file/,
    was: ["already refuses an axis with other values", "takes any axis"],
    shown: async () => {
      const { cal, fresh, template } = setting(pw, all.beer);
      const model = await template.fit(cal);
      const schema = await pw.featureSchema({ axisTolerance: 0.01 }).fit(cal);
      const [rounded, otherUnit] = [{ axis: fresh.axis.map((v) => v + 0.005) }, { axisUnit: "cm-1" }].map((fields) => new pw.Dataset({ ...fresh, ...fields }));
      const [as, back] = await Promise.all([model.predict(fresh), model.predict(await schema.transform(rounded))]);
      return (await refused(() => model.predict(rounded))) && back.values.every((v, i) => v === as.values[i]) && !(await refused(() => model.predict(otherUnit))) && refused(() => schema.transform(otherUnit));
    },
  },
  importSpectra: {
    says: /with nothing but numbers in the first row, these are read as a spectrum and the axis becomes 1, 2, 3/,
    was: ["these are read as a spectrum and the axis becomes 1, 2, 3", "these are the axis"],
    shown: async () => {
      const read = (text) => pw.datasets.importSpectra({ name: "a.csv", text });
      const [bare, named] = [await read("1100,1110,1120\n1,2,3\n2,3,4"), await read("SampleID,1100,1110,1120\na,1,2,3\nb,2,3,4")];
      return bare.rows === 3 && [...bare.axis].join() === "1,2,3" && named.rows === 2 && [...named.axis].join() === "1100,1110,1120";
    },
  },
  readTable: {
    says: /repeatedIds: "number" keeps the scans apart as S1#1 and S1#2, with S1 in the column SampleID.*without response: "Fat" there are no reference values.*not as "1100 nm"/s,
    was: ['without response: "Fat" there are no reference values', "the reference values are found by themselves"],
    shown: async () => {
      const read = (first, options) => pw.datasets.fromTable(`${first}\nS1,4,1,2,3\nS1,4,2,3,4`, { repeatedIds: "number", ...options });
      const [plain, asked] = [read("SampleID,Fat,1100,1110,1120"), read("SampleID,Fat,1100,1110,1120", { response: "Fat" })];
      return plain.ids.join() === "S1#1,S1#2" && [...plain.column("SampleID").values].join() === "S1,S1" && !plain.y.some(Number.isFinite) && asked.y[0] === 4 && refused(async () => read("SampleID,Fat,1100 nm,1110 nm,1120 nm"));
    },
  },
  fromCSV: {
    says: /Without "role" every row is calibration, and there is no test\..*Each id may occur once\./,
    was: ["every row is calibration, and there is no test", "one row in three is a test"],
    shown: async () => threeRows(["a", "b", "c"]).roles.every((role) => role === "calibration") && refused(async () => threeRows(["a", "a", "c"])),
  },
  withReferences: {
    says: /"s1" is not "S1"\. A spectrum without a row stops everything\. A row without a spectrum is left out/,
    was: ["A spectrum without a row stops everything", "A spectrum without a row is left out"],
    shown: async () => {
      const spectra = threeRows(["S1", "S2", "S3"]);
      const join = (first, more = "") => pw.datasets.withReferences(spectra, `id,fat\n${first},1.5\nS2,2.5\nS3,3${more}`);
      return (await refused(async () => join("s1"))) && join("S1", "\nS4,9").source.references.ignored.join() === "S4";
    },
  },
  stack: {
    says: /Batches with one name in two files become one batch/,
    was: ["become one batch", "stay two batches"],
    shown: async () => {
      const [monday, tuesday] = ["mo", "tu"].map((day) => new pw.Dataset({ ...threeRows(["1", "2", "3"].map((id) => day + id)), groups: ["batch 1", "batch 1", "batch 2"], groupName: "batch" }));
      return pw.datasets.stack([monday, tuesday]).groupNames().join() === "batch 1,batch 2";
    },
  },
  summarizeWorkflow: {
    says: /It does not compare RMSECV with the error of the fit: on beer the one is almost nine times the other, and nothing is said/,
    was: ["It does not compare RMSECV with the error of the fit", "It warns when RMSECV is far above the error of the fit"],
    shown: async () => {
      const [, fit, left, warnings] = /with the cross-validation: RMSEC (\S+), RMSECV (\S+); warnings: (.*)/.exec(await printed("summarizeWorkflow"));
      return left / fit > 8.5 && left / fit < 9 && warnings === "InfluentialAssaySuspects, GoodLeverageAnchorsPresent";
    },
  },
  rpd: {
    says: /for many samples RPD² = 1 \/ \(1 - R²\), so 3 is R² 0\.89 and 2 is 0\.75/,
    was: ["so 3 is R² 0.89 and 2 is 0.75", "so 3 is R² 0.95 and 2 is 0.80"],
    shown: async () => {
      const y = Array.from({ length: 2000 }, (_, i) => i / 100);
      const spread = Math.sqrt(y.reduce((sum, v) => sum + (v - 9.995) ** 2, 0) / 1999);
      const r2 = async (ratio) => (await pw.regressionStatistics(y, y.map((v, i) => v + (i % 2 ? 1 : -1) * (spread / ratio)))).summary[0].r2.toFixed(2);
      return (await r2(3)) === "0.89" && (await r2(2)) === "0.75";
    },
  },
  randomizationTest: {
    says: /With 2 to 4 batches p cannot get below 0\.05, so the rule always takes 1.*In a script the test is two-sided unless you give tail; then 5 batches are too few as well/,
    was: [" In a script the test is two-sided unless you give tail; then 5 batches are too few as well.", ""],
    shown: async () => {
      const p = async (units, options) => (await pw.randomizationTest(new Array(units).fill(0), new Array(units).fill(5), new Array(units).fill(0.1), options)).pValue; // as different as can be
      return (await p(4, { tail: "left" })) > 0.05 && (await p(5, { tail: "left" })) < 0.05 && (await p(5, {})) > 0.05 && (await p(6, {})) < 0.05;
    },
  },
  bootstrapPLS: [
    {
      says: /With many components for few samples the intervals for all together fail too: with 4, a few coefficients stayed clear in each of 20 shuffles, with 2 in none/,
      was: [/With many components for few samples.*?with 2 in none\./, "The intervals for all together hold."],
      shown: async () => {
        const { cal } = setting(pw, all.beer);
        const clear = async (components, k) => {
          const place = noisyRows(cal.rows, 1, () => 0, k + 1).flat();
          const order = Array.from(place.keys()).sort((a, b) => place[a] - place[b]);
          const { regressionCoefficients: b } = await pw.bootstrapPLS(pw.pipeline(pw.snv(), pw.pls({ components })), new pw.Dataset({ ...cal, y: cal.y.map((_, i) => cal.y[order[i]]) }), { numBootstraps: 100, quantities: ["reg"] });
          return b.original.values.some((_, j) => b.simultaneousLower.values[j] > 0 || b.simultaneousUpper.values[j] < 0);
        };
        const count = async (components) => (await Promise.all(Array.from({ length: 20 }, (_, k) => clear(components, k)))).filter(Boolean).length;
        return (await count(4)) === 20 && (await count(2)) === 0;
      },
    },
    {
      says: /At 95 % it takes 19 calibration spectra; with fewer it has no end\. It counts scans, not batches: with 5 or 10 batches the interval is too narrow for a new one, also with resample: "groups"/,
      was: [/ It counts scans, not batches:.*?resample: "groups"\./, ""],
      shown: async () => {
        // The content of a batch and a reference error that all its scans share.
        const study = (batches, scans, seed) => {
          const [five, inside] = [noisyRows(batches, 5, () => 0, 7919 * seed), noisyRows(batches * scans, 4, () => 0, 7919 * seed + 1)];
          const spectra = noisyRows(batches * scans, 40, (i, j) => inside[i].reduce((sum, v, k) => sum + 100 * (five[Math.floor(i / scans)][k] + 0.05 * v) * Math.exp(-(((j - 8 * k - 6) / 5) ** 2)), 0), 7919 * seed + 2);
          const batch = spectra.map((_, i) => Math.floor(i / scans));
          return new pw.Dataset({ ...rowsAs(spectra), y: Float64Array.from(batch, (k) => 100 * (five[k][0] + 0.5 * five[k][4])), groups: batch.map((k) => `batch ${k}`), groupName: "batch" });
        };
        const intervals = async (batches, scans, seed) => {
          const queryX = study(40, 1, 2 * seed + 2);
          const drawn = scans > 1 ? { resample: "groups", groups: true } : {};
          const { queryPrediction } = await pw.bootstrapPLS(pw.pipeline(pw.pls({ components: 3 })), study(batches, scans, 2 * seed + 1), { numBootstraps: 50, queryX, quantities: ["reg"], jackknife: "off", method: "percentile", ...drawn });
          return Array.from(queryX.y, (v, i) => [queryPrediction.lower[i], v, queryPrediction.upper[i]]);
        };
        const covered = async (batches, scans) => {
          const found = (await Promise.all(Array.from({ length: 60 }, (_, k) => intervals(batches, scans, k)))).flat();
          return found.filter(([lower, v, upper]) => lower <= v && v <= upper).length / found.length;
        };
        const [none] = await intervals(18, 1, 0);
        const [some] = await intervals(19, 1, 0);
        const [five, ten, single] = [await covered(5, 10), await covered(10, 6), await covered(40, 1)];
        return none[2] === Infinity && Number.isFinite(some[2]) && five < 0.92 && ten < 0.94 && single > 0.94;
      },
    },
  ],
  assessMethodPerformance: {
    says: /with "ReportID" while laboratories differ, the interval of the bias is several times too narrow/,
    was: [/with "ReportID" while laboratories differ, the interval of the bias is several times too narrow/, 'with "Lab" while laboratories differ, the interval of the bias is too narrow'],
    shown: async () => {
      // 60 studies in 6 laboratories, which are off by an SD of 1, with 20 results each, off by one of 0.2 more, and no bias: in how many does the interval hold 0?
      const held = { Lab: 0, ReportID: 0 };
      let ratio = Infinity;
      for (let seed = 1; seed <= 60; seed++) {
        const draws = noisyRows(1, 126, () => 0, 7919 * seed)[0].map((v) => 100 * v);
        const Lab = Array.from({ length: 120 }, (_, i) => i % 6);
        const study = { Reference: Lab.map(() => 10), Result: Lab.map((lab, i) => 10 + draws[lab] + 0.2 * draws[6 + i]), Lab };
        const width = {};
        for (const independentUnit of ["Lab", "ReportID"]) {
          const [{ biasLower, biasUpper }] = (await pw.assessMethodPerformance(study, { independentUnit, numSimulations: 0 })).levels;
          width[independentUnit] = biasUpper - biasLower;
          if (biasLower <= 0 && biasUpper >= 0) held[independentUnit]++;
        }
        ratio = Math.min(ratio, width.Lab / width.ReportID);
      }
      return held.Lab >= 54 && held.ReportID < 30 && ratio > 3;
    },
  },
  assessSpectralPrecision: {
    says: /Every new preparation needs a label of its own, or its scatter counts as that of the scans.*Scans of one preparation share its label/,
    was: [/Every new preparation needs.*?share its label\./, "Give one label to all scans without a new preparation, or the scan part swallows the other."],
    shown: async () => {
      // 20 preparations with an SD of 0.4, 4 scans of each with one of 0.1.
      const band = Array.from({ length: 60 }, (_, j) => Math.exp(-(((j - 30) / 8) ** 2)));
      const size = band.reduce((sum, v) => sum + v * v, 0);
      const content = noisyRows(20, 1, () => 0, 5).flat();
      const X = noisyRows(80, 60, (i, j) => (0.1 / Math.sqrt(size)) * (10 + 40 * content[Math.floor(i / 4)]) * band[j], 6).map((row) => row.map((v) => 10 * Math.sqrt(size) * v));
      const parts = async (label) => {
        const { response } = await pw.assessSpectralPrecision(X, { Material: X.map(() => "A"), Preparation: X.map((_, i) => `p${label(i)}`) }, { model: band.map((v) => v / size) });
        return ["Scan", "Preparation"].map((name) => response.components.find(({ source }) => source === name).sd);
      };
      const [right, shared, alone] = [await parts((i) => i >> 2), await parts((i) => i >> 3), await parts((i) => i)];
      return right[0] < 0.12 && right[1] > 0.3 && shared[0] > 2 * right[0] && alone.every((sd) => !Number.isFinite(sd));
    },
  },
  propagateSpectralUncertainty: {
    says: /fit each scan by least squares as the mean scan plus an offset, a tilt, a gain \(a share of the mean\) and a shift \(a multiple of its slope\).*\| noiseSD \|[^|]*\| signal \| 0 \| SD of what that fit leaves\. The SD between the scans themselves holds the other errors too, and would count them twice \|/s,
    was: [/SD of what that fit leaves\..*? count them twice \|/, "SD between scans of one sample that stays in place |"],
    shown: async () => {
      // 100 scans of the first beer with errors of known size; then the SDs that the fit gives, and the SD between the scans.
      const { cal, template } = setting(pw, all.beer);
      const p = cal.cols;
      const sizeOf = { noiseSD: 0.0008, baselineOffsetSD: 0.015, baselineSlopeSD: 0.015, multiplicativeSD: 0.01, shiftSD: 0.2 };
      const slope = (row) => Array.from(row, (_, j) => (row[Math.min(p - 1, j + 1)] - row[Math.max(0, j - 1)]) / (cal.axis[Math.min(p - 1, j + 1)] - cal.axis[Math.max(0, j - 1)]));
      const shapes = (row) => [row.map(() => 1), row.map((_, j) => (2 * j) / (p - 1) - 1), row, slope(row)];
      const sizes = [sizeOf.baselineOffsetSD, sizeOf.baselineSlopeSD, sizeOf.multiplicativeSD, sizeOf.shiftSD];
      const own = shapes(Array.from(cal.X.slice(0, p)));
      const amounts = noisyRows(100, 4, () => 0, 3).map((row) => row.map((v, k) => 100 * v * sizes[k]));
      const scans = noisyRows(100, p, () => 0, 4).map((row, i) => row.map((v, j) => own[2][j] + (sizeOf.noiseSD / 0.01) * v + amounts[i].reduce((sum, a, k) => sum + a * own[k][j], 0)));
      const mean = own[2].map((_, j) => scans.reduce((sum, row) => sum + row[j], 0) / scans.length);
      const sd = (values) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / (scans.length - 1)); // about a mean of 0
      // least squares: the shapes made orthogonal one after the other, and the way back
      const dot = (a, b) => a.reduce((sum, v, j) => sum + v * b[j], 0);
      const basis = [];
      const back = shapes(mean).map((shape, k) => {
        const parts = basis.map((q) => dot(q, shape));
        const rest = shape.map((v, j) => v - parts.reduce((sum, c, m) => sum + c * basis[m][j], 0));
        const length = Math.sqrt(dot(rest, rest));
        basis.push(rest.map((v) => v / length));
        return [...parts, length];
      });
      const fitted = scans.map((row) => {
        const off = row.map((v, j) => v - mean[j]);
        const along = basis.map((q) => dot(q, off));
        const rest = off.map((v, j) => v - along.reduce((sum, c, k) => sum + c * basis[k][j], 0));
        for (let k = 3; k >= 0; k--) along[k] = (along[k] - [3, 2, 1].filter((m) => m > k).reduce((sum, m) => sum + back[m][k] * along[m], 0)) / back[k][k];
        return { along, left: Math.sqrt(dot(rest, rest) / p) };
      });
      const [baselineOffsetSD, baselineSlopeSD, multiplicativeSD, shiftSD] = [0, 1, 2, 3].map((k) => sd(fitted.map(({ along }) => along[k])));
      const found = { noiseSD: sd(fitted.map(({ left }) => left)), baselineOffsetSD, baselineSlopeSD, multiplicativeSD, shiftSD };
      const model = await template.fit(cal);
      const scatter = async (errors) => (await pw.propagateSpectralUncertainty(model, cal.take([0, 10, 20, 30]), { ...errors, numSimulations: 200 })).summaryTable[0];
      const [truth, fit, twice] = [await scatter(sizeOf), await scatter(found), await scatter({ ...found, noiseSD: mean.map((v, j) => sd(scans.map((row) => row[j] - v))) })];
      const near = (a, b) => Math.abs(a / b - 1) < 0.2;
      return Object.keys(sizeOf).every((key) => near(found[key], sizeOf[key])) && near(fit.totalAnalyticalRMSD, truth.totalAnalyticalRMSD) && fit.shiftRMSD > 10 * fit.noiseRMSD && twice.totalAnalyticalRMSD > 1.4 * truth.totalAnalyticalRMSD && twice.noiseRMSD > twice.shiftRMSD;
    },
  },
  detectionPerformance: {
    says: /with fewer than 20 negatives 0\.05 allows no false alarm at all/,
    was: ["what you can live with; with fewer than 20 negatives 0.05 allows no false alarm at all", "0.05, or what you can live with"],
    shown: async () => {
      // The highest score is that of a negative: to find anything, one false alarm must be allowed.
      const alarms = async (negatives) => (await pw.detectionPerformance([...new Array(negatives).fill(false), true], [...new Array(negatives - 1).fill(0), 2, 1], { maxFalsePositiveRate: 0.05 })).summary[0].fp;
      return (await alarms(19)) === 0 && (await alarms(20)) === 1;
    },
  },
  pairedClassifierComparison: [{
    says: /where each batch is of one class, give the batches as specimenIds\. Where batches hold several classes, that is refused/,
    was: [/where each batch is of one class, give the batches.*?that is refused, and/, "if they are not one specimen of one class,"],
    shown: async () => {
      // 20 batches of 5 scans; the first classifier has 3 batches wrong, the second none.
      const rows = (wrong, whole, mixed = false) => Array.from({ length: 100 }, (_, i) => {
        const observed = "ab"[(mixed ? i : Math.floor(i / 5)) % 2];
        return { sampleId: `s${i}`, observed, predicted: i < 5 * wrong ? "ab"[observed === "a" ? 1 : 0] : observed, ...(whole && { specimenId: `batch ${Math.floor(i / 5)}` }) };
      });
      const p = async (...how) => (await pw.pairedClassifierComparison(rows(3, ...how), rows(0, ...how))).summary.pValueExact;
      return (await p(false)) < 0.001 && Math.abs((await p(true)) - 0.25) < 1e-9 && (await p(false, true)) < 0.001 && refused(() => p(true, true));
    },
  }, {
    says: /with 5 of them the exact p cannot fall below 0\.06/,
    was: ["with 5 of them", "with 9 of them"],
    shown: async () => {
      const p = async (count) => {
        const truth = Array.from({ length: 20 }, (_, i) => (i % 2 ? "a" : "b"));
        const rows = (wrong) => truth.map((observed, i) => ({ sampleId: `s${i}`, observed, predicted: i < wrong ? (observed === "a" ? "b" : "a") : observed }));
        return (await pw.pairedClassifierComparison(rows(count), rows(0))).summary.pValueExact;
      };
      return (await p(5)) > 0.06 && (await p(6)) < 0.06;
    },
  }],
  matthewsCorrelation: [{
    says: /Take it from the cross-validation: a test set that ranks is no test any more\..*about 0 for guessing, even if nearly every guess is the largest class, where accuracy is high.*- On the page: ctile-cv-acc/s,
    was: ["- On the page: ctile-cv-acc", "- On the page: ctile-test-acc"],
    shown: async () => {
      // 90 of a and 10 of b; "a" is said to 81 of the first and to 9 of the others.
      const [truth, guess] = [Array.from({ length: 100 }, (_, i) => (i < 90 ? "a" : "b")), Array.from({ length: 100 }, (_, i) => (i < 81 || i > 90 ? "a" : "b"))];
      const score = async (metric) => (await pw.classificationScore(truth, guess, { metric })).value;
      return Math.abs(await score("mcc")) < 1e-9 && (await score("accuracy")) > 0.8 && /\$\("ctile-cv-acc-note"\)\.textContent = `MCC /.test(readFileSync(new URL("../web/classify.js", import.meta.url), "utf8"));
    },
  }, {
    says: /When all samples are given one class there is no value, not a 0/,
    was: ["there is no value, not a 0", "it is 0"],
    shown: async () => Number.isNaN((await pw.classificationScore(["a", "a", "b"], ["a", "a", "a"], { metric: "mcc" })).value),
  }],
  challengeModel: {
    says: /a size that loses one the model uses fails, as nothing can be predicted.*After SNV a gain or an offset passes by itself/,
    was: ["a size that loses one the model uses fails, as nothing can be predicted", 'every size that loses one the model uses is "unevaluated"'],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const model = await pw.pipeline(pw.snv(), pw.pls({ components: 4 })).fit(cal);
      const challenge = async (disturbance, size) => (await pw.challengeModel(model, cal, disturbance, [0, size], { limit: 1 })).summary[1];
      const [shift, gain, offset] = [await challenge("shift", 1), await challenge("gain", 0.2), await challenge("offset", 0.5)];
      return shift.status === "fail" && shift.numPredicted === 0 && [gain, offset].every(({ maxAbsChange }) => maxAbsChange < 1e-6);
    },
  },
  imputedCrossValidate: [{
    says: /\| imputer \|[^|]*Left out, the mean \| \| none \| "interpolate" for gaps of a few points; for wider ones compare \|/,
    was: ["Left out, the mean |", "Left out, the neighbouring wavelengths |"],
    shown: async () => {
      const { cal, template, folds } = setting(pw, all.beer);
      const error = async (width, strategy) => {
        const gappy = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (Math.floor(k / cal.cols) % 4 === 1 && k % cal.cols >= 300 && k % cal.cols < 300 + width ? NaN : v)) });
        return (await pw.imputedCrossValidate(template, gappy, { ...folds, ...(strategy && { imputer: pw.fittedImputer({ strategy }) }) })).rmse;
      };
      const { rmse } = await pw.crossValidate(template, cal, folds);
      const [out, mean, line] = [await error(10), await error(10, "mean"), await error(10, "interpolate")];
      return out === mean && Math.abs(line - rmse) < 0.1 * Math.abs(mean - rmse);
    },
  }, {
    says: /gaps in the calibration can make predictions of complete spectra worse too/,
    was: ["can make predictions of complete spectra worse too", "do not touch the predictions of complete spectra"],
    shown: async () => {
      const text = await printed("imputedCrossValidate");
      const complete = (name) => numberIn(text, new RegExp(`${name}: RMSECV \\S+; the samples without a gap ([\\d.]+)`));
      return ["mean", "median", "interpolate"].every((strategy) => complete(`filled with ${strategy}`) > 1.2 * complete("nothing missing"));
    },
  }, {
    says: /Leave out a wavelength without any reading in a training set: "mean" and "median" stop there, but "interpolate" fills it without a word/,
    was: [/"mean" and "median" stop there, but .*? without a word/, "it stops"],
    shown: async () => {
      const { cal, template, folds } = setting(pw, all.beer);
      const dead = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => (k % cal.cols === 300 ? NaN : v)) });
      const stops = (strategy) => pw.imputedCrossValidate(template, dead, { ...folds, imputer: pw.fittedImputer({ strategy }) }).then(({ rmse, warnings = [] }) => (Number.isFinite(rmse) && !warnings.length ? "without a word" : "with a word"), () => "stops");
      return (await Promise.all(["mean", "median", "interpolate"].map(stops))).join() === "stops,stops,without a word";
    },
  }],
  movingBlockSD: [{
    says: /Take the threshold beforehand from uniform blends that kept moving past the probe.*A sample that stands still shows only the noise of the instrument, and a moving blend hardly gets that low/,
    was: ["uniform blends that kept moving past the probe", "scans of a uniform blend or of a sample that stands still"],
    shown: async () => {
      // A blend of two substances, each scan of which sees a little more or less of the first, and with another scatter; and one that stands still.
      const scans = async (moves) => {
        const seen = noisyRows(120, 3, () => 0, 11).map((row) => row.map((v) => 100 * v * moves));
        const share = seen.map(([v]) => 0.1 * (1 + 0.03 * v)); // 3 % between scans
        const rows = noisyRows(120, 60, () => 0, 13).map((row, i) => row.map((v, j) => (1 + 0.05 * seen[i][1]) * (share[i] * Math.exp(-(((j - 20) / 5) ** 2)) + (1 - share[i]) * Math.exp(-(((j - 40) / 8) ** 2))) + 0.02 * seen[i][2] + 0.03 * v));
        return Array.from((await pw.movingBlockSD(pw.preprocess(rowsAs(rows), [pw.snv()]), { blockSize: 10 })).value);
      };
      const [still, moving] = [await scans(0), await scans(1)];
      return Math.min(...moving) > Math.max(...still);
    },
  }, {
    says: /stands still in front of it gives the lowest value of all; .*A slow drift stays hidden.*A band of a few wavelengths is lost in the mean/s,
    was: [/A slow drift stays hidden.*?its own few scans\./, "A slow drift shows."],
    shown: async () => {
      const middle = async (value, statistic = "mean") => {
        const { value: blocks } = await pw.movingBlockSD(rowsAs(noisyRows(60, 100, value)), { blockSize: 5, statistic });
        return blocks.reduce((sum, v) => sum + v, 0) / blocks.length;
      };
      const still = await middle(() => 0);
      const stuck = await pw.movingBlockSD(rowsAs(Array.from({ length: 10 }, () => [1, 2, 3])), { blockSize: 5 });
      const drift = await middle((i) => 0.002 * i); // over the run 12 times the noise
      const narrow = (i, j) => (j < 3 ? 0.06 * Math.sin(1.7 * i) : 0); // 3 of the 100 channels
      return stuck.value.every((v) => v === 0) && drift < 1.1 * still && (await middle(narrow)) < 1.2 * still && (await middle(narrow, "max")) > 2 * (await middle(() => 0, "max"));
    },
  }],
  BatchMonitor: {
    says: /with many scans of few batches, good new ones exceed them far too often\. Those by "resubstitution" are tighter still\. A 99 % limit needs about 100 old spectra\. PSI is above 0\.2 for nearly every good batch of a few dozen spectra/,
    was: [/with many scans of few batches.*?far too often\./, "with many scans of a batch they are safer."],
    shown: async () => {
      // 100 old spectra: of 100 batches, or of 10. New batches of the same kind, 10 spectra each.
      let [seed, flags, own] = [1, 0, 0]; // own: how often the limits from the spectra of the fit themselves are exceeded
      const spectra = (batches, scans) => {
        const four = noisyRows(batches, 4, () => 0, (seed += 7919)); // what the batches differ in; their scans differ a fifth as much
        const inside = noisyRows(batches * scans, 4, () => 0, (seed += 7919));
        return rowsAs(noisyRows(batches * scans, 20, (i, j) => [0, 1, 2, 3].reduce((sum, k) => sum + 100 * (four[Math.floor(i / scans)][k] + 0.2 * inside[i][k]) * Math.exp(-(((j - 4 * k - 3) / 3) ** 2)), 0), (seed += 7919)));
      };
      const beyond = async (batches, scans) => {
        let count = 0;
        for (let k = 0; k < 6; k++) {
          const [old, fresh] = [spectra(batches, scans), spectra(10, 10)];
          const monitor = await pw.batchMonitor({ confidence: 0.95 }).fit(old);
          count += (await monitor.compare(fresh)).t2Exceeded.filter(Boolean).length;
          const tight = await pw.batchMonitor({ confidence: 0.95, limitMethod: "resubstitution" }).fit(old);
          own += (await tight.compare(fresh)).t2Exceeded.filter(Boolean).length;
          tight.dispose();
          flags += (await monitor.compare(spectra(36, 1))).psiFlag;
          monitor.dispose();
        }
        return count;
      };
      const [apart, together] = [await beyond(100, 1), await beyond(10, 10)];
      return together > 2 * apart && flags >= 11 && own > apart + together;
    },
  },
  alignMeasurements: {
    says: /with a wrong one each sample gets the spectrum of other material without a warning.*A sample with too few scans still gets a mean: use only those that are adequate/s,
    was: ["other material without a warning", "other material, and a warning"],
    shown: async () => {
      const scans = [0, 1, 2, 8, 9, 10].map((scanTime) => ({ runId: "r", scanId: scanTime, scanTime }));
      const values = scans.map(({ scanTime }) => [scanTime]);
      const { matched, averaged } = await pw.alignMeasurements(scans, [{ runId: "r", sampleId: "a", sampleTime: 9 }, { runId: "r", sampleId: "b", sampleTime: 3 }], 2, { values, minScans: 2 });
      return matched[0].status === "matched" && matched[0].reason === "" && averaged.X[0] === 8.5 && !matched[1].adequate && averaged.X[1] === 2;
    },
  },
  kalmanFilter: {
    says: /Several sources can feed one level.*one row of H for each, NaN where there is no value\..*Too small a Q lags behind every change and states too small an SD\..*a calibration error that is the same in every scan stays, unknown to the SD/s,
    was: [/a calibration error that is.*?unknown to the SD\./, "it takes away the error of the calibration too."],
    shown: async () => {
      const text = await printed("kalmanFilter", "beer");
      const lag = (q) => numberIn(text, new RegExp(`Q ${q}: .*; (\\d+) values`));
      const { state, covariance } = await pw.kalmanFilter([[1, NaN], [NaN, 2]], { F: 1, H: [[1], [1]], Q: 1e-9, R: [[1, 0], [0, 0.25]], x0: 0, P0: 1e6 });
      const small = numberIn(text, /Q 0\.0001: .*x (\S+)/);
      return lag(0.0001) > 5 * lag(0.01) && small > 4 && numberIn(text, /too high: error (\S+),/) > 2 * numberIn(text, /too high: .*stated (\S+)/) && Math.abs(state[1][0] - 1.8) < 1e-3 && Math.abs(covariance[1][0][0] - 0.2) < 1e-3;
    },
  },
  kalmanModel: {
    says: /when the rise ends unseen, its forecast is far off, and further than it states; "randomWalk" stays where it was/,
    was: [", and further than it states", ", as it states"],
    shown: async () => {
      const text = await printed("kalmanModel", "beer");
      const forecast = (name) => [1, 2].map((k) => Number(new RegExp(`${name}: .*hour 21 (\\S+) \\+- (\\S+) \\(true 21\\)`).exec(text)[k]));
      const [[walk], [rate, wide]] = [forecast("randomWalk"), forecast("constantVelocity")];
      return rate - 21 > wide && Math.abs(walk - 17) < 0.3;
    },
  },
  replayReferenceRun: {
    says: /absorbances give wrong contents without a warning\. What the library lacks goes into the amounts, and no Q tells you\. The first new line replaces yours altogether: when its few samples are alike in content, it follows their errors and can do great harm/,
    was: ["absorbances give wrong contents without a warning", "absorbances are refused"],
    shown: async () => {
      const first = async (...change) => numberIn(await printed("replayReferenceRun", "beer", ...change), /your line only: error of the 6 judging samples (\S+?);/);
      const after = async (...change) => numberIn(await printed("replayReferenceRun", "beer", ...change), /results after 6 hours: error of the 6 judging samples (\S+?);/);
      const usual = await first();
      const absorbances = await first([".map((a) => 1000 * 10 ** -a)", ".map((a) => a + 1)"]);
      const unknown = await first(["0.2 * hour * library[1][j]", "0.2 * hour * library[1][j] + 0.01 * hour * Math.exp(-(((j - 12) / 2) ** 2))"]);
      const early = await after(["Array.from({ length: 13 }, (_, k) => 3 * (k + 1))", "[1, 6, 2, 12, 3, 18, 4, 24, 41, 30, 42, 36]"]); // four results while nothing has changed
      return absorbances > 3 * usual && unknown > 1.5 * usual && early > 3 * usual;
    },
  },
  ResidualControlChart: {
    says: /The page takes 0 as the mean and the SD of the cross-validated residuals of the calibration; where routine errors are larger than these, it alarms too often\..*A bias that was already there in the first period counts as normal, unless the mean is taken as 0, in a script by fit\(residuals, \{ target: 0 \}\)\. Fewer than about 50 errors give limits with too many false alarms, and so do errors that resemble the one before/s,
    was: ["The page takes 0 as the mean and the SD of the cross-validated residuals of the calibration", "On the page these are the residuals of the calibration"],
    shown: async () => {
      let seed = 1;
      const errors = (count, bias = 0, memory = 0) => {
        let last = 0;
        return noisyRows(count + 20, 1, () => 0, (seed += 7919)).map(([v]) => bias + (last = memory * last + Math.sqrt(1 - memory ** 2) * 100 * v)).slice(20);
      };
      // How many of 200 charts alarm within 30 checks, though nothing changed after the first period.
      const alarms = (first, options, bias = 0, memory = 0, size = 1) => {
        const kind = [bias, memory];
        let count = 0;
        for (let k = 0; k < 200; k++) {
          const { ewmaAlarm, cusumAlarm } = pw.residualControlChart({}).fit(errors(first, ...kind), options).update(errors(30, ...kind).map((v) => size * v));
          count += ewmaAlarm.some(([v], i) => v || cusumAlarm[i][0]);
        }
        return count;
      };
      const usual = alarms(50, {});
      const onPage = /residualControlChart\(chartOptions\)\.fit\(reference, \{ target: 0 \}\)/.test(read("web/monitor-worker.js"));
      return onPage && alarms(50, { target: 0 }, 0, 0, 1.3) > 1.5 * usual && usual < 40 && alarms(50, {}, 1) < 50 && alarms(50, { target: 0 }, 1) > 180 && alarms(10, {}) > 1.5 * usual && alarms(50, {}, 0, 0.7) > 2 * usual;
    },
  },
  variogram: {
    says: /At the length of a cycle the variogram is low.*there a sample always meets the same phase, and its error is as large as without a plan\..*The range has no meaning with a cycle or a trend/s,
    was: [/but there a sample always meets.*?without a plan\./, "and there its error is the smallest."],
    shown: async () => {
      const cycle = Array.from({ length: 480 }, (_, k) => 10 + Math.sin((2 * Math.PI * k) / 24));
      const { V, systematic, random, range } = await pw.variogram(cycle);
      const trend = async (length) => (await pw.variogram(Array.from({ length }, (_, k) => k + 1))).range / length;
      return V[23] < 0.01 * random && Math.abs(systematic[23] / random - 1) < 0.05 && systematic[11] < 0.2 * random && range < 8 && Math.abs((await trend(100)) - (await trend(300))) < 0.02;
    },
  },
  asca: {
    says: /The plan is not balanced, or has more than two factors; it is refused\. The share alone proves nothing: a factor that does nothing gets one too, by chance.*no test is built in.*20, 40 and 60 degrees are three groups, not a line/s,
    was: [/The share alone proves nothing.*?by chance\./, "A share above 0 proves an effect."],
    shown: async () => {
      const text = await printed("asca", "beer");
      const row = (i) => [Math.sin(i * i), Math.cos(3 * i * i), Math.sin(5 * i)];
      const table = (levels) => levels.map((_, i) => row(i + 1));
      const share = async (levels) => (await pw.doe.asca(table(levels), { a: levels }, {})).summary[0].fractionOfTotal;
      const more = { a: [1, 1, 1, 1, 2, 2, 2, 2], b: [1, 1, 2, 2, 1, 1, 2, 2], c: [1, 2, 1, 2, 1, 2, 1, 2] };
      return (
        numberIn(text, /Supplier: (\S+) %/) > 0 &&
        numberIn(text, /Supplier: .*labels give (\S+) %/) > 1 &&
        (await share([20, 20, 40, 40, 60, 60])) === (await share([20, 20, 60, 60, 40, 40])) && // which level is which does not matter
        (await refused(() => share([1, 1, 1, 2, 2]))) &&
        (await refused(() => pw.doe.asca(table(more.a), more, {})))
      );
    },
  },
  designSpaceMC: {
    says: /with no spare runs it is refused\. They also take each run to have its own error: do not trust them if a factor was set only now and then \(hardToChange\)\. A setting whose mean just meets a limit fails about every second time.*also corners a constraint kept out of the plan/s,
    was: [/They also take each run to have its own error.*?\(hardToChange\)\./, "They allow for factors set only now and then."],
    shown: async () => {
      const { factors, plan } = await twoFactors({ family: "central-composite", centerPoints: 4, model: "quadratic", constraint: (runs) => runs.map(({ T, pH }) => !(T === 80 && pH === 8)) });
      const settings = plan.physicalRuns;
      const surface = await pw.doe.fitResponseSurface(factors, settings, settings.map(({ T }, i) => T / 10 + 0.3 * Math.sin(5 * i)));
      const at = (await surface.predict([{ T: 50, pH: 6 }])).prediction.X[0]; // the limit is the mean in the middle
      const { jointProbability: P } = await pw.doe.designSpaceMC(surface, [[at, null]], { gridSize: 5, numSimulations: 20000 });
      const none = await pw.doe.fitResponseSurface(factors, [[20, 4], [80, 4], [20, 8]].map(([T, pH]) => ({ T, pH })), [1, 2, 4]);
      return !settings.some(({ T, pH }) => T === 80 && pH === 8) && P.X.at(-1) > 0.9 && Math.abs(P.X[12] - 0.5) < 0.02 && (await refused(() => pw.doe.designSpaceMC(none, [[0, 3]], { numSimulations: 100 })));
    },
  },
  desirability: {
    says: /one response that is not acceptable makes the whole 0\..*The score is what you declared, not a probability; it takes predictions as exact, and the best setting may lie at a limit/s,
    was: ["not a probability; it takes predictions as exact, and", "and a probability;"],
    shown: async () => {
      const { overall } = await pw.doe.desirability([[95, 1.8], [87.5, 1.15]], { goals: ["maximize", "minimize"], bounds: [[80, 95], [0.5, 1.8]] });
      const text = await printed("desirability", "beer");
      const [equal, three] = [...text.matchAll(/Temperature (\d+)/g)].map(([, v]) => Number(v));
      return overall[0] === 0 && Math.abs(overall[1] - 0.5) < 1e-12 && equal !== three;
    },
  },
  FactorSchema: {
    says: /Nothing is said about settings outside the ranges; they are refused, not cut off\..*they need the plan "mixture" or "d-optimal"/s,
    was: ["they are refused, not cut off", "they are cut off"],
    shown: async () => {
      const mixed = pw.doe.factorSchema(["a", "b"], { types: ["mixture", "mixture"] });
      const surface = await (async ({ factors, plan }) => pw.doe.fitResponseSurface(factors, plan.physicalRuns, plan.physicalRuns.map((_, i) => i)))(await twoFactors({}));
      const kinds = await Promise.all(["full-factorial", "central-composite", "mixture", "d-optimal"].map((family) => refused(() => pw.doe.design(mixed, { family, ...(family === "d-optimal" && { numRuns: 4 }) }))));
      return (await refused(() => surface.predict([{ T: 81, pH: 6 }]))) && kinds.join() === "true,true,false,false";
    },
  },
  fitResponseSurface: [{
    says: /A factor set only now and then \(hardToChange\) gives runs that share an error: intervals are then too narrow, without a warning/,
    was: [/A factor set only now and then.*?without a warning; use a mixed model\./, ""],
    shown: async () => {
      const { factors, plan } = await twoFactors({ replicates: 3, hardToChange: ["T"], blocks: Array.from({ length: 12 }, (_, i) => `day ${Math.floor(i / 4) + 1}`) });
      // The true mean is 0 everywhere. The errors: one for each setting of T in each block and a smaller one for each run; or as much scatter, for each run its own.
      let [together, apart, warnings] = [0, 0, 0];
      const errors = noisyRows(200, 24, () => 0, 11).map((row) => row.map((v) => 100 * v));
      const covers = async (results) => {
        const surface = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, results, {});
        const { lower, upper } = await surface.predict([{ T: 80, pH: 6 }]);
        warnings += surface.warnings?.length ?? 0;
        return lower.X[0] <= 0 && upper.X[0] >= 0;
      };
      for (const row of errors) {
        together += await covers(plan.physicalRuns.map(({ T }, i) => row[12 + 2 * Math.floor(i / 4) + (T > 50 ? 1 : 0)] + 0.5 * row[i]));
        apart += await covers(plan.physicalRuns.map((_, i) => Math.sqrt(1.25) * row[i]));
      }
      return together < 0.9 * 200 && apart > 0.92 * 200 && !warnings && !plan.warnings?.length;
    },
  }, {
    says: /they must stand in the order of plan\.physicalRuns, and nothing warns.*there is no SD and no interval\..*Coefficients are per half range, not per unit/s,
    was: ["and nothing warns", "or a warning follows"],
    shown: async () => {
      const { factors, plan } = await twoFactors({});
      const { runs } = pw.doe.planRunSheet(plan);
      const made = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, runs.map(({ T }) => T / 10)); // in the order they were made
      const right = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, plan.physicalRuns.map(({ T }) => T / 10));
      const full = await pw.doe.fitResponseSurface(factors, plan.physicalRuns, [1, 2, 4, 9], { model: "interactions" });
      const { lower } = await full.predict([{ T: 50, pH: 6 }]);
      return Math.abs(right.coefficients.X[1] - 3) < 1e-9 && Math.abs(made.coefficients.X[1] - 3) > 1 && !made.warnings?.length && full.dfe === 0 && Number.isNaN(full.residualVariance[0]) && Number.isNaN(lower.X[0]);
    },
  }],
  joinSpectra: {
    says: /Runs are missing or were added: both are refused\..*fitResponseSurface takes any list of runs/s,
    was: ["both are refused", "both are left out"],
    shown: async () => {
      const { factors, plan } = await twoFactors({ replicates: 2 });
      const ids = pw.doe.planRunSheet(plan).runs.map(({ RunID }) => RunID);
      const join = (list) => pw.doe.joinSpectra(plan, list, list.map((_, i) => [i]));
      const some = await pw.doe.fitResponseSurface(factors, plan.physicalRuns.slice(1), [1, 2, 3, 4, 5, 6, 7]);
      return (await join(ids)).rows === 8 && (await refused(() => join(ids.slice(1)))) && (await refused(() => join([...ids, "another"]))) && some.dfe === 4;
    },
  },
  modelMatrix: {
    says: /All figures hold for the effects you named, and none warns of one you left out: a two-level plan looks perfect for "interactions" and says nothing of a curve/,
    was: [/All figures hold for.*?nothing of a curve\./, "They warn of a curve."],
    shown: async () => {
      const { plan } = await twoFactors({ family: "full-factorial", replicates: 2, model: "interactions" });
      const seen = await pw.doe.diagnostics(plan);
      const curved = (await twoFactors({ family: "full-factorial", replicates: 2, model: "quadratic" })).plan.diagnostics;
      return seen.isFullRank && Math.abs(seen.conditionNumber - 1) < 1e-9 && !seen.warnings?.length && !curved.isFullRank;
    },
  },
  CLS: [{
    says: /so close to % by volume, not by weight, and nothing warns\. For weight multiply each by its density and divide by the sum\..*For fractions by weight divide each by the density of its material, and set estimateScale\..*It does not turn volume into weight/s,
    was: [/with pure spectra of one path length they are shares.*?divide by the sum\./, "with it take estimateScale if path length, packing or density varies."],
    shown: async () => {
      // Half ethanol and half water by weight, as if their volumes added up.
      const [density, weight] = [[0.789, 0.998], [0.5, 0.5]];
      const pure = [10, 14].map((middle) => Array.from({ length: 30 }, (_, j) => Math.exp(-(((j - middle) / 4) ** 2))));
      const volume = weight.map((w, k) => w / density[k]);
      const whole = volume[0] + volume[1];
      const row = { X: Float64Array.from(pure[0], (_, j) => (volume[0] * pure[0][j] + volume[1] * pure[1][j]) / whole), rows: 1, cols: 30 };
      const fit = async (pureSpectra, estimateScale) => (await pw.fitCLS(row, null, { algorithm: "iot", pureSpectra, estimateScale })).predict(row);
      const found = [await fit(pure, false), await fit(pure, true)];
      const back = density.map((d, k) => d * found[0].concentrations.X[k]);
      const direct = await fit(pure.map((values, k) => values.map((v) => v / density[k])), true);
      return found.every(({ concentrations, qResiduals }) => Math.abs(concentrations.X[0] - volume[0] / whole) < 1e-6 && concentrations.X[0] > 0.55 && qResiduals[0] < 1e-12) && [back[0] / (back[0] + back[1]), direct.concentrations.X[0]].every((v) => Math.abs(v - 0.5) < 1e-6);
    },
  }, {
    says: /Its signal is then shared out among the components, and "iot" still gives fractions that sum to one\. Look at Q, which rises, though only with more channels than components/,
    was: [/Look at Q, which rises.*?components\./, "The sum shows it."],
    shown: async () => {
      const spectrum = (...values) => ({ X: Float64Array.from(values), rows: 1, cols: values.length });
      const fit = async (pureSpectra, row) => (await pw.fitCLS(row, null, { algorithm: "iot", pureSpectra })).predict(row);
      const [seen, blind] = [await fit([[1, 0, 0], [0, 1, 0]], spectrum(0.6, 0.3, 0.1)), await fit([[1, 0], [0, 1]], spectrum(0.6, 0.4))]; // a third substance on a third channel, and one that no channel tells apart
      const sum = (values) => values.reduce((a, b) => a + b, 0);
      return Math.abs(sum(seen.concentrations.X) - 1) < 1e-9 && seen.concentrations.X[0] > 0.62 && seen.qResiduals[0] > 0.01 && blind.qResiduals[0] < 1e-12;
    },
  }],
  PACLS: [{
    says: /from repeated scans of one sample subtract their mean first, or the analyte is fitted away without a warning.*For a drift: repeated scans of one sample, each less the mean of them/s,
    was: [/ The shape must hold nothing of the analyte.*?without a warning\./, ""],
    shown: async () => {
      // Ten scans of one beer while the instrument drifts; the model is made on every second beer and judged on the others, with and without that drift.
      const { cal } = setting(pw, all.beer);
      const p = cal.cols;
      const drift = (j) => 0.05 * Math.sin((3 * j) / p) + (0.02 * j) / p;
      const scans = noisyRows(10, p, () => 0).map((row, i) => row.map((v, j) => cal.X[5 * p + j] + (i / 10) * drift(j) + 0.01 * v));
      const mean = scans[0].map((_, j) => scans.reduce((sum, row) => sum + row[j], 0) / 10);
      const [half, others] = [0, 1].map((part) => cal.take(cal.ids.map((_, i) => i).filter((i) => i % 2 === part)));
      const drifted = new pw.Dataset({ ...others, X: others.X.map((v, k) => v + ((Math.floor(k / p) % 4) / 2) * drift(k % p)) });
      const error = async (options) => {
        const model = await pw.pipeline(pw.pacls(options)).fit(half);
        const { values } = await model.predict(drifted);
        return model.warnings?.length ? 0 : Math.sqrt(values.reduce((sum, v, i) => sum + (v - others.y[i]) ** 2, 0) / others.rows);
      };
      for (const numResidualComponents of [0, 4]) {
        const without = await error({ numResidualComponents });
        const [raw, less] = [await error({ numResidualComponents, augmentation: scans, numAugmentationComponents: 1 }), await error({ numResidualComponents, augmentation: scans.map((row) => row.map((v, j) => v - mean[j])), numAugmentationComponents: 1 })];
        if (raw < 2 * without || less > 1.05 * without) return false;
      }
      return true;
    },
  }, {
    says: /on beer one shape gives four times the error of none, and four shapes less than half of it/,
    was: [/on beer one shape.*?half of it\./, "more is better."],
    shown: async () => {
      const text = await printed("PACLS", "beer");
      const [none, one, four] = [/^0 shapes: RMSECV (\S+)/m, /^1 shape: RMSECV (\S+)/m, /^4 shapes: RMSECV (\S+)/m].map((what) => numberIn(text, what));
      return Math.round(one / none) === 4 && four < none / 2;
    },
  }],
  SBC: {
    says: /the error in the example on beer is 13 times as large.*every result is then off by about its mean there.*noiseStandardDeviation, the error it states.*can be far too small/s,
    was: [/can be far too small when they are few;/, "is the error to expect;"],
    shown: async () => {
      const text = await printed("SBC", "beer");
      const [without, error, stated, varies] = [/regularization 0: error (\S+?),/, /regularization 0\.0001: error (\S+?),/, /regularization 0\.0001: .*stated (\S+)/, /noise spectra: error (\S+?),/].map((what) => numberIn(text, what));
      return Math.round(without / error) === 13 && stated < error / 100 && varies > 2.5;
    },
  },
  MultiwayPCA: {
    says: /T² rises when it goes further than they did along known ways, as when it is slow; Q when it does what they never did, as a pause or a new band.*Q of the batches in the fit is lower than that of new ones as good/s,
    was: [/Q of the batches in the fit is lower than that of new ones as good\./, "their highest Q is the limit."],
    shown: async () => {
      const text = await printed("MultiwayPCA", "beer");
      const times = (name, what) => numberIn(text, new RegExp(`${name}: .*${what} x ([\\d.]+)`));
      let state = 7;
      const cube = (batches) => Array.from({ length: batches }, () => Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => (state = (state * 48271) % 2147483647) / 2147483647)));
      const own = cube(12);
      const model = await pw.multiwayPCA({ numComponents: 2 }).fit(own);
      const mean = async (rows) => (await model.diagnostics(rows)).qResiduals.reduce((a, b) => a + b, 0) / rows.length;
      return times("half as fast", "T²") > 5 && ["a pause of 4 steps", "a new band at the end"].every((name) => times(name, "T²") < 1 && times(name, "Q") > 2) && (await mean(cube(40))) > 1.2 * (await mean(own));
    },
  },
  correctBias: [{
    says: /A slope below 1 is normal: a model with errors shows one when nothing has changed, however many samples you take\./,
    was: [/A slope below 1 is normal.*?you take\./, "With few samples correct the bias only."],
    shown: async () => {
      // Two overlapping bands; calibration, correction and judges all from the same instrument.
      let seed = 1;
      const make = (rows) => {
        const own = noisyRows(rows, 33, () => 0, (seed += 7919)).map((row) => row.map((v) => 100 * v)); // two contents, the error of the reference, 30 channels
        const X = own.map(([a, b, , ...noise]) => noise.map((v, j) => 0.1 * (10 + a) * Math.exp(-(((j - 10) / 4) ** 2)) + 0.1 * (5 + b) * Math.exp(-(((j - 14) / 5) ** 2)) + 0.05 * v));
        return new pw.Dataset({ ...rowsAs(X), y: Float64Array.from(own, ([a, , error]) => 10 + a + 0.5 * error) });
      };
      const rmse = async (model, rows) => Math.sqrt((await model.predict(rows)).values.reduce((sum, v, i) => sum + (v - rows.y[i]) ** 2, 0) / rows.rows);
      let worse = 0;
      for (let k = 0; k < 10; k++) {
        const [fitted, few, judges] = [await pw.pipeline(pw.pls({ components: 2 })).fit(make(60)), make(200), make(200)];
        const { model } = await pw.correctBias(fitted, few);
        worse += model.slope < 0.9 && (await rmse(model, judges)) > (await rmse(fitted, judges));
      }
      return worse >= 9;
    },
  }, {
    says: /The new samples are few or alike in content: a slope then follows their errors and can do great harm\. Scans of one sample count as one/,
    was: [/ Scans of one sample count as one\./, ""],
    shown: async () => {
      const text = await printed("correctBias", "24x3 filter instrument"); // 6 new samples
      return numberIn(text, /; slope and bias corrected (\S+)/) > 5 * numberIn(text, /error of the others (\S+?);/);
    },
  }],
  BiasCorrectedRegressor: {
    says: /a wrong one far outside the others pulls the line to itself, and then looks right/,
    was: [/Do not count on "robust".*?looks right\./, '"robust" finds it.'],
    shown: async () => {
      const text = await printed("BiasCorrectedRegressor", "beer");
      return numberIn(text, /bias only, robust: .*wrong one (\S+)/) < 0.1 && numberIn(text, /slope and bias, robust: .*wrong one (\S+)/) > 0.9;
    },
  },
  DomainInvariantPLS: [{
    says: /The size of the penalty depends on the units of the spectra and of the response: 1 can mean nothing for absorbance, and 1000 something else for % than for mg\/g/,
    was: [/on the units of the spectra and of the response: 1.*?mg\/g\./, "on the units of the spectra, so 1 can mean nothing for absorbance."],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const [calibration, few] = [[0, 1], [2]].map((places) => cal.take(cal.ids.map((_, i) => i).filter((i) => places.includes(i % 4))));
      const predicted = async (unit, regularization) => (await (await pw.domainInvariantPls({ components: 4, regularization }).fit(new pw.Dataset({ ...calibration, y: calibration.y.map((v) => unit * v) }), few)).predict(cal)).values.map((v) => v / unit);
      const apart = async (regularization) => {
        const [a, b] = [await predicted(1, regularization), await predicted(10, regularization)];
        return a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);
      };
      return (await apart(0)) < 1e-6 && (await apart(1000)) > 0.01;
    },
  }, {
    says: /regularization 0, which only gives each set its own mean: on the beer spectra that is nearly all of the gain.*predicts the calibration's mean content for their mean spectrum, and that difference becomes a bias of every prediction/s,
    was: [/and that difference becomes a bias of every prediction\./, "which it corrects."],
    shown: async () => {
      const text = await printed("DomainInvariantPLS", "beer");
      const [plain, zero, most] = [/PLS as it is: error (\S+)/, /regularization 0: error (\S+)/, /regularization 1000: error (\S+)/].map((what) => numberIn(text, what));
      const { cal } = setting(pw, all.beer);
      const [few, rest] = [true, false].map((low) => cal.select(cal.ids.filter((_, i) => cal.y[i] < 9 === low))); // new spectra of low content only
      const { values } = await (await pw.domainInvariantPls({ components: 4 }).fit(rest, few)).predict(few);
      const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
      return plain - zero > 0.9 * (plain - most) && Math.abs(mean(values) - mean(rest.y)) < 1e-6 && mean(rest.y) - mean(few.y) > 1;
    },
  }],
  SpectralRegistration: {
    says: /The bands are broad, as in NIR: other content or scatter then reads as a shift/,
    was: [/The bands are broad.*?reads as a shift\./, "The bands are narrow."],
    shown: async () => numberIn(await printed("SpectralRegistration", "beer"), /where there are none: typically (\S+) points/) > 0.3,
  },
  LoadingSpaceStandardization: {
    says: /The calibration samples can be measured over the temperatures of use: one model for all is simpler, needs no thermometer and can be as good\. The temperature is not measured, or not that of the sample: the example shows what an error of 5 degrees costs/,
    was: [/The calibration samples can be measured.*?as good\. /, ""],
    shown: async () => {
      const text = await printed("LoadingSpaceStandardization", "beer 1100-1328 nm");
      return numberIn(text, /too low, (\S+)/) > 5 * numberIn(text, /3 components: (\S+?);/);
    },
  },
  CanonicalCorrelationTransfer: {
    says: /the rest is lost, the noise but also a new substance, and with it most of the Q residual that should warn of it/,
    was: [/the rest is lost.*?warn of it\./, "the rest is noise."],
    shown: async () => (await leftOfNewBand(pw.canonicalCorrelationTransfer({ numComponents: 5 }))) < 0.1,
  },
  DirectStandardization: {
    says: /whatever they do not show is lost: noise, but also a new substance, and with it much of the Q residual that should warn of it/,
    was: [/so whatever they do not show.*?warn of it\./, "so the noise is lost."],
    shown: async () => (await leftOfNewBand(pw.directStandardization())) < 0.1,
  },
  SpectralSpaceTransform: {
    says: /the rest stays as measured, so that Q can still warn of a new substance/,
    was: [/the rest stays as measured.*?new substance\./, "the rest is lost."],
    shown: async () => (await leftOfNewBand(pw.spectralSpaceTransform())) > 0.9,
  },
  DynamicOrthogonalProjection: {
    says: /A lower error does not prove that the conditions changed: like OSC it also removes variation unrelated to the content/,
    was: [/A lower error does not prove.*?to the content\./, "A lower error proves that the conditions changed."],
    shown: async () => {
      // The same example where nothing has changed.
      const text = await printed("DynamicOrthogonalProjection", "beer", [/const second = \(rows\) => .*;/, "const second = (rows) => rows;"]);
      return numberIn(text, /2 directions: error (\S+)/) < 0.8 * numberIn(text, /without DOP: error (\S+)/);
    },
  },
  GLSW: {
    says: /Between two instruments it is often the largest part.*so take false.*false for "paired", true for "grouped"/,
    was: [/ Between two instruments it is often.*?\| \|.*?\|/, " | | true |"],
    shown: async () => {
      // An axis that is off by half a point: with the mean left in, GLSW does not help.
      const { cal, template } = setting(pw, all.beer);
      const moved = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => ((k + 1) % cal.cols ? v + 0.5 * (cal.X[k + 1] - v) : v)) });
      const shift = async (...filter) => {
        const [rows, there] = filter.length ? await Promise.all([after(cal, ...filter), pw.fitSteps(filter, cal).then((fitted) => fitted.transform(moved))]) : [cal, moved];
        const fitted = await template.fit(rows);
        const [a, b] = [await fitted.predict(rows), await fitted.predict(there)];
        return a.values.reduce((sum, v, i) => sum + Math.abs(b.values[i] - v), 0) / cal.rows;
      };
      const paired = (center) => pw.glsw({ alpha: 0.02, mode: "paired", center, xReference: cal, xExternal: moved });
      const without = await shift();
      return (await shift(paired(true))) > 0.8 * without && (await shift(paired(false))) < 0.25 * without;
    },
  },
  OPLEC: {
    says: /all positive prove nothing: on beer from 1100 to 1328 nm they are, and the error is 16 times as large/,
    was: [/ Path lengths that are all positive.*? without the step\./, ""],
    shown: async () => {
      const text = await printed("OPLEC", "beer 1100-1328 nm");
      return /, 0 of 40 of them/.test(text) && Math.round(numberIn(text, /with it (\S+)/) / numberIn(text, /without OPLEC (\d+\.\d+)/)) === 16;
    },
  },
  Transformer: {
    says: /A wrong option shows up only then in most of those functions too; pw\.snv\(\) and some others refuse it at once/,
    was: [/- Not when: .*/, "- Not when: You write a new script: pw.snv() and the like refuse a wrong name or option as soon as you make them. This one finds a wrong name or option only when the step is fitted."],
    shown: async () => {
      const made = (js) => {
        try {
          const given = pw[js]({ windw: 3 });
          given?.catch?.(() => {}); // (a function of a dataset, which refuses it later)
          return Boolean(given?.op);
        } catch (error) {
          return /windw/.test(error.message) ? false : null;
        }
      };
      const told = now.entries.filter(({ js, fields }) => fields.Stage === "preprocess" && typeof pw[js] === "function").map(({ js }) => made(js));
      return made("savgol") && made("snv") === false && told.filter((late) => late).length > told.filter((late) => late === false).length;
    },
  },
  BandNormalizer: {
    says: /as after SNV or in a derivative, gives huge values without meaning; only one that is zero is named, in a script's warnings/,
    was: ["gives huge values without meaning; only one that is zero is named, in a script's warnings", "cannot be divided by"],
    shown: async () => {
      const { transformed, warnings } = await pw.fitSteps([pw.snv(), pw.bandNormalize({ start: 1100, end: 1500 })], all.beer.role("calibration"));
      return largest(transformed) > 1000 && !warnings.length;
    },
  },
  PQN: {
    says: /Derivatives and SNV spectra give factors without meaning, and nothing warns you/,
    was: ["give factors without meaning, and nothing warns you", "cannot be used"],
    shown: async () => {
      const spectra = await after(all.beer.role("calibration"), pw.snv());
      return Math.min(...(await (await pw.fitSteps([pw.pqn()], spectra)).dilutionFactors(spectra))) > 100;
    },
  },
  AddNoise: {
    says: /1 when one count is one electron, else √gain, with the gain in counts per electron/,
    was: [/a factor before the square root.*?per electron \|/, "a factor, 1 for raw counts |"],
    shown: async () => {
      // Light of 4000 counts on a detector with 2 counts per electron: 2000 electrons, so an SD of 2 √2000 counts.
      const flat = rowsAs(Array.from({ length: 50 }, () => Array(200).fill(4000)));
      const noisy = await pw.augmentation.addNoise({ distribution: "poisson", scale: Math.SQRT2, seed: 1 }).fitTransform(flat);
      const sd = Math.sqrt(noisy.X.reduce((sum, v) => sum + (v - 4000) ** 2, 0) / noisy.X.length);
      return Math.abs(sd / (2 * Math.sqrt(2000)) - 1) < 0.03;
    },
  },
  estimateDetectorNoise: {
    says: /the gain comes out too low, or, when the read variance is fitted too, that one does, even below zero/,
    was: [/it counts as light: the gain.*?below zero/, "it counts as light and the gain comes out too low"],
    shown: async () => {
      const text = await printed("estimateDetectorNoise", "beer", ["groups: levels, readVariance: dark.readVariance }", "groups: levels }"], ["${without.gain.toFixed(2)}", "${without.gain.toFixed(2)}, read variance ${without.readVariance}"]);
      return Math.abs(numberIn(text, /left in: gain (\S+),/) - 2) < 0.15 && numberIn(text, /read variance (\S+)/) < 0 && numberIn(await printed("estimateDetectorNoise"), /left in: gain (\S+)/) < 1.7;
    },
  },
  ArPLS: {
    says: /With λ too large.*: lower λ\. On spectra with almost no noise it can do so at any λ.*use airPLS or AsLS/,
    was: [/With λ too large.*?use airPLS or AsLS there\./, "On very smooth spectra, or with λ too large for the bend of the background, the baseline can end far below the spectrum and leave most of it there: lower λ, or try airPLS."],
    shown: async () => {
      const points = Array.from({ length: 800 }, (_, j) => j);
      const peaks = points.map((j) => Math.exp(-(((j - 200) / 12) ** 2)) + 0.7 * Math.exp(-(((j - 500) / 18) ** 2)));
      const data = rowsAs([peaks.map((v, j) => v + 2 * ((2 * j) / 799 - 1) ** 2)]);
      const noisy = await pw.augmentation.addNoise({ scale: 0.01, seed: 1 }).fitTransform(data);
      const rest = async (rows, step) => Math.sqrt((await after(rows, step)).X.reduce((sum, v, j) => sum + (v - peaks[j]) ** 2, 0) / 800);
      const smooth = [];
      for (const lambda of [1e4, 1e5, 1e6, 1e7]) smooth.push(await rest(data, pw.arpls({ lambda })));
      return Math.min(...smooth) > 0.5 && (await rest(data, pw.airpls({ lambda: 1e5 }))) < 0.05 && (await rest(data, pw.asls({ lambda: 1e5, asymmetry: 0.01 }))) < 0.05 && (await rest(noisy, pw.arpls({ lambda: 1e5 }))) < 0.05 && (await rest(noisy, pw.arpls({ lambda: 1e10 }))) > 0.5;
    },
  },
  SplitConformalRegressor: {
    says: /\| groups \| [^|]*true for the batches of the data, or the name of another column of the samples \|/,
    was: ["the batches of the data, or the name of another column of the samples |", "the batches of the data, the name of another column of the samples, or a label for each sample |"],
    shown: async () => {
      const cal = all.beer.role("calibration");
      const scans = cal.withSamples([{ name: "SampleID", values: cal.ids.map((_, i) => `S${i >> 1}`) }]);
      const takes = async (groups) => {
        try {
          await pw.splitConformal(pw.pipeline(pw.pls({ components: 2 })), { groups }).fit(scans);
          return true;
        } catch (error) {
          return error.code === "INVALID_OPTION" ? false : null;
        }
      };
      return (await takes("SampleID")) && (await takes(scans.column("SampleID").values)) === false;
    },
  },
  PCA: {
    says: /In beer from 400 to 2250 nm, after SNV, the first holds 90 % of the variation, and its correlation with the extract is 0\.16/,
    was: ["its correlation with the extract is 0.16", "it follows the extract"],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const spectra = pw.preprocess(cal, [pw.snv()]);
      const model = await pw.pca({ numComponents: 2 }).fit(spectra);
      const { scores } = await model.transform(spectra);
      const mean = cal.y.reduce((sum, v) => sum + v, 0) / cal.rows;
      const [t, y] = [cal.y.map((_, i) => scores[2 * i]), cal.y.map((v) => v - mean)];
      const sum = (a, b) => a.reduce((total, v, i) => total + v * b[i], 0);
      return Math.round(100 * model.explainedVarianceRatio[0]) === 90 && Math.abs(sum(t, y) / Math.sqrt(sum(t, t) * sum(y, y))).toFixed(2) === "0.16";
    },
  },
  DModX: {
    says: /For new samples it puts the spectra in the same order as Q.*With 926 wavelengths it is 1\.04, and 15 of the 40 calibration samples of beer are above it \(SNV, 4 components\).*beyond in a script, look at T² and Q only/s,
    was: ["15 of the 40 calibration samples of beer are above it", "2 of the 40 calibration samples of beer are above it"],
    shown: async () => {
      const { cal, fresh, template } = setting(pw, all.beer);
      const fitted = await template.fit(cal);
      const [own, others] = [await fitted.diagnostics(), await fitted.diagnostics(fresh)];
      const order = (key) => others.rows.slice().sort((a, b) => a[key] - b[key]).map(({ id }) => id).join();
      return cal.cols === 926 && own.limits.dmodx.toFixed(2) === "1.04" && own.rows.filter(({ dmodxRatio }) => dmodxRatio > 1).length === 15 && order("q") === order("dmodx") && own.rows.some(({ dmodxRatio, beyond }) => dmodxRatio > 1 && !beyond);
    },
  },
  HotellingT2: {
    says: /the lower one for the samples of the model, the higher one for new samples.*with 20 scans of each of 10 batches, about 3 in 10 scans of new good batches lay beyond in a made-up test/s,
    was: ["about 3 in 10 scans", "about 1 in 20 scans"],
    shown: async () => {
      const share = async (batches, scans) => {
        let [count, of, ordered] = [0, 0, true];
        for (let k = 0; k < 20; k++) {
          const model = await pw.pipeline(pw.pls({ components: 4 })).fit(batchesOf(batches, scans, 2 * k + 1));
          const { rows, limits } = await model.diagnostics(batchesOf(100, 1, 2 * k + 2));
          ordered &&= limits.t2Calibration < limits.t2;
          count += rows.filter(({ t2Ratio }) => t2Ratio > 1).length;
          of += rows.length;
        }
        return ordered ? count / of : NaN;
      };
      const [together, apart] = [await share(10, 20), await share(200, 1)];
      return together > 0.25 && together < 0.35 && apart > 0.03 && apart < 0.07;
    },
  },
  latentDiagnostics: {
    says: /Of 40 beers left out, 15 are above that of Q with 4 components and 31 with 10; above the limit of the outlier plot, which lies higher, 7 with 4\./,
    was: ["lies higher, 7 with 4", "lies lower, 20 with 4"],
    shown: async () => {
      const { cal, template } = setting(pw, all.beer);
      let [below, count] = [0, 0];
      for (let part = 0; part < 5; part++) {
        const rows = (left) => cal.take([...cal.ids.keys()].filter((i) => (i % 5 === part) === left));
        const model = await template.fit(rows(false));
        const [plot, path] = [await model.diagnostics(rows(true)), await model.latentDiagnostics(rows(false))];
        if (path.qLimit.at(-1) < plot.limits.q) below++;
        count += plot.rows.filter(({ qRatio }) => qRatio > 1).length;
      }
      return below === 5 && count === 7;
    },
  },
  QResiduals: [{
    says: /a wavelength axis that moved far\..*A small shift of the axis hardly shows: 1 nm on beer spoiled all 20 test predictions, and Q flagged 3\. Guard the axis with a stable standard/s,
    was: [/ A small shift of the axis hardly shows:.*?stable standard; see challengeModel\./, ""],
    shown: async () => {
      const { cal, fresh, template, folds } = setting(pw, all.beer);
      const { rmse } = await pw.crossValidate(template, cal, folds);
      const model = await template.fit(cal);
      const before = (await model.predict(fresh)).values;
      const seen = async (steps) => {
        const at = (k) => k - (k % fresh.cols) + Math.min(fresh.cols - 1, (k % fresh.cols) + 1);
        const moved = new pw.Dataset({ ...fresh, X: fresh.X.map((v, k) => v + steps * (fresh.X[at(k)] - v)) });
        const after = (await model.predict(moved)).values;
        return [after.filter((v, i) => Math.abs(v - before[i]) > rmse).length, (await model.diagnostics(moved)).rows.filter(({ qRatio }) => qRatio > 1).length].join();
      };
      return (await seen(0.5)) === "20,3" && (await seen(1)) === "20,20";
    },
  }, {
    says: /On beer 7 of 40 samples that were left out did with 4 components, 18 with 7\./,
    was: ["18 with 7.", "2 with 7."],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const beyond = async (components) => {
        let count = 0;
        for (let part = 0; part < 5; part++) {
          const rows = (left) => cal.take(cal.ids.map((_, i) => i).filter((i) => (i % 5 === part) === left));
          const fitted = await pw.pipeline(pw.snv(), pw.pls({ components })).fit(rows(false));
          count += (await fitted.diagnostics(rows(true))).rows.filter(({ qRatio }) => qRatio > 1).length;
        }
        return count;
      };
      return (await beyond(4)) === 7 && (await beyond(7)) === 18;
    },
  }],
  spectralDistance: {
    says: /"correlation" when path length or packing changes size and offset; Euclidean distance after SNV gives the same order.*A small one lets directions that hold only noise decide; a large one comes close to Euclidean distance/s,
    was: ["Euclidean distance after SNV gives the same order", "Euclidean distance as measured gives the same order"],
    shown: async () => {
      const { cal } = setting(pw, all["beer 1100-1328 nm"]);
      const [set, first] = [0, 1].map((k) => cal.take(cal.ids.map((_, i) => i).filter((i) => i % 2 !== k)));
      const noisy = await pw.augmentation.addNoise({ scale: 0.0005, seed: 1 }).fitTransform(first);
      const snv = (rows) => pw.preprocess(rows, [pw.snv()]);
      const order = ({ distances }) => distances.map((row) => row.map((_, k) => k).sort((a, b) => row[a] - row[b]).join()).join("|");
      const apart = async (options) => order(await pw.spectralDistance(noisy, first, options));
      const found = async (regularization) => {
        const { distances } = await pw.spectralDistance(snv(noisy), snv(first), { method: "mahalanobis", calibration: snv(set), regularization });
        return distances.filter((row, i) => row.indexOf(Math.min(...row)) === i).length;
      };
      const euclidean = order(await pw.spectralDistance(snv(noisy), snv(first)));
      const wide = order(await pw.spectralDistance(snv(noisy), snv(first), { method: "mahalanobis", calibration: snv(set), regularization: 1e6 }));
      return (await apart({ method: "correlation" })) === euclidean && (await apart({})) !== euclidean && wide === euclidean && (await found(1e-6)) < (await found(0.01));
    },
  },
  scoreEllipse: {
    says: /it can lie inside this ellipse and far out in the next two components.*made from 20 scans of each of 10 batches, it left out about twice as many good new ones as it says, in a made-up test/s,
    was: ["about twice as many good new ones as it says", "no more good new ones than it says"],
    shown: async () => {
      const share = async (batches, scans) => {
        let count = 0;
        for (let k = 0; k < 20; k++) {
          const [old, later] = [batchesOf(batches, scans, 2 * k + 1), batchesOf(100, 1, 2 * k + 2)];
          const model = await pw.pca({ numComponents: 2 }).fit(old);
          const [scores, points] = [await model.transform(old), await model.transform(later)].map(({ scores: X }) => ({ X, rows: X.length / 2, cols: 2 }));
          count += (await pw.scoreEllipse(scores, { points })).outside.filter(Boolean).length;
        }
        return count / 2000;
      };
      const [together, apart] = [await share(10, 20), await share(200, 1)];
      return together > 0.08 && together < 0.12 && apart > 0.03 && apart < 0.06;
    },
  },
  kernelTwoSampleTest: {
    says: /for a shift of one point, which moves the predictions by 2\.6 times the RMSECV.*another range of content is enough\. Name the sample of each scan in the two lists of specimens, or p is small though nothing changed/s,
    was: ["or p is small though nothing changed", "or p is a little too high"],
    shown: async () => {
      const { cal, template, folds } = setting(pw, all.beer);
      const fitted = await template.fit(cal);
      const moved = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => ((k + 1) % cal.cols ? cal.X[k + 1] : v)) });
      const [before, after] = [await fitted.predict(cal), await fitted.predict(moved)];
      const change = Math.sqrt(before.values.reduce((sum, v, i) => sum + (v - after.values[i]) ** 2, 0) / cal.rows);
      const window = pw.preprocess(all["beer 1100-1328 nm"].role("calibration"), [pw.snv()]);
      const byContent = window.ids.map((_, i) => i).sort((a, b) => window.y[a] - window.y[b]);
      const content = await pw.kernelTwoSampleTest(window.take(byContent.slice(0, 20)), window.take(byContent.slice(20)), { numPermutations: 199 });
      const small = [0, 0]; // p of 0.05 or less among 40 comparisons of batches of one kind: by scans, by batches
      for (let k = 0; k < 40; k++) {
        const [a, b] = [batchesOf(8, 5, 2 * k + 1), batchesOf(8, 5, 2 * k + 2)];
        for (const [j, names] of [{}, { referenceSpecimenIds: a.groups.map((name) => `old ${name}`), newSpecimenIds: b.groups }].entries()) small[j] += (await pw.kernelTwoSampleTest(a, b, { numPermutations: 99, ...names })).pValue <= 0.05;
      }
      return (change / (await pw.crossValidate(template, cal, folds)).rmse).toFixed(1) === "2.6" && content.pValue <= 0.005 && small[0] > 30 && small[1] < 7;
    },
  },
  MLR: {
    says: /channels are about as many as the samples: noise then goes straight into the factors, and the error can be several times that of PLS\. With whole spectra it fits the calibration exactly/,
    was: [/The channels are about as many.*?With whole/, "The spectrum is whole: with as many channels as samples it predicts badly. With whole"],
    shown: async () => {
      const { cal, folds } = setting(pw, all["24x40 negative values"]);
      const error = async (...steps) => (await pw.crossValidate(pw.pipeline(pw.snv(), ...steps), cal, folds)).rmse;
      const features = Array.from({ length: 19 }, (_, i) => Math.floor(((i + 0.5) * cal.cols) / 19)); // a training set holds 19 or 20
      return (await error(pw.selectFeatures({ features }), pw.mlr())) > 3 * (await error(pw.pls({ components: 2 }))) && (await pw.pipeline(pw.mlr()).fit(cal)).warnings.some((text) => /exactly/.test(text));
    },
  },
  PCR: {
    says: /PCR often needs more components than PLS\. A component in between may add nothing, so do not stop at the first rise of RMSECV/,
    was: ["so do not stop at the first rise", "so stop at the first rise"],
    shown: async () => {
      const { cal, folds } = setting(pw, all.beer);
      const { rmsecv } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pcr({ components: 10 })), cal, folds);
      return rmsecv[1] > rmsecv[0] && Math.min(...rmsecv) < 0.6 * rmsecv[0];
    },
  },
  HuberPLS: [{
    says: /on whole beer spectra with 4 of 40 references wrong it often loses to PLS at 2 components and gains about a tenth at 4; at 1100 to 1328 nm the error more than halves/,
    was: ["it often loses to PLS at 2 components and gains about a tenth at 4;", "it loses to PLS;"],
    shown: async () => {
      // 40 random choices of the four wrong samples: the error of Huber PLS divided by that of PLS, both against the true values. In 5 folds, where it mostly loses at 2 components, and in 10, where it loses in a quarter of them or more.
      const ratios = async (study, components, folds) => {
        const spectra = snvOf(study);
        const step = 3 * spreadOf(spectra.y);
        const list = [];
        for (let k = 1; k <= 40; k++) {
          const wrong = dealtOut(spectra.ids.map((_, i) => i), 7919 * k).slice(0, 4);
          const signs = dealtOut([1, 1, 1, 1, -1, -1, -1, -1], 104729 * k);
          const spoilt = new pw.Dataset({ ...spectra, y: spectra.y.map((v, i) => v + (wrong.includes(i) ? signs[wrong.indexOf(i)] * step : 0)) });
          const [pls, huber] = await Promise.all([pw.pls({ components }), pw.huberPls({ components })].map(async (model) => {
            const { predictions } = await pw.crossValidate(pw.pipeline(model), spoilt, folds);
            return predictions.values.reduce((sum, v, i) => sum + (v - spectra.y[i]) ** 2, 0);
          }));
          list.push(Math.sqrt(huber / pls));
        }
        return list.sort((a, b) => a - b);
      };
      const five = { method: "venetian", folds: 5, blockSize: 1 };
      const ten = { ...five, folds: 10 };
      const losses = async (folds) => (await ratios("beer", 2, folds)).filter((ratio) => ratio > 1).length;
      const [four, fourInTen] = [(await ratios("beer", 4, five))[20], (await ratios("beer", 4, ten))[20]];
      const good = [];
      for (const folds of [five, ten]) for (const components of [2, 4]) good.push((await ratios("beer 1100-1328 nm", components, folds))[20]);
      return (await losses(five)) > 25 && (await losses(ten)) >= 10 && Math.abs(four - 0.9) < 0.05 && fourInTen < 0.95 && good.every((ratio) => ratio < 0.5);
    },
  },
  {
    says: /a sample far from the others pulls the model towards it, keeps a small residual and its full weight/,
    was: ["keeps a small residual and its full weight", "and loses its weight"],
    shown: async () => {
      // A band of something else on one spectrum of 40, which has nothing to do with its reference value.
      const { cal, folds } = setting(pw, all["beer 1100-1328 nm"]);
      const odd = new pw.Dataset({ ...cal, X: cal.X.map((v, k) => v + (Math.floor(k / cal.cols) === 13 ? 0.3 * Math.exp(-((((k % cal.cols) - 60) / 6) ** 2)) : 0)) });
      const model = pw.pipeline(pw.snv(), pw.huberPls({ components: 4 }));
      const [before, now] = [await pw.crossValidate(model, cal, folds), await pw.crossValidate(model, odd, folds)];
      return (await model.fit(odd)).details.trainingWeights[13] === 1 && now.rmse > 10 * before.rmse;
    },
  }],
  KernelPLS: {
    says: /far from it the rbf kernel falls back to one constant value/,
    was: ["falls back to one constant value", "goes on in a straight line"],
    shown: async () => {
      const { cal } = setting(pw, all["beer 1100-1328 nm"]);
      const far = new pw.Dataset({ ...cal, X: cal.X.map((v) => 50 + v * 2) });
      const { values } = await (await pw.pipeline(pw.kernelPls({ components: 4 })).fit(cal)).predict(far);
      return Math.max(...values) - Math.min(...values) < 1e-9;
    },
  },
  "KNN regression": [{
    says: /Scans of one sample count one by one: average them first/,
    was: ["count one by one: average them first", "count as one: do not average them"],
    shown: async () => {
      // 12 samples scanned three times: the 3 nearest scans are nearly always those of one sample.
      const spectra = pw.preprocess(synthetic(pw, { rows: 36, batches: Array(12).fill(3), repeats: true, seed: 3 }), [pw.snv()]);
      let [several, asked] = [0, 0];
      for (const batch of spectra.groupNames()) {
        const [others, own] = [false, true].map((held) => spectra.take(spectra.ids.map((_, i) => i).filter((i) => (spectra.groups[i] === batch) === held)));
        const index = Array.from((await (await pw.pipeline(pw.knnRegression({ neighbors: 3 })).fit(others)).neighbors(own)).index).flat();
        for (let i = 0; i < own.rows; i++, asked++) if (new Set(index.slice(3 * i, 3 * i + 3).map((j) => others.groups[j])).size > 1) several++;
      }
      return asked === 36 && several < 4;
    },
  },
  {
    says: /"cosine" ignores their size, and after SNV gives the same neighbours/,
    was: ["and after SNV gives the same neighbours", "and after SNV gives other neighbours"],
    shown: async () => {
      const { cal } = setting(pw, all.beer);
      const near = async (distance) => (await (await pw.pipeline(pw.snv(), pw.knnRegression({ neighbors: 3, distance })).fit(cal)).neighbors(cal)).index;
      return JSON.stringify(await near("cosine")) === JSON.stringify(await near("euclidean"));
    },
  }],
  LSSVM: [
    {
      says: /they leave out one scan, not a sample or batch, so repeats make them too good/,
      was: ["one scan, not a sample or batch, so repeats make them too good", "one sample at a time"],
      shown: async () => {
        // Every spectrum twice, with a little noise.
        const { cal } = setting(pw, all["24x40 counts"]);
        const rows = Array.from({ length: 2 * cal.rows }, (_, i) => i >> 1);
        const scans = pw.preprocess(cal, [pw.snv()]).take(Array.from({ length: cal.rows }, (_, i) => i));
        const wobble = noisyRows(rows.length, cal.cols, () => 0, 5).flat();
        const twice = new pw.Dataset({ name: "twice", axis: scans.axis, axisUnit: scans.axisUnit, X: Float64Array.from(rows.flatMap((i) => Array.from(scans.X.subarray(i * cal.cols, (i + 1) * cal.cols))), (v, k) => v + 0.1 * wobble[k]), y: Float64Array.from(rows, (i) => scans.y[i]), ids: rows.map((i, k) => `${i}-${k}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, k) => k) });
        const { details } = await pw.pipeline(pw.lssvm({ gamma: 100 })).fit(twice);
        const loo = Math.sqrt(details.looResiduals.reduce((sum, v) => sum + v * v, 0) / twice.rows);
        const { rmse } = await pw.crossValidate(pw.pipeline(pw.lssvm({ gamma: 100 })), twice, { foldIds: rows.map((i) => i % 5) });
        return loo < 0.7 * rmse;
      },
    },
    {
      says: /A good range and preprocessing matter more than the kernel/,
      was: ["matter more than the kernel", "matter less than the kernel"],
      shown: async () => {
        const cut = Math.min(...(await errorsOf(snvOf("beer 1100-1328 nm"), [pw.pls({ components: 6 })])));
        const spectra = snvOf("beer");
        const width = (await pw.pipeline(pw.lssvm({ kernel: "rbf", scale: false })).fit(spectra)).details.fittedKernelScale;
        for (const kernelScale of [width, 3 * width, 10 * width]) for (const gamma of [1e2, 1e4, 1e6, 1e8]) if ((await pw.crossValidate(pw.pipeline(pw.lssvm({ kernel: "rbf", scale: false, gamma, kernelScale })), spectra, setting(pw, all.beer).folds)).rmse < cut) return false;
        return true;
      },
    },
  ],
  Leverage: {
    says: /The leverages of the calibration add up to the number of components plus one/,
    was: ["components plus one", "components"],
    shown: async () => {
      const { cal, template } = setting(pw, all.beer);
      const { rows, limits } = await (await template.fit(cal)).sampleDiagnostics(cal, {});
      return Math.abs(rows.reduce((sum, { leverage }) => sum + leverage, 0) - limits.components - 1) < 1e-8;
    },
  },
  CooksDistance: {
    says: /a few good samples lie above it in most calibrations.*The value on the page keeps the components as they are/,
    was: ["a few good samples lie above it in most calibrations", "no good sample lies above it"],
    shown: async () => {
      const { cal, template } = setting(pw, all.beer);
      const fitted = await template.fit(cal);
      const above = async (options) => (await fitted.cooksDistance(cal, options)).rows.map(({ cooksDistance }) => cooksDistance);
      const [page, kept] = [(await fitted.sampleDiagnostics(cal, {})).rows.map(({ cooksDistance }) => cooksDistance), await above({ method: "conditional" })];
      return kept.filter((v) => v > 4 / cal.rows).length > 1 && page.every((v, i) => Math.abs(v - kept[i]) <= 1e-9 * v);
    },
  },
  StudentizedResiduals: {
    says: /At the edge of the calibration a wrong reference can still hide, because the components turn towards it: look at the error in cross-validation too/,
    was: [": look at the error in cross-validation too", ", also in cross-validation"],
    shown: async () => {
      // One reference value of beer 3 SD too high: its studentized residual is 0.4, its error in cross-validation the largest of all.
      const { cal, template, folds } = setting(pw, all.beer);
      const wrong = new pw.Dataset({ ...cal, y: cal.y.map((v, i) => v + (i === 20 ? 7.3 : 0)) });
      const { rows } = await (await template.fit(wrong)).sampleDiagnostics(wrong, {});
      const { predictions } = await pw.crossValidate(template, wrong, folds);
      const errors = predictions.values.map((v, i) => Math.abs(v - wrong.y[i]));
      return Math.abs(rows[20].studentizedResidual) < 1 && errors[20] === Math.max(...errors);
    },
  },
  modelContributions: [{
    says: /That of Q is taken from the calibration spectra: new ones, also ordinary ones, pass it more often than 1 time in 20/,
    was: ["pass it more often than 1 time in 20", "pass it 1 time in 20"],
    shown: async () => {
      // Each fifth of the calibration samples as new spectra: how many of them, and of those of the fit, have Q above the limit.
      const beyond = async (study) => {
        const { cal, template } = setting(pw, all[study]);
        const counts = [0, 0];
        for (let fold = 0; fold < 5; fold++) {
          const [fit, held] = [false, true].map((out) => cal.take(cal.ids.map((_, i) => i).filter((i) => (i % 5 === fold) === out)));
          const model = await template.fit(fit);
          for (const [k, rows] of [fit, held].entries()) {
            const { rows: samples, limits } = await model.diagnostics(rows);
            counts[k] += samples.filter(({ q }) => q > limits.q).length;
          }
        }
        return [counts[0] / (4 * cal.rows), counts[1] / cal.rows];
      };
      return (await Promise.all(["beer", "beer 1100-1328 nm"].map(beyond))).every(([own, others]) => own <= 0.05 && others > 0.1);
    },
  },
  {
    says: /A sample below both limits has nothing to explain; that is no proof that nothing foreign is there/,
    was: ["that is no proof that nothing foreign is there", "nothing foreign is there"],
    shown: async () => /a band of 1 % .*: no alarm, nothing to explain\n.*a band of 2 % .*: Q above the limit/.test(await printed("modelContributions")),
  }],
  plsInnerRelations: [{
    says: /late components can look tight because they follow noise/,
    was: ["can look tight", "look tight"],
    shown: async () => {
      // The correlation of t and u in components 5 to 12: high where much of the spectrum is noise, low on a good range.
      const late = async (study) => {
        const { cal, template } = setting(pw, all[study], { model: pw.pls({ components: 12 }) });
        const { xScores, yScores } = await (await template.fit(cal)).plsInnerRelations(cal);
        const centred = (rows, k) => rows.map((row) => row[k] - rows.reduce((sum, other) => sum + other[k], 0) / rows.length);
        const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
        return [4, 5, 6, 7, 8, 9, 10, 11].map((k) => [centred(xScores, k), centred(yScores, k)]).map(([a, b]) => dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)));
      };
      return Math.min(...(await late("beer"))) > 0.8 && Math.max(...(await late("beer 1100-1328 nm"))) < 0.75;
    },
  },
  {
    says: /In the calibration the slope is 1 by construction/,
    was: ["the slope is 1 by construction", "a slope of 1 shows a good model"],
    shown: async () => {
      const { cal, template } = setting(pw, all.beer);
      const { xScores, yScores } = await (await template.fit(cal)).plsInnerRelations(cal);
      const slope = (k) => {
        const mean = xScores.reduce((sum, row) => sum + row[k], 0) / cal.rows;
        return xScores.reduce((sum, row, i) => sum + (row[k] - mean) * yScores[i][k], 0) / xScores.reduce((sum, row) => sum + (row[k] - mean) ** 2, 0);
      };
      return [0, 1, 2, 3].every((k) => Math.abs(slope(k) - 1) < 1e-8);
    },
  }],
  LocallyWeightedPLS: {
    says: /Scans of one sample count one by one: average them first, or take as many times more/,
    was: ["count one by one: average them first", "count as one: do not average them"],
    shown: async () => {
      // Every sample scanned three times: 24 neighbours then do what 8 do without the scans, and 8 do not.
      const [cal, test] = ["calibration", "test"].map((role) => pw.preprocess(all["beer 1100-1328 nm"].role(role), [pw.snv()]));
      const scans = [0, 1, 2].flatMap(() => cal.ids.map((_, i) => i));
      const thrice = new pw.Dataset({ X: Float64Array.from(scans.flatMap((i) => Array.from(cal.X.subarray(i * cal.cols, (i + 1) * cal.cols)))), axis: cal.axis, y: Float64Array.from(scans, (i) => cal.y[i]), ids: scans.map((i, k) => `${cal.ids[i]} scan ${k}`) });
      const values = async (rows, numNeighbors) => (await (await pw.pipeline(pw.locallyWeightedPls({ components: 2, numNeighbors })).fit(rows)).predict(test)).values;
      const [once, more, same] = [await values(cal, 8), await values(thrice, 24), await values(thrice, 8)];
      const apart = (other) => Math.max(...once.map((v, i) => Math.abs(v - other[i])));
      return apart(more) < 0.1 && apart(same) > 0.5;
    },
  },
  DiscriminantAnalysis: [
    {
      says: /the shares you expect in routine, such as \[0\.9, 0\.1\]; "uniform" when you do not know them/,
      was: ['the shares you expect in routine, such as [0.9, 0.1]; "uniform" when you do not know them', '"uniform", when the calibration does not have the classes as often as routine has'],
      shown: async () => {
        // Two classes that overlap: half and half in the calibration, nine to one in routine.
        const draw = (rows, share, seed) => {
          const names = Array.from({ length: rows }, (_, i) => (i < rows * share ? "A" : "B"));
          return new pw.Dataset({ ...rowsAs(noisyRows(rows, 3, (i, j) => (j === 0 && names[i] === "B" ? 0.012 : 0), seed)), classes: names, className: "class" });
        };
        const [half, routine] = [draw(200, 0.5, 11), draw(4000, 0.9, 12)];
        const right = async (priors) => rightIn(await (await pw.pipeline(pw.discriminantAnalysis({ priors })).fit(half)).predict(routine), routine) / routine.rows;
        const [empirical, uniform, shares] = [await right("empirical"), await right("uniform"), await right([0.9, 0.1])];
        return empirical === uniform && shares > uniform + 0.1;
      },
    },
    {
      says: /with more wavelengths than samples it names every calibration sample correctly, even when the class names are dealt out at random, and only cross-validation shows it/,
      was: ["even when the class names are dealt out at random, and only cross-validation shows it", "which shows that the classes differ"],
      shown: async () => {
        const { cal, folds } = setting(pw, all["beer classes"]);
        for (let seed = 1; seed <= 3; seed++) {
          const dealt = new pw.Dataset({ ...cal, classes: dealtOut(cal.classes, seed) });
          const model = pw.pipeline(pw.snv(), pw.discriminantAnalysis());
          if (rightIn(await (await model.fit(dealt)).predict(dealt), dealt) !== cal.rows || rightIn((await pw.crossValidate(model, dealt, folds)).predictions, dealt) > cal.rows / 2) return false;
        }
        return true;
      },
    },
    {
      says: /A sample of no known class still gets one, often with a probability near 1/,
      was: ["often with a probability near 1", "with a low probability"],
      shown: async () => {
        // Spectra three times as strong as any of the calibration.
        const { cal } = setting(pw, all["beer classes"]);
        const odd = new pw.Dataset({ ...cal, X: cal.X.map((v) => 3 * v) });
        const { probabilities, classes } = await (await pw.pipeline(pw.pca({ numComponents: 3 }), pw.discriminantAnalysis()).fit(cal)).predict(odd);
        const highest = cal.ids.map((_, i) => Math.max(...probabilities.subarray(i * classes.length, (i + 1) * classes.length)));
        return highest.filter((p) => p > 0.99).length === cal.rows;
      },
    },
  ],
  "KNN classification": [
    {
      says: /Scans of one sample vote one by one: average them first/,
      was: ["vote one by one: average them first", "have one vote together"],
      shown: async () => {
        // Four scans of one sample outvote the three nearer samples of the other class.
        const rows = [[0.1, 0], [0.2, 0], [0.3, 0], [0.5, 0], [0.5, 0.001], [0.5, 0.002], [0.5, 0.003], [9, 9]];
        const named = (names) => new pw.Dataset({ ...rowsAs(rows.map((row) => [...row, 0])), classes: names, className: "class" });
        const known = named(["A", "A", "A", "B", "B", "B", "B", "B"]);
        const { labels } = await (await pw.pipeline(pw.knn({ neighbors: 7 })).fit(known)).predict(rowsAs([[0, 0, 0]]));
        return labels[0] === "B";
      },
    },
    {
      says: /"cosine" ignores their size, and after SNV gives the same neighbours/,
      was: ["and after SNV gives the same neighbours", "and after SNV gives other neighbours"],
      shown: async () => {
        const { cal } = setting(pw, all["beer classes"]);
        const near = async (distance) => (await (await pw.pipeline(pw.snv(), pw.knn({ neighbors: 3, distance })).fit(cal)).neighbors(cal)).index;
        return JSON.stringify(await near("cosine")) === JSON.stringify(await near("euclidean"));
      },
    },
    {
      says: /If other scans of the same sample or batch are among the neighbours, it finds the sample, not the class; keep them in one fold/,
      was: ["it finds the sample, not the class; keep them in one fold", "all the better"],
      shown: async () => {
        // Every spectrum twice, with a little noise: all 80 right when the two scans may lie in different folds, 36 when they may not.
        const { cal } = setting(pw, all["beer classes"]);
        const spectra = pw.preprocess(cal, [pw.snv()]);
        const rows = Array.from({ length: 2 * cal.rows }, (_, i) => i >> 1);
        const wobble = noisyRows(rows.length, cal.cols, () => 0, 5).flat();
        const twice = new pw.Dataset({ name: "twice", axis: cal.axis, axisUnit: cal.axisUnit, X: Float64Array.from(rows.flatMap((i) => Array.from(spectra.X.subarray(i * cal.cols, (i + 1) * cal.cols))), (v, k) => v + 0.3 * wobble[k]), y: Float64Array.from(rows, (i) => cal.y[i]), classes: rows.map((i) => cal.classes[i]), className: cal.className, ids: rows.map((i, k) => `${i}-${k}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, k) => k) });
        const right = async (foldIds) => rightIn((await pw.crossValidate(pw.pipeline(pw.knn({ neighbors: 1 })), twice, { foldIds })).predictions, twice);
        return (await right(rows.map((_, k) => k % 5))) === twice.rows && (await right(rows.map((i) => i % 5))) < twice.rows / 2;
      },
    },
  ],
  PLSDA: [
    {
      says: /The classes are parts of a number, such as low and high content: predict the number with PLS and cut that/,
      was: ["predict the number with PLS and cut that", "PLS-DA is then better than PLS"],
      shown: async () => {
        const { cal, folds } = setting(pw, all["beer classes"]);
        const { outOfFold } = await pw.crossValidate(pw.pipeline(pw.snv(), pw.pls({ components: 6 })), cal, folds);
        const cut = outOfFold.map((values) => cal.classes.filter((name, i) => name === (values[i] < 10.6 ? "low" : values[i] < 11.5 ? "medium" : "high")).length);
        const named = [];
        for (let components = 1; components <= 6; components++) named.push(rightIn((await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components })), cal, folds)).predictions, cal));
        return Math.max(...named) === 19 && cut.slice(2).every((count) => count > 30);
      },
    },
    {
      says: /the components with the largest scores decide, and later ones may change nothing/,
      was: ["and later ones may change nothing", "and later ones make it follow noise"],
      shown: async () => {
        const { cal, folds } = setting(pw, all["beer classes"]);
        const labels = async (components) => (await pw.crossValidate(pw.pipeline(pw.snv(), pw.plsda({ components })), cal, folds)).predictions.labels.join();
        return (await labels(4)) === (await labels(12));
      },
    },
  ],
  RangeSelector: [
    {
      says: /This can be worth as much as an automatic selection/,
      was: ["can be worth as much as an", "is often worth more than any"],
      shown: async () => {
        // The interval selector as its entry says to start it: forward, a tenth of the points, as many components as PLS needs, which is 7 on beer.
        // The range is the one published for these spectra. It was found by interval PLS on them, so this shows what a right range is worth, not that one is known.
        const [cut, whole] = [snvOf("beer 1100-1328 nm"), snvOf("beer")];
        const sums = [0, 0];
        const seven = [1, 2, 3, 4, 5, 6, 7];
        for (const folds of [{ method: "venetian", folds: 5 }, { method: "venetian", folds: 10 }, ...[1, 2, 3, 4].map((seed) => ({ method: "kfold", folds: 5, seed }))]) {
          const lowest = async (rows, ...steps) => Math.min(...(await pw.crossValidate(pw.pipeline(...steps), rows, folds)).rmsecv);
          sums[0] += await lowest(cut, pw.pls({ components: 9 }));
          sums[1] += await lowest(whole, pw.intervalPLSSelector({ strategy: "forward", width: 93, components: seven }), pw.pls({ components: 7 }));
        }
        return sums[0] < 1.05 * sums[1];
      },
    },
    {
      says: /The page cuts before the first step, so a derivative is less exact at the ends of the range; to cut after it, put selectRange behind it in a script/,
      was: ["The page cuts before the first step", "The page cuts after the last step"],
      shown: async () => {
        const slope = pw.savgol({ window: 21, polyOrder: 2, derivative: 1 });
        const [first, last] = [await after(all["beer 1100-1328 nm"].role("calibration"), slope), await after(all.beer.role("calibration"), slope, pw.selectRange({ start: 1100, end: 1328 }))];
        const off = Array.from({ length: first.cols }, (_, j) => Math.max(...first.ids.map((_, i) => Math.abs(first.X[i * first.cols + j] - last.X[i * first.cols + j]))));
        const inside = off.slice(10, -10);
        return first.cols === last.cols && Math.max(...inside) < 1e-9 * largest(last) && Math.max(...off) > 0.05 * largest(last) && read("web/app.js").includes("curatedDataset(shownStudy().dataset.window(shown.from, shown.to))");
      },
    },
  ],
  intervalPLSSearch: {
    says: /the lowest of ten or twenty is too good, because the same samples chose it/,
    was: ["is too good, because the same samples chose it", "is the error of new samples"],
    shown: async () => {
      // References dealt out at random: the lowest of ten intervals lies below their SD, as a mean of ten deals; chosen in every fold it does not.
      const spectra = snvOf("beer");
      const { folds } = setting(pw, all.beer);
      const sums = [0, 0];
      for (let seed = 1; seed <= 10; seed++) {
        const dealt = new pw.Dataset({ ...spectra, y: Float64Array.from(dealtOut(spectra.y, seed)) });
        sums[0] += (await pw.intervalPLSSearch(dealt, { width: 93, components: [1, 2, 3], ...folds, refit: false })).bestScore / 10;
        sums[1] += Math.min(...(await errorsOf(dealt, [pw.intervalPLSSelector({ width: 93, components: [1, 2, 3] }), pw.pls({ components: 3 })]))) / 10;
      }
      return sums[0] < spreadOf(spectra.y) && sums[1] > spreadOf(spectra.y);
    },
  },
  VIPSelector: {
    says: /The mean of the squared VIP is 1, .*with reference values dealt out at random often a fifth of the wavelengths or more lies above 1 too/s,
    was: ["often a fifth of the wavelengths or more lies above 1 too", "no wavelength lies above 1"],
    shown: async () => {
      for (const study of ["beer", "beer 1100-1328 nm", "24x40 batches, falling axis"]) {
        const spectra = snvOf(study);
        let share = 0;
        for (let seed = 1; seed <= 20; seed++) {
          const { scores } = await (await pw.pipeline(pw.pls({ components: 4 })).fit(new pw.Dataset({ ...spectra, y: Float64Array.from(dealtOut(spectra.y, 7919 * seed)) }))).vip();
          if (Math.abs(scores.reduce((sum, v) => sum + v * v, 0) / scores.length - 1) > 1e-9) return false;
          share += scores.filter((v) => v > 1).length / scores.length / 20;
        }
        if (share < 0.2) return false;
      }
      return true;
    },
  },
  SRSelector: {
    says: /on the beer spectra 26 wavelengths lie above it with 2 components, 11 with 4/,
    was: ["26 wavelengths lie above it with 2 components, 11 with 4", "11 wavelengths lie above it with 2 components, 26 with 4"],
    shown: async () => {
      const above = async (components) => (await (await pw.pipeline(pw.pls({ components })).fit(snvOf("beer"))).selectivityRatio()).selected.columns.length;
      return (await above(2)) === 26 && (await above(4)) === 11;
    },
  },
  FoldPLSSelector: {
    says: /with too few it ranks the wrong wavelengths, and the error can be several times that of plain PLS/,
    was: ["and the error can be several times that of plain PLS", "which makes no difference"],
    shown: async () => {
      const spectra = snvOf("beer");
      const pls = pw.pls({ components: 5 });
      return (await errorsOf(spectra, [pw.foldPLSSelector({ topK: 20 }), pls]))[4] > 5 * (await errorsOf(spectra, [pls]))[4];
    },
  },
  IntervalPLSSelector: {
    says: /choosing within a good range can make the model worse/,
    was: ["can make the model worse", "makes the model better still"],
    shown: async () => {
      const spectra = snvOf("beer 1100-1328 nm");
      const pls = pw.pls({ components: 5 });
      return Math.min(...(await errorsOf(spectra, [pw.intervalPLSSelector({ width: 12 }), pls]))) > 1.2 * Math.min(...(await errorsOf(spectra, [pls])));
    },
  },
  MCUVESelector: [
    {
      says: /You leave numComponents at 2 while your model needs more: .*with topK the error can be several times that of plain PLS/,
      was: ["with topK the error can be several times that of plain PLS", "topK makes up for that"],
      shown: async () => {
        const spectra = snvOf("beer");
        const pls = pw.pls({ components: 5 });
        return (await errorsOf(spectra, [pw.mcuveSelector({ topK: 93 }), pls]))[4] > 5 * (await errorsOf(spectra, [pls]))[4];
      },
    },
    {
      says: /The threshold of 1 removes little/,
      was: ["removes little", "keeps a handful"],
      shown: async () => (await pw.pipeline(pw.mcuveSelector({ numComponents: 4 }), pw.pls({ components: 1 })).fit(snvOf("beer"))).keptColumns.length > 926 / 2,
    },
  ],
  RecursivePLSSelector: {
    says: /of the 926 wavelengths of the beer spectra 2 rounds with 3 components keep 323 and 8 rounds 3; with 7 components they keep 337 and 17/,
    was: ["2 rounds with 3 components keep 323 and 8 rounds 3; with 7 components they keep 337 and 17", "2 rounds keep 323 and 8 rounds 3"],
    shown: async () => {
      const kept = async (numComponents, maxIterations) => (await pw.pipeline(pw.recursivePLSSelector({ numComponents, maxIterations }), pw.pls({ components: 1 })).fit(snvOf("beer"))).keptColumns.length;
      return (await kept(3, 2)) === 323 && (await kept(3, 8)) === 3 && (await kept(7, 2)) === 337 && (await kept(7, 8)) === 17;
    },
  },
  SPASelector: {
    says: /noise overlaps with nothing, so it is chosen first, and the model can be worse than the mean/,
    was: ["so it is chosen first, and the model can be worse than the mean", "so it is left out"],
    shown: async () => {
      const spectra = snvOf("beer");
      const { folds } = setting(pw, all.beer);
      return (await pw.crossValidate(pw.pipeline(pw.spaSelector({ numVariables: 6 }), pw.mlr()), spectra, folds)).rmse > spreadOf(spectra.y);
    },
  },
  selectionStability: [
    {
      says: /for six wavelengths on beer the parts are more stable with dealt-out references than with the real ones/,
      was: ["the parts are more stable with dealt-out references than with the real ones", "the parts are less stable with dealt-out references"],
      shown: async () => {
        const [, own, dealt] = /6 wavelengths: .*its part of the spectrum (\S+); with references dealt out at random \S+ and (\S+)/.exec(await printed("selectionStability")) ?? [];
        return Number(dealt) > Number(own);
      },
    },
    {
      says: /neighbours take each other's place from run to run, while the band can stay/,
      was: ["while the band can stay", "and so does the band"],
      shown: async () => {
        const spectra = snvOf("beer");
        const choose = async (part) => Array.from((await pw.pipeline(pw.covSelSelector({ topK: 4 }), pw.pls({ components: 1 })).fit(part)).keptColumns);
        const { chanceAdjustedStability: one, bandChanceAdjustedStability: band } = await pw.selectionStability(choose, spectra, { bandGroups: Array.from({ length: spectra.cols }, (_, j) => Math.floor((10 * j) / spectra.cols)) });
        return one < 0.5 && band > 0.9;
      },
    },
    {
      says: /Several scans of a sample make everything look stable, unless you give groups/,
      was: ["Several scans of a sample make everything look stable, unless you give groups", "Several scans of a sample make no difference"],
      shown: async () => {
        // Every spectrum three times, with a little noise.
        const spectra = snvOf("beer");
        const rows = Array.from({ length: 3 * spectra.rows }, (_, i) => Math.floor(i / 3));
        const wobble = noisyRows(rows.length, spectra.cols, () => 0, 5).flat();
        const scans = new pw.Dataset({ name: "scans", axis: spectra.axis, axisUnit: spectra.axisUnit, X: Float64Array.from(rows.flatMap((i) => Array.from(spectra.X.subarray(i * spectra.cols, (i + 1) * spectra.cols))), (v, k) => v + 0.3 * wobble[k]), y: Float64Array.from(rows, (i) => spectra.y[i]), ids: rows.map((i, k) => `${i}-${k}`), roles: rows.map(() => "calibration"), sourceRows: rows.map((_, k) => k) });
        const choose = pw.plsSelectionWorkflow({ method: "sr", numComponents: 4, topK: 93 });
        const stability = async (options) => (await pw.selectionStability(choose, scans, options)).chanceAdjustedStability;
        return (await stability({})) > (await stability({ groups: rows.map((i) => `sample ${i}`) })) + 0.05;
      },
    },
  ],
  plsSelectionWorkflow: {
    says: /neighbouring wavelengths go together, so many come back even when the reference values are dealt out at random/,
    was: ["so many come back even when", "but none comes back when"],
    shown: async () => {
      const spectra = snvOf("beer");
      const dealt = new pw.Dataset({ ...spectra, y: Float64Array.from(dealtOut(spectra.y, 1)) });
      return (await pw.selectionStability(pw.plsSelectionWorkflow({ numComponents: 4, topK: 93 }), dealt)).stableIndices.length > 20;
    },
  },
  crossValidate: {
    says: /Scans of one sample or batch lie in different folds: the model has then seen what it predicts, and the error is far too low/,
    was: ["and the error is far too low", "which makes no difference"],
    shown: async () => {
      // Every spectrum three times, with a little noise, and references dealt out at random: there is nothing to find.
      const spectra = snvOf("beer");
      const rows = Array.from({ length: 3 * spectra.rows }, (_, i) => i % spectra.rows);
      const wobble = noisyRows(rows.length, spectra.cols, () => 0, 5).flat();
      const y = dealtOut(spectra.y);
      const scans = new pw.Dataset({ name: "scans", axis: spectra.axis, axisUnit: spectra.axisUnit, X: Float64Array.from(rows.flatMap((i) => Array.from(spectra.X.subarray(i * spectra.cols, (i + 1) * spectra.cols))), (v, k) => v + 0.1 * wobble[k]), y: Float64Array.from(rows, (i) => y[i]), ids: rows.map((i, k) => `${i}-${k}`), roles: rows.map(() => "calibration"), groups: rows.map((i) => `sample ${i}`), sourceRows: rows.map((_, k) => k) });
      const error = async (folds) => (await pw.crossValidate(pw.pipeline(pw.pls({ components: 15 })), scans, folds)).rmse;
      return (await error({ method: "contiguous", folds: 6 })) < 0.8 * spreadOf(y) && (await error({ method: "groups" })) > spreadOf(y);
    },
  },
  makeSplits: {
    says: /Lots called 1\.9 and 1\.10 are read as numbers, so 1\.10 comes first: give orderAs "label"\. "time" without orderBy takes the rows as they stand/,
    was: ["so 1.10 comes first", "so 1.9 comes first"],
    shown: async () => {
      const lots = pw.datasets.fromTable(`id,y,Lot,1100,1102,1104\n${["1.10", "1.9", "1.8", "1.11"].map((lot, i) => `s${i},${i},${lot},${i},1,2`).join("\n")}`, { response: "y" });
      const first = async (options) => (await pw.makeSplits(lots, { method: "time", numFolds: 2, initialTrainSize: 2, testSize: 1, ...options })).splits[0].trainIndices.slice().sort().join();
      return (await first({ orderBy: "Lot" })) === "0,3" && (await first({ orderBy: "Lot", orderAs: "label" })) === "1,2" && (await first({})) === "0,1";
    },
  },
  selectSamples: {
    says: /with 26 of the 40 beer samples and 3 components after SNV, RMSEP is 0\.38, at random 1\.2 on average/,
    was: ["RMSEP is 0.38, at random 1.2 on average", "RMSEP is 1.2, at random 0.38 on average"],
    shown: async () => {
      const spectra = snvOf("beer");
      const rows = spectra.ids.map((_, i) => i);
      const error = async (inside) => {
        const test = spectra.take(rows.filter((i) => !inside.includes(i)));
        return (await pw.evaluate(test, await (await pw.pipeline(pw.pls({ components: 3 })).fit(spectra.take(inside))).predict(test))).rmse;
      };
      let sum = 0;
      for (let seed = 1; seed <= 400; seed++) sum += await error(dealtOut(rows, 7919 * seed).slice(0, 26));
      return (await error((await pw.selectSamples(spectra, { count: 26 })).ids.map((id) => spectra.ids.indexOf(id)))).toFixed(2) === "0.38" && Math.abs(sum / 400 - 1.2) < 0.1;
    },
  },
  gridSearch: {
    says: /There are more than 1000 combinations: it refuses/,
    was: ["it refuses", "it takes long"],
    shown: async () => {
      const { cal, folds } = setting(pw, all["beer 1100-1328 nm"]);
      return (await refused(() => pw.gridSearch(({ components }) => pw.pipeline(pw.pls({ components })), Array(1001).fill({ components: 1 }), cal, folds))) && !(await refused(() => pw.gridSearch(({ components }) => pw.pipeline(pw.pls({ components })), Array(1000).fill({ components: 1 }), cal, folds)));
    },
  },
  ...Object.fromEntries(
    ["nextReferenceSample", "selectAssayBatch"].map((name) => [
      name,
      {
        says: name === "selectAssayBatch" ? /On a good range random samples do as well, as on beer at 1100 to 1328 nm/ : /On a good range a few samples suffice, and random ones do as well: so on beer at 1100 to 1328 nm/,
        was: ["do as well", "do far worse"],
        shown: async () => {
          const text = await printed(name, "beer 1100-1328 nm");
          return numberIn(text, /at random (\d\.\d+)/) <= numberIn(text, /(?:one by one|as a batch) (\d\.\d+)/);
        },
      },
    ]),
  ),
  parameterGrid: {
    says: /above 1000 the list is refused.*A value that is itself a list needs brackets of its own, \[\[1100, 1300\]\], or its numbers are tried one by one/,
    was: ["or its numbers are tried one by one", "or it is refused"],
    shown: async () => {
      const values = (count) => Array.from({ length: count }, (_, k) => k);
      return pw.parameterGrid({ range: [[1100, 1300]] }).length === 1 && pw.parameterGrid({ range: [1100, 1300] }).length === 2 && (await refused(async () => pw.parameterGrid({ a: values(1001) }))) && pw.parameterGrid({ a: values(1000) }).length === 1000;
    },
  },
  plsdaPathSearch: {
    says: /With the classes of the beer spectra dealt out at random the best of 30 tries still reached 0\.40 on average, where chance gives 0\.33/,
    was: ["still reached 0.40 on average, where chance gives 0.33", "reached no more than the 0.33 that chance gives"],
    shown: async () => {
      const { cal, folds } = setting(pw, all["beer classes"]);
      const slope = (derivative) => pw.savgol({ window: 47, polyOrder: 2, derivative });
      let sum = 0;
      for (let seed = 1; seed <= 40; seed++) sum += (await pw.plsdaPathSearch([[], [pw.snv()], [slope(1)], [slope(2)], [slope(1), pw.snv()]], [1, 2, 3, 4, 5, 6], new pw.Dataset({ ...cal, classes: dealtOut(cal.classes, 7919 * seed) }), { ...folds, refit: false })).bestScore;
      return Math.abs(sum / 40 - 0.4) < 0.02;
    },
  },
  randomSearch: [
    {
      says: /Of 20 drawn, one or more belong to the best tenth of the list in about nine of ten cases/,
      was: ["in about nine of ten cases", "in about one of ten cases"],
      shown: async () => {
        const { cal, folds } = setting(pw, all["beer 1100-1328 nm"]);
        const settings = pw.parameterGrid({ window: [3, 7, 13, 25], derivative: [0, 1, 2], components: [1, 2, 3, 4, 5] });
        const model = ({ window, derivative, components }) => pw.pipeline(pw.savgol({ window, polyOrder: 2, derivative }), pw.pls({ components }));
        const { results } = await pw.gridSearch(model, settings, cal, { ...folds, refit: false });
        let hits = 0;
        for (let seed = 1; seed <= 100; seed++) {
          const { bestOriginalIndex } = await pw.randomSearch(model, settings, cal, { ...folds, refit: false, numCandidates: 20, seed });
          if (results[bestOriginalIndex].rank <= settings.length / 10) hits++;
        }
        return hits >= 85 && hits < 100;
      },
    },
    {
      says: /The list of settings stops at 1000: beyond that, draw random settings from ranges/,
      was: ["stops at 1000: beyond that, draw random settings from ranges", "may be as long as you like"],
      shown: async () => {
        const { cal, folds } = setting(pw, all["beer 1100-1328 nm"]);
        const values = Array.from({ length: 501 }, (_, k) => k);
        return refused(() => pw.randomSearch(({ components }) => pw.pipeline(pw.pls({ components })), { components: [1, 2], values }, cal, { ...folds, numCandidates: 2 }));
      },
    },
  ],
  sampleParameters: {
    says: /"loguniform" draws as many between 10 and 100 as between 10 000 and 100 000.*"uniform" from 1 to 1 000 000 draws nine of ten above 100 000/s,
    was: ["draws nine of ten above 100 000", "draws half of them above 100 000"],
    shown: async () => {
      const range = { lower: 1, upper: 1e6 };
      const drawn = await pw.sampleParameters({ factors: { type: "loguniform", ...range }, even: { type: "uniform", ...range } }, { numCandidates: 20000 });
      const share = (name, from, to) => drawn.filter(({ [name]: v }) => v >= from && v < to).length / 20000;
      return Math.abs(share("factors", 10, 100) - share("factors", 1e4, 1e5)) < 0.01 && Math.abs(share("even", 1e5, 1e6) - 0.9) < 0.01;
    },
  },
  screeningPlan: {
    says: /give it columns of your own, then hand it to the screen in place of the stages\. Those columns come back in the results/,
    was: ["Those columns come back in the results", "The results leave those columns out"],
    shown: async () => {
      const { cal, folds } = setting(pw, all["beer 1100-1328 nm"]);
      const plan = pw.screeningPlan({ scatter: [null, pw.snv()] }, {});
      plan.forEach((row, k) => (row.reason = `reason ${k}`));
      return (await pw.screenPLS(plan, [1, 2], cal, folds)).models.every(({ recipe, reason }) => reason === (recipe === "Raw" ? "reason 0" : "reason 1"));
    },
  },
  screenPLS: {
    says: /For beer at 1100 to 1328 nm the winner shows 0\.115, but the screen as a whole, by nested validation, 0\.171, worse than the 0\.161 of SNV and PLS alone/,
    was: ["0.171, worse than the 0.161", "0.115 too, better than the 0.161"],
    shown: async () => {
      const text = await printed("screenPLS", "beer 1100-1328 nm");
      return [/chosen: .*?RMSECV (\S+?),/, /did not see: (\S+)/, /alone: RMSECV (\S+)/].map((pattern) => numberIn(text, pattern).toFixed(3)).join() === "0.115,0.171,0.161";
    },
  },
  screenPLSDA: {
    says: /With the classes of the beer spectra dealt out at random the best of 252 models still reached 0\.48 on average, where chance gives 0\.33/,
    was: ["still reached 0.48 on average, where chance gives 0.33", "reached no more than the 0.33 that chance gives"],
    shown: async () => {
      const { cal, folds } = setting(pw, all["beer classes"]);
      const stages = { derivative: [null, ...pw.stepGrid(pw.savgol, { window: [19, 47, 93], polyOrder: 2, derivative: [1, 2] })], scatter: [null, pw.snv(), pw.msc()], scaling: [null, pw.standardScale()] };
      let sum = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const { models, minErrorModelId } = await pw.screenPLSDA(stages, [1, 2, 3, 4, 5, 6], new pw.Dataset({ ...cal, classes: dealtOut(cal.classes, 7919 * seed) }), { ...folds, refit: false });
        sum += 1 - models.find(({ modelId }) => modelId === minErrorModelId).balancedErrorCV;
      }
      return Math.abs(sum / 10 - 0.48) < 0.03;
    },
  },
  stepGrid: {
    says: /a derivative above the polynomial order, are left out, and so is one of two that give the same result, as a Savitzky-Golay filter does with order 2 and 3 for smoothing and for the second derivative/,
    was: ["are left out, and so is one of two that give the same result", "stop the search, and so do two that give the same result"],
    shown: async () => {
      const kept = (polyOrder, derivative) => pw.stepGrid(pw.savgol, { window: 11, polyOrder, derivative }).length;
      const same = async (derivative) => {
        const [one, other] = await Promise.all([2, 3].map((polyOrder) => after(snvOf("beer 1100-1328 nm"), pw.savgol({ window: 11, polyOrder, derivative }))));
        return one.X.every((v, k) => Math.abs(v - other.X[k]) < 1e-9 * largest(one));
      };
      return kept([1, 2], 2) === 1 && [0, 2].every((derivative) => kept([2, 3], derivative) === 1) && kept([2, 3], 1) === 2 && (await same(0)) && (await same(2)) && !(await same(1));
    },
  },
  EPO: {
    says: /then change the prediction much less/,
    was: ["change the prediction much less", "give the same prediction"],
    shown: async () => {
      const [without, left] = [...(await printed("EPO")).matchAll(/move a prediction by (\S+);/g)].map(([, v]) => Number(v));
      return left > 0.01 && left < without / 3;
    },
  },
};
/** What is wrong with the sentences of SAYS; `text` gives the block of an entry. */
const SAID = Object.entries(SAYS).flatMap(([name, said]) => [said].flat().map((one) => ({ name, ...one })));
const saidFaults = (block, list = SAID) => list.filter(({ name, says }) => !says.test(block(name))).map(({ name, says }) => `${name} does not say ${says}`);
/** The text of one entry in the sources. */
function blockOf(texts, name) {
  const { file } = now.entries.find((entry) => entry.name === name);
  const start = texts[file].indexOf(`## ${name}\n`);
  const end = texts[file].indexOf("\n## ", start + 1);
  return texts[file].slice(start, end < 0 ? undefined : end);
}

// ------------------------------------------------------------------- run it

const asked = process.argv.slice(2);
const examples = withExample(now);
if (asked[0] === "--time") {
  const large = { response: synthetic(pw, { rows: 786, cols: 2729, batches: 6, test: 60 }), classes: synthetic(pw, { rows: 786, cols: 2729, classes: 3, test: 60 }) };
  for (const entry of examples) {
    const { ms, error } = await run(pw, entry.code, setting(pw, large[/\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response"]));
    const seconds = ms / 1000;
    if (error || (seconds > 5 && !entry.seconds)) failures++;
    const long = seconds > 5 && !entry.seconds;
    console.log(`${error || long ? "FAIL" : "ok  "} ${entry.name}: ${error ? error.message : `${seconds.toFixed(1)} s`}${entry.seconds ? ` (written: ${entry.seconds} s)` : ""}${long ? `; its entry needs the line "- Time: ${Math.round(seconds)} s"` : ""}`);
  }
  // Many whole batches left out one at a time: what takes long then says so, whatever its time above.
  const [batches, whole] = [Array(100).fill(3), { folds: { method: "groups" }, whole: true }];
  const hundred = { response: synthetic(pw, { rows: 300, cols: 700, batches, repeats: true, test: 20, seed: 3 }), classes: synthetic(pw, { rows: 300, cols: 700, batches, classes: 3, test: 20, seed: 3 }) };
  for (const entry of examples.filter(({ code }) => /(?<![.\w$])folds(?![\w$:])/.test(bare(code)))) {
    const { ms, error } = await run(pw, entry.code, setting(pw, hundred[/\bclasses\b/.test(entry.fields.Needs) ? "classes" : "response"], whole));
    const silent = ms > 30000 && !MANY_BATCHES.test(entry.code);
    if (error || silent) failures++;
    console.log(`${error || silent ? "FAIL" : "ok  "} ${entry.name}, 100 batches of 3 spectra left out one at a time: ${error ? error.message : `${(ms / 1000).toFixed(1)} s`}${silent ? "; its example does not say so" : ""}`);
  }
  process.exit(failures ? 1 : 0);
}
/** The checks of one entry alone, printed: true if all pass. */
async function passes(only) {
  failures = 0;
  const mine = now.faults.filter((fault) => fault.includes(`, ${only}: `));
  if (mine.length) console.log(mine.join("\n"));
  const entry = examples.find(({ name }) => name === only);
  // What the whole check asks of its options and its words.
  const written = now.entries.find(({ name }) => name === only);
  if (written) {
    const given = /\bclasses\b/.test(written.fields.Needs) ? ctx.small.classes : ctx.small.other;
    const options = written.js ? await valueFaults(only, written.js, written.code ?? CALLS[written.js], JSON.parse(now.data).e[only].o ?? [], given) : { faults: [] };
    const faults = [...sourceFaults(now, only).faults, ...options.faults, ...(entry ? (await behaviourFaults(entry, quick(entry))).faults : []), ...(entry ? unseenFaults(entry) : []), ...lengthFaults(written), ...commaFaults(written)];
    for (const fault of faults) console.log(`FAIL ${fault}`);
    if (!faults.length) console.log(`ok   ${only}: its defaults, choices, limits and words`);
    failures += faults.length;
  }
  if (!entry) console.log(`${only}: ${now.entries.some(({ name }) => name === only) ? "no example: the page has a control for it" : "no such entry"}`);
  else {
    for (const fault of wordFaults(entry)) console.log(`FAIL ${fault}`);
    const { faults } = await studyFaults(entry, console.log);
    const onDesigns = await designFaults(entry, inBatches);
    for (const fault of onDesigns.faults) console.log(`FAIL ${fault}`);
    if (!onDesigns.faults.length) console.log(`ok   ${onDesigns.runs} runs on the page's designs of cross-validation, with batches kept whole`);
    failures += faults.length + onDesigns.faults.length + wordFaults(entry).length;
  }
  return !failures && !mine.length && Boolean(written); // (one without an example is whole too: the page has a control for it)
}
if (asked.length) {
  const failed = [];
  for (const name of asked) if (!(await passes(name))) failed.push(name);
  if (asked.length > 1) console.log(failed.length ? `Not all right: ${failed.join(", ")}.` : `All ${asked.length} entries are right.`);
  process.exit(failed.length ? 1 : 0);
}

check(`the sources give a whole Library (${now.entries.length} entries, each with its advice)`, now.faults);
const committed = Object.fromEntries(["list", "data"].map((file) => {
  try {
    return [file, read(BUILT[file])];
  } catch {
    return [file, null];
  }
}));
check("the built files are those of the sources, the engine and docs/PORTING.md, byte for byte", staleFaults(now, committed));

const source = sourceFaults(now);
check(`${source.same} defaults are those of PATworks' source (${Object.keys(DIFFERS).length} are known to differ)`, source.faults);

const values = { choices: 0, limits: 0, faults: [] };
for (const entry of now.entries) {
  const { o = [] } = JSON.parse(now.data).e[entry.name];
  if (!entry.js) continue;
  const found = await valueFaults(entry.name, entry.js, entry.code ?? CALLS[entry.js], o, /\bclasses\b/.test(entry.fields.Needs) ? ctx.small.classes : ctx.small.other);
  values.choices += found.choices;
  values.limits += found.limits;
  values.faults.push(...found.faults);
}
check(`${values.choices} options take each of their choices and no other word; ${values.limits} take their lowest value and none below`, values.faults);

const total = async (of, ...more) => {
  const sum = { runs: 0, shown: 0, faults: [] };
  for (const entry of examples) {
    const { runs = 0, shown = 0, faults } = await of(entry, ...more);
    sum.runs += runs;
    sum.shown += shown;
    sum.faults.push(...faults);
  }
  return sum;
};
const behaviour = await total((entry) => behaviourFaults(entry, quick(entry)));
check(`${behaviour.shown} written defaults and options that need another one: the default does what leaving it out does, another value does not (${Object.keys(NOT_SHOWN).length} cannot be shown)`, behaviour.faults);
check(`${examples.length} examples use no study, file, network or folds of their own, but the study of the page that ${HOSTED.length} of them are about`, [
  ...examples.flatMap((entry) => wordFaults(entry).map((what) => `${entry.name}: ${what}`)),
  ...networkFaults((name) => blockOf(sources, name)),
  ...HOSTED.filter((name) => !read("docs/library/README.md").includes(`\`${name}\``)).map((name) => `docs/library/README.md does not name the exception ${name}`),
]);
check("every example that judges classes on the folds on screen is tried where a training set lacks one", examples.flatMap(unseenFaults));
check(`the advice fits the drawer: at most ${MOST_WORDS} words in "Use it when" and in "Not when"`, now.entries.flatMap(lengthFaults));
check('the words of "Also called" stand apart, with commas', now.entries.flatMap(commaFaults));
const notShown = [];
for (const { name, says, shown } of SAID) if (!(await shown())) notShown.push(`${name}: the engine does not do what ${says} says`);
check(`${Object.keys(SAYS).length} entries say what a run of the engine shows, in ${SAID.length} places`, [...saidFaults((name) => blockOf(sources, name)), ...notShown]);
const onStudies = await total((entry) => studyFaults(entry));
check(`${examples.length} examples on ${Object.keys(all).length} studies: ${onStudies.runs - onStudies.faults.length} of ${onStudies.runs} runs print what they say`, onStudies.faults);
const onDesigns = await total(designFaults, inBatches);
check(`... on the designs of cross-validation the page writes, and with whole batches of ${Object.keys(FEW).length} other sizes: ${onDesigns.runs} runs, each cross-validation with the folds on screen, each draw told of the batches`, onDesigns.faults);
check("... and the half that judges PACLS does not choose its shapes", await judgedFaults(examples.find(({ name }) => name === "PACLS")));
check("... and the other half does, whatever the folds on screen", await chosenFaults(examples.find(({ name }) => name === "PACLS")));
check("... and what a search prints beside its own number as a whole comes from the same folds, also where those on screen are joined, and a class these leave out is named", (await Promise.all(SEARCHES.map((name) => joinedFaults(examples.find((entry) => entry.name === name))))).flat());
check("... and a study too small to judge is told so in words", (await Promise.all(Object.keys(TOO_SMALL).map((name) => smallFaults(examples.find((entry) => entry.name === name))))).flat());
check("... and the values of other samples in bootstrapPLS are those of others, also with five samples", await keptFaults(examples.find(({ name }) => name === "bootstrapPLS")));
check("... and modelContributions explains only what is above its limit", await explainedFaults(examples.find(({ name }) => name === "modelContributions")));
const onModels = await total(modelFaults, instrument);
check(`... with the models they say they take, and no other: ${onModels.runs} runs`, onModels.faults);
{
  // The example and crossValidate are the same calculation.
  const given = setting(pw, all.beer);
  const { calls } = await runWith(pw, examples.find(({ name }) => name === "permutationTest").code, given, "permutationTest", {});
  const { rmse } = await pw.crossValidate(given.template, given.cal, given.folds);
  check("the permutation test starts from the RMSECV of crossValidate on the same folds, to the last bit", calls[0].result.observedStatistic === rmse ? [] : [`${calls[0].result.observedStatistic} and ${rmse}`]);
}

// ---------------------------------------------------------- deliberate faults

/** The sources with a text of one entry replaced; throws when it is not there, so that no fault is planted in nothing. */
function spoilt(name, from, to) {
  const { file } = now.entries.find((entry) => entry.name === name);
  const block = blockOf(sources, name);
  const changed = block.replace(from, () => to);
  if (changed === block) throw new Error(`${name} does not hold ${from}`);
  return { ...sources, [file]: sources[file].replace(block, () => changed) };
}
const building = async (name, from, to, context = ctx) => build(spoilt(name, from, to), context, { only: [name] });
/** An entry with an example, from spoilt sources. */
const entryFrom = async (...change) => withExample(await building(...change)).find(({ name }) => name === change[0]);
const beer = setting(pw, all.beer);
const deaf = (f) => (template, cal, { numResamples, sampleFraction, groups, thresholdZ, seed } = {}) => f(template, cal, { numResamples, sampleFraction, groups, thresholdZ, seed });
/** The faults of an example with a change, on the page's designs and with whole batches of every size. */
const onBatches = async (...change) => (await designFaults(await entryFrom(...change), inBatches)).faults;
/** The shortest example of a search inside a cross-validation. */
const nested = (inner) => ({ name: "a nested search", fields: { Stage: "validate" }, code: `await pw.nestedValidate((train, inner) => pw.gridSearch(({ components }) => pw.pipeline(pw.snv(), pw.pls({ components })), { components: [1, 2] }, train, ${inner}), cal, folds);` });
const nestedFaults = async (inner) => {
  const given = setting(pw, inBatches.response, { folds: { method: "groups" }, whole: true });
  const done = await runSeen(pw, nested(inner).code, given);
  if (done.error) throw done.error;
  return callFaults(nested(inner), given, done);
};
check("a search inside a cross-validation that hands on the folds it is given is no fault", await nestedFaults("inner"));
/** What is typed into the search -> the methods of which one must be among the first three. */
const queries = Object.entries(JSON.parse(read("tools/fixtures/library_queries.json")));
const searchFaults = (list) => {
  const search = searchOf(list);
  return queries.filter(([typed, wanted]) => !search(typed).found.slice(0, 3).some(({ n }) => wanted.includes(n))).map(([typed, wanted]) => `"${typed}" finds ${search(typed).found.slice(0, 3).map(({ n }) => n).join(", ") || "nothing"} first, not ${wanted.join(" or ")}`);
};
check(`the search of the page finds what is meant among the first three, for ${queries.length} searches`, searchFaults(JSON.parse(now.list)));
/** The same for what was typed in the review: among the first five on screen, those that have every word and then those that have the most. */
const typedIn = (path) => Object.entries(JSON.parse(read(`tools/fixtures/${path}`)));
/** ... and, since wave 12, the phrases of each family in a file of its own (docs/ADDING_A_FAMILY.md). */
const searches = [typedIn("library_searches.json"), ...readdirSync(new URL("fixtures/library_searches/", import.meta.url)).sort().map((name) => typedIn(`library_searches/${name}`))].flat();
const shownFaults = (list, search = searchOf(list)) =>
  searches.flatMap(([typed, wanted]) => {
    const { found, close } = search(typed);
    const first = [...found, ...close].slice(0, 5).map(({ n }) => n);
    return first.some((n) => wanted.includes(n)) ? [] : [`"${typed}" shows ${first.join(", ") || "nothing"} first, not ${wanted.join(" or ")}`];
  });
check(`... and among the first five, for ${searches.length} searches of the review and of the later families`, shownFaults(JSON.parse(now.list)));
/** With a word more that nothing has, a search shows what it showed without. */
const strangerFaults = (list, search = searchOf(list)) =>
  queries.filter(([typed, wanted]) => ((all) => all.found.length || !all.close.some(({ n }) => wanted.includes(n)))(search(`${typed} xqzwv`))).map(([typed]) => `"${typed} xqzwv" shows ${search(`${typed} xqzwv`).close.map(({ n }) => n).join(", ") || "nothing"}`);
check("... and a word that no entry has does not empty the list", strangerFaults(JSON.parse(now.list)));
check("... but such a word alone finds nothing", ((all) => [...all.found, ...all.more, ...all.close].map(({ n }) => n))(searchOf(JSON.parse(now.list))("xqzwv")));
/** What only PATworks has, by its name in words ("gaussian process"), also with its kind ("gaussian process regression"): the search says that it is known there, whatever else has one of the words. */
const theirs = JSON.parse(now.list).rest.map((row) => [row, row.n.replace(/([a-z])([A-Z])|([A-Z])([A-Z][a-z])/g, "$1$3 $2$4").replace(/[+/].*/, "").trim()]);
const elsewhereFaults = (list, search = searchOf(list)) =>
  theirs.flatMap(([{ n, m }, name]) =>
    [name, `${name} ${m}`].flatMap((typed) => {
      const all = search(typed);
      return all.found.length || (all.elsewhere && all.more.slice(0, 2).some((row) => row.n === n && row.m === m)) ? [] : [`"${typed}" does not say first that PATworks has ${n} (${m})`];
    }),
  );
check(`... and what only PATworks has is the answer to its name, alone and with its kind, of ${theirs.length}`, elsewhereFaults(JSON.parse(now.list)));
/** What is typed -> the first of the answers, a method that only PATworks has, and its kind. (Once it is here, its entry must be among the first three: nothing to change in this table, which several families stand in.) */
const KINDLY = {
  "random forest regression": "RandomForest regression",
  "random forest classification": "RandomForest classification",
  "random forest classifier": "RandomForest classification",
  "random forest model": "RandomForest regression",
  "gaussian process regression": "GaussianProcess regression",
  "gaussian process model": "GaussianProcess regression",
  "gradient boosting classification": "GradientBoosting classification",
  "gradient boosting regressor": "GradientBoosting regression",
  "autoencoder model": "Autoencoder decomposition",
  "regression with random forest": "RandomForest regression",
  "gaussian process": "GaussianProcess regression",
  "neural network": "CNN1D regression",
  "neural network regression": "CNN1D regression",
  "neural network classification": "CNN1D classification",
};
const kindFaults = (list, search = searchOf(list)) =>
  Object.entries(KINDLY).flatMap(([typed, wanted]) => {
    const { found, elsewhere, more } = search(typed);
    if (!list.rest.some(({ n, m }) => `${n} ${m}` === wanted)) return found.slice(0, 3).some(({ n }) => n === wanted || wanted.startsWith(`${n} `)) ? [] : [`"${typed}" finds ${found.slice(0, 3).map(({ n }) => n).join(", ") || "nothing"} first, not ${wanted}`];
    const first = more.length ? `${more[0].n} ${more[0].m}` : "nothing";
    return elsewhere && first === wanted ? [] : [`"${typed}" ${elsewhere ? `has ${first} first` : "does not say first what PATworks has"}, not ${wanted}`];
  });
check(`... also as these methods are usually called, for ${Object.keys(KINDLY).length} searches`, kindFaults(JSON.parse(now.list)));
/** The list as it is once a method of that table has moved here, for both of its kinds, with its entries (or, forgotten, without them). */
const moved = (entries = [["regression", "response", "a number"], ["classification", "classes", "classes"]].map(([kind, need, of]) => ({ n: `CNN1D ${kind}`, j: `cnn1d${kind}`, s: "model", need, t: `neural network for ${of}`, p: "", q: "" }))) =>
  ((list) => ({ ...list, e: [...list.e, ...entries], rest: list.rest.filter(({ n }) => n !== "CNN1D") }))(JSON.parse(now.list));
check("... and once one of them is ported, with its entry", kindFaults(moved()));
/** A method that is here, with its kind: what is only there does not come before it. */
const hereFaults = (search) =>
  Object.entries({ "cls regression": "CLS", "cls model": "CLS", "pca decomposition": "PCA", "svm regression": "SVR", "support vector regression": "SVR", "svm regressor": "LSSVM", "support vector regressor": "SVR", "one class svm": "OneClassSVM", "one class svm outliers": "OneClassSVM", "svm classification": "SVMDA", "svm classifier": "SVMDA", boosting: "GradientBoosting regression" }).flatMap(([typed, wanted]) => ((all) => (!all.elsewhere && (all.found[0] ?? all.close[0])?.n === wanted ? [] : [`"${typed}": elsewhere ${all.elsewhere}, first ${(all.found[0] ?? all.close[0])?.n}, not ${wanted}`]))(search(typed)));
check("... but not before a method that is here and called so", hereFaults(searchOf(JSON.parse(now.list))));
/** Where a method that is here answers too, it stands first, and the same kind of method in PATworks is named after it. */
const besideFaults = (search) =>
  Object.entries({ "machine learning": ["SVR", "MatlabEstimator"], explain: ["PredictionGateway", "mathworksExplain"] }).flatMap(([typed, [here, there]]) => (({ found, more }) => (found[0]?.n === here && more[0]?.n === there ? [] : [`"${typed}": ${found[0]?.n} and ${more[0]?.n} first, not ${here} and ${there}`]))(search(typed)));
check("... and beside a method that is here the one that only PATworks has", besideFaults(searchOf(JSON.parse(now.list))));
check("... but not to words that stand only in a note about it", ((all) => (all.more.length && all.close.length && !all.elsewhere ? [] : [`"hundreds of spectra" gives ${JSON.stringify(all.more.map(({ n }) => n))}, elsewhere ${all.elsewhere}`]))(searchOf(JSON.parse(now.list))("hundreds of spectra")));
/** The search as it was: every word or nothing. */
const everyWord = (list) => ((search) => (typed) => ({ ...search(typed), close: [] }))(searchOf(list));

const planted = {
  "a list without search words": async () => searchFaults({ ...JSON.parse(now.list), e: JSON.parse(now.list).e.map((entry) => ({ ...entry, q: "" })) }),
  "a search that wants every word": async () => shownFaults(JSON.parse(now.list), everyWord(JSON.parse(now.list))),
  "a method of PATworks alone behind those that share a word": async () => elsewhereFaults(JSON.parse(now.list), ((search) => (typed) => ({ ...search(typed), elsewhere: false }))(searchOf(JSON.parse(now.list)))),
  "a method of PATworks whose kind counts as no more than a note": async () => kindFaults({ ...JSON.parse(now.list), rest: JSON.parse(now.list).rest.map((row) => ({ ...row, m: "", r: `${row.m} ${row.r ?? ""}` })) }),
  "a ported method without its entry": async () => kindFaults(moved([])),
  "a word that empties the list": async () => strangerFaults(JSON.parse(now.list), everyWord(JSON.parse(now.list))),
  "an option that does not exist": async () => (await building("permutationTest", "| numPermutations |", "| numPermutation |")).faults,
  "an option left out of the table": async () => (await building("MCR", /\| closure \|.*\n/, "")).faults,
  "a default that is not PATworks'": async () => sourceFaults(await building("mccvOutlierMap", "| 3 | 3 |", "| 4 | 3 |"), "mccvOutlierMap").faults,
  "a default the engine does not have": async () => (await behaviourFaults(await entryFrom("mccvOutlierMap", "| 250 | 250 |", "| 200 | 250 |"), beer)).faults,
  "a default typed where the engine prints it": async () => (await building("MCR", "| numStarts | Random starts; the best is kept | | |", "| numStarts | Random starts; the best is kept | | 1 |")).faults,
  "an option that needs another one than it says": async () => (await behaviourFaults(await entryFrom("MCR", "(only with closure: true)", "(only with closure: false)"), beer)).faults,
  "a status typed by hand": async () => (await building("SIMCA", "- Stage: model", "- Stage: model\n- Status: ported")).faults,
  "evidence that leads nowhere": async () => (await building("limitOfDetection", "uncertainty_patworks.json#lod", "uncertainty_patworks.json#lot")).faults,
  "evidence in what a check leaves out": async () => (await building("PiecewiseDirectStandardization", /transfer_patworks\.json#\S+/, "transfer_patworks.json#skipped[adaptation_DirectStandardization_identity]")).faults,
  "a property no check script has": async () => (await building("design", /doe_patworks\.json#design/, "check_doe.mjs[a line that is not there] nothing")).faults,
  "a place the page does not have": async () => (await building("permutationTest", "- On the page: check-perm", "- On the page: check-perms")).faults,
  "a script's name that is no function": async () => (await building("SplitConformalRegressor", "- Script name: splitConformal", "- Script name: splitConformals")).faults,
  "a method without an entry": async () => (await build({ ...sources, monitoring: sources.monitoring.replace("## variogram\n", "## variograms\n") }, ctx, { only: [] })).faults,
  "a function that ignores what it does not know": async () => (await building("mccvOutlierMap", "- Title: ", "- Title: The ", { ...ctx, facts: new Map(), pw: { ...pw, mccvOutlierMap: deaf(pw.mccvOutlierMap) } })).faults,
  "a choice the engine refuses": async () => (await valueFaults("SIMCA", "simca", null, [{ n: "rule", c: ["both", "Q2"] }], beer)).faults,
  "a lowest value the engine refuses": async () => (await valueFaults("SIMCA", "simca", null, [{ n: "components", low: [0, false] }], beer)).faults,
  "an example that reads the test rows": async () => wordFaults(await entryFrom("ResidualControlChart", "= Math.floor(residuals.length / 2);", '= Math.floor(residuals.length / 2), later = data.role("test");')),
  "a study of the page in another example": async () => wordFaults(await entryFrom("ResidualControlChart", "= Math.floor(residuals.length / 2);", "= Math.floor(residuals.length / 2), other = await pw.datasets.loadFermentationTrain();")),
  "the study on screen by its name": async () => wordFaults(await entryFrom("loadFermentationTrain", "pw.datasets.loadFermentationTrain()", 'pw.datasets.load("beer")')),
  "a study that needs a network, and an entry that does not say it": async () => networkFaults((name) => blockOf(sources, name).replace("needs a network", "is large")),
  "folds of its own": async () => wordFaults(await entryFrom("ResidualControlChart", "crossValidate(template, cal, folds)", "crossValidate(template, cal, { folds: 5 })")),
  "folds of its own beside the word `folds`": async () => onBatches("permutationTest", "cv: folds, numPermutations: 99, groups: batches });", "cv: { folds: 5 }, numPermutations: 99, groups: batches });\nfolds;"),
  "folds of its own inside another cross-validation": async () => nestedFaults("{ folds: 3 }"),
  "batches forgotten in the outlier map": async () => onBatches("mccvOutlierMap", "{ groups, sampleFraction", "{ sampleFraction"),
  "one batch left out of each split of the outlier map": async () => onBatches("mccvOutlierMap", "Math.min(0.8, 1 - 2 / units)", "0.8"),
  "an outlier map with samples that are never judged": async () => onBatches("mccvOutlierMap", "map.rows.every((r) => r.testCount > 1 && r.errorSD > 1e-9 * r.meanAbsError)", "true"),
  "a large batch that always meets the same model": async () => onBatches("mccvOutlierMap", " && r.errorSD > 1e-9 * r.meanAbsError", ""),
  "a permutation test that follows the folds, not the page": async () => onBatches("permutationTest", "const batches = sizes", "const batches = whole && sizes"),
  "batches shuffled apart without a word where the folds split them": async () => onBatches("permutationTest", "if (sizes.length > 1 && !batches)", "if (whole && !batches)"),
  "whole batches set aside that the model cannot do without": async () => onBatches("SplitConformalRegressor", /\.catch\(\(error\) => .*?\); \/\//, "; //"),
  "more components than there are samples without the largest batch": async () => onBatches("GroupCenter", "Math.min(3, cal.rows - largest)", "3"),
  "more components than the smallest training set has rows": async () => onBatches("CARSSelector", "Math.min(3, full.rmsecv.length)", "3"),
  "batches forgotten in the permutation test": async () => onBatches("permutationTest", ", groups: batches", ""),
  "batches forgotten in the intervals": async () => onBatches("SplitConformalRegressor", "calibrationFraction, groups }", "calibrationFraction }"),
  "batches forgotten in a selection": async () => onBatches("CARSSelector", "{ numComponents: 3, groupField: byBatch ? cal.groupName : \"\" }", "{ numComponents: 3 }"),
  "batches of another column": async () => onBatches("mccvOutlierMap", "{ groups, sampleFraction", "{ groups: groups && cal.ids.map((_, i) => String(i >> 2)), sampleFraction"),
  "batches of unequal size shuffled whole": async () => onBatches("permutationTest", " && new Set(sizes).size === 1", ""),
  "too few batches shuffled whole": async () => onBatches("permutationTest", "sizes.length >= 7", "sizes.length >= 2"),
  "enough batches not shuffled whole": async () => onBatches("permutationTest", "sizes.length >= 7", "sizes.length >= 8"),
  "too few batches for the outlier map": async () => onBatches("mccvOutlierMap", "whole && batches >= 4 ?", "whole ?"),
  "too few batches for a selection": async () => onBatches("CARSSelector", /whole && training\.every\(.*?\) > 1\)|whole && training\.every\(.*\.size > 1\)/, "whole"),
  "a selection that keeps one wavelength": async () => onBatches("CARSSelector", ".catch(() => ((components = 1), chosen()))", ""),
  "single samples taken without a word": async () => onBatches("mccvOutlierMap", "drawn one by one: ", "drawn: "),
  "an option that works only with another one": async () => (await behaviourFaults(await entryFrom("limitOfDetection", "alpha (only with multiplier: null)", "alpha"), beer)).faults,
  "the same, repeated in the result under another name": async () => (await behaviourFaults(await entryFrom("design", 'numStarts (only with family: "d-optimal")', "numStarts"), beer)).faults,
  "the name of a work package": async () => (await build(sources, { ...ctx, rows: ctx.rows.map((row) => (row === ctx.rows.find((one) => !one.available) ? { ...row, note: "see package A10" } : row)) }, { only: [] })).faults,
  "components of two models left unsaid": async () => (await studyFaults(await entryFrom("CARSSelector", " with ${three}, at best", ", at best"))).faults,
  "a permutation test silent about its number of components": async () => (await studyFaults(await entryFrom("permutationTest", /print\("Every shuffle keeps.*\n/, ""))).faults,
  "an example that prints something else": async () => (await studyFaults(await entryFrom("ResidualControlChart", "print(`first alarm", "print(`first alert"))).faults,
  "an example that stops": async () => (await studyFaults(await entryFrom("PiecewiseDirectStandardization", "cal.ids.filter((_, i) => i % 4 === 0)", "cal.ids.filter((_, i) => i % 4 === 9)"))).faults,
  "a plot with a gap": async () => (await studyFaults(await entryFrom("SNIPBaseline", "ys: [row(cal.X)", "ys: [row(cal.X).slice(1)"))).faults,
  "a model it cannot take": async () => (await modelFaults(await entryFrom("limitOfDetection", "- Model: pls, pcr", "- Model: pls, pcr, huberPls"), instrument)).faults,
  "a model it leaves out": async () => (await modelFaults(await entryFrom("limitOfDetection", "- Model: pls, pcr", "- Model: pls"), instrument)).faults,
  "a need it does not name": async () => (await studyFaults(await entryFrom("GroupCenter", "- Needs: batches, response", "- Needs: response"))).faults,
  "built files that are older than a source": async () => staleFaults(await build({ ...sources, studies: sources.studies.replace("MCR-ALS", "MCR") }, ctx), committed),
  "too many words for the drawer": async () => (await building("removeCosmicRays", "- Not when: ", `- Not when: ${"One more word. ".repeat(20)}`)).entries.flatMap(lengthFaults),
  "a line of code too long for the drawer": async () => wordFaults(await entryFrom("estimateDetectorNoise", 'const about = { name: "made up", axis', `const about = { name: "${"made up ".repeat(30)}", axis`)),
  "an example that takes its model for the one on screen": async () => wordFaults(await entryFrom("permutationTest", "// The model (template)", "// The model on screen")),
  "a window of three points whatever the study": async () => wordFaults(await entryFrom("ColumnTransformer", "2 * Math.max(1, Math.round(cal.cols / 40)) + 1", "3")),
  "a loop that carries nothing": async () => wordFaults(await entryFrom("AddNoise", '[name, copies] of [["no copies", 0], ["3 copies of each", 3]]', '[name, copies, steps] of [["no copies", 0, []], ["3 copies of each", 3, []]]')),
  "copies among the spectra that judge": async () => onBatches("Augmenter", /const best = .*/, "const best = ({ rmsecv }) => Math.min(...rmsecv).toFixed(4);"),
  "half of the samples that splits a batch": async () => onBatches("OSC", "whole ? cal.groups : cal.ids", "cal.ids"),
  "the correlation of two samples": async () => onBatches("OSC", 'return "unknown"', "return (0 / 0).toFixed(3)"),
  "scans of two samples counted as many": async () => onBatches("OSC", "whole ? rows.groups : rows.ids", "rows.ids"),
  "a bias judged by scans, not by batches": async () => onBatches("correctBias", "whole ? rows.groups : rows.ids);", "rows.ids);"),
  "new samples counted by their scans": async () => onBatches("DynamicOrthogonalProjection", "whole ? rows.groups : rows.ids", "rows.ids"),
  "six samples divided by four": async () => (await studyFaults(await entryFrom("BiasCorrectedRegressor", "turn.length >= 8", "turn.length >= 6"))).faults,
  "six samples divided by four, one spectrum for di-PLS": async () => (await studyFaults(await entryFrom("DomainInvariantPLS", "turn.length >= 8", "turn.length >= 6"))).faults,
  "the chance limit of two samples": async () => (await studyFaults(await entryFrom("correctBias", 'n < 3 ? "unknown, fewer than 3"', 'n < 2 ? "unknown, fewer than 3"'))).faults,
  "a single spectrum measured on both instruments (CCA)": async () => onBatches("CanonicalCorrelationTransfer", "here.rows < 3 || !others.rows", "!others.rows"),
  "a single spectrum measured on both instruments (TOP)": async () => onBatches("TransferOrthogonalProjection", "here.rows < 3 || !others.rows", "!others.rows"),
  "a temperature design of a single spectrum": async () => onBatches("LoadingSpaceStandardization", "few.rows < 3 || !others.rows", "!others.rows"),
  ...Object.fromEntries([["CanonicalCorrelationTransfer", "here.rows < 3 || !others.rows", "here.rows < 3"], ["TransferOrthogonalProjection", "here.rows < 3 || !others.rows", "here.rows < 3"], ["LoadingSpaceStandardization", "few.rows < 3 || !others.rows", "few.rows < 3"], ...["PACLS", "SBC"].map((name) => [name, "new Set(unit).size < 2", "new Set(unit).size < 1"])].map((change) => [`a single batch kept whole in the example of ${change[0]}`, async () => onBatches(...change)])),
  "a shift that leaves too few of 6 channels": async () => (await studyFaults(await entryFrom("SpectralRegistration", ".find((shift) => left(shift) >= 3)", ".find((shift) => shift <= ((cal.cols - 3) / 2) * step)"))).faults,
  "shapes chosen with the reference values that judge": async () => judgedFaults(await entryFrom("PACLS", "await errors(half, { foldIds: own }, own)", "await errors(cal, folds, Array.from(foldIds))")),
  "shapes chosen with the folds on screen": async () => chosenFaults(await entryFrom("PACLS", /const own = parts[^]*?const best = .*/, "const own = mine.map((i) => foldIds[i]);\nconst found = await errors(half, { foldIds: own }, own);\nconst best = Math.max(0, found.indexOf(Math.min(...found)));")),
  "shapes chosen in folds that split a batch": async () => onBatches("PACLS", "indexOf(part) % 5", "indexOf(part) * 0 + 1).map((_, i) => i % 2"),
  "one batch divided without a word to choose the shapes": async () => onBatches("PACLS", /  print\("one half is a single batch.*\n/, ""),
  "scans of the same batches named as other batches (correctBias)": async () => onBatches("correctBias", "return whole && !enough ?", "return false ?"),
  "scans of the same batches named as other batches (DOP)": async () => onBatches("DynamicOrthogonalProjection", "return whole && !enough ?", "return false ?"),
  "a slope of a model made from scans of one sample": async () => onBatches("correctBias", 'flat ? "unknown" : await corrected(true)', "await corrected(true)"),
  "a slope behind a model made from scans of one sample": async () => onBatches("BiasCorrectedRegressor", "flat ? [false] : [false, true]", "[false, true]"),
  "search words that run together": async () => (await building("variogram", /- Also called: .*/, "- Also called: sampling interval time")).entries.flatMap(commaFaults),
  "the derivative of one channel, which is 0": async () => (await studyFaults(await entryFrom("ColumnTransformer", "middle === last;", "false;"))).faults,
  "a study with a single batch": async () => (await studyFaults(await entryFrom("GroupCenter", "if (batches.length < 2) print", "if (batches.length < 1) print"))).faults,
  "a mean difference between two instruments that stays": async () => (await studyFaults(await entryFrom("GLSW", "center: false, xReference", "center: true, xReference"))).faults,
  "spectra in counts read as absorbances": async () => (await studyFaults(await entryFrom("IntensityConverter", "const spectra = most > 10", "const spectra = most < 0"))).faults,
  "a polynomial of degree 5 on 5 channels": async () => (await studyFaults(await entryFrom("IModPolyBaseline", "Math.min(order, cal.cols - 2)", "order"))).faults,
  "a window of one point on 3 channels": async () => (await studyFaults(await entryFrom("SIMCADerivative", "Math.max(3, ", "Math.max(1, "))).faults,
  "a band wider than 3 channels": async () => (await studyFaults(await entryFrom("SpectralBandFeatures", "Math.min(2, Math.floor((cal.cols - 1) / 2))", "2"))).faults,
  "three species in 3 channels": async () => (await studyFaults(await entryFrom("OPLEC", "Math.min(3, cal.cols - 1, training - 1)", "3"))).faults,
  "three components in 3 channels after SNV": async () => (await studyFaults(await entryFrom("OPLSFilter", "Math.min(2, cal.cols - 2)", "2"))).faults,
  "four levels of 3 channels": async () => (await studyFaults(await entryFrom("FeatureModeScaler", "Math.min(4, cal.cols)", "4"))).faults,
  "an SNV of a single channel": async () => (await studyFaults(await entryFrom("ColumnTransformer", '["bands", "passthrough"', '["bands", pw.snv()'))).faults.filter((fault) => fault.includes("24x3")),
  "a gain that misses what the detector was made with": async () => (await studyFaults(await entryFrom("estimateDetectorNoise", "scale: 1, seed: 10", "scale: 1, seed: 1"))).faults,
  "the chance of a curve counted by scans": async () => onBatches("plsInnerRelations", "whole ? cal.groups : cal.ids).size", "cal.ids).size"),
  ...Object.fromEntries(["MLR", "FoldPLSSelector", "plsSelectionWorkflow", "selectionStability", "bootstrapPLS"].map((name) => [`references dealt out scan by scan (${name})`, async () => onBatches(name, /whole \? (?:cal|some)\.groups : (?=(?:cal|some)\.ids; \/\/ the scans)/, "")])),
  "a second response that differs between the scans of one sample": async () => (await onBatches("PLS", "cal.X[scan(i) * cal.cols", "cal.X[i * cal.cols")).filter((fault) => /differ between the scans of one batch/.test(fault)),
  "references of 4 batches dealt out": async () => onBatches("MLR", "units.length < 5", "units.length < 2"),
  "references of 4 batches dealt out for a bootstrap": async () => onBatches("bootstrapPLS", "units.length < 5", "units.length < 2"),
  "one of many batches left out at a time inside a search": async () => onBatches("screenPLS", "whole ? five(train.groups) : inner", "inner"),
  "one of many batches left out at a time inside a search for classes": async () => onBatches("plsdaPathSearch", "whole ? five(cal.take(train).groups)", 'whole ? { method: "groups" }'),
  "folds that are not those on screen joined": async () => onBatches("randomSearch", "foldIds.map((fold) => fold % 5)", "foldIds.map((_, i) => (i >> 1) % 5)"),
  "a class that one training set lacks": async () => (await studyFaults(await entryFrom("screenPLSDA", ".size < 2);", ".size < 1);"))).faults,
  "a class of too few samples for SIMCA": async () => (await studyFaults(await entryFrom("SIMCA", /\.catch\(.*?\)\);/, ";"))).faults,
  ...Object.fromEntries(["RecursivePLSSelector", "MCUVESelector", "SRSelector", "FoldPLSSelector", "IntervalPLSSelector"].map((name) => [`plain PLS held at 3 components (${name})`, async () => (await studyFaults(await entryFrom(name, "Math.min(10, ", "Math.min(3, "))).faults])),
  "a winner at the end of its list without a word (parameterGrid)": async () => (await studyFaults(await entryFrom("parameterGrid", "if (atEnd.length)", "if (!atEnd.length)"))).faults,
  "a winner at the end of its list without a word (stepGrid)": async () => (await studyFaults(await entryFrom("stepGrid", "if (atEnd.length)", "if (!atEnd.length)"))).faults,
  "the same number twice without a word": async () => (await studyFaults(await entryFrom("randomSearch", "if (same)", "if (false)"))).faults,
  "two numbers called the same that are not": async () => joinedFaults(await entryFrom("randomSearch", "settings === JSON.stringify(winner)", "settings === winners[0]")),
  "plain PLS on other folds than the search as a whole": async () => joinedFaults(await entryFrom("randomSearch", "most })), spectra, { foldIds: outer });", "most })), spectra, folds);")),
  ...Object.fromEntries(["screenPLS", "plsdaPathSearch", "screenPLSDA"].map((name) => [`joined folds without a word, and the numbers of the folds on screen (${name})`, async () => joinedFaults(await entryFrom(name, "new Set(foldIds).size;", "5;"))])),
  "a class that only the joined folds leave out, without a word": async () => joinedFaults(await entryFrom("plsdaPathSearch", "if (unknown.length)", "if (false)")),
  "a screen that two samples of a class are too few for, in the engine's words": async () => joinedFaults(await entryFrom("screenPLSDA", "!lacking.length && few.length", "false")),
  "three batches of a class put into one fold of the rest": async () => joinedFaults(await entryFrom("screenPLSDA", /const held = .*/, "const held = [[...new Set(groups)]];")),
  "a study too small to judge, in the engine's words (nestedValidate)": async () => smallFaults(await entryFrom("nestedValidate", ', "CV_FAILED"]', "]")),
  "the same in detectionPerformance": async () => smallFaults(await entryFrom("detectionPerformance", "both(cohort) ? await", "cohort.length ? await")),
  "five samples that keep their own values": async () => keptFaults(await entryFrom("bootstrapPLS", "whole || units.length < 10 ?", "whole ?")),
  "three samples asked for that are there, without a word of the joined folds": async () => joinedFaults(await entryFrom("screenPLSDA", ", in different folds also once many folds are joined to 5", "")),
  "a hundred folds judged one by one (nestedValidate)": async () => joinedFaults(await entryFrom("nestedValidate", "count > 5 ? {", "false ? {")),
  "joined folds without a word (nestedValidate)": async () => joinedFaults(await entryFrom("nestedValidate", "if (count > 5) print", "if (false) print")),
  "a search on the folds on screen beside one on the joined folds (nestedValidate)": async () => joinedFaults(await entryFrom("nestedValidate", "await search(rows, outer)", "await search(rows, folds)")),
  "one of many batches left out at a time inside nestedValidate": async () => onBatches("nestedValidate", "whole ? five(train.groups) : inner", "inner"),
  "a place of T² when only Q is above its limit": async () => explainedFaults(await entryFrom("modelContributions", 'if (alarm.includes("T²")) print', "print")),
  ...Object.fromEntries(["DiscriminantAnalysis", "KNN classification", "SVMDA", "RandomForest classification", "GradientBoosting classification", "SIMCA", "plsdaPathSearch", "pairedClassifierComparison"].map((name) => [`a class that no training set holds, without a word (${name})`, async () => onBatches(name, "if (lacking.length) print", "if (false) print")])),
  "a score called useless where the folds are at fault": async () => onBatches("detectionPerformance", "else if (lacking.length) print", "else if (false) print"),
  "a kind that lies whole in one fold of single samples": async () => (await studyFaults(await entryFrom("detectionPerformance", "else if (lacking.length) print", "else if (false) print"))).faults.filter((fault) => fault.includes("in one fold: it prints not")),
  "an example of classes that nobody asks about one that is missing": async () => unseenFaults({ name: "another classifier", fields: { Needs: "classes" }, code: "await pw.crossValidate(template, cal, folds);" }),
  "LDA on a single class": async () => onBatches("DiscriminantAnalysis", ".size < 2);\nif (single)", ".size < 1);\nif (single)"),
  "a spectrum below both limits that is explained": async () => (await studyFaults(await entryFrom("modelContributions", "of [1, 2, 5, 10, 20, 50, 100]", "of [2]"))).faults,
  "scans called samples": async () => (await studyFaults(await entryFrom("IndexSelector", "${cal.rows} spectra", "${cal.rows} samples"))).faults,
  "scans called samples (HuberPLS)": async () => onBatches("HuberPLS", 'spectr${bad > 1 ? "a" : "um"} with a wrong reference', 'wrong sample${bad > 1 ? "s" : ""}'),
  "a long example that does not mark what to change": async () => wordFaults(await entryFrom("screenPLS", /^\/\/ Change .*\n/m, "")),
  "a long wait with many batches, without a word": async () => wordFaults(await entryFrom("HuberPLS", /^\/\/ Many batches .*\n/m, "")),
  ...Object.fromEntries(SAID.map((one, k) => [`${one.name} saying what it said before (${k + 1})`, async () => saidFaults((entry) => blockOf(spoilt(one.name, ...one.was), entry), [one])])),
  "two kinds divided by odd and even rows": async () => (await studyFaults(await entryFrom("detectionPerformance", "[true, false].map((kind) => [...new Set(unit)].filter((name) => found.has(name) === kind))", "[[...new Set(unit)]]"))).faults.filter((fault) => fault.includes("in turn")),
  "one sample of a kind divided into two halves": async () => (await studyFaults(await entryFrom("detectionPerformance", "if (!both(cohort)) print", "if (!cohort.length) print"))).faults,
  "a threshold printed as Infinity": async () => (await studyFaults(await entryFrom("detectionPerformance", /\$\{Number\.isFinite\(threshold\) \? .*? : none\}/, "threshold ${threshold.toFixed(3)}"))).faults,
  "a useless score said to find none within the limit": async () => (await studyFaults(await entryFrom("detectionPerformance", 'maxFalsePositiveRate ? "no threshold with so few finds one" :', 'true ? "no threshold with so few finds one" :'))).faults,
  "one page saved under two names": async () => (await studyFaults(await entryFrom("writePairedModelReport", 'save("paired-predictions.csv",', 'save("again.csv", parts["paired-predictions.csv"]); save("paired-predictions.csv",'))).faults,
  ...Object.fromEntries(["pairedModelComparison", "bootstrapPCA", "bootstrapPLS", "writePairedModelReport", "kernelTwoSampleTest", "SplitConformalRegressor"].map((name) => [`no word that the folds divide batches in ${name}`, async () => onBatches(name, /\n *if \(!whole && new Set\(cal\.groups\)\.size > 1\) print\(.*/, "")])),
  "no word of samples taken one by one in detectionPerformance": async () => onBatches("detectionPerformance", "!byBatch && new Set(cal.groups).size > 1", "whole && !byBatch"),
  "a shift of two channels where they lie wide apart": async () => (await studyFaults(await entryFrom("challengeModel", "(2 * Math.min(...ends)) / 3", "2 * Math.abs(cal.axis[1] - cal.axis[0])"))).faults.filter((fault) => fault.includes("wavenumbers")),
  "a size written as 2e+2": async () => (await studyFaults(await entryFrom("challengeModel", "+worst.severity.toPrecision(3)", "worst.severity.toPrecision(2)"))).faults.filter((fault) => fault.includes("does not print")),
  ...Object.fromEntries(["detectionPerformance", "pairedClassifierComparison"].map((name) => [`more components than a training set of 2 samples (${name})`, async () => onBatches(name, ", cal.rows - largest - 1));", "));")])),
  "steps of a shift that are too wide": async () => (await studyFaults(await entryFrom("challengeModel", "-0.1, -0.05, -0.02, 0, 0.02, 0.05, 0.1,", "0,"))).faults.filter((fault) => /on beer:/.test(fault)),
  "an option that a function takes beside those it hands on, left out of the table": async () => (await building("imputedCrossValidate", /\| imputer \|.*\n/, "")).faults,
  "an entry without its advice": async () => (await building("MCR", /- Use it when: .*\n- Not when: .*\n/, "")).faults.filter((fault) => /MCR: "(?:Use it when|Not when)" is missing/.test(fault)),
  "an entry with a control on the page and without its advice": async () => (await building("PCA", /- Not when: .*\n/, "")).faults.filter((fault) => /PCA: "Not when" is missing/.test(fault)),
  "a new method with a title only": async () => (await building("MCR", /- Use it when: [^]*/, "- Also called: curve resolution\n- Needs: response\n")).faults.filter((fault) => /MCR: .*needs an example/.test(fault)),
};
for (const [what, find] of Object.entries(planted)) {
  const found = await find();
  check(`caught: ${what}${found.length ? ` (${found[0].slice(0, 110)})` : ""}`, found.length ? [] : ["it was not found"]);
}

if (failures) {
  console.error(`${failures} check(s) failed. docs/library/README.md says how an entry is written; after a change run node tools/build_library.mjs.`);
  process.exit(1);
}
console.log("Library checks passed.");
process.exit(0);

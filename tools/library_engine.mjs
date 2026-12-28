// What the engine itself says about the functions of the Library: the names of
// their options, defaults, choices and lowest values, and what an example of
// docs/library/ prints. Used by tools/build_library.mjs, which writes it into
// the Library's files, and by tools/check_library.mjs.
//
// Nothing here is a list of options typed by a person. A step, a model or a
// template is made with an option it does not know, and its refusal names those
// it takes; any other function is called by its entry's own example, or, for an
// entry without one, with the arguments of CALLS below.

import { readFileSync } from "node:fs";
import { STUDIES } from "../web/example-studies.js";

const web = new URL("../web/", import.meta.url);

/** The functions that each open one study of the page. The examples of their own entries may call them; every other example is without files. */
export const HOSTED = Object.values(STUDIES).filter(({ by, here }) => by && here).map(({ by }) => by);

/** patworks.js with every module of the engine. Its functions fetch the files of web/ from the disk, which Node's fetch() does not open. */
export async function loadEngine() {
  const { fetch } = globalThis;
  globalThis.fetch = async (url, ...more) => (String(url).startsWith(web.href) ? new Response(readFileSync(new URL(url))) : fetch(url, ...more));
  const pw = await import(new URL("patworks.js", web).href);
  await pw.load({ module: readFileSync(new URL("pkg/patworks_wasm_bg.wasm", web)), extra: readFileSync(new URL("pkg/patworks_extra_bg.wasm", web)), more: readFileSync(new URL("pkg/patworks_more_bg.wasm", web)) });
  await pw.loadExtras();
  return pw;
}

// ------------------------------------------------------------------ studies

/** A made-up study: three bands, one of which follows the response; always the same for the same arguments. `batches` is their number, taken in turn, or the size of each: then they follow each other, and test rows are of a new one. With `repeats` a batch is one sample, scanned that many times: its rows have one content and one reference value. */
export function synthetic(pw, { rows = 24, cols = 40, batches = 0, classes = 0, test = 0, falling = true, seed = 1, negative = false, repeats = false } = {}) {
  let state = seed;
  const uniform = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  const axis = Array.from({ length: cols }, (_, j) => (falling ? 9000 - (4000 * j) / cols : 1000 + (800 * j) / cols));
  const band = (centre, width) => axis.map((_, j) => Math.exp(-0.5 * ((j / cols - centre) / width) ** 2));
  const [A, B, C] = [band(0.3, 0.05), band(0.6, 0.1), band(0.8, 0.07)];
  const [y, X, labels, groups, ids, roles] = [[], [], [], [], [], []];
  const sample = new Map(); // batch => the row that was its first scan
  const inTurn = Array.isArray(batches) ? batches.flatMap((size, k) => Array(size).fill(k)) : null;
  for (let i = 0; i < rows + test; i++) {
    let content = 5 + 5 * uniform();
    let other = 1 + uniform();
    const kind = classes ? i % classes : 0;
    const batch = inTurn ? inTurn[i] ?? batches.length : batches ? i % batches : 0;
    const scale = 0.9 + 0.2 * uniform();
    const offset = 0.1 * uniform();
    let reference = content + (classes ? 0 : 0.05 * normal());
    if (repeats) {
      if (!sample.has(batch)) sample.set(batch, { content, other, reference });
      ({ content, other, reference } = sample.get(batch));
    }
    y.push(reference);
    labels.push(`class ${"ABC"[kind]}`);
    groups.push(`batch ${batch + 1}`);
    ids.push(`s${i + 1}`);
    roles.push(i < rows ? "calibration" : "test");
    for (let j = 0; j < cols; j++) X.push(scale * (0.1 * content * A[j] + other * B[j] + (0.3 + 0.5 * kind + 0.1 * batch) * C[j]) + offset + 0.003 * normal() - (negative ? 0.6 : 0));
  }
  return new pw.Dataset({
    X: Float64Array.from(X),
    name: "synthetic",
    source: {},
    sourceRows: ids.map((_, i) => i),
    axisName: "axis",
    axis: Float64Array.from(axis),
    axisUnit: falling ? "cm-1" : "nm",
    y: Float64Array.from(y),
    responseName: "content",
    responseUnit: "%",
    ids,
    roles,
    ...(classes ? { classes: labels, className: "material" } : {}),
    ...(batches ? { groups, groupName: "batch" } : {}),
  });
}

/** The studies the examples run on: the built-in one in three forms, and what other people's can look like. */
export function studies(pw) {
  const beer = pw.Dataset.fromStudy(JSON.parse(readFileSync(new URL("data/beer.json", web), "utf8")));
  return {
    beer,
    "beer 1100-1328 nm": beer.window(1100, 1328),
    "beer classes": pw.datasets.withClasses(beer, ({ reference }) => (reference < 10.6 ? "low" : reference < 11.5 ? "medium" : "high"), { name: "extract class" }),
    "24x40 batches, falling axis": synthetic(pw, { batches: 4 }),
    "30x60 classes, 10 test": synthetic(pw, { rows: 30, cols: 60, classes: 3, test: 10, falling: false }),
    "12x40, 3 test": synthetic(pw, { rows: 12, test: 3 }),
    "24x40 negative values": synthetic(pw, { batches: 4, negative: true, seed: 7 }),
    "24x8 filter instrument, 4 test": synthetic(pw, { cols: 8, test: 4 }),
  };
}

/** The test spectra as new samples: no reference value and no class label goes with them. */
export const asNew = (pw, rows) => new pw.Dataset({ ...rows, y: new Float64Array(rows.rows).fill(NaN), classes: null, className: null });

/** What an example is given: the calibration rows, the model and the cross-validation on screen, whether batches are kept whole, and the test spectra as new samples. */
export function setting(pw, study, { model = pw.pls({ components: 4 }), folds = { method: "venetian", folds: 5, blockSize: 1 }, whole = false } = {}) {
  const test = study.roles?.includes("test") ? study.role("test") : null;
  return { cal: study.role("calibration"), fresh: test && asNew(pw, test), template: pw.pipeline(pw.snv(), model), folds, whole };
}

// ----------------------------------------------------------------- examples

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
/** The names an example may use; no other name of this process or of a browser reaches it. */
export const NAMES = ["pw", "cal", "template", "folds", "whole", "fresh", "print", "table", "plot", "save"];
const HIDDEN = ["globalThis", "global", "process", "require", "window", "self", "document", "navigator", "localStorage", "indexedDB", "fetch"];
/**
 * An example as a function of its names. They are declared beside the code, as
 * the part of the script before it declares them on the page, with the study
 * itself as `data`: an example that declares one again is refused.
 */
const compile = (code) => new AsyncFunction("$given", ...HIDDEN, `"use strict";\nconst { ${NAMES.join(", ")} } = $given, data = undefined;\n${code}`);

/** Functions without options of their own: what they take instead. */
export const NO_OPTIONS = {
  pipeline: "the steps and the model",
  step: "a name of PATworks and the options of that step",
  Dataset: "the fields of a dataset",
  fitSteps: "the steps and a dataset",
  parameterGrid: "the values of each setting",
  stepGrid: "the step and the values of each of its options",
  kalmanModel: "the name of the model and its variances",
  subtractReference: "a dataset and the reference",
  curation: "nothing: its plan is told what to leave out by excludeSamples() and excludeRange()",
  "doe.planRunSheet": "the plan",
};

/** Run an example. Returns { error, text, tables, plots, figures, saved, ms }; `error` is null, or what it threw. */
export async function run(pw, code, given) {
  const done = { error: null, text: "", tables: [], plots: [], figures: [], saved: [], ms: 0 };
  const lines = [];
  // As in script-worker.js: plot(figure, ...), or a list of figures, and plot.line and plot.scatter.
  const plot = (...given) => {
    for (const figure of given.length ? given.flat() : [undefined]) {
      if (!figure?.figure) throw new TypeError("plot() takes a figure of pw.plots: plot(await pw.plots.spectra(cal)).");
      done.figures.push(figure);
    }
  };
  for (const kind of ["line", "scatter"]) plot[kind] = (options) => void done.plots.push({ kind, ...options });
  const env = { pw, ...given, print: (...parts) => void lines.push(parts.join(" ")), table: (rows) => void done.tables.push(rows), plot, save: (name, content) => void done.saved.push([name, content]) };
  const start = performance.now();
  try {
    await compile(code)(env);
  } catch (error) {
    done.error = error;
  }
  done.ms = performance.now() - start;
  done.text = lines.join("\n");
  return done;
}

/**
 * A call of each function that has options, makes no step and has no example
 * yet, on a small study with batches (or classes) and test rows: only so that
 * the engine can be asked for the names of its options. A written example
 * takes its place.
 */
export const CALLS = {
  normalizationReport: "await pw.normalizationReport([pw.snv()], cal)",
  biasCorrected: "pw.biasCorrected(await template.fit(cal), {})",
  correctBias: "await pw.correctBias(await template.fit(cal), cal)",
  predictionEnsemble: "pw.predictionEnsemble([template, template])",
  crossValidate: "await pw.crossValidate(template, cal, folds)",
  makeSplits: "await pw.makeSplits(cal, { method: \"kfold\", numFolds: 4 })",
  plsPathSearch: "await pw.plsPathSearch([[pw.snv()]], cal, [1, 2], {})",
  selectSamples: "await pw.selectSamples(cal, { count: 8 })",
  bootstrapPCA: "await pw.bootstrapPCA({ components: 2 }, cal, { numBootstraps: 20 })",
  bootstrapPLS: "await pw.bootstrapPLS(template, cal, { numBootstraps: 20 })",
  gridSearch: "await pw.gridSearch(() => template, { a: [1] }, cal, folds)",
  imputedCrossValidate: "await pw.imputedCrossValidate(template, cal, folds)",
  intervalPLSSearch: "await pw.intervalPLSSearch(cal, { width: 10 })",
  intervalSteps: "pw.intervalSteps(cal, { width: 10 })",
  multiIntervalPLSSearch: "await pw.multiIntervalPLSSearch(cal, { width: 20 })",
  nestedValidate: "await pw.nestedValidate(async () => template, cal, folds)",
  nextReferenceSample: "await pw.nextReferenceSample(cal, cal, fresh, Array(fresh.rows).fill(1), {})",
  plsdaPathSearch: "await pw.plsdaPathSearch([[pw.snv()]], cal, [1, 2], {})",
  plsSelectionWorkflow: "pw.plsSelectionWorkflow({ method: \"vip\" })",
  randomSearch: "await pw.randomSearch(() => template, { a: [1, 2] }, cal, { numCandidates: 1 })",
  sampleParameters: "pw.sampleParameters({ a: [1, 2] }, { numCandidates: 1 })",
  screeningPlan: "pw.screeningPlan({ scatter: [pw.snv()] }, {})",
  screenPLS: "await pw.screenPLS({ scatter: [pw.snv()] }, cal, [1, 2], {})",
  screenPLSDA: "await pw.screenPLSDA({ scatter: [pw.snv()] }, cal, [1, 2], {})",
  selectAssayBatch: "await pw.selectAssayBatch(cal, fresh, fresh.ids, {})",
  selectionStability: "await pw.selectionStability(pw.vipSelector, cal, { numResamples: 5 })",
  assessMethodPerformance: "await pw.assessMethodPerformance({ Result: [1, 1.1, 2, 2.2], Reference: [1, 1, 2, 2], Preparation: [\"a\", \"a\", \"b\", \"b\"] }, {})",
  assessSpectralPrecision: "await pw.assessSpectralPrecision(cal, { Material: cal.ids.map(() => \"m\"), Preparation: cal.ids.map((_, i) => `p${i >> 1}`) }, { numSimulations: 0 })",
  challengeModel: "await pw.challengeModel(await template.fit(cal), cal, \"gain\", [0.9, 1, 1.1], { limit: 1 })",
  compareChallenges: "const a = await pw.challengeModel(await template.fit(cal), cal, \"gain\", [0.9, 1, 1.1], { limit: 1 }); await pw.compareChallenges(a, a, {})",
  propagateSpectralUncertainty: "await pw.propagateSpectralUncertainty(await template.fit(cal), cal, {})",
  writePairedModelReport: "pw.writePairedModelReport({}, {})",
  writeSpectralPrecisionReport: "pw.writeSpectralPrecisionReport({}, {})",
  writeMethodPerformanceReport: "await pw.writeMethodPerformanceReport({}, {})",
  "report.calibration": "await pw.report.calibration(await pw.pipeline(pw.pls({ components: 1 })).fit(cal), cal, null, {})",
  writeModelReport: "await pw.writeModelReport(await pw.pipeline(pw.pls({ components: 1 })).fit(cal), cal, null, {})",
  writeValidationReport: "await pw.writeValidationReport(await pw.crossValidate(pw.pipeline(pw.pls({ components: 1 })), cal, { folds: 3 }), cal, {})",
  "report.classification": "await pw.report.classification(await pw.pipeline(pw.plsda({ components: 1 })).fit(cal), cal, null, {})",
  "report.create": 'await pw.report.create("a", {})',
  classificationScore: "pw.classificationScore(cal.classes, cal.classes, { metric: \"accuracy\" })",
  classificationReport: "pw.classificationReport(cal.classes, cal.classes, {})",
  detectionPerformance: "await pw.detectionPerformance(cal.classes.map((c) => c === cal.classes[0]), Array.from(cal.y), {})",
  evaluate: "await pw.evaluate(cal, { ids: cal.ids, values: cal.y }, {})",
  limitOfDetection: "await pw.limitOfDetection(await template.fit(cal), cal, {})",
  matthewsCorrelation: "pw.matthewsCorrelation(cal.classes, cal.classes, {})",
  pairedClassifierComparison: "await pw.pairedClassifierComparison(cal.classes, cal.classes, {})",
  pairedModelComparison: "const cv = await pw.crossValidate(template, cal, folds); await pw.pairedModelComparison(cal, cv, cv, {})",
  randomizationTest: "await pw.randomizationTest(Array.from(cal.y), Array.from(cal.y, (v) => v + 1), Array.from(cal.y, (v) => v - 2), {})",
  regressionStatistics: "await pw.regressionStatistics(Array.from(cal.y), Array.from(cal.y, (v) => v + 1), {})",
  rpd: "pw.rpd(Array.from(cal.y), Array.from(cal.y, (v) => v + 1), {})",
  spectralDistance: "await pw.spectralDistance(cal, cal, {})",
  srSelector: "pw.srSelector(await template.fit(cal), {})",
  vipSelector: "pw.vipSelector(await template.fit(cal), {})",
  "FittedPipeline.diagnostics": "await (await template.fit(cal)).diagnostics(cal, {})",
  "FittedPipeline.regressionInfluence": "await (await template.fit(cal)).regressionInfluence(cal, {})",
  "FittedPipeline.cooksDistance": "await (await template.fit(cal)).cooksDistance(cal, {})",
  "FittedPipeline.studentizedResiduals": "await (await template.fit(cal)).studentizedResiduals(cal, {})",
  "FittedPipeline.latentDiagnostics": "await (await template.fit(cal)).latentDiagnostics(cal, {})",
  "FittedPipeline.modelContributions": "await (await template.fit(cal)).modelContributions(cal, {})",
  "FittedPipeline.plsInnerRelations": "await (await template.fit(cal)).plsInnerRelations(cal, {})",
  "FittedPipeline.sampleDiagnostics": "await (await template.fit(cal)).sampleDiagnostics(cal, {})",
  mccvOutlierMap: "await pw.mccvOutlierMap(template, cal, {})",
  scoreEllipse: "pw.scoreEllipse([[1, 2], [2, 1], [3, 3], [4, 5], [1, 5]], {})",
  summarizeWorkflow: "await pw.summarizeWorkflow(await template.fit(cal), cal, {})",
  movingBlockSD: "await pw.movingBlockSD(cal, {})",
  alignMeasurements: "await pw.alignMeasurements([{ RunID: \"r\", ScanID: \"a\", ScanTime: 1 }], [{ RunID: \"r\", SampleID: \"b\", SampleTime: 1 }], 5, {})",
  kalmanFilter: "await pw.kalmanFilter([1, 2, 3], { F: 1, H: 1, Q: 1, R: 1, x0: 0, P0: 1 })",
  kernelTwoSampleTest: "await pw.kernelTwoSampleTest(cal, fresh, {})",
  replayReferenceRun: "await pw.replayReferenceRun(cal, cal.ids.map((_, i) => ({ time: i })), [[0, 1]], [{ analyte: \"A\", component: 0, slope: 1, intercept: 0 }], [], {})",
  variogram: "await pw.variogram(Array.from(cal.y), {})",
  checkMetadataFunction: "pw.checkMetadataFunction((X) => X, cal, {})",
  piecewiseSpectralRegistration: "pw.piecewiseSpectralRegistration({})",
  interpolateAxis: "pw.interpolateAxis(cal, { commonXAxis: cal.axis })",
  exportModel: "await pw.exportModel(await template.fit(cal), {})",
  "datasets.fromJCAMP": "pw.datasets.fromJCAMP(\"##TITLE=\", {})",
  "datasets.loadBjerringGranules": "await pw.datasets.loadBjerringGranules({}, {})",
  "datasets.fromSPC": "pw.datasets.fromSPC(new Uint8Array(600), {})",
  "datasets.importSpectra": "await pw.datasets.importSpectra([], {})",
  "datasets.fromMRSpectra": "await pw.datasets.fromMRSpectra(\"{}\", {})",
  "datasets.fromOPUS": "pw.datasets.fromOPUS(new Uint8Array(600), {})",
  "datasets.fromTable": "pw.datasets.fromTable(\"id,1,2\\na,1,2\", {})",
  fitNetAnalyteSignal: "await pw.fitNetAnalyteSignal(cal, cal, {})",
  "augmentation.augment": "await pw.augmentation.augment(cal, [pw.augmentation.addNoise()], {})",
  "doe.asca": "await pw.doe.asca(cal, { batch: cal.groups }, {})",
  "doe.design": "await pw.doe.design(pw.doe.factorSchema([\"a\", \"b\"], { bounds: [[0, 1], [0, 1]] }), {})",
  "doe.desirability": "pw.doe.desirability([[1, 2], [2, 1]], {})",
  "doe.designSpaceMC": 'const surface = await pw.doe.fitResponseSurface(pw.doe.factorSchema(["a"], { bounds: [[0, 1]] }), [{ a: 0 }, { a: 0.5 }, { a: 1 }, { a: 0.2 }], [1, 2, 4, 2]); await pw.doe.designSpaceMC(surface, [[0, 3]], { numSimulations: 100 })',
  "doe.diagnostics": 'const factors = pw.doe.factorSchema(["a", "b"], { bounds: [[0, 1], [0, 1]] }); await pw.doe.diagnostics(await pw.doe.design(factors, {}), {})',
  "doe.factorSchema": "pw.doe.factorSchema([\"a\", \"b\"], { bounds: [[0, 1], [0, 1]] })",
  "doe.fitResponseSurface": "await pw.doe.fitResponseSurface(pw.doe.factorSchema([\"a\"], { bounds: [[0, 1]] }), [{ a: 0 }, { a: 0.5 }, { a: 1 }], [1, 2, 4], {})",
  columnTransformer: "pw.columnTransformer([[\"a\", pw.snv(), [0, 1]]], {})",
  featureUnion: "pw.featureUnion([[\"a\", pw.snv()], [\"b\", pw.snv()]], {})",
  recipe: "pw.recipe({ study: cal, window: [cal.axis[0], cal.axis.at(-1)], template })",
  openRecipe: "pw.openRecipe({}, {})",
  "datasets.fromCSV": "pw.datasets.fromCSV(\"id,y,1,2\\na,1,2,3\", {})",
  "datasets.withReferences": "pw.datasets.withReferences(cal, `id,y\\n${cal.ids[0]},2`, {})",
  "datasets.withClasses": "pw.datasets.withClasses(cal, () => \"a\", {})",
  "datasets.stack": "pw.datasets.stack([cal, cal], {})",
  "datasets.load": "await pw.datasets.load(\"beer\", {})",
};

const plain = (v) => v !== null && typeof v === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(v));
/** The arguments of a call with `options` added to the options it was given (its last plain object, or a new one). */
const withOptions = (args, options) => (plain(args.at(-1)) ? [...args.slice(0, -1), { ...args.at(-1), ...options }] : [...args, options]);
/** In place of `options`: the call as it is, without any option. */
const BARE = Symbol("no options");

/**
 * Run an example with `options` added to each call of the function `name`
 * ("snipBaseline", "doe.design", "FittedPipeline.diagnostics"). Returns
 * run()'s result and `calls`: what each such call was given and gave back, or
 * threw.
 */
export async function runWith(pw, code, given, name, options) {
  const calls = [];
  const watched = (f) =>
    function (...args) {
      const call = { args, result: undefined, error: null };
      calls.push(call);
      const failed = (error) => {
        call.error = error;
        throw error;
      };
      try {
        const result = f.apply(this, options === BARE ? args.filter((v, k) => k < args.length - 1 || !plain(v)) : withOptions(args, options));
        if (!(result instanceof Promise)) return (call.result = result);
        const told = result.then((value) => (call.result = value), failed);
        told.catch(() => {}); // the refusal is in call.error; a script that does not wait for the answer must not end the check
        return told;
      } catch (error) {
        return failed(error);
      }
    };
  const [first, second] = name.split(".");
  if (first === "FittedPipeline") {
    // A method: put on the class for the time of the run.
    const type = (await given.template.fit(given.cal)).constructor;
    const kept = type.prototype[second];
    type.prototype[second] = watched(kept);
    try {
      return { ...(await run(pw, code, given)), calls };
    } finally {
      type.prototype[second] = kept;
    }
  }
  const changed = second === undefined ? { ...pw, [first]: watched(pw[first]) } : { ...pw, [first]: { ...pw[first], [second]: watched(pw[first][second]) } };
  return { ...(await run(changed, code, given)), calls };
}

/**
 * Run an example and note every call of a function of patworks.js in it,
 * also of one that a function of the example makes later. Returns run()'s
 * result and `seen`: [{ name, args, result }], as they were given and what
 * they gave back. `add` (name => options, or nothing) gives calls these
 * options too.
 */
export async function runSeen(pw, code, given, add = () => null) {
  const seen = [];
  const watched = (name, f) =>
    function (...args) {
      const call = { name, args, result: undefined };
      seen.push(call);
      const more = add(name);
      const result = f.apply(this, more ? withOptions(args, more) : args);
      if (!(result instanceof Promise)) return (call.result = result);
      return result.then((value) => (call.result = value));
    };
  const all = (owner, before = "") =>
    Object.fromEntries(
      Object.entries(owner).map(([key, value]) => {
        if (typeof value === "function" && !/^class/.test(String(value))) return [key, watched(before + key, value)];
        return [key, !before && plain(value) ? all(value, `${key}.`) : value];
      }),
    );
  return { ...(await run(all(pw), code, given)), seen };
}

/** The options object of a call: its last argument, where that is one. */
export const optionsIn = (args) => (plain(args.at(-1)) ? args.at(-1) : {});

/** The names of the options a function takes, from its refusal when the example gives it an unknown one; none where it does not say. */
export async function namesOf(pw, code, given, name) {
  const { calls } = await runWith(pw, code, given, name, { __x: 1 });
  return namesIn(calls.find((call) => call.error)?.error.message ?? "")?.map(written) ?? [];
}

// ------------------------------------------------------------------ options

/** The names in a refusal of an unknown option, or null when it lists none. */
export function namesIn(message) {
  if (!/"__x" is not an option|__x/.test(message)) return null;
  if (/it takes none|takes no option "__x"\./.test(message)) return [];
  const list = /(?:the options are|it takes) ([\w, ]+)/.exec(message) ?? [...message.matchAll(/\(([A-Za-z0-9_]+(?:, [A-Za-z0-9_]+)*)\)/g)].at(-1);
  return list ? list[1].split(",").map((name) => name.trim()).filter(Boolean) : null;
}

/** The name of an option as JavaScript writes it: the engine's steps print PATworks' (Lambda, NJobs). */
export const camel = (name) => name[0].toLowerCase() + name.slice(1);
/** The same for a function that lists its own names: a matrix keeps its capital there (F, P0). */
const written = (name) => (/^[A-Z]\d*$/.test(name) ? name : camel(name));
/** Taken so that a script of PATworks runs, and without a meaning here: a page has one worker; `xAxis` is another word for `axis`, unless there is a `yAxis` beside it; `fetch` is for a program without the page's own. */
const IGNORED = ["nJobs", "xAxis", "fetch"];
/** Those of a function's options that mean something here. */
const meant = (names) => names.filter((name) => !IGNORED.includes(name) || (name === "xAxis" && names.includes("yAxis")));

/** What a refusal of a wrong value tells: choices, whether it is yes or no, whether it is a whole number, and the lowest value ([value, whether the value itself is refused]). */
export function toldBy(refusals) {
  const all = refusals.filter(Boolean).join(" | ");
  const told = {};
  const choices = /must be (?:one of )?((?:"[^"]*"(?:, or |, | or )?)+)/.exec(all);
  if (choices) told.choices = [...choices[1].matchAll(/"[^"]*"/g)].map((m) => JSON.parse(m[0]));
  if (/true or false/.test(all)) told.type = "flag";
  else if (/whole number/.test(all)) told.type = "whole";
  const low = /at least (-?\d+(?:\.\d+)?)(?! per row)/.exec(all);
  if (low) told.low = [Number(low[1]), false];
  else if (/\+ 1 \(PATworks' 1-based/.test(all)) told.low = [0, false];
  else if (/(?:must be|\ba) positive\b(?! semi)/.test(all)) told.low = [0, true];
  return told;
}

/** Steps, models and templates that cannot be made without an option: something to give them. */
const NEEDED = (pw) => ({
  pls: { components: 3 },
  pcr: { components: 3 },
  plsda: { components: 3 },
  huberPls: { components: 3 },
  kernelPls: { components: 3 },
  locallyWeightedPls: { components: 3 },
  sport: { components: [3], views: [[pw.snv()]] },
  selectRange: { start: 1100, end: 1300 },
  selectFeatures: { features: [1, 2] },
  bandNormalize: { start: 1100, end: 1200 },
  peakNormalize: { point: 1100 },
  referenceBaseline: { reference: [1, 2, 3] },
  epo: { xExternal: [[1, 2], [3, 5]] },
  sbc: { analyteSpectrum: [1, 2, 3] },
  spectralBandFeatures: { bands: [[1100, 1200]] },
});
const PRINTED_APART = ["op", "version"];

/** Make a step, a model or a template with these options. Returns what the engine has made of them ({ option: value }), or null where `name` makes none; throws its refusal. */
function made(pw, name, options) {
  const of = name.split(".").reduce((owner, key) => owner?.[key], pw);
  if (typeof of !== "function" || /^class/.test(String(of)) || /^(?:async|step|pipeline)/.test(name) || String(of).startsWith("async")) return null;
  const thing = of(options);
  if (thing instanceof Promise) {
    thing.catch(() => {});
    return null;
  }
  let shown = null;
  if (thing?.op) {
    shown = thing;
    try {
      [shown] = pw.resolveSteps([thing]);
    } catch (error) {
      // (a model, or a selector: the list resolveSteps reads holds the preprocessing steps; its options were checked when it was made)
      if (!/Unknown step/.test(error.message)) throw error;
    }
  } else if (typeof thing?.describe === "function") shown = thing.describe();
  else if (plain(thing?.options)) shown = thing.options;
  return shown && Object.fromEntries(Object.entries(shown).filter(([key]) => !PRINTED_APART.includes(key)).map(([key, value]) => [camel(key), value]));
}

const refusal = (f) => {
  try {
    f();
    return null;
  } catch (error) {
    return String(error.message);
  }
};
/** One spelling for "nothing": the engine prints null, "" and [] for an option left out, and "anonymous" for a function without a name. */
export const nothing = (value) => value === undefined || value === null || value === "" || value === "anonymous" || (typeof value === "object" && (value.length ?? Object.keys(value).length) === 0);

/**
 * The options of a function that makes a step, a model or a template:
 * [{ name, default, needed, type, choices, low }], or null when `name` is no
 * such function. `default` is what the engine prints when the option is left
 * out (null for nothing); `needed` that it cannot be.
 */
export function factoryOptions(pw, name) {
  const base = NEEDED(pw)[name] ?? {};
  let shown;
  try {
    shown = made(pw, name, base);
  } catch {
    return null;
  }
  if (!shown) return null;
  const names = namesIn(refusal(() => made(pw, name, { ...base, __x: 1 })) ?? "");
  if (!names) return null;
  return meant([...new Set(names.map(camel))])
    .map((option) => {
      const fact = { name: option };
      const { [option]: given, ...others } = base;
      let printed = shown;
      if (given !== undefined) {
        try {
          printed = made(pw, name, others);
        } catch {
          fact.needed = true;
        }
      }
      if (!fact.needed && option in printed) fact.default = nothing(printed[option]) ? null : printed[option];
      const ask = (value) => refusal(() => made(pw, name, { ...base, [option]: value }));
      return Object.assign(fact, toldBy([ask("__x"), ask(-1), ask(1.5)]));
    });
}

/** The engine's words when an example (or a line of CALLS) gives the function `name` these options too: null when it takes them. Throws when the example never calls it. */
async function answer(pw, code, given, name, options) {
  const { calls, error } = await runWith(pw, code, given, name, options);
  if (!calls.length) throw new Error(error ? `the example stops before it calls pw.${name}(): ${error.message}` : `the example does not call pw.${name}()`);
  return (calls.find((call) => call.error)?.error ?? error)?.message ?? null;
}

/** Ask the engine what it says of `options` for the function `name`: (options) => its refusal, or null. By making the step, model or template where it is one, else by the example. */
export function asker(pw, name, code, given) {
  if (factoryOptions(pw, name)) return async (options) => refusal(() => made(pw, name, { ...NEEDED(pw)[name], ...options }));
  return (options) => answer(pw, code, given, name, options);
}

/** Whether a refusal speaks of an option, which steps and models call by its name in PATworks (Window). */
export const about = (told, option) => told !== null && told.toLowerCase().includes(option.toLowerCase());

/** The same of any other function, from its entry's own example, which must call it. A default is known only where the call gives back an object with its `options` (a template). */
export async function exampleOptions(pw, code, given, name) {
  const ask = asker(pw, name, code, given);
  const refused = await ask({ __x: 1 });
  const names = namesIn(refused ?? "");
  if (!names) throw new Error(`pw.${name}() does not refuse an unknown option by naming those it takes${refused ? `: ${refused}` : ""}`);
  const { calls } = await runWith(pw, code, given, name, BARE);
  const printed = plain(calls[0]?.result?.options) ? calls[0].result.options : {};
  const facts = [];
  for (const option of meant([...new Set(names.map(written))])) {
    const refusals = [];
    for (const value of ["__x", -1, 1.5]) refusals.push(await ask({ [option]: value }));
    facts.push({ name: option, ...(option in printed ? { default: nothing(printed[option]) ? null : printed[option] } : {}), ...toldBy(refusals.filter((m) => about(m, option))) });
  }
  return facts;
}

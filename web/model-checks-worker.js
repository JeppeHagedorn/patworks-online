// The Model checks card's worker: runs patworks.js's model-selection calls
// (permutationTest, intervalPLSSearch, multiIntervalPLSSearch, gridSearch) and
// the preprocessing and model comparison (analysis.js compareCandidate)
// away from the page, so the page stays usable and Stop can always end a run
// (the page terminates this worker).
//
// The page sends the CALIBRATION rows of the model on screen only (its
// window, without the excluded rows): the test rows are never posted here,
// so nothing computed in this worker can depend on a test reference value.
// Each job checks that again before it runs.

import * as pw from "./patworks.js";
import { candidateCurve, compareCandidate, crossValidatedUnits, curveVanDerVoet, plainWords } from "./analysis.js";
import { bestByUnit, equalBatchScales } from "./batches.js";

const ready = pw.load();

/** The dataset the page posted (a Dataset's own fields), rebuilt here. */
function datasetOf(fields) {
  const data = new pw.Dataset(fields);
  const other = data.roles.filter((role) => role !== "calibration");
  if (other.length) throw new Error(`Model checks use calibration rows only; ${other.length} other rows were sent.`);
  return data;
}

const pipelineOf = (steps) => pw.pipeline(...steps);

/** Plain numbers for postMessage (typed arrays to arrays). */
const list = (values) => Array.from(values ?? []);

/**
 * The cross-validation options that score in the page's unit: with every
 * batch equal, each row weighs 1 / (rows of its batch), which makes the
 * pooled RMSE the equal-batch one. (The mean of the batches' errors is no
 * weighted RMSE: meanOfBatches.)
 */
const scoredCv = (job) => (job.batches?.unit === "batch" ? { ...job.cv, weights: Array.from(equalBatchScales(job.batches.codes), (s) => s * s) } : job.cv);

/**
 * The mean of the batches' errors as a workflow: at the lowest of `counts`
 * (chosen again in every shuffle), or at the only one.
 */
function meanOfBatches(job, seen, counts) {
  return async (data) => {
    const { cv } = await candidateCurve(pw, data, job.pre, { ...job.model, components: Math.max(...counts) }, job.cv);
    const curves = crossValidatedUnits(data, cv, job.batches);
    const components = counts.length > 1 ? bestByUnit(curves).mean : counts[0];
    seen.first ??= { components, warnings: cv.warnings ?? [] };
    return { score: curves.mean[components - 1], scoring: "rmse" };
  };
}

/**
 * The page's rule for the latent variables as a workflow: cross-validate
 * every count in `components` (gridSearch, the same folds) and score the
 * lowest RMSECV, ties to the smaller count, as "Lowest RMSECV" does.
 */
function lowestRmsecv(job, seen) {
  return async (data) => {
    const search = await pw.gridSearch(({ components }) => pw.pipeline(...job.pre, { ...job.model, components }), pw.parameterGrid({ components: job.components }), data, { ...scoredCv(job), refit: false });
    // The first call is on the real responses: keep its choice and warnings.
    seen.first ??= { components: search.bestParameters.components, warnings: search.warnings ?? [] };
    return { score: search.bestScore, scoring: search.scoring };
  };
}

/** The same with the page's van der Voet rule: the RMSECV at the count the rule chooses for these responses. */
function vanDerVoetRmsecv(job, seen) {
  return async (data) => {
    const { cv } = await candidateCurve(pw, data, job.pre, { ...job.model, components: Math.max(...job.components) }, job.cv);
    const { components } = await curveVanDerVoet(pw, data, cv, job.batches);
    seen.first ??= { components, warnings: cv.warnings ?? [] };
    const curve = job.batches ? crossValidatedUnits(data, cv, job.batches)[job.batches.unit] : cv.rmsecv;
    return { score: curve[components - 1], scoring: "rmse" };
  };
}

async function permutation(job, progress) {
  const data = datasetOf(job.data);
  const seen = {};
  const options = { numPermutations: job.numPermutations, seed: job.seed, onProgress: progress, ...(job.groups ? { groups: true } : {}) };
  const fixedCount = job.steps[job.steps.length - 1].components;
  const test = job.batches?.unit === "mean"
    ? pw.permutationTest(meanOfBatches(job, seen, job.rechoose ? job.components : [fixedCount]), data, options)
    : job.rechoose
      ? pw.permutationTest((job.rule === "vandervoet" ? vanDerVoetRmsecv : lowestRmsecv)(job, seen), data, options)
      : pw.permutationTest(pipelineOf(job.steps), data, { ...options, cv: scoredCv(job) });
  // The model itself was cross-validated by the page (or just now: seen.first), so a fold that cannot be fitted is one of a shuffle.
  const out = await test.catch((error) => {
    if (/\bfold \d+ of \d+/.test(error?.message ?? "") && (seen.first || !job.rechoose)) error.message = `with shuffled reference values: ${error.message}`;
    throw error;
  });
  return {
    pValue: out.pValue,
    observedStatistic: out.observedStatistic,
    nullStatistics: list(out.nullStatistics),
    extremeCount: out.extremeCount,
    numPermutations: out.numPermutations,
    numPermutationUnits: out.numPermutationUnits,
    seed: out.seed,
    direction: out.direction,
    scoring: out.scoring,
    rechoose: Boolean(job.rechoose),
    rule: job.rule ?? "auto",
    observedComponents: job.rechoose ? seen.first.components : fixedCount,
    warnings: seen.first ? seen.first.warnings : (out.warnings ?? []),
    groups: Boolean(job.groups),
    rows: data.rows,
  };
}

async function intervals(job) {
  const data = datasetOf(job.data);
  const options = {
    width: job.width,
    components: job.components,
    steps: job.pre,
    ...(job.scale ? { scale: true } : {}),
    ...job.cv,
    ...(job.excludedFeatures?.length ? { excludedFeatures: job.excludedFeatures } : {}),
    refit: false,
  };
  // One interval at a time: the score of every window, and the best one.
  const single = await pw.intervalPLSSearch(data, options);
  // `span`: the interval as cut (its first and last variable), whatever excluded variables it holds;
  // `axis`: its first and last variable used (null when all are excluded).
  const windows = single.intervals.map((interval, k) => ({
    index: interval.index,
    span: [data.axis[interval.start], data.axis[Math.min(interval.start + single.width, data.cols) - 1]],
    axis: interval.axis,
    columns: interval.columns.length,
    rmsecv: list(single.scores[k]),
  }));
  const result = {
    scoring: single.scoring,
    width: single.width,
    cols: data.cols,
    components: list(single.components),
    windows,
    bestInterval: single.bestInterval,
    bestComponents: single.bestComponents,
    bestScore: single.bestScore,
    selectedIntervals: [single.bestInterval],
    warnings: single.warnings ?? [],
    rows: data.rows,
  };
  if (job.mode === "forward") {
    const multi = await pw.multiIntervalPLSSearch(data, { ...options, strategy: "forward", maxIntervals: Math.min(job.maxIntervals, windows.length) });
    result.multi = {
      selectedIntervals: list(multi.selectedIntervals),
      bestComponents: multi.bestComponents,
      bestScore: multi.bestScore,
      evaluatedCandidates: multi.evaluatedCandidates,
      searchTruncated: multi.searchTruncated,
    };
    result.selectedIntervals = result.multi.selectedIntervals;
  }
  return result;
}

/**
 * The comparison: every preprocessing chain with every model asked for
 * (analysis.js compareCandidate). Each candidate is sent as soon as it is
 * done, so stopping keeps the finished ones; one that cannot be fitted is
 * a failed row, not a failed comparison.
 */
async function grid(job, progress, part) {
  const data = datasetOf(job.data);
  const candidates = [];
  for (const [index, { recipe, model }] of job.candidates.entries()) {
    let row;
    try {
      row = await compareCandidate(pw, data, job.recipes[recipe], job.models[model], job.cv, job.batches);
    } catch (error) {
      row = { status: "failed", message: plainWords(error) };
    }
    candidates.push(row);
    part({ index, row });
    progress({ done: index + 1, total: job.candidates.length });
  }
  return { candidates, rows: data.rows };
}

const JOBS = { permutation, intervals, grid };

self.onmessage = async ({ data: job }) => {
  const started = performance.now();
  let last = 0;
  // At most about 20 progress messages a second.
  const progress = ({ done, total }) => {
    const now = performance.now();
    if (done === total || now - last > 50) {
      last = now;
      self.postMessage({ type: "progress", id: job.id, done, total });
    }
  };
  try {
    await ready;
    if (!Object.hasOwn(JOBS, job.kind)) throw new Error(`Unknown check "${job.kind}".`);
    const result = await JOBS[job.kind](job, progress, (data) => self.postMessage({ type: "part", id: job.id, ...data }));
    self.postMessage({ type: "done", id: job.id, result, ms: performance.now() - started });
  } catch (error) {
    self.postMessage({ type: "failed", id: job.id, message: plainWords(error) });
  }
};
